/*
 * replay.js — versioned structured replay/history core (v3.0.0, M10).
 * One pure module shared by server (records finished online games),
 * the offline engine (device-local history) and the replay viewer.
 *
 * A replay is a bounded, language-neutral event log. Each event is one
 * resolved turn (a move or a pass/forfeit) and carries the resulting
 * piece positions, so the viewer can step to any point without
 * re-deriving rules and a forged/corrupt entry can never inject text
 * or out-of-range state (everything is whitelisted + bounded here).
 *
 * Event shape (compact keys, RTDB-friendly):
 *   { q:seq, s:turnSeat, d:dice 1..6, p:piece|-1 pass, m:moveSeat,
 *     f:from, t:to, c:[[seat,piece]...captured], a:1 auto?,
 *     pieces:[[..]x4] after the turn, turn:nextTurn,
 *     w:winnerSeat|null, wt:winningTeam 0|1|null }
 * Replay shape:
 *   { v:1, id, createdAt, startedAt, finishedAt, roomId?, mode,
 *     options, seats:[{name,bot,flag?,level?}|null x4],
 *     winner, winningTeam, stats, events:[...] }
 * History entry (per profile / device list, no events):
 *   { id, ts, mode, teamMode, won, winnerName, names:[...], moves }
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LudoReplay = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var SCHEMA = 1;
  var MAX_EVENTS = 1000;        // per game, hard bound
  var MAX_HISTORY = 50;         // per online profile
  var MAX_LOCAL_HISTORY = 20;   // per device (offline games)
  var REPLAY_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days, then gone
  var REPLAY_ID_RE = /^[A-Za-z0-9_-]{12,32}$/;

  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function toArray(raw) {
    if (Array.isArray(raw)) return raw;
    if (isObj(raw)) {
      return Object.keys(raw)
        .sort(function (a, b) { return Number(a) - Number(b); })
        .map(function (k) { return raw[k]; });
    }
    return [];
  }
  function intIn(v, lo, hi, fallback) {
    return Number.isInteger(v) && v >= lo && v <= hi ? v : fallback;
  }
  function seatOk(s) { return Number.isInteger(s) && s >= 0 && s <= 3; }
  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }

  function normalizePieces(raw, perPlayer) {
    var n = [2, 3, 4].indexOf(perPlayer) !== -1 ? perPlayer : 4;
    var rows = toArray(raw);
    var out = [];
    for (var s = 0; s < 4; s++) {
      var row = toArray(rows[s]);
      var r = [];
      for (var p = 0; p < n; p++) r.push(intIn(row[p], -1, 56, -1));
      out.push(r);
    }
    return out;
  }
  function initialPieces(options) {
    var n = options && [2, 3, 4].indexOf(options.piecesPerPlayer) !== -1
      ? options.piecesPerPlayer : 4;
    var row = function () {
      var r = [];
      for (var i = 0; i < n; i++) r.push(-1);
      return r;
    };
    return [row(), row(), row(), row()];
  }

  /** Build one canonical event from trusted engine fields. */
  function makeEvent(fields, perPlayer) {
    fields = fields || {};
    var ev = {
      q: intIn(fields.q, 0, MAX_EVENTS, 0),
      s: seatOk(fields.s) ? fields.s : 0,
      d: intIn(fields.d, 1, 6, 1),
      p: intIn(fields.p, -1, 3, -1),
      m: seatOk(fields.m) ? fields.m : (seatOk(fields.s) ? fields.s : 0),
      f: intIn(fields.f, -1, 56, -1),
      t: intIn(fields.t, -1, 56, -1),
      c: toArray(fields.c).filter(function (c) {
        return Array.isArray(c) && seatOk(c[0]) &&
          Number.isInteger(c[1]) && c[1] >= 0 && c[1] <= 3;
      }).slice(0, 12).map(function (c) { return [c[0], c[1]]; }),
      pieces: normalizePieces(fields.pieces, perPlayer),
      turn: seatOk(fields.turn) ? fields.turn : 0,
      w: seatOk(fields.w) ? fields.w : null,
      wt: fields.wt === 0 || fields.wt === 1 ? fields.wt : null
    };
    if (fields.a) ev.a = 1;
    return ev;
  }

  /** Validate one stored event; null when unusable. */
  function normalizeEvent(raw, perPlayer) {
    if (!isObj(raw)) return null;
    if (!Number.isInteger(raw.q) || raw.q < 0 || raw.q > MAX_EVENTS) {
      return null;
    }
    if (!seatOk(raw.s) || !Number.isInteger(raw.d) ||
        raw.d < 1 || raw.d > 6) return null;
    // Captures may come back from RTDB as numeric-key objects.
    var caps = toArray(raw.c).map(function (c) {
      var pair = toArray(c);
      return [pair[0], pair[1]];
    });
    return makeEvent({
      q: raw.q, s: raw.s, d: raw.d, p: raw.p, m: raw.m,
      f: raw.f, t: raw.t, c: caps, a: raw.a === 1,
      pieces: raw.pieces, turn: raw.turn, w: raw.w, wt: raw.wt
    }, perPlayer);
  }

  /** Sorted, de-duplicated (by seq, first wins), bounded event list. */
  function normalizeEvents(raw, perPlayer) {
    var bySeq = {};
    toArray(raw).forEach(function (x) {
      var ev = normalizeEvent(x, perPlayer);
      if (ev && !bySeq[ev.q]) bySeq[ev.q] = ev;
    });
    // RTDB object form keyed by seq: values already carry q.
    if (isObj(raw) && !Array.isArray(raw)) {
      Object.keys(raw).forEach(function (k) {
        var ev = normalizeEvent(raw[k], perPlayer);
        if (ev && !bySeq[ev.q]) bySeq[ev.q] = ev;
      });
    }
    return Object.keys(bySeq)
      .map(function (k) { return bySeq[k]; })
      .sort(function (a, b) { return a.q - b.q; })
      .slice(0, MAX_EVENTS);
  }

  function normalizeSeat(raw) {
    if (!isObj(raw)) return null;
    var seat = {
      name: typeof raw.name === 'string' ? raw.name.slice(0, 24) : '',
      bot: raw.bot === true
    };
    if (typeof raw.flag === 'string' && /^[A-Z]{2}$/.test(raw.flag)) {
      seat.flag = raw.flag;
    }
    if (Number.isInteger(raw.level) && raw.level >= 1 && raw.level <= 999) {
      seat.level = raw.level;
    }
    return seat;
  }

  function normalizeOptions(raw) {
    raw = isObj(raw) ? raw : {};
    return {
      piecesPerPlayer: [2, 3, 4].indexOf(raw.piecesPerPlayer) !== -1
        ? raw.piecesPerPlayer : 4,
      teamMode: raw.teamMode === true,
      captureBonus: raw.captureBonus !== false,
      sixBonus: raw.sixBonus !== false,
      exactFinish: raw.exactFinish !== false
    };
  }

  /** Validate a stored replay; null when unusable. Never returns pids. */
  function normalizeReplay(raw) {
    if (!isObj(raw) || raw.v !== SCHEMA) return null;
    if (typeof raw.id !== 'string' || !REPLAY_ID_RE.test(raw.id)) return null;
    var options = normalizeOptions(raw.options);
    var events = normalizeEvents(raw.events, options.piecesPerPlayer);
    if (!events.length) return null;
    var seatsRaw = toArray(raw.seats);
    var seats = [0, 1, 2, 3].map(function (i) {
      return normalizeSeat(seatsRaw[i]);
    });
    var statsRaw = isObj(raw.stats) ? raw.stats : {};
    function statRow(v) {
      var arr = toArray(v);
      return [0, 1, 2, 3].map(function (i) {
        return Number.isInteger(arr[i]) && arr[i] >= 0 ? arr[i] : 0;
      });
    }
    return {
      v: SCHEMA,
      id: raw.id,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : 0,
      startedAt: Number.isFinite(raw.startedAt) ? raw.startedAt : 0,
      finishedAt: Number.isFinite(raw.finishedAt) ? raw.finishedAt : 0,
      roomId: typeof raw.roomId === 'string'
        ? raw.roomId.slice(0, 16) : null,
      mode: raw.mode === 'offline' ? 'offline' : 'online',
      options: options,
      seats: seats,
      winner: seatOk(raw.winner) ? raw.winner : null,
      winningTeam: raw.winningTeam === 0 || raw.winningTeam === 1
        ? raw.winningTeam : null,
      stats: {
        captures: statRow(statsRaw.captures),
        sixes: statRow(statsRaw.sixes),
        forfeits: statRow(statsRaw.forfeits)
      },
      events: events
    };
  }

  function isExpired(replay, nowMs) {
    if (!replay || !replay.createdAt) return true;
    return nowMs - replay.createdAt > REPLAY_TTL_MS;
  }

  /**
   * Board state at a replay position. index -1 = before move 1
   * (initial pieces); index i = after events[i]. Clamped.
   */
  function stateAt(replay, index) {
    var events = replay && replay.events ? replay.events : [];
    var idx = Math.max(-1, Math.min(index, events.length - 1));
    if (idx < 0) {
      return {
        index: -1, pieces: initialPieces(replay && replay.options),
        turn: events.length ? events[0].s : 0, dice: null,
        winner: null, winningTeam: null, event: null
      };
    }
    var ev = events[idx];
    return {
      index: idx,
      pieces: clone(ev.pieces),
      turn: ev.turn,
      dice: ev.d,
      winner: ev.w,
      winningTeam: ev.wt,
      event: ev
    };
  }

  /** One history-list entry (no events) for a finished replay. */
  function historyEntry(replay, viewerSeat) {
    var names = (replay.seats || []).map(function (s) {
      return s ? s.name : '';
    });
    var teamMode = !!(replay.options && replay.options.teamMode);
    var won = null;
    if (seatOk(viewerSeat)) {
      won = teamMode
        ? (replay.winningTeam !== null &&
           viewerSeat % 2 === replay.winningTeam)
        : replay.winner === viewerSeat;
    }
    return {
      id: replay.id,
      ts: replay.finishedAt || replay.createdAt || 0,
      mode: replay.mode === 'offline' ? 'offline' : 'online',
      teamMode: teamMode,
      won: won,
      seat: seatOk(viewerSeat) ? viewerSeat : null,
      winner: replay.winner,
      winningTeam: replay.winningTeam,
      winnerName: seatOk(replay.winner) ? (names[replay.winner] || '') : '',
      names: names,
      moves: replay.events ? replay.events.length : 0
    };
  }

  function normalizeHistoryEntry(raw) {
    if (!isObj(raw) || typeof raw.id !== 'string' ||
        !REPLAY_ID_RE.test(raw.id)) return null;
    return {
      id: raw.id,
      ts: Number.isFinite(raw.ts) ? raw.ts : 0,
      mode: raw.mode === 'offline' ? 'offline' : 'online',
      teamMode: raw.teamMode === true,
      won: raw.won === true ? true : (raw.won === false ? false : null),
      seat: seatOk(raw.seat) ? raw.seat : null,
      winner: seatOk(raw.winner) ? raw.winner : null,
      winningTeam: raw.winningTeam === 0 || raw.winningTeam === 1
        ? raw.winningTeam : null,
      winnerName: typeof raw.winnerName === 'string'
        ? raw.winnerName.slice(0, 24) : '',
      names: toArray(raw.names).slice(0, 4).map(function (n) {
        return typeof n === 'string' ? n.slice(0, 24) : '';
      }),
      moves: Number.isInteger(raw.moves) && raw.moves >= 0
        ? Math.min(raw.moves, MAX_EVENTS) : 0
    };
  }

  /** Newest-first, de-duplicated by id, expired dropped, capped. */
  function normalizeHistory(raw, cap, nowMs) {
    var seen = {};
    var out = [];
    toArray(raw).forEach(function (x) {
      var entry = normalizeHistoryEntry(x);
      if (!entry || seen[entry.id]) return;
      if (typeof nowMs === 'number' && entry.ts &&
          nowMs - entry.ts > REPLAY_TTL_MS) return;
      seen[entry.id] = true;
      out.push(entry);
    });
    out.sort(function (a, b) { return b.ts - a.ts; });
    return out.slice(0, cap || MAX_HISTORY);
  }

  /** Prepend one entry to a history list (pure). */
  function appendHistory(raw, entry, cap, nowMs) {
    var list = normalizeHistory(raw, cap || MAX_HISTORY, nowMs)
      .filter(function (e) { return e.id !== entry.id; });
    list.unshift(normalizeHistoryEntry(entry));
    return normalizeHistory(list, cap || MAX_HISTORY, nowMs);
  }

  return {
    SCHEMA: SCHEMA,
    MAX_EVENTS: MAX_EVENTS,
    MAX_HISTORY: MAX_HISTORY,
    MAX_LOCAL_HISTORY: MAX_LOCAL_HISTORY,
    REPLAY_TTL_MS: REPLAY_TTL_MS,
    REPLAY_ID_RE: REPLAY_ID_RE,
    makeEvent: makeEvent,
    normalizeEvent: normalizeEvent,
    normalizeEvents: normalizeEvents,
    normalizeReplay: normalizeReplay,
    normalizeOptions: normalizeOptions,
    initialPieces: initialPieces,
    stateAt: stateAt,
    isExpired: isExpired,
    historyEntry: historyEntry,
    normalizeHistoryEntry: normalizeHistoryEntry,
    normalizeHistory: normalizeHistory,
    appendHistory: appendHistory
  };
});
