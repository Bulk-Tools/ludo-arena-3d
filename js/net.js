// Ludo Arena 3D — multiplayer session layer.
//
// UMD: window.Net in the browser, module.exports in Node.
// Touches neither DOM nor Firebase at load time.
//
// Two session kinds share one API (uid, name, setName, joinPresence,
// leavePresence, onOnline, onlineCount, listRooms, createRoom,
// quickMatch, joinRoom, spectateRoom, leaveRoom, onRoom, room, role,
// setReady, addBot, removeBot, startGame, rematch, roll, move, destroy):
//   - createSession(memoryTransport(), opts)
//       Fully local vs-computer game on an in-memory JSON tree. The whole
//       flow (presence, rooms, bot driving, turn timer, takeover) runs
//       here because there is no server and no score to protect.
//   - createOnlineSession({config, name, rules, bot, apiBase})
//       SERVER-AUTHORITATIVE online play: clients send intents via
//       HTTPS POST /api/* with a Firebase Anonymous Auth ID token; the
//       server decides dice/moves/winner and writes RTDB; clients listen
//       to rooms READ-ONLY. The only client write is presence/{own uid}.
//       Nobody can forge game state or scores from devtools.
//
// Data model (fixed; DB rules are set for this shape):
//   presence/{uid} = {name, ts}
//   rooms/{roomId} = {name, host, status, createdAt, startedAt,
//                     seats:{0..3:{uid,name,bot,ready}|null},
//                     spectators:{uid:{name,ts}}, state|null, log[<=30]}
//   state = {turn, dice:{value,by,seq,ts}|null, pieces:[[4 ints]x4],
//            moveSeq, winner|null,
//            lastMove:{seat,piece,from,to,captured:[{seat,piece}],ts}|null,
//            sixStreak}
// Seats: 0 Red, 1 Green, 2 Yellow, 3 Blue. Piece pos: -1 base,
// 0..50 track, 51..55 home column, 56 finished.
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(
      require("./core/game-config.js"), require("./core/validation.js"),
      require("./core/events.js"), require("./core/replay.js"),
      require("./core/dice-random.js"));
  } else {
    root.Net = factory(root.GameConfig, root.Validation, root.GameEvents,
      root.LudoReplay, root.LudoDiceRandom);
  }
})(typeof self !== "undefined" ? self : this, function (gameConfig, validation, gameEvents, replayCore, diceRandom) {
  "use strict";

  // ---------------------------------------------------------------- helpers
  // Shared pure core (Milestone 2): js/core/game-config.js +
  // js/core/validation.js — identical code on client and server.
  var clone = validation.clone;
  var isObj = validation.isObj;
  var toInt = validation.toInt;
  var toArray = validation.toArray;

  // Idempotency keys: one per intent attempt; retries of that attempt
  // reuse the same key so the server can replay the original result
  // instead of applying roll/move/start/rematch/reclaim twice.
  function newIdempotencyKey() {
    try {
      var c = typeof crypto !== "undefined" ? crypto : null;
      if (c && typeof c.randomUUID === "function") return c.randomUUID();
      if (c && typeof c.getRandomValues === "function") {
        var bytes = new Uint8Array(16);
        c.getRandomValues(bytes);
        return Array.prototype.map.call(bytes, function (b) {
          return ("0" + b.toString(16)).slice(-2);
        }).join("");
      }
    } catch (e) { /* fall through */ }
    return "k" + Date.now().toString(36) +
      Math.random().toString(36).slice(2, 14) +
      Math.random().toString(36).slice(2, 14);
  }

  function parsePath(path) {
    if (!path) return [];
    return String(path).split("/").filter(function (s) { return s.length > 0; });
  }

  var FALLBACK_COLORS = ["Red", "Green", "Yellow", "Blue"];

  function capitalize(s) {
    s = String(s == null ? "" : s);
    return s.length ? s.charAt(0).toUpperCase() + s.slice(1) : s;
  }

  // ---------------------------------------------------------- normalization
  // Firebase stores seats as an object {"0":..,"1":..} and drops nulls, so
  // every read is normalized to the canonical in-memory shape here.

  var DEFAULT_OPTIONS = gameConfig.DEFAULT_OPTIONS;
  var normalizeOptions = gameConfig.normalizeOptions;

  function normalizePieces(raw, count) {
    var rows = toArray(raw);
    var out = [];
    for (var s = 0; s < 4; s++) {
      var row = toArray(rows[s]);
      var n = [2, 3, 4].indexOf(count) !== -1 ? count
        : ([2, 3, 4].indexOf(row.length) !== -1 ? row.length : 4);
      var r = [];
      for (var p = 0; p < n; p++) r.push(toInt(row[p], -1));
      out.push(r);
    }
    return out;
  }

  function normalizeSeat(raw) {
    if (!isObj(raw) || !raw.uid) return null;
    var seat = {
      uid: String(raw.uid),
      name: raw.name != null ? String(raw.name) : "",
      bot: !!raw.bot,
      ready: !!raw.ready
    };
    if (typeof raw.pid === "string") seat.pid = raw.pid;
    if (typeof raw.flag === "string") seat.flag = raw.flag;
    if (typeof raw.level === "number") seat.level = raw.level;
    if (typeof raw.rating === "number") seat.rating = raw.rating;
    return seat;
  }

  function normalizeSeats(raw) {
    var out = [null, null, null, null];
    if (Array.isArray(raw) || isObj(raw)) {
      for (var i = 0; i < 4; i++) out[i] = normalizeSeat(raw[i] != null ? raw[i] : raw[String(i)]);
    }
    return out;
  }

  function seatsToObj(seats) {
    var o = {};
    for (var i = 0; i < 4; i++) o[String(i)] = seats[i] ? clone(seats[i]) : null;
    return o;
  }

  function normalizeLog(raw) {
    return gameEvents.normalizeLog(raw, 30);
  }

  function normalizeState(raw, options) {
    if (!isObj(raw)) return null;
    var dice = null;
    if (isObj(raw.dice)) {
      dice = {
        value: toInt(raw.dice.value, 0),
        by: Number.isInteger(raw.dice.by) ? raw.dice.by : null,
        seq: toInt(raw.dice.seq, 0),
        ts: toInt(raw.dice.ts, 0)
      };
    }
    var lastMove = null;
    if (isObj(raw.lastMove)) {
      lastMove = {
        seat: toInt(raw.lastMove.seat, -1),
        piece: toInt(raw.lastMove.piece, -1),
        from: toInt(raw.lastMove.from, -1),
        to: toInt(raw.lastMove.to, -1),
        captured: toArray(raw.lastMove.captured).filter(isObj).map(function (c) {
          return { seat: toInt(c.seat, -1), piece: toInt(c.piece, -1) };
        }),
        ts: toInt(raw.lastMove.ts, 0)
      };
      if (Number.isInteger(raw.lastMove.controllerSeat) &&
          raw.lastMove.controllerSeat >= 0 && raw.lastMove.controllerSeat <= 3 &&
          raw.lastMove.controllerSeat !== lastMove.seat) {
        lastMove.controllerSeat = raw.lastMove.controllerSeat;
      }
      if (raw.lastMove.forfeit) lastMove.forfeit = true;
      if (raw.lastMove.pass) lastMove.pass = true;
      if (raw.lastMove.auto) lastMove.auto = true;
    }
    var statsRaw = isObj(raw.stats) ? raw.stats : {};
    function statRow(v) {
      var arr = toArray(v);
      return [0, 1, 2, 3].map(function (i) { return Math.max(0, toInt(arr[i], 0)); });
    }
    return {
      turn: toInt(raw.turn, 0),
      dice: dice,
      pieces: normalizePieces(raw.pieces, options && options.piecesPerPlayer),
      stats: {
        captures: statRow(statsRaw.captures),
        sixes: statRow(statsRaw.sixes),
        forfeits: statRow(statsRaw.forfeits)
      },
      moveSeq: toInt(raw.moveSeq, 0),
      winner: raw.winner === null || raw.winner === undefined ? null : toInt(raw.winner, null),
      winningTeam: raw.winningTeam === 0 || raw.winningTeam === 1
        ? raw.winningTeam : null,
      lastMove: lastMove,
      sixStreak: toInt(raw.sixStreak, 0)
    };
  }

  function normalizeRoom(raw, id, nowMs) {
    if (!isObj(raw)) return null;
    var spectators = {};
    if (isObj(raw.spectators)) {
      Object.keys(raw.spectators).forEach(function (uid) {
        var sp = raw.spectators[uid];
        if (isObj(sp)) {
          spectators[uid] = {
            name: sp.name != null ? String(sp.name) : "",
            ts: toInt(sp.ts, 0)
          };
        }
      });
    }
    var spectatorCount = 0;
    Object.keys(spectators).forEach(function (uid) {
      if (nowMs == null || nowMs - spectators[uid].ts <= 90000) spectatorCount++;
    });
    var options = normalizeOptions(raw.options);
    return {
      id: id,
      name: raw.name != null ? String(raw.name) : "",
      host: raw.host != null ? String(raw.host) : null,
      options: options,
      chat: toArray(raw.chat).filter(isObj).slice(-30),
      muted: isObj(raw.muted) ? clone(raw.muted) : {},
      resultSummary: isObj(raw.resultSummary) ? clone(raw.resultSummary) : null,
      status: raw.status === "playing" || raw.status === "finished" ? raw.status : "waiting",
      createdAt: toInt(raw.createdAt, 0),
      startedAt: raw.startedAt == null ? null : toInt(raw.startedAt, 0),
      seats: normalizeSeats(raw.seats),
      spectators: spectators,
      spectatorCount: spectatorCount,
      state: normalizeState(raw.state, options),
      log: normalizeLog(raw.log),
      // Finished online rooms carry the shareable replay id; offline
      // rooms carry the device-local replay event log (v3.0.0).
      replayId: typeof raw.replayId === "string" && replayCore &&
        replayCore.REPLAY_ID_RE.test(raw.replayId) ? raw.replayId : null,
      history: replayCore
        ? replayCore.normalizeEvents(raw.history, options.piecesPerPlayer)
        : []
    };
  }

  function initialState(turn, options) {
    var n = options && [2, 3, 4].indexOf(options.piecesPerPlayer) !== -1
      ? options.piecesPerPlayer : 4;
    function row() {
      var r = [];
      for (var i = 0; i < n; i++) r.push(-1);
      return r;
    }
    return {
      turn: turn,
      dice: null,
      pieces: [row(), row(), row(), row()],
      stats: { captures: [0, 0, 0, 0], sixes: [0, 0, 0, 0], forfeits: [0, 0, 0, 0] },
      moveSeq: 0,
      winner: null,
      winningTeam: null,
      lastMove: null,
      sixStreak: 0
    };
  }


  // Lobby summaries from a raw rooms map: hide long-finished rooms and
  // abandoned waiting rooms (host gone > 5 min), newest first.
  function summarizeRooms(raw, nowMs, presenceMap, presenceLoaded) {
    function present(u) {
      if (!u) return false;
      var entry = presenceMap ? presenceMap[u] : null;
      return !!entry && nowMs - toInt(entry.ts, 0) <= 90000;
    }
    return Object.keys(isObj(raw) ? raw : {})
      .map(function (id) { return normalizeRoom(raw[id], id, nowMs); })
      .filter(function (rm) {
        if (!rm) return false;
        if (rm.options && rm.options.private) return false; // unlisted
        if (rm.status === "finished") {
          var finishedAt = rm.state && rm.state.lastMove ? rm.state.lastMove.ts : rm.createdAt;
          if (nowMs - finishedAt > 10 * 60 * 1000) return false;
        }
        if (rm.status === "waiting" && presenceLoaded &&
            !present(rm.host) && nowMs - rm.createdAt > 5 * 60 * 1000) {
          return false; // abandoned lobby
        }
        return true;
      })
      .sort(function (a, b) { return b.createdAt - a.createdAt; })
      .map(function (rm) {
        return {
          id: rm.id, name: rm.name, host: rm.host, status: rm.status,
          createdAt: rm.createdAt, seats: rm.seats, options: rm.options,
          spectatorCount: rm.spectatorCount
        };
      });
  }

  // -------------------------------------------------------- memory transport
  // JSON tree shared by every session on it (simulates one Firebase DB).
  // Listeners fire async (queueMicrotask) with a snapshot captured at write
  // time, so observers see every intermediate state, like the real network.

  /*
   * Latency instrumentation (Milestone 5): RTT is timed on EXISTING
   * intents (need-based tick in a room, roll/move/chat otherwise) —
   * no ping endpoint, no extra load. Quality thresholds (median of
   * the last samples): good <= 250 ms, fair <= 700 ms, poor above.
   * Turn-based Ludo stays playable well past "fair"; the label is a
   * diagnostic, never a gate.
   */
  var LATENCY_GOOD_MS = 250;
  var LATENCY_FAIR_MS = 700;
  function latencyStats(samples) {
    var list = (samples || []).filter(function (x) {
      return x && typeof x.ms === "number" && isFinite(x.ms) && x.ms >= 0;
    });
    if (!list.length) {
      return { samples: 0, lastMs: null, medianMs: null, p95Ms: null,
        quality: "unknown" };
    }
    var sorted = list.map(function (x) { return x.ms; })
      .sort(function (a, b) { return a - b; });
    var median = sorted[Math.floor((sorted.length - 1) / 2)];
    var p95 = sorted[Math.min(sorted.length - 1,
      Math.floor(sorted.length * 0.95))];
    return {
      samples: list.length,
      lastMs: Math.round(list[list.length - 1].ms),
      medianMs: Math.round(median),
      p95Ms: Math.round(p95),
      quality: median <= LATENCY_GOOD_MS ? "good"
        : median <= LATENCY_FAIR_MS ? "fair" : "poor"
    };
  }

  function memoryTransport() {
    var tree = {};
    var listeners = []; // {path, parts, cb, active}
    var disconnectPaths = {}; // path -> true

    function valueAt(parts) {
      var node = tree;
      for (var i = 0; i < parts.length; i++) {
        if (!isObj(node) && !Array.isArray(node)) return null;
        node = node[parts[i]];
        if (node === undefined) return null;
      }
      return node === undefined ? null : clone(node);
    }

    function setAt(parts, value) {
      if (parts.length === 0) {
        tree = isObj(value) ? clone(value) : {};
        return;
      }
      var node = tree;
      for (var i = 0; i < parts.length - 1; i++) {
        if (!isObj(node[parts[i]])) node[parts[i]] = {};
        node = node[parts[i]];
      }
      var key = parts[parts.length - 1];
      if (value === null || value === undefined) delete node[key];
      else node[key] = clone(value);
    }

    function overlaps(a, b) {
      // a, b are part arrays; true if one is an ancestor of (or equal to) other.
      var n = Math.min(a.length, b.length);
      for (var i = 0; i < n; i++) if (a[i] !== b[i]) return false;
      return true;
    }

    function notify(changedParts) {
      listeners.slice().forEach(function (l) {
        if (!l.active || !overlaps(l.parts, changedParts)) return;
        var snapshot = valueAt(l.parts);
        queueMicrotask(function () {
          if (l.active) l.cb(snapshot);
        });
      });
    }

    var transport = {
      get: function (path) {
        return Promise.resolve(valueAt(parsePath(path)));
      },
      set: function (path, value) {
        var parts = parsePath(path);
        setAt(parts, value === undefined ? null : value);
        notify(parts);
        return Promise.resolve();
      },
      update: function (path, partial) {
        var parts = parsePath(path);
        var current = valueAt(parts);
        var merged = isObj(current) ? current : {};
        Object.keys(partial || {}).forEach(function (k) {
          if (partial[k] === null || partial[k] === undefined) delete merged[k];
          else merged[k] = clone(partial[k]);
        });
        setAt(parts, merged);
        notify(parts);
        return Promise.resolve();
      },
      remove: function (path) {
        return transport.set(path, null);
      },
      onValue: function (path, cb) {
        var l = { path: path, parts: parsePath(path), cb: cb, active: true };
        listeners.push(l);
        var snapshot = valueAt(l.parts);
        queueMicrotask(function () {
          if (l.active) cb(snapshot);
        });
        return function unsubscribe() {
          l.active = false;
          var i = listeners.indexOf(l);
          if (i !== -1) listeners.splice(i, 1);
        };
      },
      transaction: function (path, fn) {
        // Synchronous body = atomic on the JS thread, like the server.
        var parts = parsePath(path);
        var current = valueAt(parts);
        var next = fn(clone(current));
        if (next === undefined) {
          return Promise.resolve({ committed: false, value: current });
        }
        setAt(parts, next);
        notify(parts);
        return Promise.resolve({ committed: true, value: valueAt(parts) });
      },
      onDisconnectRemove: function (path) {
        disconnectPaths[parsePath(path).join("/")] = true;
        return Promise.resolve();
      },

      // Test helpers (memory transport only): simulate a crashed client.
      // Removes presence/{uid} and fires listeners, exactly like Firebase
      // running the registered onDisconnect().remove() for presence.
      _dropPresence: function (uid) {
        return transport.remove("presence/" + uid);
      },
      _simulateDisconnect: function (uid) {
        var paths = Object.keys(disconnectPaths).filter(function (p) {
          if (!uid) return true;
          var parts = p.split("/");
          return parts.indexOf(uid) !== -1;
        });
        paths.forEach(function (p) { delete disconnectPaths[p]; });
        var jobs = paths.map(function (p) { return transport.remove(p); });
        if (uid) jobs.push(transport._dropPresence(uid));
        return Promise.all(jobs);
      }
    };
    return transport;
  }

// --------------------------------------------------- online session (server)
// SERVER-AUTHORITATIVE online play. The client NEVER writes rooms: it
// sends intents (HTTPS POST /api/* with a Firebase Anonymous Auth ID
// token), the server decides dice/moves/winner and writes RTDB, and the
// client only listens to rooms read-only. The single client write left
// is presence/{own uid} (enforced by DB rules). A cheater with devtools
// therefore cannot forge dice, pieces, turns or scores.
//
// createOnlineSession({config, name, rules, bot, apiBase}) returns the
// same session API as createSession(), so main.js/ui.js barely change.
// uid is the anonymous-auth uid: null until auth resolves (session.uid
// is filled in then); every method awaits auth internally.

  function validateFirebaseConfig(config) {
    var fb = typeof window !== "undefined" ? window.firebase : null;
    if (
      !config ||
      !config.apiKey ||
      String(config.apiKey).indexOf("PASTE") !== -1 ||
      !config.databaseURL ||
      String(config.databaseURL).indexOf("PASTE") !== -1 ||
      !fb ||
      typeof fb.initializeApp !== "function" ||
      typeof fb.database !== "function" ||
      typeof fb.auth !== "function"
    ) {
      throw new Error("Firebase not configured");
    }
    return fb;
  }

  function createOnlineSession(opts) {
    opts = opts || {};
    var config = opts.config;
    var apiBase = opts.apiBase != null ? String(opts.apiBase) : "";
    var name = opts.name != null ? String(opts.name) : "Player";
    var profile = null; // {playerId, profileToken} for community features
    var lastRejoin = null; // {roomId, rejoinToken, rejoinCode} from seat intents
    // 5 s: the server treats a host as away after 15 s without a
    // heartbeat, so presence must refresh well inside that window.
    var heartbeatMs = opts.heartbeatMs != null ? opts.heartbeatMs : 5000;
    var tickMs = opts.tickMs != null ? opts.tickMs : 1500;
    // v3.1.5 connection hardening: NOTHING in the online path may hang
    // forever. Auth, intents and REST reads all time out; if the RTDB
    // socket (.info/connected) never comes up but HTTPS works, the
    // session falls back to REST polling (proven path: anonymous auth,
    // presence PUT, rooms GET and /api intents are all plain HTTPS).
    var connectTimeoutMs = opts.connectTimeoutMs != null ? opts.connectTimeoutMs : 8000;
    var authTimeoutMs = opts.authTimeoutMs != null ? opts.authTimeoutMs : 10000;
    var intentTimeoutMs = opts.intentTimeoutMs != null ? opts.intentTimeoutMs : 15000;
    var restPollMs = opts.restPollMs != null ? opts.restPollMs : 5000;
    var roomPollMs = opts.roomPollMs != null ? opts.roomPollMs : 1500;
    var botDelayMs = opts.botDelayMs != null ? opts.botDelayMs : [700, 1200];
    var scheduler = opts.scheduler || {
      setTimeout: function (fn, ms) { return setTimeout(fn, ms); },
      clearTimeout: function (id) { clearTimeout(id); },
      setInterval: function (fn, ms) { return setInterval(fn, ms); },
      clearInterval: function (id) { clearInterval(id); }
    };
    var random = typeof opts.random === "function" ? opts.random : Math.random;
    var now = typeof opts.now === "function" ? opts.now : Date.now;
    var fetchImpl = typeof opts.fetchImpl === "function"
      ? opts.fetchImpl
      : (typeof fetch !== "undefined" ? fetch : null);

    function rules() {
      var r = opts.rules ||
        (typeof window !== "undefined" ? window.LudoRules : null);
      if (!r) throw new Error("LudoRules not available");
      return r;
    }
    function botChoose(pieces, seat, diceValue, legal, controllerSeat) {
      var bot = opts.bot ||
        (typeof window !== "undefined" ? window.LudoBot : null);
      if (bot && typeof bot.chooseMove === "function") {
        var difficulty = room && room.options && room.options.botDifficulty;
        var botOpts = Object.assign({}, room && room.options,
          { controllerSeat: controllerSeat });
        var mv = bot.chooseMove(clone(pieces), seat, diceValue, legal,
          random, difficulty, botOpts);
        if (mv) return mv;
      }
      return legal.length ? legal[0] : null; // never freeze the room
    }
    function botDelay() {
      if (Array.isArray(botDelayMs)) {
        var lo = botDelayMs[0], hi = botDelayMs[1] != null ? botDelayMs[1] : lo;
        return lo + random() * Math.max(0, hi - lo);
      }
      return botDelayMs;
    }

    // Local state ------------------------------------------------------------
    var uid = null; // anonymous-auth uid, set once auth resolves
    var app = null;
    var db = null;
    var auth = null;
    var authPromise = null;
    var roomId = null;
    var room = null; // normalized, read-only snapshot
    var role = { seat: null, spectator: false, host: false };
    var roomRef = null;
    var roomHandler = null;
    var presenceMap = {};
    var presenceLoaded = false;
    var presenceRef = null; // listener on "presence"
    var presenceHandler = null;
    var presenceJoined = false;
    var heartbeatTimer = null;
    var tickTimer = null;
    var destroyed = false;
    var connected = true;
    var connectionRef = null;
    var connectionHandler = null;
    var roomCbs = [];
    var onlineCbs = [];
    var connectionCbs = [];
    var connectionStateCbs = [];
    // Lifecycle: connecting -> connected; drop -> reconnecting;
    // back -> recovering (presence/room resync) -> connected;
    // auth failure -> failed.
    var connectionState = "connecting";
    var wasConnected = false;
    var listSubs = []; // {cb, raw, ref, handler}
    var latencySamples = []; // {action, ms, ok, at}, newest last, cap 30
    var pendingBotKey = null;
    var pendingBotTimer = null;
    var lastRoomEmitKey = null;
    var lastOnlineEmitCount = null;
    var lastTickAt = 0;
    var rollInFlight = false;
    var moveInFlightSeq = -1;
    var socketConnected = false; // .info/connected === true
    var restFallback = false;    // HTTPS polling instead of socket
    var connectWatchdog = null;
    var restPollTimer = null;
    var roomPollTimer = null;
    var restProbeInFlight = false;
    var restPollInFlight = false;

    function isPresent(u) {
      if (!u) return false;
      var entry = presenceMap[u];
      return !!entry && now() - toInt(entry.ts, 0) <= 90000;
    }
    function onlineCount() {
      return Object.keys(presenceMap).filter(isPresent).length;
    }
    function mySeatIndex() {
      if (!room || !uid) return null;
      for (var i = 0; i < 4; i++) {
        if (room.seats[i] && room.seats[i].uid === uid) return i;
      }
      return null;
    }
    // Live role is always derived from the snapshot + own uid; any role
    // in an API response is only a provisional hint until it lands.
    function computeRole() {
      var seat = mySeatIndex();
      return {
        seat: seat,
        spectator: seat === null && !!(room && uid && room.spectators[uid]),
        host: !!(room && uid && room.host === uid)
      };
    }
    // Who sends bot intents: the host while present, else the lowest-seat
    // present human. The server re-validates, so a duplicate driver (e.g.
    // stale presence) is harmless — its intents are simply rejected.
    function driverUid() {
      if (!room) return null;
      if (room.host && isPresent(room.host)) return room.host;
      for (var i = 0; i < 4; i++) {
        var s = room.seats[i];
        if (s && !s.bot && isPresent(s.uid)) return s.uid;
      }
      return null;
    }

    function emitRoom() {
      // Diff state updates: identical snapshots (heartbeat echoes,
      // duplicate listener fires) never reach the UI/board/chat.
      var key = JSON.stringify([room, role]);
      if (key === lastRoomEmitKey) return;
      lastRoomEmitKey = key;
      var snapshot = room ? clone(room) : null;
      var r = clone(role);
      roomCbs.slice().forEach(function (cb) { cb(clone(snapshot), clone(r)); });
    }
    function emitOnline() {
      var count = onlineCount();
      if (count === lastOnlineEmitCount) return; // heartbeat: no UI work
      lastOnlineEmitCount = count;
      onlineCbs.slice().forEach(function (cb) { cb(count); });
    }
    function emitListSub(sub) {
      if (!sub.raw) return;
      var summary = summarizeRooms(sub.raw, now(), presenceMap, presenceLoaded);
      var key = JSON.stringify(summary);
      if (key === sub.lastSummaryKey) return;
      sub.lastSummaryKey = key;
      sub.cb(summary);
    }
    function emitAllLists() { listSubs.slice().forEach(emitListSub); }

    function withTimeout(promise, ms, label) {
      return new Promise(function (resolve, reject) {
        var done = false;
        var timer = scheduler.setTimeout(function () {
          if (done) return;
          done = true;
          var err = new Error(label || "Timed out");
          err.code = "timeout";
          reject(err);
        }, ms);
        Promise.resolve(promise).then(function (v) {
          if (done) return;
          done = true;
          scheduler.clearTimeout(timer);
          resolve(v);
        }, function (e) {
          if (done) return;
          done = true;
          scheduler.clearTimeout(timer);
          reject(e);
        });
      });
    }
    function fetchWithTimeout(url, fetchOpts, ms) {
      if (!fetchImpl) return Promise.reject(new Error("fetch unavailable"));
      var controller = null;
      var finalOpts = fetchOpts || {};
      if (typeof AbortController !== "undefined" && !finalOpts.signal) {
        controller = new AbortController();
        finalOpts = Object.assign({}, finalOpts, { signal: controller.signal });
      }
      var timer = null;
      var timeout = new Promise(function (resolve, reject) {
        timer = scheduler.setTimeout(function () {
          if (controller) { try { controller.abort(); } catch (e) {} }
          var err = new Error("Request timed out");
          err.code = "timeout";
          reject(err);
        }, ms);
      });
      return Promise.race([fetchImpl(url, finalOpts), timeout]).then(
        function (v) { scheduler.clearTimeout(timer); return v; },
        function (e) { scheduler.clearTimeout(timer); throw e; });
    }
    function databaseBase() {
      return String((config && config.databaseURL) || "").replace(/\/+$/, "");
    }
    // Public RTDB reads over HTTPS (rooms/presence are world-readable
    // by rules; writes still go through server intents / own presence).
    function restGet(path) {
      return fetchWithTimeout(databaseBase() + "/" + path + ".json",
        { method: "GET" }, intentTimeoutMs).then(function (res) {
        if (!res.ok) throw new Error("REST read failed (" + res.status + ")");
        return res.json();
      });
    }
    function applyPresenceValue(value) {
      presenceMap = isObj(value) ? value : {};
      presenceLoaded = true;
      emitOnline();
      emitAllLists();
      evaluateBot();
    }
    function applyRoomsValue(value) {
      var raw = isObj(value) ? value : {};
      listSubs.slice().forEach(function (sub) {
        sub.raw = raw;
        emitListSub(sub);
      });
    }
    function applyRoomValue(id, value) {
      if (roomId !== id) return false;
      if (!isObj(value)) { exitLocalRoom(true); return false; }
      room = normalizeRoom(value, id, now());
      role = computeRole();
      emitRoom();
      evaluateBot();
      return true;
    }
    function fetchRoomSnapshot(id) {
      return restGet("rooms/" + encodeURIComponent(id)).then(function (value) {
        return applyRoomValue(id, value);
      });
    }

    // ------------------------------------------------------------------ auth

    function ensureAuth() {
      if (authPromise) return authPromise;
      authPromise = Promise.resolve().then(function () {
        var fb = validateFirebaseConfig(config);
        if (fb.apps && fb.apps.length > 0) {
          app = fb.app(); // initializeApp once; reuse the existing app
        } else {
          app = fb.initializeApp(config);
        }
        db = typeof app.database === "function" ? app.database() : fb.database(app);
        auth = typeof app.auth === "function" ? app.auth() : fb.auth(app);
        function signInFresh() {
          return withTimeout(auth.signInAnonymously(), authTimeoutMs,
            "Sign-in timed out").then(function (cred) {
            return cred && cred.user ? cred.user : auth.currentUser;
          });
        }
        if (auth.currentUser) {
          // A persisted anonymous user can be stale (deleted/expired):
          // prove its token works, else replace it with a fresh one
          // instead of failing every intent forever.
          var existing = auth.currentUser;
          return withTimeout(existing.getIdToken(), authTimeoutMs,
            "Sign-in timed out").then(function () {
            return existing;
          }).catch(function () {
            return Promise.resolve(auth.signOut()).catch(function () {})
              .then(signInFresh);
          });
        }
        return signInFresh();
      }).then(function (user) {
        if (!user || !user.uid) throw new Error("Sign-in failed");
        uid = String(user.uid);
        session.uid = uid;
        watchConnection();
        armConnectWatchdog();
        return user;
      }).catch(function (err) {
        authPromise = null; // allow a later retry (e.g. back online)
        session.lastError = "Could not sign in — check your connection";
        setConnectionState("failed");
        throw err;
      });
      return authPromise;
    }

    function setConnectionState(state) {
      if (connectionState === state) return;
      connectionState = state;
      session.connectionState = state;
      connectionStateCbs.slice().forEach(function (cb) { cb(state); });
    }

    // Fresh authoritative state on demand: one-shot room read through
    // the existing listener path + a server tick. Used after local
    // computation failures and on reconnect recovery.
    function resync() {
      var jobs = [];
      if (roomId) jobs.push(intent("tick", { roomId: roomId }));
      if (roomId) {
        var id = roomId;
        jobs.push(fetchRoomSnapshot(id).catch(function () {
          /* socket listener may still deliver */
        }));
      }
      return Promise.all(jobs).then(function () { return true; });
    }

    // ---- REST fallback (v3.1.5) -------------------------------------
    // Root cause of the 12 Dec outage: the RTDB socket never came up
    // for Saud or the Muse browser (.info/connected stayed false), so
    // Live rooms stayed empty and Create Room — which had actually
    // succeeded server-side over HTTPS — silently returned to the
    // form because room entry waited only for the socket listener.
    // HTTPS (auth, REST reads, /api intents) worked throughout, so
    // after connectTimeoutMs without a socket we poll over HTTPS and
    // report connected; if HTTPS also fails we report failed (banner
    // + Retry) instead of Connecting forever.
    function armConnectWatchdog() {
      if (connectWatchdog !== null || destroyed) return;
      connectWatchdog = scheduler.setTimeout(function () {
        connectWatchdog = null;
        if (destroyed || socketConnected || restFallback) return;
        probeRestFallback();
      }, connectTimeoutMs);
    }
    function probeRestFallback() {
      if (restProbeInFlight || destroyed) return Promise.resolve(restFallback);
      restProbeInFlight = true;
      return fetchWithTimeout(databaseBase() + "/rooms.json?shallow=true",
        { method: "GET" }, intentTimeoutMs).then(function (res) {
        restProbeInFlight = false;
        if (!res.ok) throw new Error("probe " + res.status);
        startRestFallback();
        return true;
      }).catch(function () {
        restProbeInFlight = false;
        if (destroyed || socketConnected) return socketConnected;
        session.lastError =
          "Could not connect — check your internet and tap Retry";
        setConnectionState("failed");
        // Keep probing quietly so recovery is automatic; the banner
        // Retry button forces an immediate attempt.
        if (connectWatchdog === null) {
          connectWatchdog = scheduler.setTimeout(function () {
            connectWatchdog = null;
            if (!destroyed && !socketConnected && !restFallback) {
              probeRestFallback();
            }
          }, 15000);
        }
        return false;
      });
    }
    function pollRest() {
      if (!restFallback || restPollInFlight || destroyed) return;
      restPollInFlight = true;
      var jobs = [
        restGet("presence").then(applyPresenceValue).catch(function () {}),
        listSubs.length
          ? restGet("rooms").then(applyRoomsValue).catch(function () {})
          : Promise.resolve(),
        roomId
          ? fetchRoomSnapshot(roomId).catch(function () {})
          : Promise.resolve()
      ];
      Promise.all(jobs).then(function () { restPollInFlight = false; });
    }
    function startRestFallback() {
      if (restFallback || destroyed) return;
      restFallback = true;
      session.transportMode = "rest";
      connected = true;
      session.connected = true;
      wasConnected = true;
      setConnectionState("connected");
      if (presenceJoined) writePresence();
      pollRest();
      if (!restPollTimer) {
        restPollTimer = scheduler.setInterval(pollRest, restPollMs);
      }
      if (!roomPollTimer) {
        roomPollTimer = scheduler.setInterval(function () {
          if (restFallback && roomId && !restPollInFlight) pollRest();
        }, roomPollMs);
      }
    }
    function stopRestFallback() {
      if (!restFallback) return;
      restFallback = false;
      session.transportMode = "socket";
      if (restPollTimer) { scheduler.clearInterval(restPollTimer); restPollTimer = null; }
      if (roomPollTimer) { scheduler.clearInterval(roomPollTimer); roomPollTimer = null; }
    }
    function retryConnection() {
      if (destroyed) return Promise.resolve(false);
      if (!socketConnected && !restFallback) setConnectionState("connecting");
      if (db && typeof db.goOnline === "function") {
        try { db.goOnline(); } catch (e) { /* SDK may not support */ }
      }
      return ensureAuth().then(function () {
        if (presenceJoined) writePresence();
        if (socketConnected) {
          setConnectionState("connected");
          return true;
        }
        return probeRestFallback();
      }).catch(function () {
        setConnectionState("failed");
        return false;
      });
    }

    // .info/connected: surface reconnects and re-register presence +
    // onDisconnect after a drop (both are per-connection server-side).
    function watchConnection() {
      if (connectionRef || !db) return;
      connectionRef = db.ref(".info/connected");
      connectionHandler = function (snap) {
        var isConnected = snap.val() === true;
        socketConnected = isConnected;
        if (isConnected) stopRestFallback();
        if (isConnected === connected && presenceJoined && wasConnected &&
            !restFallback) {
          if (isConnected) writePresence();
          return;
        }
        if (!isConnected && restFallback) {
          // HTTPS polling is carrying us; stay connected.
          connected = true;
          session.connected = true;
          return;
        }
        connected = isConnected;
        session.connected = connected;
        connectionCbs.slice().forEach(function (cb) { cb(connected); });
        if (!connected) {
          setConnectionState(wasConnected ? "reconnecting" : "connecting");
          armConnectWatchdog();
          return;
        }
        var recovering = wasConnected;
        wasConnected = true;
        if (presenceJoined) writePresence();
        if (recovering) {
          setConnectionState("recovering");
          resync().then(function () {
            // Auto-rejoin seat: if bot takeover converted our seat
            // while we were gone, reclaim it with the private token
            // from the original join — no manual code entry.
            var seat = role.seat;
            var converted = seat !== null && room && room.seats[seat] &&
              room.seats[seat].bot;
            if (roomId && lastRejoin && lastRejoin.roomId === roomId &&
                lastRejoin.rejoinToken && (seat === null || converted) &&
                typeof session.reclaimSeat === "function") {
              return session.reclaimSeat(roomId,
                { token: lastRejoin.rejoinToken }).catch(function () {
                  return null; // manual rejoin link remains available
                });
            }
            return null;
          }).then(function () {
            if (connected) setConnectionState("connected");
          });
        } else {
          setConnectionState("connected");
        }
      };
      connectionRef.on("value", connectionHandler);
    }

    // --------------------------------------------------------------- intents
    // POST one intent; resolves the parsed body on {ok:true}, or null on
    // any failure with session.lastError set to a friendly message.
    // Never rejects, so fire-and-forget callers cannot leak rejections.
    function intent(action, body) {
      if (!fetchImpl) {
        session.lastError = "Online play is unavailable in this browser";
        return Promise.resolve(null);
      }
      var fetchStartedAt = null;
      return ensureAuth().then(function (user) {
        return withTimeout(user.getIdToken(), authTimeoutMs,
          "Sign-in timed out");
      }).then(function (token) {
        fetchStartedAt = now();
        return fetchWithTimeout(apiBase + "/api/" + action, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + token
          },
          body: JSON.stringify(body || {})
        }, intentTimeoutMs);
      }).then(function (res) {
        return res.json().then(function (data) {
          return { status: res.status, data: data };
        }, function () {
          return { status: res.status, data: null }; // e.g. static preview 404 page
        });
      }).then(function (result) {
        if (fetchStartedAt != null) {
          latencySamples.push({
            action: action, ms: Math.max(0, now() - fetchStartedAt),
            ok: !!(result.data && result.data.ok === true), at: now()
          });
          if (latencySamples.length > 30) {
            latencySamples.splice(0, latencySamples.length - 30);
          }
          session.latency = latencyStats(latencySamples);
        }
        var data = result.data;
        session.lastErrorStatus = result.status;
        session.lastErrorCode = data && typeof data.code === "string"
          ? data.code : null;
        if (data && data.ok === true) {
          session.lastError = null;
          session.lastErrorStatus = 200;
          session.lastErrorCode = null;
          return data;
        }
        session.lastError = data && typeof data.error === "string" && data.error
          ? data.error
          : "Online server unavailable — try again in a moment";
        return null;
      }).catch(function (err) {
        if (fetchStartedAt != null) {
          latencySamples.push({
            action: action, ms: Math.max(0, now() - fetchStartedAt),
            ok: false, at: now()
          });
          if (latencySamples.length > 30) {
            latencySamples.splice(0, latencySamples.length - 30);
          }
          session.latency = latencyStats(latencySamples);
        }
        session.lastErrorStatus = 0; // network-level failure
        session.lastErrorCode = "network_error";
        session.lastError = err && err.code === "timeout"
          ? "Connection timed out — check your internet and tap Retry"
          : "Connection lost — check your internet and try again";
        return null;
      });
    }

    function intentBool(action, body) {
      return intent(action, body).then(function (data) { return !!data; });
    }

    // Idempotent intent with bounded retry: one key per attempt, reused
    // verbatim on every retry. Only transient failures retry (network,
    // 429, 5xx); definitive 4xx answers return immediately. Backoff is
    // exponential with jitter, capped well under the turn timer.
    function intentIdempotent(action, body) {
      var payload = {};
      Object.keys(body || {}).forEach(function (k) { payload[k] = body[k]; });
      if (!payload.idempotencyKey) payload.idempotencyKey = newIdempotencyKey();
      var attempt = 0;
      function tryOnce() {
        return intent(action, payload).then(function (data) {
          if (data) return data;
          var status = session.lastErrorStatus;
          var transient = status === 0 || status === 429 || status >= 500;
          if (!transient || attempt >= 2 || destroyed) return null;
          attempt += 1;
          var delay = Math.min(1500, 250 * Math.pow(2, attempt - 1)) +
            Math.floor(Math.random() * 250);
          return new Promise(function (resolve) {
            scheduler.setTimeout(resolve, delay);
          }).then(tryOnce);
        });
      }
      return tryOnce();
    }
    function intentIdempotentBool(action, body) {
      return intentIdempotent(action, body).then(function (data) {
        return !!data;
      });
    }

    // -------------------------------------------------------------- presence
    // The ONLY client write in online mode: presence/{own uid}.

    function presenceEntry() {
      // Minimised presence (v2.9.0): timestamp only, plus profile id
      // ONLY when the owner shows online status (privacy toggle).
      var entry = { ts: now() };
      if (profile && profile.playerId && profile.showOnline !== false) {
        entry.pid = profile.playerId;
      }
      return entry;
    }
    function writePresence() {
      if (!uid) return Promise.resolve();
      if (!socketConnected) {
        // Socket down (or not up yet): a queued SDK set() would never
        // land, so write presence over HTTPS instead.
        return ensureAuth().then(function (user) {
          return withTimeout(user.getIdToken(), authTimeoutMs,
            "Sign-in timed out");
        }).then(function (token) {
          return fetchWithTimeout(
            databaseBase() + "/presence/" + encodeURIComponent(uid) +
              ".json?auth=" + encodeURIComponent(token),
            { method: "PUT", headers: { "Content-Type": "application/json" },
              body: JSON.stringify(presenceEntry()) },
            intentTimeoutMs);
        }).then(function () {}).catch(function () {
          // Heartbeat retries; presence is best-effort, never fatal.
        });
      }
      if (!db) return Promise.resolve();
      var ref = db.ref("presence/" + uid);
      ref.onDisconnect().remove();
      return ref.set(presenceEntry()).catch(function () {
        // Heartbeat retries; presence is best-effort, never fatal.
      });
    }

    function ensurePresenceListener() {
      if (presenceRef) return Promise.resolve();
      return ensureAuth().then(function () {
        if (presenceRef) return;
        presenceRef = db.ref("presence");
        presenceHandler = function (snap) {
          applyPresenceValue(snap.val());
        };
        presenceRef.on("value", presenceHandler);
      });
    }

    function spectateBody(id) {
      var body = { roomId: id, name: name };
      if (profile && profile.playerId && profile.profileToken) {
        body.playerId = profile.playerId;
        body.profileToken = profile.profileToken;
      }
      return body;
    }
    var lastSpectatorRefresh = 0;
    function heartbeat() {
      if (presenceJoined) writePresence();
      // Spectator entries are pruned server-side after 180 s; refresh
      // ours every minute while watching so the count stays truthful.
      if (roomId && role.spectator && role.seat === null &&
          now() - lastSpectatorRefresh >= 60000) {
        lastSpectatorRefresh = now();
        intent("spectate-join", spectateBody(roomId));
      }
    }

    function joinPresence() {
      presenceJoined = true;
      return ensurePresenceListener().then(function () {
        if (!heartbeatTimer) {
          heartbeatTimer = scheduler.setInterval(heartbeat, heartbeatMs);
        }
        return writePresence();
      });
    }

    function leavePresence() {
      presenceJoined = false;
      if (heartbeatTimer) {
        scheduler.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (!uid) return Promise.resolve();
      if (!socketConnected) {
        return ensureAuth().then(function (user) {
          return withTimeout(user.getIdToken(), authTimeoutMs,
            "Sign-in timed out");
        }).then(function (token) {
          return fetchWithTimeout(
            databaseBase() + "/presence/" + encodeURIComponent(uid) +
              ".json?auth=" + encodeURIComponent(token),
            { method: "DELETE" }, intentTimeoutMs);
        }).then(function () {}).catch(function () {});
      }
      if (!db) return Promise.resolve();
      var ref = db.ref("presence/" + uid);
      ref.onDisconnect().cancel();
      return ref.remove().catch(function () { /* onDisconnect covers us */ });
    }

    // ------------------------------------------------------------ room entry

    function clearPendingBot() {
      if (pendingBotTimer !== null) {
        scheduler.clearTimeout(pendingBotTimer);
        pendingBotTimer = null;
      }
      pendingBotKey = null;
    }

    /*
     * Need-based server tick (v3.1.0 lag audit): the old 1.5 s tick
     * POSTed forever in every room. Now the local check still runs
     * on that cadence (cheap, no network/UI), but the intent is sent
     * only when the server actually has work: pass/forfeit waiting,
     * turn deadline near/passed, a human seat absent (takeover/host
     * migration), or a 15 s safety heartbeat inside a live room.
     * Finished rooms never tick. Presence heartbeat never renders UI.
     */
    function tickNeeded() {
      if (!roomId || !room || room.status === "finished") return false;
      var t = now();
      if (t - lastTickAt >= 15000) return true; // safety heartbeat
      var i, seat;
      for (i = 0; i < 4; i++) {
        seat = room.seats[i];
        if (seat && !seat.bot && presenceLoaded && !isPresent(seat.uid)) {
          return true;
        }
      }
      if (room.status === "waiting") {
        return !!(presenceLoaded && room.host && !isPresent(room.host));
      }
      if (room.status !== "playing" || !room.state) return false;
      var state = room.state;
      if (state.winner !== null) return false;
      if (state.dice) {
        var sixBonus = !room.options || room.options.sixBonus !== false;
        if (sixBonus && state.dice.value === 6 && state.sixStreak >= 2) {
          return true; // three-6s forfeit waiting
        }
        try {
          if (rules().legalMovesForTurn(clone(state.pieces), state.turn,
              state.dice.value, room.options).length === 0) return true;
        } catch (e) { return true; } // let the server resolve it
      }
      var turnSecs = room.options && room.options.turnSeconds;
      if (turnSecs) {
        var base = (state.dice && state.dice.ts) ||
          (state.lastMove && state.lastMove.ts) ||
          room.startedAt || room.createdAt;
        if (base && base + turnSecs * 1000 <= t + 2000) return true;
      }
      return false;
    }
    function startTick() {
      if (tickTimer) return;
      tickTimer = scheduler.setInterval(function () {
        if (destroyed || !roomId) return;
        if (!tickNeeded()) return;
        lastTickAt = now();
        // Server advances expired turns, resolves passes, handles
        // takeover/host migration. Result is intentionally ignored.
        intent("tick", { roomId: roomId });
        evaluateBot();
      }, tickMs);
    }

    function stopTick() {
      if (tickTimer) {
        scheduler.clearInterval(tickTimer);
        tickTimer = null;
      }
    }

    function enterRoom(id, provisionalRole) {
      if (roomId === id && roomRef) return;
      exitLocalRoom(false);
      roomId = id;
      room = null;
      role = provisionalRole && typeof provisionalRole === "object"
        ? {
            seat: provisionalRole.seat != null ? provisionalRole.seat : null,
            spectator: !!provisionalRole.spectator,
            host: !!provisionalRole.host
          }
        : { seat: null, spectator: false, host: false };
      ensurePresenceListener().catch(function () { /* driver falls back */ });
      ensureAuth().then(function () {
        if (destroyed || roomId !== id || roomRef) return;
        roomRef = db.ref("rooms/" + id); // read-only listener
        roomHandler = function (snap) {
          applyRoomValue(id, snap.val());
        };
        roomRef.on("value", roomHandler);
      }).catch(function () { /* lastError set; intents will surface it */ });
      startTick();
      emitRoom();
    }

    function exitLocalRoom(notify) {
      if (roomRef && roomHandler) roomRef.off("value", roomHandler);
      roomRef = null;
      roomHandler = null;
      roomId = null;
      room = null;
      role = { seat: null, spectator: false, host: false };
      clearPendingBot();
      stopTick();
      if (notify) emitRoom();
    }

    function leaveRoom() {
      if (!roomId) return Promise.resolve();
      var id = roomId;
      var wasSpectator = role.spectator && role.seat === null;
      exitLocalRoom(true);
      // Best effort: if this POST never lands (tab closed, offline), the
      // server tick/takeover path handles the vanished player. No
      // sendBeacon: it cannot carry the Authorization header.
      return intent(wasSpectator ? "spectate-leave" : "leave-room",
        { roomId: id }).then(function () {});
    }

    function enterFromData(data, body, wantRoomId) {
      if (!data) throw new Error(session.lastError || "Online action failed");
      if (data.rejoinToken && data.rejoinCode) {
        lastRejoin = {
          roomId: data.roomId || (body && body.roomId),
          seat: data.seat,
          rejoinToken: data.rejoinToken,
          rejoinCode: data.rejoinCode
        };
        if (typeof session.onRejoin === "function") session.onRejoin(clone(lastRejoin));
      }
      var id = wantRoomId ? data.roomId : (body && body.roomId);
      if (!id) throw new Error("Online server returned no room");
      enterRoom(String(id), data.role);
      // v3.1.5: never depend only on the socket listener to enter —
      // pull the snapshot over HTTPS now. If neither path delivers,
      // fail loudly with the room code instead of silently returning
      // to the form (the room exists server-side).
      return fetchRoomSnapshot(String(id)).then(function (found) {
        if (!found && roomId === String(id) && !room && !socketConnected) {
          session.lastError = "Room " + id +
            " could not load — check your internet, " +
            "tap Retry, then join with code " + id;
          exitLocalRoom(true);
          throw new Error(session.lastError);
        }
        return wantRoomId ? String(id) : clone(role);
      }).catch(function (err) {
        if (room || socketConnected) {
          return wantRoomId ? String(id) : clone(role);
        }
        session.lastError = "Room " + id +
          " could not load — check your internet, " +
          "tap Retry, then join with code " + id;
        exitLocalRoom(true);
        throw new Error(session.lastError);
      });
    }
    function enterFromIntent(action, body, wantRoomId) {
      var previous = roomId;
      var leaveFirst = previous && previous !== (body && body.roomId)
        ? leaveRoom()
        : Promise.resolve();
      return leaveFirst.then(function () {
        return body && body.idempotencyKey
          ? intentIdempotent(action, body)
          : intent(action, body);
      }).then(function (data) {
        return enterFromData(data, body, wantRoomId);
      });
    }

    // ------------------------------------------------------------ bot driving

    function evaluateBot() {
      if (destroyed || !room || !roomId || room.status !== "playing" ||
          !room.state || room.state.winner !== null) {
        return;
      }
      var state = room.state;
      var turnSeat = state.turn;
      var seat = room.seats[turnSeat];
      if (!seat || !seat.bot) return;
      if (!uid || driverUid() !== uid) return;
      var key = roomId + ":" + state.moveSeq + ":" + (state.dice ? "move" : "roll");
      if (pendingBotKey === key) return; // already scheduled for this state
      clearPendingBot();
      pendingBotKey = key;
      pendingBotTimer = scheduler.setTimeout(function () {
        pendingBotTimer = null;
        if (destroyed || !room || !room.state) { pendingBotKey = null; return; }
        var cur = room.state;
        var curKey = roomId + ":" + cur.moveSeq + ":" + (cur.dice ? "move" : "roll");
        if (curKey !== key || cur.turn !== turnSeat ||
            !room.seats[turnSeat] || !room.seats[turnSeat].bot ||
            driverUid() !== uid) {
          pendingBotKey = null;
          evaluateBot();
          return;
        }
        var done = function () {
          // Clear so the next tick retries if the server did not act;
          // if it did, the state key has changed and this is moot.
          if (pendingBotKey === key) pendingBotKey = null;
        };
        if (!cur.dice) {
          intentIdempotent("roll", { roomId: roomId, seat: turnSeat }).then(done, done);
          return;
        }
        var legal;
        try {
          legal = rules().legalMovesForTurn(clone(cur.pieces), turnSeat, cur.dice.value, room.options);
        } catch (e) {
          done();
          return;
        }
        if (!legal.length) { done(); return; } // server tick resolves the pass
        var mv = botChoose(cur.pieces, legal[0].seat, cur.dice.value, legal, turnSeat);
        if (!mv) { done(); return; }
        intentIdempotent("move", {
          roomId: roomId, seat: turnSeat, piece: mv.piece, moveSeq: cur.moveSeq
        }).then(done, done);
      }, botDelay());
    }

    // ------------------------------------------------------------------ API

    var session = {
      uid: null,
      name: name,
      lastError: null,
      lastErrorStatus: null,
      lastErrorCode: null,
      connected: true,
      connectionState: "connecting",
      transportMode: "socket",
      roomId: function () { return roomId; },
      retryConnection: retryConnection,
      latency: latencyStats([]),
      latencySamples: function () { return clone(latencySamples); },

      setName: function (newName) {
        name = String(newName);
        session.name = name;
        // Presence updates now; the seat/spectator name is refreshed
        // server-side on the next join/reclaim (clients cannot write rooms).
        if (presenceJoined) return writePresence();
        return Promise.resolve();
      },

      joinPresence: joinPresence,
      leavePresence: leavePresence,
      onlineCount: onlineCount,
      onOnline: function (cb) {
        onlineCbs.push(cb);
        cb(onlineCount());
        return function () {
          var i = onlineCbs.indexOf(cb);
          if (i !== -1) onlineCbs.splice(i, 1);
        };
      },
      // Extra (not in the local API): connection state for a subtle
      // "reconnecting" indicator. Firebase reconnects listeners itself.
      onConnection: function (cb) {
        connectionCbs.push(cb);
        cb(connected);
        return function () {
          var i = connectionCbs.indexOf(cb);
          if (i !== -1) connectionCbs.splice(i, 1);
        };
      },

      onConnectionState: function (cb) {
        connectionStateCbs.push(cb);
        cb(connectionState);
        return function () {
          var i = connectionStateCbs.indexOf(cb);
          if (i !== -1) connectionStateCbs.splice(i, 1);
        };
      },
      resync: resync,

      listRooms: function (cb) {
        var sub = { cb: cb, raw: null, ref: null, handler: null };
        listSubs.push(sub);
        ensurePresenceListener().then(function () {
          return ensureAuth();
        }).then(function () {
          if (destroyed || listSubs.indexOf(sub) === -1) return;
          sub.ref = db.ref("rooms"); // read-only listener
          sub.handler = function (snap) {
            sub.raw = isObj(snap.val()) ? snap.val() : {};
            emitListSub(sub);
          };
          sub.ref.on("value", sub.handler);
          if (restFallback) pollRest();
        }).catch(function () {
          cb([]); // lobby shows its empty state; actions toast the error
        });
        return function () {
          var i = listSubs.indexOf(sub);
          if (i !== -1) listSubs.splice(i, 1);
          if (sub.ref && sub.handler) sub.ref.off("value", sub.handler);
          sub.ref = null;
          sub.handler = null;
        };
      },

      createRoom: function (roomName, options) {
        var body = {
          name: name,
          roomName: roomName != null ? String(roomName) : ""
        };
        if (options) body.options = options;
        if (profile) {
          body.playerId = profile.playerId;
          body.profileToken = profile.profileToken;
        }
        return enterFromIntent("create-room", body, true);
      },
      quickMatch: function (teamMode) {
        // Ranked band widening (M8): server may answer {waiting:true}
        // while holding out for a close-rating room; retry with the
        // elapsed wait until it seats us (close/wide/new-room).
        var startedAt = now();
        var attempt = function () {
          var body = {
            name: name, teamMode: teamMode === true,
            waitMs: Math.max(0, now() - startedAt)
          };
          if (profile) {
            body.playerId = profile.playerId;
            body.profileToken = profile.profileToken;
          }
          return intent("quick-match", body).then(function (data) {
            if (!data) throw new Error(session.lastError || "Quick match failed");
            if (data.waiting) {
              if (typeof session.onMatchWaiting === "function") {
                session.onMatchWaiting(data.band);
              }
              return new Promise(function (resolve) {
                scheduler.setTimeout(resolve, data.retryAfterMs || 3000);
              }).then(attempt);
            }
            if (data.matchQuality &&
                typeof session.onMatchQuality === "function") {
              session.onMatchQuality(data.matchQuality, data.band);
            }
            return enterFromData(data, body, true);
          });
        };
        return attempt();
      },
      claimRecovery: function (roomId, requestId) {
        // Poll the host decision, then claim the approved seat.
        var startedAt = now();
        var attempt = function () {
          var body = { roomId: String(roomId), requestId: String(requestId) };
          if (profile) {
            body.playerId = profile.playerId;
            body.profileToken = profile.profileToken;
          }
          return intent("recovery-request", body).then(function (data) {
            if (!data) throw new Error(session.lastError || "Recovery failed");
            if (data.status === "pending") {
              if (now() - startedAt > 5 * 60 * 1000) {
                throw new Error("Recovery request expired");
              }
              return new Promise(function (resolve) {
                scheduler.setTimeout(resolve, 3000);
              }).then(attempt);
            }
            return enterFromData(data, body, false);
          });
        };
        return attempt();
      },
      joinRoom: function (id) {
        var body = { roomId: String(id), name: name };
        if (profile) {
          body.playerId = profile.playerId;
          body.profileToken = profile.profileToken;
        }
        return enterFromIntent("join-room", body, false);
      },
      reclaimSeat: function (id, secret) {
        var body = { roomId: String(id) };
        if (secret && secret.token) body.token = secret.token;
        if (secret && secret.code) body.code = secret.code;
        body.idempotencyKey = newIdempotencyKey();
        return enterFromIntent("reclaim-seat", body, false);
      },
      setProfile: function (p) {
        profile = p && p.playerId ? p : null;
        if (presenceJoined) writePresence();
      },
      profile: function () { return clone(profile); },
      rejoinInfo: function () { return clone(lastRejoin); },
      onRejoin: null,
      // Generic intent + read-only db access for community features.
      // Writes still go through server intents only (presence excepted);
      // dbRef is used for public reads only (players, lobbyChat).
      intent: function (action, body) { return intent(action, body || {}); },
      dbRef: function (path) {
        return ensureAuth().then(function () { return db.ref(path); });
      },
      presenceMap: function () { return clone(presenceMap); },
      spectateRoom: function (id) {
        return enterFromIntent("spectate-join",
          spectateBody(String(id)), false);
      },
      leaveRoom: leaveRoom,

      onRoom: function (cb) {
        roomCbs.push(cb);
        cb(room ? clone(room) : null, clone(role));
        return function () {
          var i = roomCbs.indexOf(cb);
          if (i !== -1) roomCbs.splice(i, 1);
        };
      },
      room: function () { return room ? clone(room) : null; },
      role: function () { return clone(role); },

      setReady: function (ready) {
        if (!roomId) return Promise.resolve(false);
        return intentBool("set-ready", { roomId: roomId, ready: !!ready });
      },
      addBot: function (seat) {
        if (!roomId) return Promise.resolve(false);
        return intentBool("add-bot", { roomId: roomId, seat: seat });
      },
      removeBot: function (seat) {
        if (!roomId) return Promise.resolve(false);
        return intentBool("remove-bot", { roomId: roomId, seat: seat });
      },
      startGame: function () {
        if (!roomId) return Promise.resolve(false);
        return intentIdempotentBool("start-game", { roomId: roomId });
      },
      rematch: function () {
        if (!roomId) return Promise.resolve(false);
        return intentIdempotentBool("rematch", { roomId: roomId });
      },

      roll: function () {
        var seat = mySeatIndex();
        if (!roomId || seat === null || room.seats[seat].bot) {
          return Promise.resolve(false);
        }
        if (!room.state || room.state.turn !== seat || room.state.dice ||
            room.state.winner !== null || rollInFlight) {
          return Promise.resolve(false);
        }
        rollInFlight = true;
        return intentIdempotent("roll", { roomId: roomId }).then(function (data) {
          rollInFlight = false;
          return !!data;
        });
      },
      move: function (pieceIndex) {
        var seat = mySeatIndex();
        if (!roomId || seat === null || room.seats[seat].bot) {
          return Promise.resolve(false);
        }
        if (!room.state || room.state.turn !== seat || !room.state.dice ||
            room.state.winner !== null ||
            moveInFlightSeq === room.state.moveSeq) {
          return Promise.resolve(false);
        }
        var seq = room.state.moveSeq;
        moveInFlightSeq = seq;
        return intentIdempotent("move", {
          roomId: roomId, piece: pieceIndex, moveSeq: seq
        }).then(function (data) {
          if (moveInFlightSeq === seq) moveInFlightSeq = -1;
          return !!data;
        });
      },

      destroy: function () {
        if (destroyed) return Promise.resolve();
        destroyed = true;
        clearPendingBot();
        stopTick();
        if (connectWatchdog !== null) {
          scheduler.clearTimeout(connectWatchdog);
          connectWatchdog = null;
        }
        stopRestFallback();
        listSubs.slice().forEach(function (sub) {
          if (sub.ref && sub.handler) sub.ref.off("value", sub.handler);
        });
        listSubs = [];
        return leaveRoom().then(function () {
          return leavePresence();
        }).then(function () {
          if (presenceRef && presenceHandler) {
            presenceRef.off("value", presenceHandler);
          }
          if (connectionRef && connectionHandler) {
            connectionRef.off("value", connectionHandler);
          }
          presenceRef = connectionRef = null;
          presenceHandler = connectionHandler = null;
          roomCbs = [];
          onlineCbs = [];
          connectionCbs = [];
          connectionStateCbs = [];
        });
      }
    };

    return session;
  }

  // ---------------------------------------------------------------- session

  function createSession(transport, opts) {
    opts = opts || {};
    if (!transport) throw new Error("createSession: transport required");
    var uid = String(opts.uid || ("u-" + Math.floor(Math.random() * 1e9).toString(36)));
    var name = opts.name != null ? String(opts.name) : "Player";
    var turnMs = opts.turnMs != null ? opts.turnMs : 30000;
    var botDelayMs = opts.botDelayMs != null ? opts.botDelayMs : [700, 1200];
    var heartbeatMs = opts.heartbeatMs != null ? opts.heartbeatMs : 30000;
    var awayMs = opts.awayMs != null ? opts.awayMs : 15000;
    var takeoverMs = opts.takeoverMs != null ? opts.takeoverMs : 60000;
    var scheduler = opts.scheduler || {
      setTimeout: function (fn, ms) { return setTimeout(fn, ms); },
      clearTimeout: function (id) { clearTimeout(id); },
      setInterval: function (fn, ms) { return setInterval(fn, ms); },
      clearInterval: function (id) { clearInterval(id); }
    };
    var random = typeof opts.random === "function" ? opts.random : Math.random;
    var now = typeof opts.now === "function" ? opts.now : Date.now;

    function rules() {
      var r = opts.rules ||
        (typeof window !== "undefined" ? window.LudoRules : null);
      if (!r) throw new Error("LudoRules not available");
      return r;
    }
    function botChoose(pieces, seat, diceValue, legal, controllerSeat) {
      var bot = opts.bot ||
        (typeof window !== "undefined" ? window.LudoBot : null);
      if (bot && typeof bot.chooseMove === "function") {
        var difficulty = room && room.options && room.options.botDifficulty;
        var botOpts = Object.assign({}, room && room.options,
          { controllerSeat: controllerSeat });
        var mv = bot.chooseMove(clone(pieces), seat, diceValue, legal,
          random, difficulty, botOpts);
        if (mv) return mv;
      }
      return legal.length ? legal[0] : null; // never freeze the room
    }
    function colorName(seat) {
      var colors = null;
      try { colors = rules().COLORS; } catch (e) { /* fall through */ }
      return capitalize((colors && colors[seat]) || FALLBACK_COLORS[seat] || ("Seat " + seat));
    }
    function botDelay() {
      if (Array.isArray(botDelayMs)) {
        var lo = botDelayMs[0], hi = botDelayMs[1] != null ? botDelayMs[1] : lo;
        return lo + random() * Math.max(0, hi - lo);
      }
      return botDelayMs;
    }

    // Local state ------------------------------------------------------------
    var roomId = null;
    var room = null; // normalized
    var role = { seat: null, spectator: false, host: false };
    var roomUnsub = null;
    var presenceMap = {};
    var presenceLoaded = false;
    var presenceUnsub = null;
    var presenceJoined = false;
    var heartbeatTimer = null;
    var tickTimer = null;
    var destroyed = false;
    var roomCbs = [];
    var onlineCbs = [];
    var listSubs = []; // {cb, raw, unsub}
    var pending = {}; // schedule key -> timer id
    var lastRoomEmitKey = null;
    var lastOnlineEmitCount = null;
    var absentSince = {}; // uid -> ts first noticed absent
    var lastAutoAct = { key: null, at: 0 };
    var claimAttemptAt = 0;
    var takeoverAttemptAt = {}; // seat -> ts

    function isPresent(u) {
      if (!u) return false;
      var entry = presenceMap[u];
      return !!entry && now() - toInt(entry.ts, 0) <= 90000;
    }
    function onlineCount() {
      return Object.keys(presenceMap).filter(isPresent).length;
    }
    function mySeatIndex() {
      if (!room) return null;
      for (var i = 0; i < 4; i++) {
        if (room.seats[i] && room.seats[i].uid === uid) return i;
      }
      return null;
    }
    function computeRole() {
      var seat = mySeatIndex();
      return {
        seat: seat,
        spectator: seat === null && !!(room && room.spectators[uid]),
        host: !!(room && room.host === uid)
      };
    }
    // The one client responsible for driving bots / acting for absent
    // players: the host if seated, human and present; otherwise the
    // lowest-seat present human. Spectators never drive.
    function driverSeat() {
      if (!room) return null;
      var i, s;
      for (i = 0; i < 4; i++) {
        s = room.seats[i];
        if (s && s.uid === room.host && !s.bot && isPresent(s.uid)) return i;
      }
      for (i = 0; i < 4; i++) {
        s = room.seats[i];
        if (s && !s.bot && isPresent(s.uid)) return i;
      }
      return null;
    }
    function iAmSeatedHuman() {
      var seat = mySeatIndex();
      return seat !== null && !room.seats[seat].bot;
    }
    function nextActiveSeat(fromSeat, seats) {
      for (var i = 1; i <= 4; i++) {
        var cand = (fromSeat + i) % 4;
        if (seats[cand]) return cand;
      }
      return fromSeat;
    }

    // Scheduling: one pending timer per key, keyed by moveSeq, so repeated
    // evaluate() calls (room + presence + tick) cannot double-schedule.
    function schedule(key, delay, fn) {
      if (destroyed || pending[key] !== undefined) return;
      pending[key] = scheduler.setTimeout(function () {
        delete pending[key];
        if (!destroyed) fn();
      }, Math.max(0, delay));
    }
    function clearPendingExceptSeq(seq) {
      Object.keys(pending).forEach(function (key) {
        var m = /-(\d+)$/.exec(key);
        if (m && Number(m[1]) !== seq) {
          scheduler.clearTimeout(pending[key]);
          delete pending[key];
        }
      });
    }
    function clearAllPending() {
      Object.keys(pending).forEach(function (key) {
        scheduler.clearTimeout(pending[key]);
        delete pending[key];
      });
    }

    function emitRoom() {
      // Diff state updates: identical snapshots (heartbeat echoes,
      // duplicate listener fires) never reach the UI/board/chat.
      var key = JSON.stringify([room, role]);
      if (key === lastRoomEmitKey) return;
      lastRoomEmitKey = key;
      var snapshot = room ? clone(room) : null;
      var r = clone(role);
      roomCbs.slice().forEach(function (cb) { cb(clone(snapshot), clone(r)); });
    }
    function emitOnline() {
      var count = onlineCount();
      if (count === lastOnlineEmitCount) return; // heartbeat: no UI work
      lastOnlineEmitCount = count;
      onlineCbs.slice().forEach(function (cb) { cb(count); });
    }
    function emitListSub(sub) {
      if (!sub.raw) return;
      var summary = summarizeRooms(sub.raw, now(), presenceMap, presenceLoaded);
      var key = JSON.stringify(summary);
      if (key === sub.lastSummaryKey) return;
      sub.lastSummaryKey = key;
      sub.cb(summary);
    }
    function emitAllLists() { listSubs.slice().forEach(emitListSub); }

    // Best-effort log append, capped at 30. Transaction on the whole room so
    // a deleted room is never resurrected as a {log}-only zombie.
    function appendLog(id, line) {
      if (!id || !line) return Promise.resolve();
      return transport.transaction("rooms/" + id, function (current) {
        if (!isObj(current)) return undefined;
        var next = clone(current);
        next.log = normalizeLog(current.log).concat([line]).slice(-30);
        return next;
      }).then(function () {}, function () {});
    }

    // Offline replay log: one bounded event per resolved turn, deduped
    // by seq (pass-and-play sessions share the tree; first writer wins).
    function appendHistory(id, event) {
      if (!id || !event || !replayCore) return Promise.resolve();
      return transport.transaction("rooms/" + id, function (current) {
        if (!isObj(current)) return undefined;
        var next = clone(current);
        var list = replayCore.normalizeEvents(
          current.history, roomOptions().piecesPerPlayer);
        if (list.some(function (e) { return e.q === event.q; })) {
          return undefined;
        }
        next.history = list.concat([event])
          .slice(-replayCore.MAX_EVENTS);
        return next;
      }).then(function () {}, function () {});
    }

    // ------------------------------------------------------------ game flow

    function roomOptions() {
      return room && room.options ? room.options : DEFAULT_OPTIONS;
    }
    function sixBonusOn() { return roomOptions().sixBonus !== false; }

    function rollFor(seat) {
      if (!room || room.status !== "playing" || !room.state) return Promise.resolve(false);
      var state = room.state;
      if (state.turn !== seat || state.dice || state.winner !== null) {
        return Promise.resolve(false);
      }
      var id = roomId;
      var expectedSeq = state.moveSeq;
      // Production offline dice: crypto.getRandomValues with
      // rejection sampling (no modulo bias). An injected opts.random
      // is a test-only deterministic source.
      var value = typeof opts.random === "function"
        ? Math.min(6, Math.max(1, 1 + Math.floor(random() * 6)))
        : diceRandom.rollDie();
      var ts = now();
      return transport.transaction("rooms/" + id + "/state", function (current) {
        var cur = normalizeState(current);
        if (!cur || cur.moveSeq !== expectedSeq || cur.turn !== seat ||
            cur.dice || cur.winner !== null) {
          return undefined;
        }
        cur.dice = { value: value, by: seat, seq: expectedSeq, ts: ts };
        if (value === 6) cur.stats.sixes[seat] += 1;
        return cur;
      }).then(function (res) {
        if (res.committed) {
          appendLog(id, gameEvents.make("rolled", { s: seat, n: value }));
        }
        return !!res.committed;
      });
    }

    function moveFor(seat, pieceIndex, auto) {
      if (!room || room.status !== "playing" || !room.state) return Promise.resolve(false);
      var state = room.state;
      if (state.turn !== seat || !state.dice || state.winner !== null) {
        return Promise.resolve(false);
      }
      var legal = rules().legalMovesForTurn(clone(state.pieces), seat, state.dice.value, roomOptions());
      var chosen = null;
      legal.forEach(function (mv) { if (mv.piece === pieceIndex) chosen = mv; });
      if (!chosen) return Promise.resolve(false);

      var id = roomId;
      var expectedSeq = state.moveSeq;
      var diceValue = state.dice.value;
      var seatsSnapshot = clone(room.seats);
      var ts = now();
      var r = rules();
      return transport.transaction("rooms/" + id + "/state", function (current) {
        var cur = normalizeState(current);
        if (!cur || cur.moveSeq !== expectedSeq || cur.turn !== seat ||
            !cur.dice || cur.dice.seq !== expectedSeq || cur.winner !== null) {
          return undefined;
        }
        var moves = r.legalMovesForTurn(clone(cur.pieces), seat, cur.dice.value, roomOptions());
        var mv = null;
        moves.forEach(function (m) { if (m.piece === pieceIndex) mv = m; });
        if (!mv) return undefined;
        var moveSeat = mv.seat;
        var teamMode = !!roomOptions().teamMode;
        var newPieces = r.applyMove(clone(cur.pieces), moveSeat, mv);
        var winTeam = teamMode
          ? r.winningTeam(clone(newPieces), roomOptions()) : null;
        var winner = teamMode
          ? (winTeam !== null ? moveSeat : null)
          : (r.isWinner(clone(newPieces), moveSeat) ? moveSeat : null);
        var extra = winner === null && !!r.extraTurnEarned(cur.dice.value, mv, roomOptions());
        var stats = clone(cur.stats);
        if (mv.captures && mv.captures.length) stats.captures[moveSeat] += mv.captures.length;
        var lastMove = {
          seat: moveSeat, piece: mv.piece, from: mv.from, to: mv.to,
          captured: clone(mv.captures || []), ts: ts
        };
        if (moveSeat !== seat) lastMove.controllerSeat = seat;
        if (auto) lastMove.auto = true;
        return {
          turn: winner !== null || extra ? seat : nextActiveSeat(seat, seatsSnapshot),
          dice: null,
          pieces: normalizePieces(newPieces, roomOptions().piecesPerPlayer),
          stats: stats,
          moveSeq: cur.moveSeq + 1,
          winner: winner,
          winningTeam: winTeam,
          lastMove: lastMove,
          // Extra turn via capture/home with dice != 6 resets the streak.
          sixStreak: cur.dice.value === 6 ? cur.sixStreak + 1 : 0
        };
      }).then(function (res) {
        if (!res.committed) return false;
        var written = normalizeState(res.value);
        var lm = written ? written.lastMove : null;
        if (written && lm && replayCore) {
          appendHistory(id, replayCore.makeEvent({
            q: expectedSeq, s: seat, d: diceValue, p: lm.piece,
            m: lm.seat, f: lm.from, t: lm.to,
            c: (lm.captured || []).map(function (c) {
              return [c.seat, c.piece];
            }),
            a: !!auto, pieces: written.pieces, turn: written.turn,
            w: written.winner, wt: written.winningTeam
          }, roomOptions().piecesPerPlayer));
        }
        var moveSeat = lm ? lm.seat : seat;
        if (auto) appendLog(id, gameEvents.make("timeoutAuto", { s: seat }));
        if (written && written.winner !== null) {
          transport.update("rooms/" + id, { status: "finished" });
          appendLog(id, written.winningTeam != null
            ? gameEvents.make("teamWon", { s: moveSeat, team: written.winningTeam })
            : gameEvents.make("won", { s: moveSeat }));
        } else if (roomOptions().teamMode && written &&
            rules().seatFinished(written.pieces, moveSeat)) {
          appendLog(id, gameEvents.make("seatFinished",
            { s: moveSeat, team: moveSeat % 2 }));
        } else if (lm && lm.captured.length) {
          appendLog(id, gameEvents.make("captured", { s: moveSeat, v: lm.captured.map(function (c) { return c.seat; }) }));
        } else if (lm && lm.to === 56) {
          appendLog(id, gameEvents.make("reachedHome", { s: moveSeat }));
        } else if (lm && lm.from === -1) {
          appendLog(id, gameEvents.make("enteredTrack", { s: moveSeat }));
        } else {
          appendLog(id, gameEvents.make("moved", { s: moveSeat }));
        }
        return true;
      });
    }

    // Post-roll pass: three 6s in a row (forfeit) or no legal move.
    function writePass(expectedSeq) {
      if (!room || room.status !== "playing" || !room.state) return Promise.resolve(false);
      var state = room.state;
      if (!state.dice || state.dice.seq !== expectedSeq || state.winner !== null) {
        return Promise.resolve(false);
      }
      var seat = state.turn;
      var diceValue = state.dice.value;
      var forfeit = sixBonusOn() && diceValue === 6 && state.sixStreak >= 2;
      var autoPass = !!(roomOptions().turnSeconds > 0 &&
        room.seats[seat] && !room.seats[seat].bot &&
        now() > state.dice.ts + roomOptions().turnSeconds * 1000);
      if (!forfeit &&
          rules().legalMovesForTurn(clone(state.pieces), seat, diceValue, roomOptions()).length > 0) {
        return Promise.resolve(false);
      }
      var id = roomId;
      var seatsSnapshot = clone(room.seats);
      var ts = now();
      var r = rules();
      return transport.transaction("rooms/" + id + "/state", function (current) {
        var cur = normalizeState(current);
        if (!cur || cur.moveSeq !== expectedSeq || !cur.dice ||
            cur.dice.seq !== expectedSeq || cur.turn !== seat ||
            cur.winner !== null) {
          return undefined;
        }
        var isForfeit = sixBonusOn() && cur.dice.value === 6 && cur.sixStreak >= 2;
        if (!isForfeit &&
            r.legalMovesForTurn(clone(cur.pieces), seat, cur.dice.value, roomOptions()).length > 0) {
          return undefined;
        }
        var lastMove = {
          seat: seat, piece: -1, from: -1, to: -1, captured: [], ts: ts
        };
        if (isForfeit) lastMove.forfeit = true; else lastMove.pass = true;
        if (autoPass) lastMove.auto = true;
        var stats = clone(cur.stats);
        if (isForfeit) stats.forfeits[seat] += 1;
        var rollsAgain = !isForfeit && cur.dice.value === 6 && sixBonusOn();
        return {
          turn: rollsAgain ? seat : nextActiveSeat(seat, seatsSnapshot),
          dice: null,
          pieces: cur.pieces,
          stats: stats,
          moveSeq: cur.moveSeq + 1,
          winner: null,
          winningTeam: null,
          lastMove: lastMove,
          sixStreak: rollsAgain ? cur.sixStreak + 1 : 0
        };
      }).then(function (res) {
        if (!res.committed) return false;
        var writtenPass = normalizeState(res.value);
        if (writtenPass && replayCore) {
          appendHistory(id, replayCore.makeEvent({
            q: expectedSeq, s: seat, d: diceValue, p: -1, m: seat,
            f: -1, t: -1, c: [], a: !!autoPass,
            pieces: writtenPass.pieces, turn: writtenPass.turn,
            w: null, wt: null
          }, roomOptions().piecesPerPlayer));
        }
        if (autoPass) appendLog(id, gameEvents.make("timeout", { s: seat }));
        if (forfeit) {
          appendLog(id, gameEvents.make("threeSixes", { s: seat }));
        } else if (diceValue === 6 && sixBonusOn()) {
          appendLog(id, gameEvents.make("noMoveRollAgain", { s: seat }));
        } else {
          appendLog(id, gameEvents.make("noMove", { s: seat }));
        }
        return true;
      });
    }

    // Auto-act for an idle/absent human seat (turn timer): roll if needed,
    // then move with the bot's choice. Resolution handles pass/forfeit.
    function autoAct(seat) {
      if (!room || !room.state) return;
      var state = room.state;
      var key = state.moveSeq + ":" + (state.dice ? "move" : "roll") + ":" + seat;
      if (lastAutoAct.key === key && now() - lastAutoAct.at < 3000) return;
      lastAutoAct = { key: key, at: now() };
      if (!state.dice) {
        var seq = state.moveSeq;
        rollFor(seat).then(function (ok) {
          if (!ok) return;
          schedule("automove-" + seq, 350, function () {
            if (!room || !room.state || room.state.turn !== seat ||
                !room.state.dice || room.state.dice.seq !== seq) return;
            var legal = rules().legalMovesForTurn(
              clone(room.state.pieces), seat, room.state.dice.value, roomOptions());
            if (!legal.length) return; // resolution pass is already queued
            var mv = botChoose(room.state.pieces, legal[0].seat, room.state.dice.value, legal, seat);
            if (mv) moveFor(seat, mv.piece, true);
          });
        });
      } else {
        var legal = rules().legalMovesForTurn(clone(state.pieces), seat, state.dice.value, roomOptions());
        if (!legal.length) return;
        var mv = botChoose(state.pieces, legal[0].seat, state.dice.value, legal, seat);
        if (mv) moveFor(seat, mv.piece, true);
      }
    }

    // Runs on every room/presence change and on the 1s tick. Only the
    // responsible client schedules work; transactions settle any race.
    function evaluate() {
      if (destroyed || !room || room.status !== "playing" || !room.state) return;
      if (room.state.winner !== null) return;
      if (!iAmSeatedHuman()) return; // spectators / bot-converted seats never drive
      var state = room.state;
      clearPendingExceptSeq(state.moveSeq);
      var turnSeat = state.turn;
      var seat = room.seats[turnSeat];
      var driver = driverSeat();
      var iAmDriver = driver !== null && driver === mySeatIndex();

      if (!seat) {
        // Defensive repair: turn points at an empty seat.
        if (iAmDriver) {
          var seq0 = state.moveSeq;
          schedule("repair-" + seq0, 500, function () {
            if (!room || !room.state || room.state.moveSeq !== seq0) return;
            var seatsSnap = clone(room.seats);
            transport.transaction("rooms/" + roomId + "/state", function (current) {
              var cur = normalizeState(current);
              if (!cur || cur.moveSeq !== seq0 || seatsSnap[cur.turn]) return undefined;
              cur.turn = nextActiveSeat(cur.turn, seatsSnap);
              cur.dice = null;
              cur.moveSeq = cur.moveSeq + 1;
              cur.sixStreak = 0;
              return cur;
            });
          });
        }
        return;
      }

      if (state.dice) {
        var legal = rules().legalMovesForTurn(clone(state.pieces), turnSeat, state.dice.value, roomOptions());
        var forfeit = sixBonusOn() && state.dice.value === 6 && state.sixStreak >= 2;
        if (forfeit || legal.length === 0) {
          // Primary resolver: the turn seat's own client (or the driver for
          // a bot / absent human). The driver also queues a slower backup
          // in case the primary vanished after rolling.
          var primary = seat.bot
            ? iAmDriver
            : (turnSeat === mySeatIndex() || (iAmDriver && !isPresent(seat.uid)));
          var delay = 250; // banner is instant; resolve the pass at once
          var seq1 = state.moveSeq;
          if (primary) {
            schedule("resolve-" + seq1, delay, function () { writePass(seq1); });
          } else if (iAmDriver) {
            schedule("resolve-backup-" + seq1, delay + 2000, function () { writePass(seq1); });
          }
          return;
        }
        if (seat.bot && iAmDriver) {
          var seq2 = state.moveSeq;
          schedule("botmove-" + seq2, botDelay(), function () {
            if (!room || !room.state || room.state.turn !== turnSeat ||
                !room.state.dice || room.state.dice.seq !== seq2) return;
            var moves = rules().legalMovesForTurn(
              clone(room.state.pieces), turnSeat, room.state.dice.value, roomOptions());
            if (!moves.length) return;
            var mv = botChoose(room.state.pieces, moves[0].seat, room.state.dice.value, moves, turnSeat);
            if (mv) moveFor(turnSeat, mv.piece);
          });
        }
        // Human with a legal move: wait for move() or the turn timer.
      } else if (seat.bot && iAmDriver) {
        var seq3 = state.moveSeq;
        schedule("botroll-" + seq3, botDelay(), function () {
          if (!room || !room.state || room.state.turn !== turnSeat ||
              room.state.dice || room.state.moveSeq !== seq3) return;
          rollFor(turnSeat);
        });
      }
    }

    function checkTurnTimer() {
      if (destroyed || !room || room.status !== "playing" || !room.state) return;
      if (room.state.winner !== null || !iAmSeatedHuman()) return;
      if (roomOptions().turnSeconds === 0) return; // offline timer off
      var state = room.state;
      var seat = room.seats[state.turn];
      if (!seat || seat.bot) return; // bot driving has its own schedule
      var base = state.dice
        ? state.dice.ts
        : (state.lastMove ? state.lastMove.ts : (room.startedAt || room.createdAt));
      var deadline = base + (roomOptions().turnSeconds ? roomOptions().turnSeconds * 1000 : turnMs);
      if (now() <= deadline) return;
      if (state.turn === mySeatIndex()) {
        autoAct(state.turn); // my own client acts for idle me
      } else if (driverSeat() === mySeatIndex() &&
                 (!isPresent(seat.uid) || now() > deadline + 5000)) {
        autoAct(state.turn); // absent player, or their client is frozen
      }
    }

    function updateAbsent() {
      if (!presenceLoaded || !room) return;
      var watched = {};
      room.seats.forEach(function (s) { if (s && !s.bot) watched[s.uid] = true; });
      if (room.host) watched[room.host] = true;
      Object.keys(watched).forEach(function (u) {
        if (isPresent(u)) delete absentSince[u];
        else if (absentSince[u] === undefined) absentSince[u] = now();
      });
      Object.keys(absentSince).forEach(function (u) {
        if (!watched[u]) delete absentSince[u];
      });
    }

    // Host migration (host absent > awayMs) and bot takeover (human seat
    // absent > takeoverMs while playing). Checked on the 1s tick.
    function checkAway() {
      if (destroyed || !room || !iAmSeatedHuman()) return;
      updateAbsent();
      var t = now();
      var id = roomId;

      if (room.host && room.host !== uid &&
          absentSince[room.host] !== undefined &&
          t - absentSince[room.host] > awayMs &&
          t - claimAttemptAt > 5000) {
        claimAttemptAt = t;
        var oldHost = room.host;
        transport.transaction("rooms/" + id + "/host", function (current) {
          return current === oldHost ? uid : undefined;
        }).then(function (res) {
          if (res.committed) appendLog(id, gameEvents.make("hostChanged", { name: name }));
        });
      }

      if (room.status === "playing" && driverSeat() === mySeatIndex()) {
        room.seats.forEach(function (s, i) {
          if (!s || s.bot || s.uid === uid) return;
          if (absentSince[s.uid] === undefined ||
              t - absentSince[s.uid] <= takeoverMs) return;
          if (takeoverAttemptAt[i] && t - takeoverAttemptAt[i] < 10000) return;
          takeoverAttemptAt[i] = t;
          transport.update("rooms/" + id + "/seats/" + i, { bot: true });
          appendLog(id, gameEvents.make("disconnectedBot", { name: s.name }));
        });
      }
    }

    function tick() {
      if (!room || room.status === "finished") return; // tick only when needed
      updateAbsent();
      checkAway();
      evaluate();
      checkTurnTimer();
    }

    // ------------------------------------------------------------- presence

    function heartbeat() {
      if (!presenceJoined) return;
      transport.set("presence/" + uid, { name: name, ts: now() });
      if (roomId && role.spectator) {
        transport.update("rooms/" + roomId + "/spectators/" + uid,
          { name: name, ts: now() });
      }
    }

    function joinPresence() {
      if (!presenceUnsub) {
        presenceUnsub = transport.onValue("presence", function (value) {
          presenceMap = isObj(value) ? value : {};
          presenceLoaded = true;
          updateAbsent();
          emitOnline();
          emitAllLists();
          evaluate();
        });
      }
      presenceJoined = true;
      transport.onDisconnectRemove("presence/" + uid);
      var p = transport.set("presence/" + uid, { name: name, ts: now() });
      if (!heartbeatTimer) {
        heartbeatTimer = scheduler.setInterval(heartbeat, heartbeatMs);
      }
      return Promise.resolve(p);
    }

    function leavePresence() {
      presenceJoined = false;
      if (heartbeatTimer) {
        scheduler.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      return transport.remove("presence/" + uid);
    }

    // ---------------------------------------------------------- room entry

    function enterRoom(id, knownRaw) {
      if (roomId === id && roomUnsub) {
        if (knownRaw) {
          room = normalizeRoom(knownRaw, id, now());
          role = computeRole();
          emitRoom();
        }
        return;
      }
      if (roomUnsub) roomUnsub();
      roomId = id;
      absentSince = {};
      takeoverAttemptAt = {};
      clearAllPending();
      if (knownRaw) {
        room = normalizeRoom(knownRaw, id, now());
        role = computeRole();
      } else {
        room = null;
        role = { seat: null, spectator: false, host: false };
      }
      roomUnsub = transport.onValue("rooms/" + id, function (value) {
        room = normalizeRoom(value, id, now());
        role = computeRole();
        updateAbsent();
        emitRoom();
        evaluate();
      });
      emitRoom();
      evaluate();
    }

    function exitLocalRoom() {
      if (roomUnsub) roomUnsub();
      roomUnsub = null;
      roomId = null;
      room = null;
      role = { seat: null, spectator: false, host: false };
      absentSince = {};
      clearAllPending();
      emitRoom();
    }

    function spectate(id) {
      var entry = {};
      entry[uid] = { name: name, ts: now() };
      return transport.update("rooms/" + id + "/spectators", entry)
        .then(function () {
          transport.onDisconnectRemove("rooms/" + id + "/spectators/" + uid);
          return transport.get("rooms/" + id);
        })
        .then(function (raw) {
          enterRoom(id, raw);
          return clone(role);
        });
    }

    var CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
    function makeRoomCode() {
      var code = "";
      for (var i = 0; i < 6; i++) {
        code += CODE_ALPHABET.charAt(
          Math.min(CODE_ALPHABET.length - 1,
            Math.floor(random() * CODE_ALPHABET.length)));
      }
      return code;
    }

    function createRoom(roomName, options) {
      return joinPresence().then(function () {
        if (roomId) return leaveRoom();
      }).then(function () {
        var attempt = function (triesLeft) {
          var id = makeRoomCode();
          var roomObj = {
            name: roomName ? String(roomName) : name + "'s room",
            host: uid,
            options: normalizeOptions(options),
            chat: [],
            muted: {},
            status: "waiting",
            createdAt: now(),
            startedAt: null,
            seats: {
              "0": { uid: uid, name: name, bot: false, ready: true },
              "1": null, "2": null, "3": null
            },
            spectators: {},
            state: null,
            log: [gameEvents.make("roomCreated")]
          };
          return transport.transaction("rooms/" + id, function (current) {
            return current ? undefined : clone(roomObj);
          }).then(function (res) {
            if (res.committed) {
              enterRoom(id, roomObj);
              return id;
            }
            if (triesLeft <= 1) throw new Error("Could not create room (code collision)");
            return attempt(triesLeft - 1);
          });
        };
        return attempt(12);
      });
    }

    function joinRoom(id) {
      id = String(id);
      return joinPresence().then(function () {
        if (roomId && roomId !== id) return leaveRoom();
      }).then(function () {
        return transport.get("rooms/" + id);
      }).then(function (raw) {
        if (!isObj(raw)) throw new Error("Room not found: " + id);
        var norm = normalizeRoom(raw, id, now());
        var existing = -1;
        norm.seats.forEach(function (s, i) { if (s && s.uid === uid) existing = i; });

        if (existing !== -1) {
          // Reclaim my seat (also mid-game after a bot takeover).
          return transport.update("rooms/" + id + "/seats/" + existing,
            { bot: false, name: name })
            .then(function () {
              return transport.remove("rooms/" + id + "/spectators/" + uid);
            })
            .then(function () { return transport.get("rooms/" + id); })
            .then(function (fresh) {
              enterRoom(id, fresh);
              return clone(role);
            });
        }
        if (norm.status !== "waiting") return spectate(id);

        // Claim the first free seat atomically.
        return transport.transaction("rooms/" + id + "/seats", function (current) {
          var seats = normalizeSeats(current);
          for (var i = 0; i < 4; i++) {
            if (seats[i] && seats[i].uid === uid) {
              seats[i].bot = false;
              seats[i].name = name;
              return seatsToObj(seats);
            }
          }
          for (var j = 0; j < 4; j++) {
            if (!seats[j]) {
              seats[j] = { uid: uid, name: name, bot: false, ready: false };
              return seatsToObj(seats);
            }
          }
          return undefined; // full
        }).then(function (res) {
          if (!res.committed) return spectate(id);
          return transport.remove("rooms/" + id + "/spectators/" + uid)
            .then(function () { return transport.get("rooms/" + id); })
            .then(function (fresh) {
              enterRoom(id, fresh);
              return clone(role);
            });
        });
      });
    }

    function spectateRoom(id) {
      id = String(id);
      return joinPresence().then(function () {
        if (roomId && roomId !== id) return leaveRoom();
      }).then(function () {
        return transport.get("rooms/" + id);
      }).then(function (raw) {
        if (!isObj(raw)) throw new Error("Room not found: " + id);
        var norm = normalizeRoom(raw, id, now());
        var seated = norm.seats.some(function (s) { return s && s.uid === uid; });
        if (seated) {
          enterRoom(id, raw);
          return clone(role);
        }
        return spectate(id);
      });
    }

    function quickMatch(teamMode) {
      var wantTeam = teamMode === true;
      return joinPresence().then(function () {
        return transport.get("rooms");
      }).then(function (rawRooms) {
        var t = now();
        var candidates = Object.keys(isObj(rawRooms) ? rawRooms : {})
          .map(function (id) { return normalizeRoom(rawRooms[id], id, t); })
          .filter(function (rm) {
            return rm && rm.status === "waiting" &&
              !!(rm.options && rm.options.teamMode) === wantTeam &&
              rm.seats.some(function (s) { return !s; });
          })
          .sort(function (a, b) {
            var fa = a.seats.filter(Boolean).length;
            var fb = b.seats.filter(Boolean).length;
            if (fb !== fa) return fb - fa; // prefer most-filled
            return b.createdAt - a.createdAt;
          });
        var tryNext = function (i) {
          if (i >= candidates.length) {
            return createRoom(name + "'s room",
              wantTeam ? { teamMode: true } : undefined);
          }
          var id = candidates[i].id;
          if (roomId === id && role.seat !== null) return Promise.resolve(id);
          return joinRoom(id).then(function (r) {
            if (r.seat !== null) return id;
            return leaveRoom().then(function () { return tryNext(i + 1); });
          }, function () {
            return tryNext(i + 1);
          });
        };
        return tryNext(0);
      });
    }

    function leaveRoom() {
      if (!roomId) return Promise.resolve();
      var id = roomId;
      return transport.get("rooms/" + id).then(function (raw) {
        if (!isObj(raw)) return null;
        var norm = normalizeRoom(raw, id, now());
        var mySeat = -1;
        norm.seats.forEach(function (s, i) { if (s && s.uid === uid) mySeat = i; });
        var isSpectator = mySeat === -1 && !!norm.spectators[uid];
        // Next human seat clockwise from mine (host migration target).
        var nextHuman = null;
        for (var k = 1; k <= 4; k++) {
          var cand = norm.seats[(Math.max(mySeat, 0) + k) % 4];
          if (cand && !cand.bot && cand.uid !== uid) { nextHuman = cand; break; }
        }
        var anyHuman = norm.seats.some(function (s) {
          return s && !s.bot && s.uid !== uid;
        });
        var jobs = [];
        if (isSpectator || mySeat === -1) {
          jobs.push(transport.remove("rooms/" + id + "/spectators/" + uid));
          if (norm.host === uid) {
            if (anyHuman) jobs.push(transport.update("rooms/" + id, { host: nextHuman.uid }));
            else jobs.push(transport.remove("rooms/" + id));
          }
        } else if (norm.status === "playing") {
          if (!anyHuman) {
            jobs.push(transport.remove("rooms/" + id)); // nobody left to play
          } else {
            // Seat becomes a bot so the game continues without me.
            var seatPatch = {};
            seatPatch[String(mySeat)] = {
              uid: uid, name: norm.seats[mySeat].name, bot: true,
              ready: norm.seats[mySeat].ready
            };
            jobs.push(transport.update("rooms/" + id + "/seats", seatPatch));
            if (norm.host === uid) {
              jobs.push(transport.update("rooms/" + id, { host: nextHuman.uid }));
            }
            jobs.push(appendLog(id, gameEvents.make("leftBot", { name: name })));
          }
        } else {
          // waiting / finished: free the seat.
          if (norm.host === uid && !anyHuman) {
            jobs.push(transport.remove("rooms/" + id));
          } else {
            var freePatch = {};
            freePatch[String(mySeat)] = null;
            jobs.push(transport.update("rooms/" + id + "/seats", freePatch));
            if (norm.host === uid) {
              jobs.push(transport.update("rooms/" + id, { host: nextHuman.uid }));
            }
          }
        }
        return Promise.all(jobs);
      }).then(function () {
        exitLocalRoom();
      }, function () {
        exitLocalRoom();
      });
    }

    // ------------------------------------------------------------- controls

    function setReady(ready) {
      var seat = mySeatIndex();
      if (!roomId || seat === null) return Promise.resolve(false);
      return transport.update("rooms/" + roomId + "/seats/" + seat,
        { ready: !!ready }).then(function () { return true; });
    }

    function addBot(seat) {
      if (!room || room.host !== uid || room.status !== "waiting") {
        return Promise.resolve(false);
      }
      if (seat < 0 || seat > 3 || room.seats[seat]) return Promise.resolve(false);
      var patch = {};
      patch[String(seat)] = {
        uid: "bot-" + seat + "-" + roomId,
        name: colorName(seat) + " Bot",
        bot: true,
        ready: true
      };
      return transport.update("rooms/" + roomId + "/seats", patch)
        .then(function () { return true; });
    }

    function removeBot(seat) {
      if (!room || room.host !== uid || room.status !== "waiting") {
        return Promise.resolve(false);
      }
      if (seat < 0 || seat > 3 || !room.seats[seat] || !room.seats[seat].bot) {
        return Promise.resolve(false);
      }
      var patch = {};
      patch[String(seat)] = null;
      return transport.update("rooms/" + roomId + "/seats", patch)
        .then(function () { return true; });
    }

    function startOrRematch(isRematch) {
      if (!roomId) return Promise.resolve(false);
      var id = roomId;
      return transport.get("rooms/" + id).then(function (raw) {
        if (!isObj(raw)) return false;
        var norm = normalizeRoom(raw, id, now());
        if (norm.host !== uid) return false;
        if (isRematch ? norm.status !== "finished" : norm.status !== "waiting") {
          return false;
        }
        var firstFilled = -1;
        var filled = 0;
        norm.seats.forEach(function (s, i) {
          if (s) { filled++; if (firstFilled === -1) firstFilled = i; }
        });
        if (norm.options && norm.options.teamMode) {
          if (filled < 4) return false; // 2v2 needs all four seats
        } else if (filled < 2) return false;
        return transport.update("rooms/" + id, {
          status: "playing",
          startedAt: now(),
          history: [],
          state: initialState(firstFilled, norm.options),
          log: norm.log.concat([gameEvents.make(
            norm.options && norm.options.teamMode
              ? "teamGameStarted" : (isRematch ? "rematch" : "gameStarted"))]).slice(-30)
        }).then(function () { return true; });
      });
    }

    // ------------------------------------------------------------------ API

    var session = {
      uid: uid,
      name: name,

      setName: function (newName) {
        name = String(newName);
        session.name = name;
        var jobs = [];
        if (presenceJoined) {
          jobs.push(transport.set("presence/" + uid, { name: name, ts: now() }));
        }
        var seat = mySeatIndex();
        if (roomId && seat !== null) {
          jobs.push(transport.update(
            "rooms/" + roomId + "/seats/" + seat, { name: name }));
        } else if (roomId && role.spectator) {
          jobs.push(transport.update(
            "rooms/" + roomId + "/spectators/" + uid, { name: name, ts: now() }));
        }
        return Promise.all(jobs).then(function () {});
      },

      joinPresence: joinPresence,
      leavePresence: leavePresence,
      onlineCount: onlineCount,
      onOnline: function (cb) {
        onlineCbs.push(cb);
        cb(onlineCount());
        return function () {
          var i = onlineCbs.indexOf(cb);
          if (i !== -1) onlineCbs.splice(i, 1);
        };
      },

      listRooms: function (cb) {
        var sub = { cb: cb, raw: null, unsub: null };
        sub.unsub = transport.onValue("rooms", function (value) {
          sub.raw = isObj(value) ? value : {};
          emitListSub(sub);
        });
        listSubs.push(sub);
        return function () {
          var i = listSubs.indexOf(sub);
          if (i !== -1) listSubs.splice(i, 1);
          if (sub.unsub) sub.unsub();
        };
      },

      createRoom: createRoom,
      quickMatch: quickMatch,
      joinRoom: joinRoom,
      spectateRoom: spectateRoom,
      leaveRoom: leaveRoom,

      onRoom: function (cb) {
        roomCbs.push(cb);
        cb(room ? clone(room) : null, clone(role));
        return function () {
          var i = roomCbs.indexOf(cb);
          if (i !== -1) roomCbs.splice(i, 1);
        };
      },
      room: function () { return room ? clone(room) : null; },
      role: function () { return clone(role); },

      chat: function (payload) {
        if (!roomId || !room) return Promise.resolve(false);
        var seat = mySeatIndex();
        var isSpectator = seat === null && !!room.spectators[uid];
        if (seat === null && !isSpectator) return Promise.resolve(false);
        var entry = {
          pid: seat !== null ? (room.seats[seat].pid || null) : null,
          name: seat !== null ? room.seats[seat].name : room.spectators[uid].name,
          seat: seat,
          role: seat === null ? "spectator" : "player",
          host: room.host === uid,
          ts: now()
        };
        if (seat !== null && room.options && room.options.teamMode) {
          entry.team = seat % 2;
        }
        if (payload && typeof payload.text === "string") {
          entry.text = payload.text.slice(0, 120);
        } else if (payload && typeof payload.emote === "string") {
          entry.emote = payload.emote;
        } else {
          return Promise.resolve(false);
        }
        var id = roomId;
        return transport.transaction("rooms/" + id, function (current) {
          if (!isObj(current)) return undefined;
          var next = clone(current);
          next.chat = toArray(current.chat).concat([entry]).slice(-30);
          return next;
        }).then(function (res) { return !!res.committed; });
      },
      setReady: setReady,
      addBot: addBot,
      removeBot: removeBot,
      startGame: function () { return startOrRematch(false); },
      rematch: function () { return startOrRematch(true); },

      roll: function () {
        var seat = mySeatIndex();
        if (seat === null || room.seats[seat].bot) return Promise.resolve(false);
        if (!room.state || room.state.turn !== seat) return Promise.resolve(false);
        return rollFor(seat);
      },
      move: function (pieceIndex) {
        var seat = mySeatIndex();
        if (seat === null || room.seats[seat].bot) return Promise.resolve(false);
        if (!room.state || room.state.turn !== seat) return Promise.resolve(false);
        return moveFor(seat, pieceIndex);
      },

      destroy: function () {
        if (destroyed) return Promise.resolve();
        destroyed = true;
        clearAllPending();
        if (tickTimer) {
          scheduler.clearInterval(tickTimer);
          tickTimer = null;
        }
        listSubs.slice().forEach(function (sub) { if (sub.unsub) sub.unsub(); });
        listSubs = [];
        return leaveRoom().then(function () {
          return leavePresence();
        }).then(function () {
          if (presenceUnsub) presenceUnsub();
          presenceUnsub = null;
          roomCbs = [];
          onlineCbs = [];
        });
      },

      // Test helper: simulate a crashed tab — timers and listeners stop,
      // nothing is written (no leave, no presence removal). Pair with
      // transport._dropPresence(uid) on the memory transport.
      _crash: function () {
        destroyed = true;
        clearAllPending();
        if (tickTimer) scheduler.clearInterval(tickTimer);
        if (heartbeatTimer) scheduler.clearInterval(heartbeatTimer);
        tickTimer = heartbeatTimer = null;
        if (roomUnsub) roomUnsub();
        if (presenceUnsub) presenceUnsub();
        listSubs.forEach(function (sub) { if (sub.unsub) sub.unsub(); });
        roomUnsub = presenceUnsub = null;
        listSubs = [];
      }
    };

    tickTimer = scheduler.setInterval(tick, 1000);
    return session;
  }

  return {
    memoryTransport: memoryTransport,
    createSession: createSession,
    createOnlineSession: createOnlineSession,
    // Exposed for the UI/tests; not part of the transport/session contract.
    _latencyStats: latencyStats,
    _normalizeRoom: normalizeRoom,
    _normalizeState: normalizeState
  };
});
