'use strict';
/**
 * game-service.js — every authoritative state transition for Ludo Arena 3D.
 *
 * Clients send intents only ("roll", "move piece 2"); they never write
 * game state. This module validates the caller, the payload, and the
 * current room inside an RTDB transaction, then computes the next room
 * with the same pure rules engine the client uses for display
 * (js/ludo-rules.js) and the same bot heuristic (js/bot.js). Dice come
 * from crypto.randomInt. Scores/winner are derived only from
 * server-written pieces, so there is no client-writable score to forge.
 *
 * Pure over an injected db ({ get, put, patch, remove, transact }) so the
 * cheating tests drive it with an in-memory fake. Every method resolves
 * { status, body } — client errors are 4xx results, never throws; only
 * infrastructure failures throw.
 */

const crypto = require('crypto');
const rules = require('../../js/ludo-rules.js');
const bot = require('../../js/bot.js');

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
const ROOM_ID_RE = /^[A-Z2-9]{6}$/;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
// Display names: no control characters and no HTML-significant characters
// (defense in depth; the UI also renders with textContent).
const BAD_NAME_CHARS_RE = /[\u0000-\u001f\u007f<>&"']/;
const MAX_NAME_LEN = 24;
const MAX_ROOM_NAME_LEN = 40;
const LOG_CAP = 30;
const PASS_DELAY_MS = 800; // let clients see the roll before a pass lands
const PRESENCE_FRESH_MS = 90000;
const SPECTATOR_PRUNE_MS = 180000;
const WAITING_CLEANUP_MS = 5 * 60 * 1000;
const FINISHED_CLEANUP_MS = 30 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Server dice: uniform 1..6 from the OS CSPRNG. Exported for tests. */
function _rollDice() {
  return crypto.randomInt(1, 7);
}

// ------------------------------------------------------------------ results

function ok(extra) {
  return { status: 200, body: Object.assign({ ok: true }, extra || {}) };
}
function fail(status, error) {
  return { status, body: { ok: false, error } };
}

// --------------------------------------------------------------- validation

function isObj(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function payloadOf(input) {
  return isObj(input) ? input : {};
}
function validUid(uid) {
  return typeof uid === 'string' && UID_RE.test(uid);
}
function cleanName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  if (name.length < 1 || name.length > MAX_NAME_LEN) return null;
  if (BAD_NAME_CHARS_RE.test(name)) return null;
  return name;
}
function cleanRoomName(value) {
  if (value === undefined || value === null) return null; // caller defaults
  if (typeof value !== 'string') return undefined; // invalid
  const name = value.trim();
  if (name.length === 0) return null;
  if (name.length > MAX_ROOM_NAME_LEN) return undefined;
  if (BAD_NAME_CHARS_RE.test(name)) return undefined;
  return name;
}
function validRoomId(value) {
  return typeof value === 'string' && ROOM_ID_RE.test(value);
}
function validSeat(value) {
  return Number.isInteger(value) && value >= 0 && value <= 3;
}
function validPiece(value) {
  return Number.isInteger(value) && value >= 0 && value <= 3;
}

// ------------------------------------------------------------ normalization
// Firebase drops nulls and may return arrays as numeric-key objects, so
// every read is normalized to the canonical shape before any logic runs.

function clone(v) {
  return v === undefined ? null : JSON.parse(JSON.stringify(v));
}
function toInt(v, dflt) {
  const n = typeof v === 'number' ? v : parseInt(v, 10);
  return Number.isFinite(n) ? Math.floor(n) : dflt;
}
function toArray(v) {
  if (Array.isArray(v)) return v.slice();
  if (isObj(v)) {
    return Object.keys(v)
      .filter((k) => /^\d+$/.test(k))
      .sort((a, b) => Number(a) - Number(b))
      .map((k) => v[k]);
  }
  return [];
}
function normalizePieces(raw) {
  const rows = toArray(raw);
  const out = [];
  for (let s = 0; s < 4; s++) {
    const row = toArray(rows[s]);
    const r = [];
    for (let p = 0; p < 4; p++) {
      const pos = toInt(row[p], -1);
      r.push(pos >= -1 && pos <= 56 ? pos : -1);
    }
    out.push(r);
  }
  return out;
}
function normalizeSeat(raw) {
  if (!isObj(raw) || typeof raw.uid !== 'string' || !raw.uid) return null;
  return {
    uid: raw.uid,
    name: typeof raw.name === 'string' ? raw.name.slice(0, MAX_NAME_LEN) : '',
    bot: !!raw.bot,
    ready: !!raw.ready
  };
}
function normalizeSeats(raw) {
  const out = [null, null, null, null];
  if (Array.isArray(raw) || isObj(raw)) {
    for (let i = 0; i < 4; i++) {
      out[i] = normalizeSeat(raw[i] != null ? raw[i] : raw[String(i)]);
    }
  }
  return out;
}
function normalizeLog(raw) {
  return toArray(raw)
    .filter((x) => typeof x === 'string')
    .slice(-LOG_CAP);
}
function normalizeState(raw) {
  if (!isObj(raw)) return null;
  let dice = null;
  if (isObj(raw.dice)) {
    const value = toInt(raw.dice.value, 0);
    if (value >= 1 && value <= 6) {
      dice = {
        value,
        by: typeof raw.dice.by === 'string' ? raw.dice.by : '',
        seq: toInt(raw.dice.seq, 0),
        ts: toInt(raw.dice.ts, 0)
      };
    }
  }
  let lastMove = null;
  if (isObj(raw.lastMove)) {
    lastMove = {
      seat: toInt(raw.lastMove.seat, -1),
      piece: toInt(raw.lastMove.piece, -1),
      from: toInt(raw.lastMove.from, -1),
      to: toInt(raw.lastMove.to, -1),
      captured: toArray(raw.lastMove.captured)
        .filter(isObj)
        .map((c) => ({ seat: toInt(c.seat, -1), piece: toInt(c.piece, -1) })),
      ts: toInt(raw.lastMove.ts, 0)
    };
    if (raw.lastMove.forfeit) lastMove.forfeit = true;
    if (raw.lastMove.pass) lastMove.pass = true;
  }
  const turn = toInt(raw.turn, 0);
  return {
    turn: turn >= 0 && turn <= 3 ? turn : 0,
    dice,
    pieces: normalizePieces(raw.pieces),
    moveSeq: Math.max(0, toInt(raw.moveSeq, 0)),
    winner:
      raw.winner === null || raw.winner === undefined
        ? null
        : toInt(raw.winner, null),
    lastMove,
    sixStreak: Math.max(0, toInt(raw.sixStreak, 0))
  };
}
function normalizeRoom(raw) {
  if (!isObj(raw)) return null;
  const spectators = {};
  if (isObj(raw.spectators)) {
    for (const uid of Object.keys(raw.spectators)) {
      const sp = raw.spectators[uid];
      if (isObj(sp) && UID_RE.test(uid)) {
        spectators[uid] = {
          name: typeof sp.name === 'string' ? sp.name.slice(0, MAX_NAME_LEN) : '',
          ts: toInt(sp.ts, 0)
        };
      }
    }
  }
  return {
    name: typeof raw.name === 'string' ? raw.name.slice(0, MAX_ROOM_NAME_LEN) : '',
    host: typeof raw.host === 'string' ? raw.host : null,
    status:
      raw.status === 'playing' || raw.status === 'finished'
        ? raw.status
        : 'waiting',
    createdAt: toInt(raw.createdAt, 0),
    startedAt: raw.startedAt == null ? null : toInt(raw.startedAt, 0),
    seats: normalizeSeats(raw.seats),
    spectators,
    state: normalizeState(raw.state),
    log: normalizeLog(raw.log)
  };
}
/** Canonical room -> the shape stored in RTDB (seats as a 0..3 object). */
function serializeRoom(room) {
  const seats = {};
  for (let i = 0; i < 4; i++) {
    seats[String(i)] = room.seats[i] ? clone(room.seats[i]) : null;
  }
  return {
    name: room.name,
    host: room.host,
    status: room.status,
    createdAt: room.createdAt,
    startedAt: room.startedAt,
    seats,
    spectators: clone(room.spectators),
    state: room.state ? clone(room.state) : null,
    log: room.log.slice(-LOG_CAP)
  };
}
function normalizePresence(raw) {
  const out = {};
  if (isObj(raw)) {
    for (const uid of Object.keys(raw)) {
      const entry = raw[uid];
      if (isObj(entry)) {
        out[uid] = {
          name: typeof entry.name === 'string' ? entry.name : '',
          ts: toInt(entry.ts, 0)
        };
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ helpers

function initialState(turn) {
  return {
    turn,
    dice: null,
    pieces: [
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1],
      [-1, -1, -1, -1]
    ],
    moveSeq: 0,
    winner: null,
    lastMove: null,
    sixStreak: 0
  };
}
function pushLog(room, line) {
  room.log = room.log.concat([line]).slice(-LOG_CAP);
}
function findSeat(room, uid) {
  for (let i = 0; i < 4; i++) {
    if (room.seats[i] && room.seats[i].uid === uid) return i;
  }
  return -1;
}
function filledCount(room) {
  return room.seats.filter(Boolean).length;
}
function firstFilledSeat(room) {
  for (let i = 0; i < 4; i++) if (room.seats[i]) return i;
  return -1;
}
function nextActiveSeat(room, fromSeat) {
  for (let i = 1; i <= 4; i++) {
    const cand = (fromSeat + i) % 4;
    if (room.seats[cand]) return cand;
  }
  return fromSeat;
}
function isBotSeatUid(uid) {
  return typeof uid === 'string' && uid.indexOf('bot-') === 0;
}
function roleBody(roomId, room, uid) {
  const seat = findSeat(room, uid);
  return {
    roomId,
    seat: seat === -1 ? null : seat,
    spectator: seat === -1 && !!room.spectators[uid],
    host: room.host === uid
  };
}

/**
 * createService({ db, now, randomInt, turnMs, awayMs, takeoverMs })
 * All timings in ms. randomInt(a, b) must return an integer in [a, b).
 */
function createService(opts) {
  const options = opts || {};
  const db = options.db;
  if (!db || typeof db.transact !== 'function' || typeof db.get !== 'function') {
    throw new Error('createService requires an injected db');
  }
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const randomInt =
    typeof options.randomInt === 'function'
      ? options.randomInt
      : (a, b) => crypto.randomInt(a, b);
  const turnMs = options.turnMs === undefined ? 30000 : options.turnMs;
  const awayMs = options.awayMs === undefined ? 15000 : options.awayMs;
  const takeoverMs =
    options.takeoverMs === undefined ? 60000 : options.takeoverMs;

  function rollDice() {
    const value = randomInt(1, 7);
    // Never trust an injected RNG blindly in production paths: the default
    // is crypto.randomInt, and a broken override must not mint a 7.
    if (!Number.isInteger(value) || value < 1 || value > 6) {
      throw new Error('Dice source returned an out-of-range value');
    }
    return value;
  }

  /**
   * Run one atomic room transition. fn(room|null) returns either:
   *   { error: fail(...) }                      -> abort, return the error
   *   { result: ok(...), room: nextRoom|null }  -> commit (null deletes)
   *   { result: ok(...), noop: true }           -> abort, return result
   * fn must be pure: the db may call it again with fresher state after a
   * write conflict, and only the last call's outcome counts.
   */
  async function transactRoom(roomId, fn) {
    let outcome = null;
    await db.transact('rooms/' + roomId, (raw) => {
      const room = normalizeRoom(raw);
      outcome = fn(room);
      if (!outcome || outcome.error || outcome.noop) return undefined;
      return outcome.room === null ? null : serializeRoom(outcome.room);
    });
    if (!outcome) throw new Error('Room transaction produced no outcome');
    return outcome.error || outcome.result;
  }

  function guardUid(uid) {
    return validUid(uid) ? null : fail(400, 'Invalid user id');
  }
  function guardRoomId(input) {
    return validRoomId(input.roomId)
      ? null
      : fail(400, 'Invalid room code');
  }

  // Presence helpers. ts comes from the client's clock, so allow modest
  // skew; a far-future timestamp is a ghost and counts as absent.
  function presenceAge(presence, uid, t) {
    const entry = presence[uid];
    if (!entry || !entry.ts) return Infinity;
    if (entry.ts > t + MAX_CLOCK_SKEW_MS) return Infinity;
    return Math.max(0, t - entry.ts);
  }
  function isPresent(presence, uid, t) {
    return presenceAge(presence, uid, t) <= PRESENCE_FRESH_MS;
  }
  function hostIsStale(room, presence, t) {
    if (!room.host) return true;
    const age = presenceAge(presence, room.host, t);
    if (age === Infinity) {
      // No presence entry yet: give a just-created room time for the
      // host's first heartbeat before anyone can claim driver/host.
      return t - room.createdAt > awayMs;
    }
    return age > awayMs;
  }
  function lowestPresentHumanSeat(room, presence, t, maxAgeMs) {
    const maxAge = maxAgeMs === undefined ? PRESENCE_FRESH_MS : maxAgeMs;
    for (let i = 0; i < 4; i++) {
      const seat = room.seats[i];
      if (seat && !seat.bot && presenceAge(presence, seat.uid, t) <= maxAge) {
        return i;
      }
    }
    return -1;
  }

  /**
   * Who may roll/move for the seat whose turn it is?
   *  - No seat param: only the caller's own human seat, on its turn.
   *  - Seat param = caller's own human seat: same as above.
   *  - Seat param = a bot seat on its turn: only the authorized driver —
   *    the host (seated human), or, when the host's presence is stale,
   *    the lowest-seat present human. Spectators never drive.
   *  - Seat param = anyone else's human seat: always rejected (spoof).
   * Returns { seat } or { error }.
   */
  function authorizeTurn(room, uid, seatParam, presence, t) {
    const turnSeat = room.state.turn;
    const ownSeat = findSeat(room, uid);
    if (seatParam === undefined) {
      if (ownSeat !== turnSeat || room.seats[ownSeat].bot) {
        return { error: fail(403, 'Not your turn') };
      }
      return { seat: ownSeat };
    }
    if (seatParam !== turnSeat) {
      return { error: fail(403, 'Not that seat\'s turn') };
    }
    const target = room.seats[seatParam];
    if (!target) return { error: fail(409, 'Turn seat is empty') };
    if (target.uid === uid && !target.bot) return { seat: seatParam };
    if (!target.bot) {
      return { error: fail(403, 'Cannot act for another player') };
    }
    // Bot seat: caller must be a seated human driver.
    if (ownSeat === -1 || room.seats[ownSeat].bot) {
      return { error: fail(403, 'Only a seated player can drive a bot') };
    }
    if (uid === room.host) return { seat: seatParam };
    // Host is stale: the driver is the lowest-seat human who is not
    // stale. The caller proves their own presence by calling; any lower
    // human seat with a fresh (<= awayMs) heartbeat outranks them.
    if (hostIsStale(room, presence, t)) {
      let outranked = false;
      for (let i = 0; i < ownSeat; i++) {
        const seat = room.seats[i];
        if (
          seat &&
          !seat.bot &&
          seat.uid !== room.host &&
          presenceAge(presence, seat.uid, t) <= awayMs
        ) {
          outranked = true;
        }
      }
      if (!outranked) return { seat: seatParam };
    }
    return { error: fail(403, 'Only the host can drive a bot right now') };
  }

  /**
   * Apply a legal move to room.state in place (room is a normalized copy).
   * Shared by move() and tick auto-act so both compute winner, extra turn,
   * six streak, lastMove and log lines identically.
   */
  function applyMoveToRoom(room, seat, move, diceValue, t, logSix) {
    const state = room.state;
    state.pieces = rules.applyMove(clone(state.pieces), seat, move);
    const winner = rules.isWinner(clone(state.pieces), seat) ? seat : null;
    const extra =
      winner === null && rules.extraTurnEarned(diceValue, move);
    state.winner = winner;
    state.turn = winner !== null || extra ? seat : nextActiveSeat(room, seat);
    state.dice = null;
    state.moveSeq += 1;
    state.sixStreak = diceValue === 6 ? state.sixStreak + 1 : 0;
    state.lastMove = {
      seat,
      piece: move.piece,
      from: move.from,
      to: move.to,
      captured: clone(move.captures || []),
      ts: t
    };
    if (winner !== null) {
      room.status = 'finished';
      pushLog(room, rules.COLORS[seat] + ' won the game');
    } else if (move.captures && move.captures.length > 0) {
      const victims = move.captures.map((c) => rules.COLORS[c.seat]);
      pushLog(
        room,
        rules.COLORS[seat] + ' captured ' + victims.join(' and ')
      );
    } else if (move.reachesHome) {
      pushLog(room, rules.COLORS[seat] + ' reached home');
    } else if (move.leavesBase) {
      pushLog(room, rules.COLORS[seat] + ' entered the track');
    } else if (logSix && diceValue === 6) {
      pushLog(room, rules.COLORS[seat] + ' rolled 6');
    }
    return winner;
  }

  /** Resolve a rolled-but-unplayable turn (three 6s / no legal move). */
  function applyPassToRoom(room, t) {
    const state = room.state;
    const seat = state.turn;
    const diceValue = state.dice.value;
    const forfeit = diceValue === 6 && state.sixStreak >= 2;
    const lastMove = {
      seat,
      piece: -1,
      from: -1,
      to: -1,
      captured: [],
      ts: t
    };
    if (forfeit) lastMove.forfeit = true;
    else lastMove.pass = true;
    state.lastMove = lastMove;
    state.dice = null;
    state.moveSeq += 1;
    if (forfeit) {
      state.turn = nextActiveSeat(room, seat);
      state.sixStreak = 0;
      pushLog(room, rules.COLORS[seat] + ' rolled three 6s — turn forfeited');
    } else if (diceValue === 6) {
      state.sixStreak += 1; // same seat rolls again
      pushLog(
        room,
        rules.COLORS[seat] + ' rolled 6 but has no move — rolls again'
      );
    } else {
      state.turn = nextActiveSeat(room, seat);
      state.sixStreak = 0;
      pushLog(room, rules.COLORS[seat] + ' has no move — turn passes');
    }
  }

  function passIsDue(room) {
    const state = room.state;
    if (!state || !state.dice || state.winner !== null) return false;
    if (state.dice.value === 6 && state.sixStreak >= 2) return true;
    return (
      rules.legalMoves(clone(state.pieces), state.turn, state.dice.value)
        .length === 0
    );
  }

  // ------------------------------------------------------------ room entry

  async function createRoom(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const name = cleanName(body.name);
    if (!name) return fail(400, 'Invalid name');
    const requestedRoomName = cleanRoomName(body.roomName);
    if (requestedRoomName === undefined) return fail(400, 'Invalid room name');
    const roomName = requestedRoomName || (name + "'s room").slice(0, MAX_ROOM_NAME_LEN);
    const t = now();

    for (let attempt = 0; attempt < 12; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) {
        code += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
      }
      const room = {
        name: roomName,
        host: uid,
        status: 'waiting',
        createdAt: t,
        startedAt: null,
        seats: [
          { uid, name, bot: false, ready: true },
          null,
          null,
          null
        ],
        spectators: {},
        state: null,
        log: ['Room created']
      };
      const res = await db.transact('rooms/' + code, (raw) =>
        normalizeRoom(raw) ? undefined : serializeRoom(room)
      );
      if (res.committed) {
        return ok(Object.assign(roleBody(code, room, uid), { name: roomName }));
      }
      // Code collision: try another code.
    }
    return fail(409, 'Could not create a room, try again');
  }

  async function joinRoom(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    if (!validRoomId(body.roomId)) return fail(400, 'Invalid room code');
    const name = cleanName(body.name);
    if (!name) return fail(400, 'Invalid name');
    const roomId = body.roomId;
    const t = now();

    return transactRoom(roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      const existing = findSeat(room, uid);
      if (existing !== -1) {
        // Reclaim my seat (also after a bot takeover).
        room.seats[existing].bot = false;
        room.seats[existing].name = name;
        delete room.spectators[uid];
        return { result: ok(roleBody(roomId, room, uid)), room };
      }
      if (room.status === 'waiting') {
        for (let i = 0; i < 4; i++) {
          if (!room.seats[i]) {
            room.seats[i] = { uid, name, bot: false, ready: false };
            delete room.spectators[uid];
            pushLog(room, name + ' joined');
            return { result: ok(roleBody(roomId, room, uid)), room };
          }
        }
      }
      // Playing, finished, or full: spectate.
      room.spectators[uid] = { name, ts: t };
      return { result: ok(roleBody(roomId, room, uid)), room };
    });
  }

  async function leaveRoom(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const roomId = body.roomId;

    return transactRoom(roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      const mySeat = findSeat(room, uid);
      const wasSpectator = !!room.spectators[uid];
      if (mySeat === -1 && !wasSpectator) {
        return { result: ok({ roomId, left: false }), noop: true };
      }
      delete room.spectators[uid];

      if (mySeat !== -1 && room.status === 'playing') {
        // Seat becomes a bot so the game continues without the leaver.
        room.seats[mySeat].bot = true;
        pushLog(room, room.seats[mySeat].name + ' left — bot took over');
      } else if (mySeat !== -1) {
        room.seats[mySeat] = null; // waiting / finished: free the seat
      }

      const humansLeft = room.seats.filter((s) => s && !s.bot);
      if (humansLeft.length === 0) {
        // Nobody human remains (bot-only rooms must not linger).
        return { result: ok({ roomId, left: true, deleted: true }), room: null };
      }
      if (room.host === uid) {
        // Migrate host to the next human seat clockwise from the leaver.
        const from = mySeat === -1 ? 0 : mySeat;
        for (let k = 1; k <= 4; k++) {
          const cand = room.seats[(from + k) % 4];
          if (cand && !cand.bot) {
            room.host = cand.uid;
            break;
          }
        }
      }
      return { result: ok({ roomId, left: true, deleted: false }), room };
    });
  }

  async function quickMatch(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const name = cleanName(body.name);
    if (!name) return fail(400, 'Invalid name');

    const rawRooms = await db.get('rooms');
    const candidates = [];
    if (isObj(rawRooms)) {
      for (const roomId of Object.keys(rawRooms)) {
        if (!validRoomId(roomId)) continue;
        const room = normalizeRoom(rawRooms[roomId]);
        if (
          room &&
          room.status === 'waiting' &&
          room.seats.some((s) => !s)
        ) {
          candidates.push({ roomId, room });
        }
      }
    }
    candidates.sort((a, b) => {
      const byFilled = filledCount(b.room) - filledCount(a.room);
      return byFilled !== 0 ? byFilled : b.room.createdAt - a.room.createdAt;
    });

    for (const candidate of candidates) {
      const joined = await joinRoom(uid, { roomId: candidate.roomId, name });
      if (joined.status === 200 && joined.body.seat !== null) {
        return joined;
      }
      if (joined.status === 200 && joined.body.spectator) {
        // Filled between listing and joining: undo the spectate, try next.
        await spectateLeave(uid, { roomId: candidate.roomId });
      }
    }
    const arenaName =
      'Arena ' + String(1000 + Math.floor(Math.random() * 9000));
    return createRoom(uid, { name, roomName: arenaName });
  }

  // ----------------------------------------------------------- lobby control

  async function setReady(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    if (typeof body.ready !== 'boolean') return fail(400, 'Invalid ready flag');

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      const seat = findSeat(room, uid);
      if (seat === -1 || room.seats[seat].bot) {
        return { error: fail(403, 'Only a seated player can set ready') };
      }
      if (room.status !== 'waiting') {
        return { error: fail(409, 'Game already started') };
      }
      room.seats[seat].ready = body.ready;
      return { result: ok({ roomId: body.roomId, seat, ready: body.ready }), room };
    });
  }

  async function addBot(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    if (!validSeat(body.seat)) return fail(400, 'Invalid seat');

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      if (room.host !== uid) return { error: fail(403, 'Host only') };
      if (room.status !== 'waiting') {
        return { error: fail(409, 'Game already started') };
      }
      if (room.seats[body.seat]) return { error: fail(409, 'Seat is taken') };
      room.seats[body.seat] = {
        uid: 'bot-' + body.seat + '-' + body.roomId,
        name: rules.COLORS[body.seat] + ' Bot',
        bot: true,
        ready: true
      };
      pushLog(room, rules.COLORS[body.seat] + ' Bot added');
      return { result: ok({ roomId: body.roomId, seat: body.seat }), room };
    });
  }

  async function removeBot(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    if (!validSeat(body.seat)) return fail(400, 'Invalid seat');

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      if (room.host !== uid) return { error: fail(403, 'Host only') };
      if (room.status !== 'waiting') {
        return { error: fail(409, 'Game already started') };
      }
      const seat = room.seats[body.seat];
      // Only true bot seats: a taken-over human seat (bot:true, real uid)
      // must never be evictable through this endpoint.
      if (!seat || !seat.bot || !isBotSeatUid(seat.uid)) {
        return { error: fail(409, 'That seat is not a bot') };
      }
      room.seats[body.seat] = null;
      return { result: ok({ roomId: body.roomId, seat: body.seat }), room };
    });
  }

  function freshGame(room, t, logLine) {
    room.status = 'playing';
    room.startedAt = t;
    room.state = initialState(firstFilledSeat(room));
    pushLog(room, logLine);
  }

  async function startGame(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const t = now();

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      if (room.host !== uid) return { error: fail(403, 'Host only') };
      if (room.status !== 'waiting') {
        return { error: fail(409, 'Game already started') };
      }
      if (filledCount(room) < 2) {
        return { error: fail(409, 'Need at least 2 players') };
      }
      freshGame(room, t, 'Game started');
      return { result: ok({ roomId: body.roomId, status: 'playing' }), room };
    });
  }

  async function rematch(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const t = now();

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      if (room.host !== uid) return { error: fail(403, 'Host only') };
      if (room.status !== 'finished') {
        return { error: fail(409, 'Game is not finished') };
      }
      if (filledCount(room) < 2) {
        return { error: fail(409, 'Need at least 2 players') };
      }
      freshGame(room, t, 'Rematch');
      return { result: ok({ roomId: body.roomId, status: 'playing' }), room };
    });
  }

  async function spectateJoin(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const name = cleanName(body.name);
    if (!name) return fail(400, 'Invalid name');
    const t = now();

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      if (findSeat(room, uid) !== -1) {
        delete room.spectators[uid];
        return { result: ok(roleBody(body.roomId, room, uid)), room };
      }
      room.spectators[uid] = { name, ts: t };
      return { result: ok(roleBody(body.roomId, room, uid)), room };
    });
  }

  async function spectateLeave(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      if (!room.spectators[uid]) {
        return { result: ok({ roomId: body.roomId, left: false }), noop: true };
      }
      delete room.spectators[uid];
      return { result: ok({ roomId: body.roomId, left: true }), room };
    });
  }

  // ------------------------------------------------------------------- play

  function seatParamOf(body) {
    if (body.seat === undefined || body.seat === null) return undefined;
    return validSeat(body.seat) ? body.seat : null; // null = invalid
  }

  async function roll(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const seatParam = seatParamOf(body);
    if (seatParam === null) return fail(400, 'Invalid seat');
    const t = now();
    const presence =
      seatParam === undefined
        ? {}
        : normalizePresence(await db.get('presence'));

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      if (room.status !== 'playing' || !room.state) {
        return { error: fail(409, 'Game is not playing') };
      }
      if (room.state.winner !== null) {
        return { error: fail(409, 'Game is finished') };
      }
      if (room.state.dice) {
        return { error: fail(409, 'Dice already rolled') };
      }
      const authz = authorizeTurn(room, uid, seatParam, presence, t);
      if (authz.error) return { error: authz.error };
      const value = rollDice();
      room.state.dice = {
        value,
        by: uid,
        seq: room.state.moveSeq,
        ts: t
      };
      if (value === 6) {
        pushLog(room, rules.COLORS[authz.seat] + ' rolled 6');
      }
      // Pass/forfeit resolution is deliberately left to tick(), after
      // clients have had a moment to see the roll.
      return {
        result: ok({
          roomId: body.roomId,
          seat: authz.seat,
          value,
          moveSeq: room.state.moveSeq
        }),
        room
      };
    });
  }

  async function move(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    if (!validPiece(body.piece)) return fail(400, 'Invalid piece');
    if (!Number.isInteger(body.moveSeq) || body.moveSeq < 0) {
      return fail(400, 'Invalid moveSeq');
    }
    const seatParam = seatParamOf(body);
    if (seatParam === null) return fail(400, 'Invalid seat');
    const t = now();
    const presence =
      seatParam === undefined
        ? {}
        : normalizePresence(await db.get('presence'));

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      if (room.status !== 'playing' || !room.state) {
        return { error: fail(409, 'Game is not playing') };
      }
      const state = room.state;
      if (state.winner !== null) {
        return { error: fail(409, 'Game is finished') };
      }
      if (!state.dice) return { error: fail(409, 'Roll first') };
      if (body.moveSeq !== state.moveSeq) {
        return { error: fail(409, 'Stale move, state has moved on') };
      }
      const authz = authorizeTurn(room, uid, seatParam, presence, t);
      if (authz.error) return { error: authz.error };
      // Three 6s forfeit: block the move immediately, not only when tick
      // resolves it, so a fast client cannot spend the third 6.
      if (state.dice.value === 6 && state.sixStreak >= 2) {
        return { error: fail(409, 'Three 6s — turn forfeited') };
      }
      const legal = rules.legalMoves(
        clone(state.pieces),
        authz.seat,
        state.dice.value
      );
      const chosen = legal.find((m) => m.piece === body.piece);
      if (!chosen) return { error: fail(400, 'Illegal move') };
      const diceValue = state.dice.value;
      const winner = applyMoveToRoom(room, authz.seat, chosen, diceValue, t, false);
      return {
        result: ok({
          roomId: body.roomId,
          seat: authz.seat,
          piece: chosen.piece,
          from: chosen.from,
          to: chosen.to,
          captured: clone(chosen.captures || []),
          moveSeq: room.state.moveSeq,
          turn: room.state.turn,
          winner
        }),
        room
      };
    });
  }

  // ------------------------------------------------------------------- tick
  /**
   * tick: the room's housekeeping + clock, callable by any authenticated
   * user (seated, spectator, or passer-by). One transaction applies, in
   * order: reclaim, host migration, takeover, spectator pruning, pass
   * resolution, turn-timer auto-act, and cleanup. If nothing is due it
   * writes nothing and returns acted:false, so clients may tick freely
   * (rate-limited at the endpoint).
   */
  async function tick(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const roomId = body.roomId;
    const t = now();
    const presence = normalizePresence(await db.get('presence'));

    return transactRoom(roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      let acted = false;

      // (1) Reclaim: a taken-over human seat whose player is back in
      // this room. Only the returning player's own tick reclaims them:
      // presence alone is not enough, because a player who explicitly
      // left (seat converted to bot) still has fresh presence in the
      // lobby and must not flip back into a game they left.
      for (let i = 0; i < 4; i++) {
        const seat = room.seats[i];
        if (
          seat &&
          seat.bot &&
          seat.uid === uid &&
          !isBotSeatUid(seat.uid) &&
          isPresent(presence, seat.uid, t)
        ) {
          seat.bot = false;
          acted = true;
          pushLog(room, seat.name + ' reconnected');
        }
      }

      // (2) Host migration: host stale, another human present. Only the
      // host field changes — an in-flight turn is never disturbed.
      if (hostIsStale(room, presence, t)) {
        const candidate = lowestPresentHumanSeat(room, presence, t, awayMs);
        if (candidate !== -1 && room.seats[candidate].uid !== room.host) {
          room.host = room.seats[candidate].uid;
          acted = true;
          pushLog(room, room.seats[candidate].name + ' is now the host');
        }
      }

      // (3) Takeover: a playing human seat absent too long becomes a bot.
      if (room.status === 'playing') {
        for (let i = 0; i < 4; i++) {
          const seat = room.seats[i];
          if (!seat || seat.bot || isBotSeatUid(seat.uid)) continue;
          const age = presenceAge(presence, seat.uid, t);
          if (age === Infinity) {
            // No presence entry: only take over once the game itself is
            // older than the takeover window (first heartbeat grace).
            const since = room.startedAt || room.createdAt;
            if (t - since <= takeoverMs) continue;
          } else if (age <= takeoverMs) {
            continue;
          }
          seat.bot = true;
          acted = true;
          pushLog(room, seat.name + ' disconnected — bot took over');
        }
      }

      // Spectator pruning: entries not refreshed for a while are ghosts.
      for (const specUid of Object.keys(room.spectators)) {
        const ts = room.spectators[specUid].ts;
        if (!ts || ts > t + MAX_CLOCK_SKEW_MS || t - ts > SPECTATOR_PRUNE_MS) {
          delete room.spectators[specUid];
          acted = true;
        }
      }

      if (room.status === 'playing' && room.state && room.state.winner === null) {
        // Defensive repair: turn points at an empty seat.
        if (!room.seats[room.state.turn]) {
          room.state.turn = nextActiveSeat(room, room.state.turn);
          room.state.dice = null;
          room.state.moveSeq += 1;
          room.state.sixStreak = 0;
          acted = true;
        }

        // (4) Pass resolution, once the roll has been visible briefly.
        if (
          room.state.dice &&
          t - room.state.dice.ts > PASS_DELAY_MS &&
          passIsDue(room)
        ) {
          applyPassToRoom(room, t);
          acted = true;
        }

        // (5) Turn timer: auto-act for the current seat. At most twice
        // per tick so a pathological clock cannot loop the function.
        for (let i = 0; i < 2; i++) {
          if (room.status !== 'playing' || !room.state) break;
          if (room.state.winner !== null) break;
          const state = room.state;
          const base = state.dice
            ? state.dice.ts
            : state.lastMove
              ? state.lastMove.ts
              : room.startedAt || room.createdAt;
          if (t <= base + turnMs) break;
          const seat = state.turn;
          if (!room.seats[seat]) break;
          if (!state.dice) {
            state.dice = {
              value: rollDice(),
              by: 'server',
              seq: state.moveSeq,
              ts: t
            };
          }
          if (passIsDue(room)) {
            applyPassToRoom(room, t);
          } else {
            const legal = rules.legalMoves(
              clone(state.pieces),
              seat,
              state.dice.value
            );
            const chosen =
              bot.chooseMove(clone(state.pieces), seat, state.dice.value, legal) ||
              legal[0];
            applyMoveToRoom(room, seat, chosen, state.dice.value, t, true);
          }
          acted = true;
        }
      }

      // (6) Cleanup of abandoned rooms.
      let deleted = false;
      if (room.status === 'waiting' && t - room.createdAt > WAITING_CLEANUP_MS) {
        const anyHumanPresent = room.seats.some(
          (s) => s && !s.bot && isPresent(presence, s.uid, t)
        );
        if (!anyHumanPresent) deleted = true;
      } else if (room.status === 'finished') {
        const finishedAt =
          room.state && room.state.lastMove
            ? room.state.lastMove.ts
            : room.startedAt || room.createdAt;
        if (t - finishedAt > FINISHED_CLEANUP_MS) deleted = true;
      }

      if (deleted) {
        return { result: ok({ roomId, acted: true, deleted: true }), room: null };
      }
      if (!acted) {
        return { result: ok({ roomId, acted: false, deleted: false }), noop: true };
      }
      return { result: ok({ roomId, acted: true, deleted: false }), room };
    });
  }

  return {
    createRoom,
    joinRoom,
    leaveRoom,
    quickMatch,
    setReady,
    addBot,
    removeBot,
    startGame,
    roll,
    move,
    tick,
    rematch,
    spectateJoin,
    spectateLeave
  };
}

let cachedDefaultService = null;

/** Singleton service for the API endpoints (real RTDB via serverDb). */
function getDefaultService() {
  if (cachedDefaultService) return cachedDefaultService;
  const { serverDb } = require('./db');
  cachedDefaultService = createService({ db: serverDb() });
  return cachedDefaultService;
}

module.exports = { createService, getDefaultService, _rollDice };
