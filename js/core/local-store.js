/*
 * local-store.js — local-first client store (v3.2.0, Saud 12 Dec
 * 22:50: "It shouldn't directly talk to server. Make a local
 * database first and then add it to server on your own time...
 * But secured").
 *
 * The UI renders/animates from local state instantly. Player
 * intents (roll / move / chat ONLY) are written to IndexedDB
 * first with an idempotency key, then a background sync worker
 * posts them to the server with retry/backoff. The queue holds
 * NO trusted results: no dice value, no winner, no token/secret
 * ever enters it (sanitizeIntent whitelists fields and drops
 * everything else), so a tampered local database gains nothing —
 * the server re-validates every intent exactly as before and its
 * snapshot always wins on reconcile.
 *
 * Pure queue/reconcile logic is DOM-free for Node tests; the
 * IndexedDB adapter degrades to memory where IDB is unavailable
 * (private mode, old WebView) so play never breaks.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LudoLocalStore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ALLOWED_ACTIONS = { roll: true, move: true, chat: true };
  var SECRET_KEY = /token|secret|password|passwd|credential|auth|cookie|session|private|rejoin|profile/i;
  var MAX_QUEUE = 64;
  var MAX_EVENTS = 120;
  var MAX_ATTEMPTS = 12;

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function clone(v) {
    return v == null ? v : JSON.parse(JSON.stringify(v));
  }
  function cleanString(v, max) {
    if (typeof v !== 'string') return null;
    var s = v.slice(0, max || 200);
    return s.length ? s : null;
  }
  function cleanInt(v, lo, hi) {
    var n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) return null;
    return n;
  }

  /*
   * Whitelist one intent. Returns null for anything that is not a
   * roll/move/chat intent with sane fields. Forged result fields
   * (dice, value, winner, pieces, score...) and every secret-shaped
   * field are dropped by construction — only listed fields survive.
   */
  function sanitizeIntent(action, body) {
    if (!ALLOWED_ACTIONS[action] || !isObj(body)) return null;
    var roomId = cleanString(body.roomId, 32);
    if (!roomId || !/^[A-Za-z0-9_-]+$/.test(roomId)) return null;
    var out = { action: action, roomId: roomId };
    var key = cleanString(body.idempotencyKey, 80);
    if (key && /^[A-Za-z0-9_-]+$/.test(key)) out.idempotencyKey = key;
    if (action === 'move') {
      var piece = cleanInt(body.piece, 0, 3);
      var moveSeq = cleanInt(body.moveSeq, 0, 100000000);
      if (piece === null || moveSeq === null) return null;
      out.piece = piece;
      out.moveSeq = moveSeq;
    }
    if (action === 'chat') {
      var text = cleanString(body.text, 240);
      var emote = cleanString(body.emote, 32);
      if (!text && !emote) return null;
      if (text) out.text = text;
      if (emote && /^[A-Za-z0-9_-]+$/.test(emote)) out.emote = emote;
      if (!out.text && !out.emote) return null;
    }
    return out;
  }

  /* Strip secret-shaped keys recursively before persisting a
   * snapshot/event. The room snapshot is public read data, but
   * belt-and-braces: nothing token-like is ever written to IDB. */
  function stripSecrets(value, depth) {
    if (depth > 8) return null;
    if (Array.isArray(value)) {
      return value.slice(0, 512).map(function (v) {
        return stripSecrets(v, depth + 1);
      });
    }
    if (isObj(value)) {
      var out = {};
      Object.keys(value).forEach(function (k) {
        if (SECRET_KEY.test(k)) return;
        out[k] = stripSecrets(value[k], depth + 1);
      });
      return out;
    }
    if (typeof value === 'string') return value.slice(0, 2000);
    if (typeof value === 'number' || typeof value === 'boolean' ||
        value === null) return value;
    return null;
  }

  function backoffMs(attempts) {
    // 0.4s, 0.8s, 1.6s ... capped 20s. Deterministic core (jitter
    // added by caller) so tests can assert the schedule.
    var n = Math.max(0, Math.min(10, attempts | 0));
    return Math.min(20000, 400 * Math.pow(2, n));
  }

  /*
   * Intent queue over an async key/value adapter
   * ({get(key)->Promise, set(key,value)->Promise}).
   * One record per idempotency key: re-enqueueing the same key is
   * a no-op returning the existing record (double-tap / reload
   * safe). Records survive reload because every mutation persists
   * before it resolves.
   */
  function createQueue(adapter, opts) {
    opts = opts || {};
    var now = opts.now || function () { return Date.now(); };
    var idgen = opts.idgen || function () {
      var bytes = new Uint8Array(12);
      if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        crypto.getRandomValues(bytes);
      } else {
        for (var i = 0; i < bytes.length; i++) {
          bytes[i] = Math.floor(Math.random() * 256);
        }
      }
      return 'q' + Array.prototype.map.call(bytes, function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    };
    var KEY = 'intentQueueV1';
    var records = null;
    var loadPromise = null;

    function load() {
      if (records) return Promise.resolve(records);
      if (!loadPromise) {
        loadPromise = Promise.resolve(adapter.get(KEY)).then(function (raw) {
          records = Array.isArray(raw) ? raw.filter(function (r) {
            return r && sanitizeIntent(r.action, r) &&
              typeof r.idempotencyKey === 'string';
          }).map(function (r) {
            var clean = sanitizeIntent(r.action, r);
            clean.idempotencyKey = r.idempotencyKey;
            clean.enqueuedAt = Number(r.enqueuedAt) || 0;
            clean.attempts = Number(r.attempts) || 0;
            clean.nextAt = Number(r.nextAt) || 0;
            clean.status = r.status === 'failed' ? 'failed' : 'pending';
            return clean;
          }) : [];
          return records;
        }).catch(function () { records = []; return records; });
      }
      return loadPromise;
    }
    function persist() {
      return Promise.resolve(adapter.set(KEY, clone(records)))
        .catch(function () { /* memory copy still drives this tab */ });
    }

    return {
      load: load,
      enqueue: function (action, body) {
        var clean = sanitizeIntent(action, body);
        if (!clean) return Promise.resolve(null);
        if (!clean.idempotencyKey) clean.idempotencyKey = idgen();
        return load().then(function () {
          var existing = null;
          records.forEach(function (r) {
            if (r.idempotencyKey === clean.idempotencyKey) existing = r;
          });
          if (existing) return clone(existing);
          // A second roll/move for the same turn slot replaces the
          // stale one (same room+moveSeq): the server would reject
          // the older anyway, and the queue must never replay it.
          if (clean.action === 'roll' || clean.action === 'move') {
            records = records.filter(function (r) {
              return !(r.roomId === clean.roomId &&
                (r.action === 'roll' || r.action === 'move') &&
                r.status === 'pending' &&
                (clean.action === 'roll' || r.moveSeq === clean.moveSeq));
            });
          }
          clean.enqueuedAt = now();
          clean.attempts = 0;
          clean.nextAt = 0;
          clean.status = 'pending';
          records.push(clean);
          if (records.length > MAX_QUEUE) {
            records = records.slice(records.length - MAX_QUEUE);
          }
          return persist().then(function () { return clone(clean); });
        });
      },
      pending: function () {
        return load().then(function () {
          return clone(records.filter(function (r) {
            return r.status === 'pending';
          }));
        });
      },
      due: function () {
        var t = now();
        return load().then(function () {
          return clone(records.filter(function (r) {
            return r.status === 'pending' && r.nextAt <= t;
          }));
        });
      },
      ack: function (idempotencyKey) {
        return load().then(function () {
          records = records.filter(function (r) {
            return r.idempotencyKey !== idempotencyKey;
          });
          return persist();
        });
      },
      fail: function (idempotencyKey, permanent) {
        return load().then(function () {
          var rec = null;
          records.forEach(function (r) {
            if (r.idempotencyKey === idempotencyKey) rec = r;
          });
          if (!rec) return null;
          rec.attempts += 1;
          if (permanent || rec.attempts >= MAX_ATTEMPTS) {
            rec.status = 'failed';
          } else {
            rec.nextAt = now() + backoffMs(rec.attempts - 1);
          }
          return persist().then(function () { return clone(rec); });
        });
      },
      clearRoom: function (roomId) {
        return load().then(function () {
          records = records.filter(function (r) {
            return r.roomId !== roomId;
          });
          return persist();
        });
      },
      size: function () {
        return load().then(function () { return records.length; });
      }
    };
  }

  /*
   * Reconcile a predicted local state with the authoritative
   * server snapshot. Server ALWAYS wins. Returns how the UI
   * should correct: 'none' (prediction matched), 'smooth'
   * (animate the differing pieces to server positions), or
   * 'snap' (too different / new game — set directly).
   */
  function reconcile(serverState, predictedPieces) {
    if (!serverState || !Array.isArray(serverState.pieces)) {
      return { state: serverState || null, correction: 'snap', diffs: [] };
    }
    if (!Array.isArray(predictedPieces)) {
      return { state: serverState, correction: 'none', diffs: [] };
    }
    var diffs = [];
    for (var seat = 0; seat < 4; seat++) {
      var sRow = serverState.pieces[seat] || [];
      var pRow = predictedPieces[seat] || [];
      for (var i = 0; i < 4; i++) {
        var sv = Number.isFinite(sRow[i]) ? sRow[i] : -1;
        var pv = Number.isFinite(pRow[i]) ? pRow[i] : -1;
        if (sv !== pv) diffs.push({ seat: seat, piece: i, from: pv, to: sv });
      }
    }
    if (!diffs.length) {
      return { state: serverState, correction: 'none', diffs: diffs };
    }
    return {
      state: serverState,
      correction: diffs.length <= 5 ? 'smooth' : 'snap',
      diffs: diffs
    };
  }

  /* In-memory adapter (tests + IDB-unavailable fallback). */
  function memoryAdapter(seed) {
    var map = {};
    if (seed) Object.keys(seed).forEach(function (k) { map[k] = clone(seed[k]); });
    return {
      get: function (key) {
        return Promise.resolve(
          Object.prototype.hasOwnProperty.call(map, key) ? clone(map[key]) : null);
      },
      set: function (key, value) {
        map[key] = clone(value);
        return Promise.resolve();
      },
      _dump: function () { return clone(map); }
    };
  }

  /*
   * IndexedDB adapter: one 'kv' store. Snapshot, queue and the
   * animation-event ring all live here. Every operation resolves
   * (never rejects into gameplay); failure falls back to memory.
   */
  function indexedDbAdapter(dbName) {
    var memory = memoryAdapter();
    var dbPromise = null;
    function open() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise(function (resolve) {
        try {
          if (typeof indexedDB === 'undefined') { resolve(null); return; }
          var req = indexedDB.open(dbName || 'ludo-arena-local', 1);
          req.onupgradeneeded = function () {
            req.result.createObjectStore('kv');
          };
          req.onsuccess = function () { resolve(req.result); };
          req.onerror = function () { resolve(null); };
          req.onblocked = function () { resolve(null); };
        } catch (e) { resolve(null); }
      });
      return dbPromise;
    }
    function tx(mode, run) {
      return open().then(function (db) {
        if (!db) return null;
        return new Promise(function (resolve) {
          try {
            var store = db.transaction('kv', mode).objectStore('kv');
            var req = run(store);
            req.onsuccess = function () { resolve(req.result); };
            req.onerror = function () { resolve(null); };
          } catch (e) { resolve(null); }
        });
      });
    }
    return {
      get: function (key) {
        return tx('readonly', function (s) { return s.get(key); })
          .then(function (v) {
            return v === undefined || v === null ? memory.get(key) : v;
          });
      },
      set: function (key, value) {
        var clean = stripSecrets(value, 0);
        return tx('readwrite', function (s) { return s.put(clean, key); })
          .then(function () { return memory.set(key, clean); });
      },
      persistent: function () {
        return open().then(function (db) { return !!db; });
      }
    };
  }

  /*
   * Facade used by main.js: snapshot + queue + animation events
   * over one adapter.
   */
  function createLocalStore(adapter) {
    adapter = adapter || memoryAdapter();
    var queue = createQueue(adapter);
    return {
      queue: queue,
      saveSnapshot: function (roomId, room) {
        if (!roomId || !room) return Promise.resolve();
        return adapter.set('snapshot:' + roomId, {
          savedAt: Date.now(),
          room: stripSecrets(room, 0)
        });
      },
      loadSnapshot: function (roomId) {
        return Promise.resolve(adapter.get('snapshot:' + roomId))
          .then(function (v) { return v && v.room ? v.room : null; })
          .catch(function () { return null; });
      },
      recordEvent: function (event) {
        return Promise.resolve(adapter.get('animEventsV1'))
          .then(function (raw) {
            var list = Array.isArray(raw) ? raw : [];
            list.push(stripSecrets(Object.assign(
              { at: Date.now() }, event || {}), 0));
            if (list.length > MAX_EVENTS) {
              list = list.slice(list.length - MAX_EVENTS);
            }
            return adapter.set('animEventsV1', list);
          }).catch(function () {});
      },
      events: function () {
        return Promise.resolve(adapter.get('animEventsV1'))
          .then(function (v) { return Array.isArray(v) ? v : []; })
          .catch(function () { return []; });
      }
    };
  }

  return {
    sanitizeIntent: sanitizeIntent,
    stripSecrets: stripSecrets,
    backoffMs: backoffMs,
    createQueue: createQueue,
    reconcile: reconcile,
    memoryAdapter: memoryAdapter,
    indexedDbAdapter: indexedDbAdapter,
    createLocalStore: createLocalStore,
    MAX_ATTEMPTS: MAX_ATTEMPTS
  };
});
