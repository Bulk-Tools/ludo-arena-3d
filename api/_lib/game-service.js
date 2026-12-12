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
// Milestone 2: shared pure core — single source of truth with the client.
const gameConfig = require('../../js/core/game-config.js');
const validation = require('../../js/core/validation.js');
const gameEvents = require('../../js/core/events.js');
const progression = require('../../js/core/progression.js');
const replayCore = require('../../js/core/replay.js');
// Kept in sync with package.json by scripts/validate-deploy.js.
const SERVER_VERSION = '3.1.5';

const {
  ROOM_CODE_ALPHABET, ROOM_ID_RE, UID_RE, PLAYER_ID_RE,
  IDEMPOTENCY_KEY_RE, BAD_NAME_CHARS_RE,
  MAX_NAME_LEN, MAX_ROOM_NAME_LEN, MAX_CHAT_LEN, MAX_LOBBY_CHAT_LEN
} = validation;
const { EMOTES, AVATARS, REPORT_REASONS } = gameConfig;
const LOG_CAP = 30;
const PASS_DELAY_MS = 800; // let clients see the roll before a pass lands
const PRESENCE_FRESH_MS = 90000;
const SPECTATOR_PRUNE_MS = 180000;
const WAITING_CLEANUP_MS = 5 * 60 * 1000;
// Milestone 5 room lifecycle (docs/ERRORS.md has the error catalogue;
// cleanup rules are documented in docs/CONTRACTS.md):
// - waiting, nobody present: deleted after WAITING_CLEANUP_MS.
// - waiting, someone present: hard cap WAITING_MAX_MS from creation.
// - playing, no seated human present, no fresh spectator, and no
//   activity for PLAYING_ABANDONED_MS: deleted (stuck-room sweep).
// - finished: deleted FINISHED_CLEANUP_MS after the last move.
const WAITING_MAX_MS = 12 * 60 * 60 * 1000;
const PLAYING_ABANDONED_MS = 30 * 60 * 1000;
const FINISHED_CLEANUP_MS = 30 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const CHAT_CAP = 30;
const LOBBY_CHAT_CAP = 50;
const LOBBY_CHAT_DEDUPE_MS = 10 * 60 * 1000; // identical text, same player
const LOBBY_CHAT_MAX_AGE_MS = 24 * 60 * 60 * 1000; // retention
// Milestone 7 community hardening + Milestone 9 privacy (v2.9.0).
const MAX_FRIENDS = 200;
const MAX_BLOCKED = 200;
const MAX_PENDING_INVITES = 20; // per recipient inbox
const MAX_INVITES_PER_SENDER = 3; // distinct rooms, one sender -> one friend
const INVITE_TTL_MS = 2 * 60 * 1000;
const DM_CAP = 50;
const DM_SLOW_MS = 1500; // per sender, per conversation
const DM_DEDUPE_MS = 10000; // identical text from same sender
const DM_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000; // retention
const ROOM_CHAT_SLOW_MS = 1200; // per uid+room
const REPORT_DEDUPE_MS = 24 * 60 * 60 * 1000; // same reporter+target
const REPORT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // distinct-reporter window
const REPORT_DAILY_CAP = 10; // per reporter profile
// Auto chat-mute tiers by DISTINCT reporters inside REPORT_WINDOW_MS.
// One angry reporter can never mute anyone; see docs/MODERATION.md.
const MUTE_TIERS = [
  { reports: 8, ms: 7 * 24 * 60 * 60 * 1000 },
  { reports: 5, ms: 24 * 60 * 60 * 1000 },
  { reports: 3, ms: 60 * 60 * 1000 }
];
const DEFAULT_PRIVACY = {
  showFriends: true, showBlocked: false, showOnline: true
};
// Milestone 1 (v2.1.0): idempotency + persistent reclaim throttling.
const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;
const IDEMPOTENCY_MAX_RECORDS = 32; // per room, oldest pruned first
const RECLAIM_WINDOW_MS = 10 * 60 * 1000;
const RECLAIM_PER_UID_LIMIT = 5; // failures per uid+room per window
const RECLAIM_GLOBAL_SOFT_LIMIT = 20; // wrong codes throttled (429) beyond this
const RECLAIM_GLOBAL_HARD_LIMIT = 100; // extreme flood: even correct code waits
const filterProfanity = validation.filterProfanity;
const DEFAULT_OPTIONS = gameConfig.DEFAULT_OPTIONS;
const cleanOptions = gameConfig.cleanOptions;
// Stored-room reads keep strict-or-defaults semantics (see game-config.js).
const normalizeOptions = gameConfig.normalizeStoredOptions;

// ------------------------------------------------------------- secrets/hash
function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}
function hashSecret(secret, salt) {
  return sha256Hex(salt + ':' + secret);
}
function secretMatches(secret, salt, expectedHash) {
  if (typeof secret !== 'string' || !secret || !salt || !expectedHash) return false;
  const actual = Buffer.from(hashSecret(secret, salt), 'utf8');
  const expected = Buffer.from(String(expectedHash), 'utf8');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function randomCode(len) {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
  }
  return out;
}

// ------------------------------------------------------- rating / XP / badges
// Milestone 8 (v2.8.0): rating/season/anti-farming maths lives in the
// shared pure core (js/core/progression.js) so client + server agree.
function ratingDelta(winnerRating, avgOpponentRating) {
  return progression.ratingGain(winnerRating, avgOpponentRating);
}
/** Apply season rollover to a profile in place; true if it changed. */
function applySeasonRollover(profile, t) {
  const key = progression.seasonKey(t);
  if (!profile.season || !profile.season.key) {
    profile.season = { key, wins: 0, played: 0, rating: profile.rating };
    return true;
  }
  if (profile.season.key === key) return false;
  const elapsed = progression.seasonsBetween(profile.season.key, key);
  profile.rating = progression.softResetRating(profile.rating, elapsed);
  profile.season = { key, wins: 0, played: 0, rating: profile.rating };
  return true;
}
function levelForXp(xp) {
  return Math.floor(Math.sqrt(Math.max(0, xp) / 100)) + 1;
}
const ACHIEVEMENTS = [
  { id: 'first-win', test: (p) => p.stats.won >= 1 },
  { id: 'wins-10', test: (p) => p.stats.won >= 10 },
  { id: 'wins-50', test: (p) => p.stats.won >= 50 },
  { id: 'games-10', test: (p) => p.stats.played >= 10 },
  { id: 'games-50', test: (p) => p.stats.played >= 50 },
  { id: 'captures-100', test: (p) => p.stats.captures >= 100 },
  { id: 'captures-500', test: (p) => p.stats.captures >= 500 },
  { id: 'sixes-100', test: (p) => p.stats.sixes >= 100 },
  { id: 'streak-3', test: (p) => p.streak >= 3 },
  { id: 'streak-7', test: (p) => p.streak >= 7 },
  { id: 'rating-1100', test: (p) => p.rating >= 1100 },
  { id: 'rating-1300', test: (p) => p.rating >= 1300 },
  // Milestone 8 expansion: team wins, capture/win/game milestones,
  // win streaks (consecutive wins, distinct from the day streak).
  { id: 'team-win-1', test: (p) => (p.stats.teamWon || 0) >= 1 },
  { id: 'team-wins-10', test: (p) => (p.stats.teamWon || 0) >= 10 },
  { id: 'wins-100', test: (p) => p.stats.won >= 100 },
  { id: 'games-100', test: (p) => p.stats.played >= 100 },
  { id: 'captures-1000', test: (p) => p.stats.captures >= 1000 },
  { id: 'win-streak-3', test: (p) => (p.stats.bestWinStreak || 0) >= 3 },
  { id: 'win-streak-5', test: (p) => (p.stats.bestWinStreak || 0) >= 5 },
  { id: 'rating-1500', test: (p) => p.rating >= 1500 }
];
function isoWeekKey(t) {
  const d = new Date(t);
  const day = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - day + 3);
  const firstThursday = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const fday = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - fday + 3);
  const week = 1 + Math.round((d - firstThursday) / (7 * 24 * 3600 * 1000));
  return d.getUTCFullYear() + '-W' + String(week).padStart(2, '0');
}
function utcDayKey(t) {
  return new Date(t).toISOString().slice(0, 10);
}

/** Server dice: uniform 1..6 from the OS CSPRNG. Exported for tests. */
function _rollDice() {
  return crypto.randomInt(1, 7);
}

// ------------------------------------------------------------------ results

function ok(extra) {
  return { status: 200, body: Object.assign({ ok: true }, extra || {}) };
}
/**
 * Structured errors: every failure body is { ok:false, error, code }.
 * `error` stays human-readable for existing clients; `code` is the stable
 * machine-readable reason new clients branch on.
 */
const ERROR_CODES = {
  400: 'invalid_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  429: 'rate_limited',
  500: 'server_error'
};
// Specific stable codes for user-facing failures (Milestone 5 error
// catalogue, docs/ERRORS.md). Clients map these to localised messages;
// anything unmapped falls back to the generic per-status code above.
const MESSAGE_CODES = {
  'Room not found': 'room_not_found',
  'Not your turn': 'not_your_turn',
  "Not that seat's turn": 'not_your_turn',
  'Cannot act for another player': 'forbidden',
  'Only a seated player can drive a bot': 'forbidden',
  'Only the host can drive a bot right now': 'forbidden',
  'Host only': 'host_only',
  'Illegal move': 'illegal_move',
  'Stale move, state has moved on': 'stale_move',
  'Dice already rolled': 'dice_already_rolled',
  'Roll first': 'roll_first',
  'Game is not playing': 'game_not_playing',
  'Game is finished': 'game_finished',
  'Game already started': 'game_already_started',
  'Game is not finished': 'game_not_finished',
  'Need at least 2 players': 'need_two_players',
  'Need 4 players for 2v2': 'need_four_players',
  'Seat is taken': 'seat_taken',
  'Turn seat is empty': 'turn_seat_empty',
  'Invalid rejoin code': 'invalid_rejoin_code',
  'Rejoin code needed': 'invalid_rejoin_code',
  'That rejoin code does not match this room': 'invalid_rejoin_code',
  'Invalid room code': 'invalid_room_code',
  'Invalid name': 'invalid_name',
  'Invalid profile': 'invalid_profile',
  'Join the room to chat': 'join_to_chat',
  'The host muted you in this room': 'muted',
  'Slow mode: wait a few seconds': 'rate_limited',
  'Invite expired': 'invite_expired',
  'Chat is muted for a while': 'chat_muted',
  'This room is not available': 'blocked_room',
  'Friend list is full': 'friend_list_full',
  'Block list is full': 'block_list_full',
  'Too many invites': 'invite_limit',
  'Player not found': 'player_not_found',
  'Profile not found': 'player_not_found',
  'No player with that code': 'player_not_found',
  'Recovery request not found': 'recovery_not_found',
  'Seat is not available for recovery': 'recovery_unavailable',
  'Recovery not approved yet': 'recovery_pending',
  'Recovery was declined': 'recovery_declined',
  'Replay not found': 'replay_not_found',
  'Replay has expired': 'replay_expired',
  'Invalid replay code': 'replay_not_found'
};
function fail(status, error, code, extra) {
  return {
    status,
    body: Object.assign({
      ok: false, error,
      code: code || MESSAGE_CODES[error] || ERROR_CODES[status] || 'error'
    }, extra || {})
  };
}

// --------------------------------------------------------------- validation
// Shared validators (js/core/validation.js) — same code the client uses.
const {
  isObj, payloadOf, validUid, cleanName, cleanRoomName,
  validRoomId, validSeat, validPiece, cleanIdempotencyKey
} = validation;
function idempotencyRecordId(uid, action, key) {
  return sha256Hex(uid + '|' + action + '|' + key);
}
/** Bounded, expiring idempotency records stored on the room. */
function normalizeIdempotency(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const id of Object.keys(raw)) {
    const rec = raw[id];
    if (!/^[a-f0-9]{64}$/.test(id) || !isObj(rec)) continue;
    if (!isObj(rec.result) || typeof rec.fingerprint !== 'string') continue;
    out[id] = {
      fingerprint: rec.fingerprint.slice(0, 128),
      result: clone(rec.result),
      expiresAt: toInt(rec.expiresAt, 0)
    };
  }
  return out;
}
function pruneIdempotency(room, t) {
  if (!isObj(room.idem)) room.idem = {};
  for (const id of Object.keys(room.idem)) {
    if (room.idem[id].expiresAt <= t) delete room.idem[id];
  }
  const ids = Object.keys(room.idem);
  if (ids.length > IDEMPOTENCY_MAX_RECORDS) {
    ids
      .sort((a, b) => room.idem[a].expiresAt - room.idem[b].expiresAt)
      .slice(0, ids.length - IDEMPOTENCY_MAX_RECORDS)
      .forEach((id) => { delete room.idem[id]; });
  }
}
/**
 * Inside a room transaction: if this (uid, action, key) already
 * committed, return the stored outcome (original result, no re-apply).
 * Same key with a different request fingerprint is a client bug: 409.
 * Returns null when there is nothing to replay.
 */
function idempotentReplay(room, uid, action, key, fingerprint, t) {
  if (!key) return null;
  pruneIdempotency(room, t);
  const rec = room.idem[idempotencyRecordId(uid, action, key)];
  if (!rec) return null;
  if (rec.fingerprint !== fingerprint) {
    return {
      error: fail(409, 'Idempotency key reused for a different request',
        'idempotency_conflict')
    };
  }
  const body = clone(rec.result);
  body.idempotentReplay = true;
  return { result: { status: 200, body }, noop: true };
}
function storeIdempotent(room, uid, action, key, fingerprint, resultBody, t) {
  if (!key) return;
  pruneIdempotency(room, t);
  room.idem[idempotencyRecordId(uid, action, key)] = {
    fingerprint,
    result: clone(resultBody),
    expiresAt: t + IDEMPOTENCY_TTL_MS
  };
  pruneIdempotency(room, t);
}

// ------------------------------------------------------------ normalization
// Firebase drops nulls and may return arrays as numeric-key objects, so
// every read is normalized to the canonical shape before any logic runs.

const { clone, toInt, toArray } = validation;
function normalizePieces(raw, count) {
  const perPlayer = [2, 3, 4].includes(count) ? count : 4;
  const rows = toArray(raw);
  const out = [];
  for (let s = 0; s < 4; s++) {
    const row = toArray(rows[s]);
    const r = [];
    for (let p = 0; p < perPlayer; p++) {
      const pos = toInt(row[p], -1);
      r.push(pos >= -1 && pos <= 56 ? pos : -1);
    }
    out.push(r);
  }
  return out;
}
function normalizeSeat(raw) {
  if (!isObj(raw) || typeof raw.uid !== 'string' || !raw.uid) return null;
  const seat = {
    uid: raw.uid,
    name: typeof raw.name === 'string' ? raw.name.slice(0, MAX_NAME_LEN) : '',
    bot: !!raw.bot,
    ready: !!raw.ready
  };
  if (typeof raw.pid === 'string' && PLAYER_ID_RE.test(raw.pid)) seat.pid = raw.pid;
  if (typeof raw.flag === 'string' && /^[A-Z]{2}$/.test(raw.flag)) seat.flag = raw.flag;
  if (Number.isInteger(raw.level) && raw.level >= 1 && raw.level <= 999) seat.level = raw.level;
  if (Number.isInteger(raw.rating) && raw.rating >= 100 && raw.rating <= 4000) seat.rating = raw.rating;
  return seat;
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
  return gameEvents.normalizeLog(raw, LOG_CAP);
}
function normalizeState(raw, options) {
  if (!isObj(raw)) return null;
  let dice = null;
  if (isObj(raw.dice)) {
    const value = toInt(raw.dice.value, 0);
    if (value >= 1 && value <= 6) {
      dice = {
        value,
        // Seat index only (v2.9.0 minimisation): legacy rooms stored
        // the roller's uid here; it is dropped on read, never re-served.
        by: Number.isInteger(raw.dice.by) && raw.dice.by >= 0 &&
          raw.dice.by <= 3 ? raw.dice.by : null,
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
    if (Number.isInteger(raw.lastMove.controllerSeat) &&
        raw.lastMove.controllerSeat >= 0 && raw.lastMove.controllerSeat <= 3 &&
        raw.lastMove.controllerSeat !== lastMove.seat) {
      lastMove.controllerSeat = raw.lastMove.controllerSeat;
    }
    if (raw.lastMove.forfeit) lastMove.forfeit = true;
    if (raw.lastMove.pass) lastMove.pass = true;
    if (raw.lastMove.auto) lastMove.auto = true;
  }
  const turn = toInt(raw.turn, 0);
  const statsRaw = isObj(raw.stats) ? raw.stats : {};
  const statRow = (v) => {
    const arr = toArray(v);
    return [0, 1, 2, 3].map((i) => Math.max(0, toInt(arr[i], 0)));
  };
  return {
    turn: turn >= 0 && turn <= 3 ? turn : 0,
    dice,
    pieces: normalizePieces(raw.pieces, options && options.piecesPerPlayer),
    stats: {
      captures: statRow(statsRaw.captures),
      sixes: statRow(statsRaw.sixes),
      forfeits: statRow(statsRaw.forfeits)
    },
    moveSeq: Math.max(0, toInt(raw.moveSeq, 0)),
    winner:
      raw.winner === null || raw.winner === undefined
        ? null
        : toInt(raw.winner, null),
    // 2v2: winning team 0|1 (winner stays the final mover's seat).
    winningTeam: raw.winningTeam === 0 || raw.winningTeam === 1
      ? raw.winningTeam : null,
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
  const options = normalizeOptions(raw.options);
  const chat = toArray(raw.chat)
    .filter(isObj)
    .slice(-CHAT_CAP)
    .map((m) => {
      const seat = Number.isInteger(m.seat) && m.seat >= 0 && m.seat <= 3
        ? m.seat : null;
      const entry = {
        // No uid in public chat (v2.9.0): pid (profile id, already
        // public on the seat) is enough for block/report; legacy
        // uid fields are stripped on read.
        pid: typeof m.pid === 'string' && PLAYER_ID_RE.test(m.pid)
          ? m.pid : null,
        name: typeof m.name === 'string' ? m.name.slice(0, MAX_NAME_LEN) : '',
        seat,
        // Server-derived role tag (Saud 12 Dec 14:33): preserved across
        // transactions, but re-validated so a stored value can never
        // claim 'player' without a seat, or vice versa.
        role: seat === null ? 'spectator' : 'player',
        host: m.host === true && seat !== null,
        ts: toInt(m.ts, 0)
      };
      // 2v2 team tag derived from seat + room options, never trusted
      // from storage: a forged team value is recomputed or dropped.
      if (seat !== null && options.teamMode) entry.team = seat % 2;
      if (typeof m.id === 'string' && /^[0-9a-f]{16}$/.test(m.id)) {
        entry.id = m.id;
      }
      if (typeof m.text === 'string') entry.text = m.text.slice(0, MAX_CHAT_LEN);
      if (typeof m.emote === 'string' && EMOTES.includes(m.emote)) entry.emote = m.emote;
      return entry;
    })
    .filter((m) => m.text || m.emote);
  // Host mutes are keyed by SEAT (v2.9.0), never by uid, so the
  // public room node carries no mute uid set. Legacy uid-keyed
  // mutes convert via the seat that uid occupies.
  const seats = normalizeSeats(raw.seats);
  const muted = {};
  if (isObj(raw.muted)) {
    for (const key of Object.keys(raw.muted)) {
      if (!raw.muted[key]) continue;
      if (/^[0-3]$/.test(key)) muted[key] = true;
      else if (UID_RE.test(key)) {
        const seatIdx = seats.findIndex((st) => st && st.uid === key);
        if (seatIdx !== -1) muted[String(seatIdx)] = true;
      }
    }
  }
  return {
    name: typeof raw.name === 'string' ? raw.name.slice(0, MAX_ROOM_NAME_LEN) : '',
    host: typeof raw.host === 'string' ? raw.host : null,
    options,
    chat,
    muted,
    resultRecorded: !!raw.resultRecorded,
    // Public once the game is finished: the unguessable replay id is
    // the share link (participants + link holders can watch).
    replayId: typeof raw.replayId === 'string' &&
      replayCore.REPLAY_ID_RE.test(raw.replayId) ? raw.replayId : null,
    // Bounded copy: only seat-indexed numeric summaries are ever stored.
    resultSummary: isObj(raw.resultSummary)
      ? clone(Object.fromEntries(
          Object.entries(raw.resultSummary)
            .filter(([k, v]) => /^[0-3]$/.test(k) && isObj(v))
            .map(([k, v]) => [k, {
              xpGain: toInt(v.xpGain, 0),
              ratingDelta: toInt(v.ratingDelta, 0),
              ranked: v.ranked === true,
              achievements: toArray(v.achievements)
                .filter((a) => typeof a === 'string')
                .slice(0, 16)
            }])
        ))
      : null,
    idem: normalizeIdempotency(raw.idem),
    status:
      raw.status === 'playing' || raw.status === 'finished'
        ? raw.status
        : 'waiting',
    createdAt: toInt(raw.createdAt, 0),
    startedAt: raw.startedAt == null ? null : toInt(raw.startedAt, 0),
    seats,
    spectators,
    state: normalizeState(raw.state, options),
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
    options: clone(room.options || DEFAULT_OPTIONS),
    chat: clone(room.chat || []),
    muted: clone(room.muted || {}),
    resultRecorded: !!room.resultRecorded,
    replayId: room.replayId || null,
    resultSummary: room.resultSummary ? clone(room.resultSummary) : null,
    idem: clone(room.idem || {}),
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
        if (typeof entry.pid === 'string' && PLAYER_ID_RE.test(entry.pid)) {
          out[uid].pid = entry.pid;
        }
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ helpers

function initialState(turn, options) {
  const perPlayer = options && [2, 3, 4].includes(options.piecesPerPlayer)
    ? options.piecesPerPlayer
    : 4;
  const row = () => Array.from({ length: perPlayer }, () => -1);
  return {
    turn,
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
function pushLog(room, event) {
  // Structured, language-neutral events (M6); clients localise.
  // A timeout resolved by two drivers must not double-log (play-test J).
  const last = room.log[room.log.length - 1];
  if (gameEvents.isTimeout(event) && last &&
      gameEvents.key(last) === gameEvents.key(event)) return;
  room.log = room.log.concat([event]).slice(-LOG_CAP);
}
const ev = gameEvents.make;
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
  function applyMoveToRoom(room, turnSeat, moveSeat, move, diceValue, t, auto, sink) {
    const state = room.state;
    const teamMode = !!(room.options && room.options.teamMode);
    state.pieces = rules.applyMove(clone(state.pieces), moveSeat, move);
    // Solo: seat wins by finishing. 2v2: only the TEAM wins, when both
    // teammates are home; `winner` keeps the final mover's seat for
    // compatibility and `winningTeam` carries the team result.
    const winTeam = teamMode
      ? rules.winningTeam(clone(state.pieces), room.options) : null;
    const winner = teamMode
      ? (winTeam !== null ? moveSeat : null)
      : (rules.isWinner(clone(state.pieces), moveSeat) ? moveSeat : null);
    const extra =
      winner === null && rules.extraTurnEarned(diceValue, move, room.options);
    if (move.captures && move.captures.length > 0) {
      state.stats.captures[moveSeat] += move.captures.length;
    }
    state.winner = winner;
    state.winningTeam = winTeam;
    if (sink) {
      sink.push(replayCore.makeEvent({
        q: state.moveSeq, s: turnSeat, d: diceValue, p: move.piece,
        m: moveSeat, f: move.from, t: move.to,
        c: (move.captures || []).map((c) => [c.seat, c.piece]),
        a: !!auto, pieces: state.pieces,
        turn: winner !== null || extra
          ? turnSeat : nextActiveSeat(room, turnSeat),
        w: winner, wt: winTeam
      }, room.options && room.options.piecesPerPlayer));
    }
    state.turn = winner !== null || extra
      ? turnSeat : nextActiveSeat(room, turnSeat);
    state.dice = null;
    state.moveSeq += 1;
    state.sixStreak = diceValue === 6 ? state.sixStreak + 1 : 0;
    state.lastMove = {
      seat: moveSeat,
      piece: move.piece,
      from: move.from,
      to: move.to,
      captured: clone(move.captures || []),
      ts: t
    };
    if (moveSeat !== turnSeat) state.lastMove.controllerSeat = turnSeat;
    if (auto) state.lastMove.auto = true;
    if (auto) {
      pushLog(room, ev('timeoutAuto', { s: turnSeat }));
    }
    if (winner !== null) {
      room.status = 'finished';
      if (teamMode) {
        pushLog(room, ev('teamWon', { s: moveSeat, team: winTeam }));
      } else {
        pushLog(room, ev('won', { s: moveSeat }));
      }
    } else if (teamMode && rules.seatFinished(clone(state.pieces), moveSeat)) {
      // One teammate home: their turns now move the teammate's pieces.
      pushLog(room, ev('seatFinished', { s: moveSeat, team: moveSeat % 2 }));
    } else if (move.captures && move.captures.length > 0) {
      pushLog(room, ev('captured', { s: moveSeat, v: move.captures.map((c) => c.seat) }));
    } else if (move.reachesHome) {
      pushLog(room, ev('reachedHome', { s: moveSeat }));
    } else if (move.leavesBase) {
      pushLog(room, ev('enteredTrack', { s: moveSeat }));
    } else {
      pushLog(room, ev('moved', { s: moveSeat }));
    }
    return winner;
  }

  /** Resolve a rolled-but-unplayable turn (three 6s / no legal move). */
  function applyPassToRoom(room, t, auto, sink) {
    const state = room.state;
    const seat = state.turn;
    const diceValue = state.dice.value;
    const sixBonus = !room.options || room.options.sixBonus !== false;
    const forfeit = sixBonus && diceValue === 6 && state.sixStreak >= 2;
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
    if (auto) lastMove.auto = true;
    if (sink) {
      sink.push(replayCore.makeEvent({
        q: state.moveSeq, s: seat, d: diceValue, p: -1, m: seat,
        f: -1, t: -1, c: [], a: !!auto, pieces: state.pieces,
        turn: forfeit || !(diceValue === 6 && sixBonus)
          ? nextActiveSeat(room, seat) : seat,
        w: null, wt: null
      }, room.options && room.options.piecesPerPlayer));
    }
    state.lastMove = lastMove;
    state.dice = null;
    state.moveSeq += 1;
    if (auto) {
      pushLog(room, ev('timeout', { s: seat }));
    }
    if (forfeit) {
      state.turn = nextActiveSeat(room, seat);
      state.sixStreak = 0;
      state.stats.forfeits[seat] += 1;
      pushLog(room, ev('threeSixes', { s: seat }));
    } else if (diceValue === 6 && sixBonus) {
      state.sixStreak += 1; // same seat rolls again
      pushLog(room, ev('noMoveRollAgain', { s: seat }));
    } else {
      state.turn = nextActiveSeat(room, seat);
      state.sixStreak = 0;
      pushLog(room, ev('noMove', { s: seat }));
    }
  }

  function passIsDue(room) {
    const state = room.state;
    if (!state || !state.dice || state.winner !== null) return false;
    const sixBonus = !room.options || room.options.sixBonus !== false;
    if (sixBonus && state.dice.value === 6 && state.sixStreak >= 2) return true;
    return (
      rules.legalMovesForTurn(clone(state.pieces), state.turn, state.dice.value, room.options)
        .length === 0
    );
  }

  // ------------------------------------------------- profile / rejoin secrets
  // Secrets live OUTSIDE rooms/ (publicly readable): secrets/rooms/{id}/{seat}
  // and secrets/players/{playerId}, hashed with a per-entry salt. They are
  // written only after the room transaction commits (transact fn may rerun).
  async function issueRejoin(roomId, seat, uid) {
    try {
      const token = crypto.randomBytes(24).toString('base64url');
      const code = randomCode(8);
      const salt = crypto.randomBytes(16).toString('hex');
      await db.put('secrets/rooms/' + roomId + '/' + seat, {
        tokenHash: hashSecret(token, salt),
        codeHash: hashSecret(code, salt),
        salt,
        uid,
        updatedAt: now()
      });
      return { rejoinToken: token, rejoinCode: code };
    } catch (err) {
      // Rules not yet published for secrets/: seat still works, rejoin
      // becomes available once the parent publishes database.rules.json.
      return null;
    }
  }
  async function attachRejoin(result, roomId, uid) {
    if (result && result.status === 200 && result.body &&
        Number.isInteger(result.body.seat)) {
      const issued = await issueRejoin(roomId, result.body.seat, uid);
      if (issued) Object.assign(result.body, issued);
    }
    return result;
  }
  function normalizePrivacy(raw) {
    const out = Object.assign({}, DEFAULT_PRIVACY);
    if (isObj(raw)) {
      for (const key of Object.keys(DEFAULT_PRIVACY)) {
        if (typeof raw[key] === 'boolean') out[key] = raw[key];
      }
    }
    return out;
  }
  function pidMap(raw, cap) {
    const out = {};
    if (isObj(raw)) {
      for (const pid of Object.keys(raw)) {
        if (PLAYER_ID_RE.test(pid) && raw[pid]) out[pid] = true;
        if (Object.keys(out).length >= cap) break;
      }
    }
    return out;
  }
  /**
   * Social record (Milestone 7/9, v2.9.0): friends, blocked, privacy
   * and activity days live ONLY in secrets/social/{pid} (server-only
   * read/write). Legacy profiles stored friends/blocked/lastSeen/
   * lastPlayedDay in the public players/ node; those fields are read
   * here for migration and stripped from the public node on the next
   * profile write (claim-profile runs on every app start).
   */
  function normalizeSocial(raw, legacyRaw) {
    const src = isObj(raw) ? raw : {};
    const legacy = isObj(legacyRaw) ? legacyRaw : {};
    return {
      friends: pidMap(isObj(src.friends) ? src.friends : legacy.friends,
        MAX_FRIENDS),
      blocked: pidMap(isObj(src.blocked) ? src.blocked : legacy.blocked,
        MAX_BLOCKED),
      privacy: normalizePrivacy(src.privacy),
      lastPlayedDay: typeof src.lastPlayedDay === 'string'
        ? src.lastPlayedDay
        : (typeof legacy.lastPlayedDay === 'string'
          ? legacy.lastPlayedDay : ''),
      lastSeen: toInt(src.lastSeen, toInt(legacy.lastSeen, 0))
    };
  }
  function socialRecord(profile, t) {
    return {
      friends: clone(profile.friends),
      blocked: clone(profile.blocked),
      privacy: clone(profile.privacy),
      lastPlayedDay: profile.lastPlayedDay,
      lastSeen: profile.lastSeen,
      updatedAt: t
    };
  }
  /** Public players/ shape: never friends/blocked/privacy/activity. */
  function publicProfile(profile) {
    const stored = clone(profile);
    delete stored.playerId;
    delete stored.friends;
    delete stored.blocked;
    delete stored.privacy;
    delete stored.lastPlayedDay;
    delete stored.lastSeen;
    return stored;
  }
  function normalizeProfile(raw, playerId, socialRaw) {
    if (!isObj(raw)) return null;
    const stats = isObj(raw.stats) ? raw.stats : {};
    const social = normalizeSocial(socialRaw, raw);
    const friends = social.friends;
    const blocked = social.blocked;
    return {
      playerId,
      name: typeof raw.name === 'string' ? raw.name.slice(0, MAX_NAME_LEN) : '',
      avatar: AVATARS.includes(raw.avatar) ? raw.avatar : 'star',
      flag: typeof raw.flag === 'string' && /^[A-Z]{2}$/.test(raw.flag) ? raw.flag : '',
      xp: Math.max(0, toInt(raw.xp, 0)),
      level: Math.max(1, toInt(raw.level, 1)),
      rating: Math.min(4000, Math.max(100, toInt(raw.rating, 1000))),
      stats: {
        played: Math.max(0, toInt(stats.played, 0)),
        won: Math.max(0, toInt(stats.won, 0)),
        captures: Math.max(0, toInt(stats.captures, 0)),
        sixes: Math.max(0, toInt(stats.sixes, 0)),
        teamPlayed: Math.max(0, toInt(stats.teamPlayed, 0)),
        teamWon: Math.max(0, toInt(stats.teamWon, 0)),
        winStreak: Math.max(0, toInt(stats.winStreak, 0)),
        bestWinStreak: Math.max(0, toInt(stats.bestWinStreak, 0))
      },
      // Milestone 8: current-season record + ranked eligibility counts.
      // Integrity detail (opponent history, flags) is server-only in
      // secrets/integrity and never part of this public profile.
      season: isObj(raw.season) && /^\d{4}-\d{2}$/.test(String(raw.season.key || ''))
        ? {
            key: String(raw.season.key),
            wins: Math.max(0, toInt(raw.season.wins, 0)),
            played: Math.max(0, toInt(raw.season.played, 0)),
            rating: progression.clampRating(toInt(raw.season.rating, 1000))
          }
        : { key: '', wins: 0, played: 0, rating: 1000 },
      ranked: isObj(raw.ranked)
        ? {
            games: Math.max(0, toInt(raw.ranked.games, 0)),
            opponents: Math.max(0, toInt(raw.ranked.opponents, 0))
          }
        : { games: 0, opponents: 0 },
      weekly: isObj(raw.weekly)
        ? { week: String(raw.weekly.week || ''), wins: Math.max(0, toInt(raw.weekly.wins, 0)) }
        : { week: '', wins: 0 },
      streak: Math.max(0, toInt(raw.streak, 0)),
      lastPlayedDay: social.lastPlayedDay,
      achievements: toArray(raw.achievements).filter((a) => typeof a === 'string'),
      friends,
      blocked,
      privacy: social.privacy,
      createdAt: toInt(raw.createdAt, 0),
      lastSeen: social.lastSeen
    };
  }
  async function loadSocialRaw(playerId) {
    try {
      return await db.get('secrets/social/' + playerId);
    } catch (err) {
      return null; // rules not yet published: legacy fields still read
    }
  }
  /** Merged profile for a pid without token proof (server-internal). */
  async function loadProfile(playerId) {
    const raw = await db.get('players/' + playerId);
    if (!isObj(raw)) return null;
    return normalizeProfile(raw, playerId, await loadSocialRaw(playerId));
  }
  /** Verify playerId+profileToken. Returns profile, or null. */
  async function verifyProfile(playerId, token) {
    if (typeof playerId !== 'string' || !PLAYER_ID_RE.test(playerId)) return null;
    if (typeof token !== 'string' || token.length < 16 || token.length > 128) return null;
    const secret = await db.get('secrets/players/' + playerId);
    if (!isObj(secret) || !secretMatches(token, secret.salt, secret.tokenHash)) return null;
    return loadProfile(playerId);
  }
  /**
   * Optional profile on seat-taking intents. No playerId -> guest (null).
   * playerId present but token wrong -> { error } (impersonation refused).
   */
  async function profileForSeat(body) {
    if (body.playerId === undefined || body.playerId === null) return { profile: null };
    const profile = await verifyProfile(body.playerId, body.profileToken);
    if (!profile) return { error: fail(403, 'Invalid profile') };
    return { profile };
  }
  function seatProfileFields(profile) {
    if (!profile) return {};
    const fields = { pid: profile.playerId, level: profile.level, rating: profile.rating };
    if (profile.flag) fields.flag = profile.flag;
    return fields;
  }

  /**
   * Block consistency (Milestone 7): a profile holder cannot join
   * or spectate a room where a seated profile is in a block
   * relationship with them (either direction), and Quick Match
   * never seats them together. Generic error: who blocked whom is
   * never revealed. Guests without a profile cannot be checked —
   * documented residual (docs/THREAT-MODEL.md); their chat is still
   * filtered for blockers client-side and host-mutable.
   */
  async function roomBlockedFor(room, profile) {
    if (!room || !profile) return false;
    for (const seat of room.seats) {
      if (!seat || !seat.pid || seat.pid === profile.playerId) continue;
      if (profile.blocked[seat.pid]) return true;
      const other = await loadProfile(seat.pid);
      if (other && other.blocked[profile.playerId]) return true;
    }
    return false;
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
    const roomOptions = cleanOptions(body.options);
    if (!roomOptions) return fail(400, 'Invalid room options');
    const prof = await profileForSeat(body);
    if (prof.error) return prof.error;
    const t = now();

    for (let attempt = 0; attempt < 12; attempt++) {
      let code = '';
      for (let i = 0; i < 6; i++) {
        code += ROOM_CODE_ALPHABET[crypto.randomInt(0, ROOM_CODE_ALPHABET.length)];
      }
      const room = {
        name: roomName,
        host: uid,
        options: roomOptions,
        chat: [],
        resultRecorded: false,
        resultSummary: null,
        status: 'waiting',
        createdAt: t,
        startedAt: null,
        seats: [
          Object.assign({ uid, name, bot: false, ready: true }, seatProfileFields(prof.profile)),
          null,
          null,
          null
        ],
        spectators: {},
        state: null,
        log: [ev('roomCreated')]
      };
      const res = await db.transact('rooms/' + code, (raw) =>
        normalizeRoom(raw) ? undefined : serializeRoom(room)
      );
      if (res.committed) {
        return attachRejoin(
          ok(Object.assign(roleBody(code, room, uid), { name: roomName })),
          code, uid
        );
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
    const prof = await profileForSeat(body);
    if (prof.error) return prof.error;
    const t = now();
    if (prof.profile) {
      const existingRoom = normalizeRoom(await db.get('rooms/' + roomId));
      if (existingRoom && findSeat(existingRoom, uid) === -1 &&
          await roomBlockedFor(existingRoom, prof.profile)) {
        return fail(403, 'This room is not available');
      }
    }

    const joined = await transactRoom(roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      const existing = findSeat(room, uid);
      if (existing !== -1) {
        // Reclaim my seat (also after a bot takeover).
        room.seats[existing].bot = false;
        room.seats[existing].name = name;
        Object.assign(room.seats[existing], seatProfileFields(prof.profile));
        delete room.spectators[uid];
        return { result: ok(roleBody(roomId, room, uid)), room };
      }
      if (room.status === 'waiting') {
        for (let i = 0; i < 4; i++) {
          if (!room.seats[i]) {
            room.seats[i] = Object.assign(
              { uid, name, bot: false, ready: false },
              seatProfileFields(prof.profile)
            );
            delete room.spectators[uid];
            pushLog(room, ev('joined', { name }));
            return { result: ok(roleBody(roomId, room, uid)), room };
          }
        }
      }
      // Playing, finished, or full: spectate.
      room.spectators[uid] = { name, ts: t };
      return { result: ok(roleBody(roomId, room, uid)), room };
    });
    return attachRejoin(joined, roomId, uid);
  }

  async function leaveRoom(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const roomId = body.roomId;

    const left = await transactRoom(roomId, (room) => {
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
        pushLog(room, ev('leftBot', { name: room.seats[mySeat].name }));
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
    if (left.body && left.body.deleted) {
      try { await db.remove('secrets/rooms/' + roomId); } catch (err) { /* best effort */ }
      try { await db.remove('secrets/reclaimAttempts/' + roomId); } catch (err) { /* best effort */ }
      try { await db.remove('secrets/idempotency/' + roomId); } catch (err) { /* best effort */ }
    }
    return left;
  }

  async function quickMatch(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const name = cleanName(body.name);
    if (!name) return fail(400, 'Invalid name');
    const prof = await profileForSeat(body);
    if (prof.error) return prof.error;
    // 2v2 preference: only ever matched into the requested mode; a
    // solo quick match never lands in a team room and vice versa.
    const wantTeam = body.teamMode === true;
    const myRating = prof.profile ? prof.profile.rating : 1000;

    const rawRooms = await db.get('rooms');
    const candidates = [];
    if (isObj(rawRooms)) {
      for (const roomId of Object.keys(rawRooms)) {
        if (!validRoomId(roomId)) continue;
        const room = normalizeRoom(rawRooms[roomId]);
        if (
          room &&
          room.status === 'waiting' &&
          !(room.options && room.options.private) &&
          !!(room.options && room.options.teamMode) === wantTeam &&
          room.seats.some((s) => !s)
        ) {
          candidates.push({ roomId, room });
        }
      }
    }
    // Ranked matchmaking quality (Milestone 8): rating-band preference
    // that widens with wait time. Team/solo separation above is absolute.
    // While a close match may still appear we ask the client to wait and
    // retry instead of dropping the player into a far-off room; after
    // MATCH_WAIT_MAX_MS we fall back to the nearest room (or a fresh
    // arena) and say so via matchQuality so the UI can explain.
    const waitMs = Math.max(0, Math.min(toInt(body.waitMs, 0), 120000));
    const band = progression.matchBand(waitMs);
    const avgRating = (room) => {
      const rated = room.seats.filter((s) => s && s.rating && !s.bot);
      if (!rated.length) return 1000;
      return rated.reduce((sum, s) => sum + s.rating, 0) / rated.length;
    };
    if (prof.profile) {
      const allowed = [];
      for (const c of candidates.slice(0, 20)) {
        if (!await roomBlockedFor(c.room, prof.profile)) allowed.push(c);
      }
      candidates.length = 0;
      candidates.push(...allowed);
    }
    candidates.forEach((c) => {
      c.ratingDiff = Math.abs(avgRating(c.room) - myRating);
    });
    candidates.sort((a, b) => {
      if (a.ratingDiff !== b.ratingDiff) return a.ratingDiff - b.ratingDiff;
      const byFilled = filledCount(b.room) - filledCount(a.room);
      return byFilled !== 0 ? byFilled : b.room.createdAt - a.room.createdAt;
    });
    const inBand = candidates.filter((c) => c.ratingDiff <= band);
    if (!inBand.length && candidates.length &&
        waitMs < progression.MATCH_WAIT_MAX_MS) {
      return ok({
        waiting: true, retryAfterMs: 3000, band,
        matchQuality: 'waiting'
      });
    }
    const pool = inBand.length ? inBand : candidates;
    for (const candidate of pool) {
      const joined = await joinRoom(uid, { roomId: candidate.roomId, name, playerId: body.playerId, profileToken: body.profileToken });
      if (joined.status === 200 && joined.body.seat !== null) {
        joined.body.matchQuality =
          candidate.ratingDiff <= band ? 'close' : 'wide';
        joined.body.band = band;
        return joined;
      }
      if (joined.status === 200 && joined.body.spectator) {
        // Filled between listing and joining: undo the spectate, try next.
        await spectateLeave(uid, { roomId: candidate.roomId });
      }
    }
    const arenaName =
      (wantTeam ? '2v2 Arena ' : 'Arena ') +
      String(1000 + Math.floor(Math.random() * 9000));
    const created = await createRoom(uid, {
      name, roomName: arenaName,
      options: wantTeam ? { teamMode: true } : undefined,
      playerId: body.playerId, profileToken: body.profileToken
    });
    if (created.status === 200) {
      created.body.matchQuality = 'new-room';
      created.body.band = band;
    }
    return created;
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
      pushLog(room, ev('botAdded', { s: body.seat }));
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

  function freshGame(room, t, logEvent) {
    room.status = 'playing';
    room.startedAt = t;
    room.resultRecorded = false;
    room.resultSummary = null;
    room.replayId = null;
    room.state = initialState(firstFilledSeat(room), room.options);
    pushLog(room, ev(room.options && room.options.teamMode
      ? 'teamGameStarted' : logEvent.e));
  }

  async function startGame(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const idemKey = cleanIdempotencyKey(body.idempotencyKey);
    if (idemKey === false) return fail(400, 'Invalid idempotency key');
    const t = now();

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      const replay = idempotentReplay(room, uid, 'start-game', idemKey, '', t);
      if (replay) return replay;
      if (room.host !== uid) return { error: fail(403, 'Host only') };
      if (room.status !== 'waiting') {
        return { error: fail(409, 'Game already started') };
      }
      // 2v2 needs all four seats (bots fill); solo needs two.
      if (room.options && room.options.teamMode) {
        if (filledCount(room) < 4) {
          return { error: fail(409, 'Need 4 players for 2v2') };
        }
      } else if (filledCount(room) < 2) {
        return { error: fail(409, 'Need at least 2 players') };
      }
      freshGame(room, t, ev('gameStarted'));
      const result = ok({ roomId: body.roomId, status: 'playing' });
      storeIdempotent(room, uid, 'start-game', idemKey, '', result.body, t);
      return { result, room };
    });
  }

  async function rematch(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const idemKey = cleanIdempotencyKey(body.idempotencyKey);
    if (idemKey === false) return fail(400, 'Invalid idempotency key');
    const t = now();

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      const replay = idempotentReplay(room, uid, 'rematch', idemKey, '', t);
      if (replay) return replay;
      if (room.host !== uid) return { error: fail(403, 'Host only') };
      if (room.status !== 'finished') {
        return { error: fail(409, 'Game is not finished') };
      }
      // 2v2 needs all four seats (bots fill); solo needs two.
      if (room.options && room.options.teamMode) {
        if (filledCount(room) < 4) {
          return { error: fail(409, 'Need 4 players for 2v2') };
        }
      } else if (filledCount(room) < 2) {
        return { error: fail(409, 'Need at least 2 players') };
      }
      freshGame(room, t, ev('rematch'));
      const result = ok({ roomId: body.roomId, status: 'playing' });
      storeIdempotent(room, uid, 'rematch', idemKey, '', result.body, t);
      return { result, room };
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
    const prof = await profileForSeat(body);
    if (prof.error) return prof.error;
    const t = now();
    if (prof.profile) {
      const existingRoom = normalizeRoom(
        await db.get('rooms/' + body.roomId));
      if (existingRoom && findSeat(existingRoom, uid) === -1 &&
          await roomBlockedFor(existingRoom, prof.profile)) {
        return fail(403, 'This room is not available');
      }
    }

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
    const idemKey = cleanIdempotencyKey(body.idempotencyKey);
    if (idemKey === false) return fail(400, 'Invalid idempotency key');
    const idemFingerprint = 'seat:' + (seatParam === undefined ? 'own' : seatParam);
    const t = now();
    const presence =
      seatParam === undefined
        ? {}
        : normalizePresence(await db.get('presence'));

    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      const replay = idempotentReplay(room, uid, 'roll', idemKey, idemFingerprint, t);
      if (replay) return replay;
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
        by: authz.seat,
        seq: room.state.moveSeq,
        ts: t
      };
      if (value === 6) room.state.stats.sixes[authz.seat] += 1;
      pushLog(room, ev('rolled', { s: authz.seat, n: value }));
      // Pass/forfeit resolution is deliberately left to tick(), after
      // clients have had a moment to see the roll.
      const result = ok({
        roomId: body.roomId,
        seat: authz.seat,
        value,
        moveSeq: room.state.moveSeq
      });
      storeIdempotent(room, uid, 'roll', idemKey, idemFingerprint, result.body, t);
      return { result, room };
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
    const idemKey = cleanIdempotencyKey(body.idempotencyKey);
    if (idemKey === false) return fail(400, 'Invalid idempotency key');
    const idemFingerprint = 'seat:' + (seatParam === undefined ? 'own' : seatParam) +
      '|piece:' + body.piece + '|moveSeq:' + body.moveSeq;
    const t = now();
    const presence =
      seatParam === undefined
        ? {}
        : normalizePresence(await db.get('presence'));

    const historySink = [];
    let historyStartedAt = null;
    const moved = await transactRoom(body.roomId, (room) => {
      historySink.length = 0; // transaction fn may rerun; last run wins
      historyStartedAt = room ? room.startedAt : null;
      if (!room) return { error: fail(404, 'Room not found') };
      const replay = idempotentReplay(room, uid, 'move', idemKey, idemFingerprint, t);
      if (replay) return replay;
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
      const sixBonus = !room.options || room.options.sixBonus !== false;
      if (sixBonus && state.dice.value === 6 && state.sixStreak >= 2) {
        return { error: fail(409, 'Three 6s — turn forfeited') };
      }
      // Legal moves are computed for the EFFECTIVE seat: in 2v2 a
      // finished turn seat moves its teammate's pieces. The server
      // derives this from stored pieces — a client asking to move a
      // teammate piece early, or capture a teammate, simply finds no
      // such legal move and is rejected as illegal.
      const legal = rules.legalMovesForTurn(
        clone(state.pieces),
        authz.seat,
        state.dice.value,
        room.options
      );
      const chosen = legal.find((m) => m.piece === body.piece);
      if (!chosen) return { error: fail(400, 'Illegal move') };
      const diceValue = state.dice.value;
      const winner = applyMoveToRoom(
        room, authz.seat, chosen.seat, chosen, diceValue, t, false,
        historySink);
      const result = ok({
        roomId: body.roomId,
        seat: authz.seat,
        piece: chosen.piece,
        from: chosen.from,
        to: chosen.to,
        captured: clone(chosen.captures || []),
        moveSeq: room.state.moveSeq,
        turn: room.state.turn,
        winner,
        winningTeam: room.state.winningTeam
      });
      storeIdempotent(room, uid, 'move', idemKey, idemFingerprint, result.body, t);
      return { result, room };
    });
    if (moved.body && moved.body.ok) {
      await flushHistoryEvents(body.roomId, historyStartedAt, historySink);
    }
    if (moved.body && moved.body.winner !== null && moved.body.winner !== undefined) {
      await recordGameResult(body.roomId);
    }
    return moved;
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

    const historySink = [];
    let historyStartedAt = null;
    const ticked = await transactRoom(roomId, (room) => {
      historySink.length = 0;
      historyStartedAt = room ? room.startedAt : null;
      if (!room) return { error: fail(404, 'Room not found') };
      let acted = false;
      // Activity BEFORE this tick mutates anything: the abandoned-room
      // sweep must judge the room as found, not after auto-act refreshes
      // lastMove and makes a dead room look alive forever.
      const preActivity = Math.max(
        room.createdAt || 0, room.startedAt || 0,
        room.state && room.state.dice ? room.state.dice.ts || 0 : 0,
        room.state && room.state.lastMove ? room.state.lastMove.ts || 0 : 0,
        ...(room.chat || []).map((m) => m.ts || 0)
      );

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
          pushLog(room, ev('reconnected', { name: seat.name }));
        }
      }

      // (2) Host migration: host stale, another human present. Only the
      // host field changes — an in-flight turn is never disturbed.
      if (hostIsStale(room, presence, t)) {
        const candidate = lowestPresentHumanSeat(room, presence, t, awayMs);
        if (candidate !== -1 && room.seats[candidate].uid !== room.host) {
          room.host = room.seats[candidate].uid;
          acted = true;
          pushLog(room, ev('hostChanged', { name: room.seats[candidate].name }));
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
          pushLog(room, ev('disconnectedBot', { name: seat.name }));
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

      // Stuck-room sweep: a playing room with no seated human present,
      // no fresh spectator and no activity for PLAYING_ABANDONED_MS is
      // abandoned — delete it instead of auto-acting bots forever.
      // A returning player ticking has fresh presence, so reclaim
      // above already saved their seat and this cannot fire on them.
      if (room.status === 'playing' &&
          t - preActivity > PLAYING_ABANDONED_MS) {
        const humanPresent = room.seats.some((seat) => seat &&
          !isBotSeatUid(seat.uid) && isPresent(presence, seat.uid, t));
        const freshSpectator = Object.keys(room.spectators).some(
          (specUid) => t - (room.spectators[specUid].ts || 0) <=
            SPECTATOR_PRUNE_MS);
        if (!humanPresent && !freshSpectator) {
          return {
            result: ok({ roomId, acted: true, deleted: true }), room: null
          };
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
          applyPassToRoom(room, t, false, historySink);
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
          const roomTurnMs =
            room.options && [15, 30, 60].includes(room.options.turnSeconds)
              ? room.options.turnSeconds * 1000
              : turnMs;
          if (t <= base + roomTurnMs) break;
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
          const isHumanSeat = room.seats[seat] && !room.seats[seat].bot;
          if (state.dice.value === 6 && state.dice.by === 'server') {
            state.stats.sixes[seat] += 1;
            pushLog(room, ev('rolled', { s: seat, n: 6 }));
          }
          if (passIsDue(room)) {
            applyPassToRoom(room, t, isHumanSeat, historySink);
          } else {
            const legal = rules.legalMovesForTurn(
              clone(state.pieces),
              seat,
              state.dice.value,
              room.options
            );
            const moveSeat = legal.length ? legal[0].seat : seat;
            const chosen =
              bot.chooseMove(
                clone(state.pieces), moveSeat, state.dice.value, legal,
                Math.random,
                room.options && room.options.botDifficulty,
                Object.assign({}, room.options, { controllerSeat: seat })
              ) || legal[0];
            applyMoveToRoom(room, seat, chosen.seat, chosen,
              state.dice.value, t, isHumanSeat, historySink);
          }
          acted = true;
        }
      }

      // (6) Cleanup of abandoned rooms.
      let deleted = false;
      if (room.status === 'waiting' && t - room.createdAt > WAITING_MAX_MS) {
        deleted = true; // hard cap even with someone present
      } else if (room.status === 'waiting' &&
          t - room.createdAt > WAITING_CLEANUP_MS) {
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
    if (ticked.body && ticked.body.ok && !ticked.body.deleted) {
      await flushHistoryEvents(roomId, historyStartedAt, historySink);
    }
    if (ticked.body && ticked.body.deleted) {
      try { await db.remove('secrets/history-events/' + roomId); } catch (err) { /* best effort */ }
      try { await db.remove('secrets/rooms/' + roomId); } catch (err) { /* best effort */ }
      try { await db.remove('secrets/reclaimAttempts/' + roomId); } catch (err) { /* best effort */ }
      try { await db.remove('secrets/idempotency/' + roomId); } catch (err) { /* best effort */ }
    } else if (ticked.body && ticked.body.acted) {
      await recordGameResult(roomId);
    }
    return ticked;
  }

  // ------------------------------------------------------------ room chat
  const roomChatLast = new Map(); // roomId|uid -> last ts (slow mode)
  async function chat(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const hasText = typeof body.text === 'string';
    const hasEmote = typeof body.emote === 'string';
    if (hasText === hasEmote) return fail(400, 'Send text or an emote');
    let text = null;
    if (hasText) {
      text = body.text.trim();
      if (text.length < 1 || text.length > MAX_CHAT_LEN) {
        return fail(400, 'Message must be 1-' + MAX_CHAT_LEN + ' characters');
      }
      if (/[\u0000-\u001f\u007f]/.test(text)) return fail(400, 'Invalid characters');
      text = filterProfanity(text);
    } else if (!EMOTES.includes(body.emote)) {
      return fail(400, 'Unknown emote');
    }
    const t = now();
    // Room-chat slow mode per uid+room (spam guard, in-memory bucket
    // like lobby slow mode; endpoint rate limit is the outer wall).
    const slowKey = body.roomId + '|' + uid;
    const lastChat = roomChatLast.get(slowKey) || 0;
    if (t - lastChat < ROOM_CHAT_SLOW_MS) {
      return fail(429, 'Slow mode: wait a few seconds');
    }
    // Global auto-mute applies to the seat's profile (spectators
    // without a profile seat are host-mute/block territory).
    const roomBefore = normalizeRoom(await db.get('rooms/' + body.roomId));
    const seatBefore = roomBefore ? findSeat(roomBefore, uid) : -1;
    const seatPid = seatBefore !== -1
      ? roomBefore.seats[seatBefore].pid : null;
    if (seatPid) {
      const muted = await mutedFail(seatPid, t);
      if (muted) return muted;
    }
    roomChatLast.set(slowKey, t);
    if (roomChatLast.size > 5000) roomChatLast.clear();
    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      const seat = findSeat(room, uid);
      const isSpectator = !!room.spectators[uid];
      if (seat === -1 && !isSpectator) {
        return { error: fail(403, 'Join the room to chat') };
      }
      if (seat !== -1 && room.muted && room.muted[String(seat)]) {
        return { error: fail(403, 'The host muted you in this room') };
      }
      const entry = {
        id: sha256Hex(uid + '|' + t + '|' + (text || body.emote)).slice(0, 16),
        pid: seat !== -1 ? (room.seats[seat].pid || null) : null,
        name: seat !== -1 ? room.seats[seat].name : room.spectators[uid].name,
        seat: seat === -1 ? null : seat,
        // Role tag derived server-side from actual seat/spectator
        // state; any client-supplied role in the payload is ignored.
        role: seat === -1 ? 'spectator' : 'player',
        host: room.host === uid,
        ts: t
      };
      // 2v2: team tag derived server-side from the actual seat; any
      // client-supplied team in the payload is ignored.
      if (seat !== -1 && room.options && room.options.teamMode) {
        entry.team = seat % 2;
      }
      if (text) entry.text = text;
      else entry.emote = body.emote;
      const existing = room.chat || [];
      if (!existing.some((m) => m && m.id === entry.id)) {
        room.chat = existing.concat([entry]).slice(-CHAT_CAP);
      }
      return { result: ok({ roomId: body.roomId }), room };
    });
  }

  async function hostMute(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    if (!validSeat(body.seat) || typeof body.muted !== 'boolean') {
      return fail(400, 'Invalid mute request');
    }
    return transactRoom(body.roomId, (room) => {
      if (!room) return { error: fail(404, 'Room not found') };
      if (room.host !== uid) return { error: fail(403, 'Host only') };
      const target = room.seats[body.seat];
      if (!target || target.bot) return { error: fail(409, 'That seat cannot be muted') };
      if (target.uid === uid) return { error: fail(400, 'You cannot mute yourself') };
      room.muted = room.muted || {};
      if (body.muted) room.muted[String(body.seat)] = true;
      else delete room.muted[String(body.seat)];
      pushLog(room, ev(body.muted ? 'muted' : 'unmuted', { name: target.name }));
      return { result: ok({ roomId: body.roomId, seat: body.seat, muted: body.muted }), room };
    });
  }

  // ------------------------------------------------------------- rejoin seat
  /**
   * Persistent reclaim throttling (Milestone 1). Failure records live in
   * the server-only secrets node (secrets/reclaimAttempts/{roomId}), so
   * limits hold across serverless instances and rotating anonymous
   * identities. Only a hash of the uid is stored. Records expire after
   * RECLAIM_WINDOW_MS and are pruned on every read/write; an empty node
   * is deleted.
   *
   * Design (owner must not be locked out by an attacker):
   *  - Per uid+room: 5 failures / 10 min blocks that uid (existing rule).
   *    The owner returning on a new phone has a new uid, so an attacker
   *    cannot spend the owner's allowance.
   *  - Per room global: after 20 failures / 10 min, further WRONG codes
   *    get 429 instead of 403, but the correct code still works.
   *  - Extreme flood: after 100 failures / 10 min in one room, even the
   *    correct code waits for the window to drain. This bounds online
   *    guessing to ~100 tries / 10 min / room across all identities
   *    (code space is 32^8), at the cost of a temporary owner delay only
   *    under a sustained flood.
   */
  function reclaimUidHash(uid) {
    return sha256Hex('reclaim-uid|' + uid);
  }
  function pruneReclaimFailures(raw, t) {
    const list = isObj(raw) ? toArray(raw.failures) : [];
    return list
      .filter((f) => isObj(f) && typeof f.u === 'string' &&
        /^[a-f0-9]{64}$/.test(f.u) && Number.isFinite(f.ts) &&
        t - f.ts < RECLAIM_WINDOW_MS)
      .map((f) => ({ u: f.u, ts: Math.floor(f.ts) }))
      .slice(-RECLAIM_GLOBAL_HARD_LIMIT);
  }
  async function loadReclaimFailures(roomId, t) {
    try {
      return pruneReclaimFailures(
        await db.get('secrets/reclaimAttempts/' + roomId), t);
    } catch (err) {
      // Rules not yet published for secrets/: fall back to no history
      // rather than breaking rejoin (per-uid endpoint rate limit still
      // applies). Once rules are published this path is not taken.
      return [];
    }
  }
  async function recordReclaimFailure(roomId, uid, t) {
    const u = reclaimUidHash(uid);
    try {
      await db.transact('secrets/reclaimAttempts/' + roomId, (raw) => {
        const failures = pruneReclaimFailures(raw, t);
        failures.push({ u, ts: t });
        return { failures: failures.slice(-RECLAIM_GLOBAL_HARD_LIMIT), updatedAt: t };
      });
    } catch (err) { /* best effort; see loadReclaimFailures */ }
  }
  async function clearReclaimFailures(roomId, uid, t) {
    const u = reclaimUidHash(uid);
    try {
      await db.transact('secrets/reclaimAttempts/' + roomId, (raw) => {
        const failures = pruneReclaimFailures(raw, t).filter((f) => f.u !== u);
        return failures.length ? { failures, updatedAt: t } : null;
      });
    } catch (err) { /* best effort */ }
  }

  async function reclaimSeat(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const token = typeof body.token === 'string' ? body.token : null;
    const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : null;
    if (!token && !code) return fail(400, 'Rejoin code needed');
    if (token && (token.length < 16 || token.length > 128)) return fail(400, 'Invalid rejoin code');
    if (code && !/^[A-HJ-NP-Z2-9]{8}$/.test(code)) return fail(400, 'Invalid rejoin code');
    const idemKey = cleanIdempotencyKey(body.idempotencyKey);
    if (idemKey === false) return fail(400, 'Invalid idempotency key');
    const roomId = body.roomId;
    const t = now();
    const generic = fail(403, 'That rejoin code does not match this room');

    // Idempotent replay: the result carries fresh rejoin secrets, so the
    // record lives in the server-only secrets node, scoped to
    // uid + key + hash of the presented secret. A retry of the exact
    // same request returns the original result even though the code has
    // since rotated; anyone else learns nothing.
    let idemPath = null;
    if (idemKey) {
      const presentedHash = sha256Hex(token || code);
      idemPath = 'secrets/idempotency/' + roomId + '/' +
        sha256Hex(uid + '|reclaim-seat|' + idemKey + '|' + presentedHash);
      try {
        const prior = await db.get(idemPath);
        if (isObj(prior) && isObj(prior.result) &&
            toInt(prior.expiresAt, 0) > t) {
          const replayBody = clone(prior.result);
          replayBody.idempotentReplay = true;
          return { status: 200, body: replayBody };
        }
      } catch (err) { /* secrets unavailable: proceed without replay */ }
    }

    const failures = await loadReclaimFailures(roomId, t);
    const uidHash = reclaimUidHash(uid);
    const ownFailures = failures.filter((f) => f.u === uidHash).length;
    if (ownFailures >= RECLAIM_PER_UID_LIMIT) {
      return fail(429, 'Too many tries. Wait 10 minutes and try again.',
        'reclaim_rate_limited');
    }
    if (failures.length >= RECLAIM_GLOBAL_HARD_LIMIT) {
      return fail(429, 'Too many tries for this room. Wait a few minutes and try again.',
        'reclaim_rate_limited');
    }

    const secrets = await db.get('secrets/rooms/' + roomId);
    let matchedSeat = -1;
    let matchedUid = null;
    // RTDB returns numeric-keyed nodes (seat 0..3) as an ARRAY when the
    // keys are contiguous; the in-memory fake returns an object. Accept both.
    if (isObj(secrets) || Array.isArray(secrets)) {
      for (let seat = 0; seat < 4; seat++) {
        const entry = secrets[String(seat)] || secrets[seat];
        if (!isObj(entry)) continue;
        const match = token
          ? secretMatches(token, entry.salt, entry.tokenHash)
          : secretMatches(code, entry.salt, entry.codeHash);
        if (match) {
          matchedSeat = seat;
          matchedUid = entry.uid;
          break;
        }
      }
    }
    if (matchedSeat === -1) {
      await recordReclaimFailure(roomId, uid, t);
      if (failures.length + 1 > RECLAIM_GLOBAL_SOFT_LIMIT) {
        return fail(429, 'Too many tries for this room. Wait a few minutes and try again.',
          'reclaim_rate_limited');
      }
      return generic;
    }
    const result = await transactRoom(roomId, (room) => {
      if (!room) return { error: generic };
      const seat = room.seats[matchedSeat];
      if (!seat || isBotSeatUid(seat.uid) || seat.uid !== matchedUid) {
        return { error: generic };
      }
      const oldUid = seat.uid;
      seat.uid = uid;
      seat.bot = false;
      delete room.spectators[uid];
      if (room.host === oldUid) room.host = uid;
      pushLog(room, ev('rejoined', { name: seat.name }));
      return { result: ok(roleBody(roomId, room, uid)), room };
    });
    if (result.status !== 200) {
      await recordReclaimFailure(roomId, uid, t);
      return result;
    }
    await clearReclaimFailures(roomId, uid, t);
    // Rotate: old token/code die here.
    const issued = await attachRejoin(result, roomId, uid);
    if (idemPath && issued.status === 200) {
      try {
        await db.put(idemPath, {
          result: clone(issued.body),
          expiresAt: t + IDEMPOTENCY_TTL_MS
        });
      } catch (err) { /* replay is best-effort */ }
    }
    return issued;
  }

  // ------------------------------------------------- host-approve recovery
  /**
   * Milestone 8 re-evaluation: IMPLEMENTED, with tight bounds. A player
   * who lost their rejoin code can ask the host to approve giving back
   * a bot-taken-over seat. Safety rails:
   *  - only a taken-over human seat (bot flag, human uid) in a playing
   *    room is eligible; pure bot seats and active human seats never are;
   *  - the requester must use the seat's exact display name, and when
   *    the seat has a profile, must prove that profile (pid + token);
   *  - only the current seated host can list/decide; host cannot
   *    approve a transfer to themselves;
   *  - requests live server-only (secrets/recovery), expire in 5 min,
   *    max 4 pending per room / 1 per uid / 1 per seat;
   *  - approval alone moves nothing: the requester must claim, and the
   *    seat is re-validated (same original uid, still taken over) in
   *    the claim transaction; fresh rejoin secrets are issued then;
   *  - every step is audit-logged (structured room event + decidedBy/at
   *    in the server-only record).
   */
  const RECOVERY_TTL_MS = 5 * 60 * 1000;
  function normalizeRecovery(raw, t) {
    const out = {};
    if (!isObj(raw) || !isObj(raw.requests)) return out;
    for (const id of Object.keys(raw.requests)) {
      const r = raw.requests[id];
      if (!/^[a-z0-9]{10,20}$/.test(id) || !isObj(r)) continue;
      if (!validUid(r.uid) || !Number.isInteger(r.seat)) continue;
      out[id] = {
        uid: r.uid,
        seat: r.seat,
        seatUid: typeof r.seatUid === 'string' ? r.seatUid : '',
        name: typeof r.name === 'string' ? r.name.slice(0, MAX_NAME_LEN) : '',
        pid: typeof r.pid === 'string' && PLAYER_ID_RE.test(r.pid) ? r.pid : null,
        status: ['pending', 'approved', 'declined', 'claimed'].includes(r.status)
          ? r.status : 'pending',
        ts: toInt(r.ts, 0),
        expiresAt: toInt(r.expiresAt, 0),
        decidedBy: typeof r.decidedBy === 'string' ? r.decidedBy : null,
        decidedAt: toInt(r.decidedAt, 0)
      };
      if (out[id].status === 'pending' && out[id].expiresAt <= t) {
        delete out[id]; // expired pending requests vanish
      }
    }
    return out;
  }
  async function transactRecovery(roomId, t, fn) {
    let outcome = null;
    await db.transact('secrets/recovery/' + roomId, (raw) => {
      const requests = normalizeRecovery(raw, t);
      outcome = fn(requests);
      if (!outcome || outcome.error || outcome.noop) return undefined;
      return Object.keys(requests).length
        ? { requests, updatedAt: t } : null;
    });
    return outcome;
  }
  function recoverySeatEligible(room, seatIdx, uid) {
    if (!room || room.status !== 'playing') return null;
    const seat = room.seats[seatIdx];
    if (!seat || !seat.bot || isBotSeatUid(seat.uid)) return null;
    if (seat.uid === uid || room.host === uid) return null;
    return seat;
  }

  async function recoveryRequest(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const roomId = body.roomId;
    const t = now();
    const generic = fail(403, 'Seat is not available for recovery');

    // Claim / status poll for an existing request.
    if (typeof body.requestId === 'string' && body.requestId) {
      if (!/^[a-z0-9]{10,20}$/.test(body.requestId)) {
        return fail(404, 'Recovery request not found');
      }
      const requests = normalizeRecovery(
        await db.get('secrets/recovery/' + roomId), t);
      const req = requests[body.requestId];
      if (!req || req.uid !== uid) {
        return fail(404, 'Recovery request not found');
      }
      if (req.status === 'pending') {
        return ok({ status: 'pending', expiresAt: req.expiresAt });
      }
      if (req.status === 'declined') {
        return fail(403, 'Recovery was declined');
      }
      // approved or already claimed by this uid: (re)claim the seat.
      const prof = await profileForSeat(body);
      if (prof.error) return prof.error;
      if (req.pid && (!prof.profile || prof.profile.playerId !== req.pid)) {
        return generic;
      }
      const claimed = await transactRoom(roomId, (room) => {
        if (!room) return { error: generic };
        const seat = room.seats[req.seat];
        if (!seat || isBotSeatUid(seat.uid)) return { error: generic };
        if (seat.uid === uid && !seat.bot) {
          return { result: ok(roleBody(roomId, room, uid)), noop: true };
        }
        if (!seat.bot || seat.uid !== req.seatUid) {
          return { error: generic };
        }
        const oldUid = seat.uid;
        seat.uid = uid;
        seat.bot = false;
        if (prof.profile) {
          Object.assign(seat, seatProfileFields(prof.profile));
        }
        delete room.spectators[uid];
        if (room.host === oldUid) room.host = uid;
        pushLog(room, ev('recoveryApproved', { name: seat.name }));
        return { result: ok(roleBody(roomId, room, uid)), room };
      });
      if (claimed.status !== 200) return claimed;
      await transactRecovery(roomId, t, (reqs) => {
        if (reqs[body.requestId]) reqs[body.requestId].status = 'claimed';
        return { result: ok({}) };
      });
      return attachRejoin(claimed, roomId, uid);
    }

    // New request.
    const name = cleanName(body.name);
    if (!name || !validSeat(body.seat)) return fail(400, 'Invalid name');
    const prof = await profileForSeat(body);
    if (prof.error) return prof.error;
    const room = normalizeRoom(await db.get('rooms/' + roomId));
    const seat = recoverySeatEligible(room, body.seat, uid);
    if (!seat) return generic;
    if (seat.name.toLowerCase() !== name.toLowerCase()) return generic;
    if (seat.pid && (!prof.profile || prof.profile.playerId !== seat.pid)) {
      return generic;
    }
    const requestId = randomCode(12).toLowerCase();
    const created = await transactRecovery(roomId, t, (requests) => {
      const pending = Object.values(requests)
        .filter((r) => r.status === 'pending');
      if (pending.length >= 4 ||
          pending.some((r) => r.uid === uid || r.seat === body.seat)) {
        return { error: fail(429, 'Too many recovery requests', 'rate_limited') };
      }
      requests[requestId] = {
        uid, seat: body.seat, seatUid: seat.uid, name: seat.name,
        pid: seat.pid || (prof.profile ? prof.profile.playerId : null),
        status: 'pending', ts: t, expiresAt: t + RECOVERY_TTL_MS,
        decidedBy: null, decidedAt: 0
      };
      return { result: ok({ requestId, status: 'pending', expiresAt: t + RECOVERY_TTL_MS }) };
    });
    if (!created || created.error) {
      return created && created.error ? created.error : generic;
    }
    await transactRoom(roomId, (roomNow) => {
      if (!roomNow) return { error: generic };
      pushLog(roomNow, ev('recoveryRequested', { name: seat.name }));
      return { result: ok({}), room: roomNow };
    });
    return created.result;
  }

  async function recoveryList(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    const room = normalizeRoom(await db.get('rooms/' + body.roomId));
    if (!room || room.host !== uid || findSeat(room, uid) === -1 ||
        room.seats[findSeat(room, uid)].bot) {
      return fail(403, 'Host only');
    }
    const requests = normalizeRecovery(
      await db.get('secrets/recovery/' + body.roomId), now());
    return ok({
      requests: Object.entries(requests)
        .filter(([, r]) => r.status === 'pending')
        .map(([requestId, r]) => ({
          requestId, seat: r.seat, name: r.name,
          ts: r.ts, expiresAt: r.expiresAt
        }))
    });
  }

  async function recoveryDecide(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const badRoom = guardRoomId(body);
    if (badRoom) return badRoom;
    if (typeof body.requestId !== 'string' ||
        !/^[a-z0-9]{10,20}$/.test(body.requestId) ||
        typeof body.approve !== 'boolean') {
      return fail(400, 'Invalid recovery decision');
    }
    const roomId = body.roomId;
    const t = now();
    const room = normalizeRoom(await db.get('rooms/' + roomId));
    if (!room || room.host !== uid || findSeat(room, uid) === -1 ||
        room.seats[findSeat(room, uid)].bot) {
      return fail(403, 'Host only');
    }
    let decided = null;
    const outcome = await transactRecovery(roomId, t, (requests) => {
      const req = requests[body.requestId];
      if (!req || req.status !== 'pending') {
        return { error: fail(404, 'Recovery request not found') };
      }
      if (req.uid === uid) {
        return { error: fail(403, 'Seat is not available for recovery') };
      }
      const seat = recoverySeatEligible(room, req.seat, req.uid);
      if (!seat || seat.uid !== req.seatUid) {
        return { error: fail(403, 'Seat is not available for recovery') };
      }
      req.status = body.approve ? 'approved' : 'declined';
      req.decidedBy = uid;
      req.decidedAt = t;
      decided = req;
      return { result: ok({ requestId: body.requestId, status: req.status }) };
    });
    if (!outcome || outcome.error) {
      return outcome && outcome.error
        ? outcome.error : fail(404, 'Recovery request not found');
    }
    if (!body.approve && decided) {
      await transactRoom(roomId, (roomNow) => {
        if (!roomNow) return { error: fail(404, 'Room not found') };
        pushLog(roomNow, ev('recoveryDeclined', { name: decided.name }));
        return { result: ok({}), room: roomNow };
      });
    }
    return outcome.result;
  }

  // ---------------------------------------------------------------- profile
  async function claimProfile(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const name = cleanName(body.name);
    if (!name) return fail(400, 'Invalid name');
    const avatar = body.avatar === undefined ? 'star' : body.avatar;
    if (!AVATARS.includes(avatar)) return fail(400, 'Invalid avatar');
    const flag = body.flag === undefined || body.flag === null ? '' : body.flag;
    if (flag !== '' && !/^[A-Z]{2}$/.test(flag)) return fail(400, 'Invalid country');

    if (body.playerId === undefined || body.playerId === null) {
      // Create a fresh profile. Stats fields from the client are ignored:
      // only the server ever writes played/won/rating/XP.
      for (let attempt = 0; attempt < 12; attempt++) {
        const playerId = randomCode(8);
        const t = now();
        const profile = {
          name, avatar, flag,
          xp: 0, level: 1, rating: 1000,
          stats: {
            played: 0, won: 0, captures: 0, sixes: 0,
            teamPlayed: 0, teamWon: 0, winStreak: 0, bestWinStreak: 0
          },
          season: { key: progression.seasonKey(t), wins: 0, played: 0, rating: 1000 },
          ranked: { games: 0, opponents: 0 },
          weekly: { week: isoWeekKey(t), wins: 0 },
          streak: 0, lastPlayedDay: '', achievements: [],
          friends: {}, blocked: {},
          privacy: Object.assign({}, DEFAULT_PRIVACY),
          createdAt: t, lastSeen: t
        };
        const res = await db.transact('players/' + playerId, (raw) =>
          isObj(raw) ? undefined : publicProfile(profile)
        );
        if (!res.committed) continue;
        const token = crypto.randomBytes(24).toString('base64url');
        const salt = crypto.randomBytes(16).toString('hex');
        await db.put('secrets/players/' + playerId, {
          tokenHash: hashSecret(token, salt), salt, updatedAt: t
        });
        try {
          await db.put('secrets/social/' + playerId,
            socialRecord(profile, t));
        } catch (err) { /* legacy fallback until rules published */ }
        return ok({
          playerId,
          profileToken: token,
          profile: normalizeProfile(publicProfile(profile), playerId,
            socialRecord(profile, t))
        });
      }
      return fail(409, 'Could not create profile, try again');
    }

    const existing = await verifyProfile(body.playerId, body.profileToken);
    if (!existing) return fail(403, 'Invalid profile');
    const playerId = body.playerId;
    const updated = await updateOwnProfile(playerId, (profile) => {
      profile.name = name;
      profile.avatar = avatar;
      profile.flag = flag;
      applySeasonRollover(profile, now());
      profile.lastSeen = now();
    });
    if (!updated) return fail(404, 'Profile not found');
    return ok({ playerId, profile: updated });
  }

  // ---------------------------------------------------------------- friends
  /**
   * Apply fn to the merged profile and persist the split: public
   * fields to players/{pid}, social fields to secrets/social/{pid}.
   * Only social fields fn actually changed are merged onto the
   * current social record, so a stats write can never clobber a
   * concurrent block/friend change (and vice versa). This is also
   * the legacy migration: the public write strips friends/blocked/
   * lastSeen/lastPlayedDay from players/ for good.
   */
  async function updateOwnProfile(playerId, fn) {
    const socialRaw = await loadSocialRaw(playerId);
    let out = null;
    let before = null;
    await db.transact('players/' + playerId, (raw) => {
      const profile = normalizeProfile(raw, playerId, socialRaw);
      if (!profile) return undefined;
      before = socialRecord(profile, 0);
      fn(profile);
      out = profile;
      return publicProfile(profile);
    });
    if (!out) return null;
    try {
      await db.transact('secrets/social/' + playerId, (cur) => {
        const social = normalizeSocial(cur, null);
        const after = socialRecord(out, now());
        for (const key of ['friends', 'blocked', 'privacy',
          'lastPlayedDay', 'lastSeen']) {
          if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
            social[key] = after[key];
          }
        }
        // First write after legacy: persist the migrated record whole.
        if (!isObj(cur)) return after;
        social.updatedAt = now();
        return social;
      });
    } catch (err) { /* rules not yet published: legacy fields were
      already stripped publicly only after secrets publish (deploy
      order: rules first — docs/MODERATION.md / THREAT-MODEL.md) */ }
    return out;
  }
  /** Delete pending invites from one sender in a recipient inbox. */
  async function deleteInvitesFrom(recipientPid, senderPid) {
    try {
      const raw = await db.get('invites/' + recipientPid);
      if (!isObj(raw)) return;
      for (const id of Object.keys(raw)) {
        if (isObj(raw[id]) && raw[id].fromPid === senderPid) {
          await db.remove('invites/' + recipientPid + '/' + id);
        }
      }
    } catch (err) { /* best effort */ }
  }
  async function friendAdd(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Invalid profile');
    const code = typeof body.friendCode === 'string'
      ? body.friendCode.trim().toUpperCase() : '';
    if (!PLAYER_ID_RE.test(code)) return fail(400, 'Invalid friend code');
    if (code === me.playerId) return fail(400, 'That is your own code');
    const target = await loadProfile(code);
    if (!target) return fail(404, 'No player with that code');
    if (target.blocked[me.playerId]) return fail(403, 'Cannot add this player');
    if (me.blocked[code]) return fail(403, 'You blocked this player');
    if (!me.friends[code] &&
        (Object.keys(me.friends).length >= MAX_FRIENDS ||
         Object.keys(target.friends).length >= MAX_FRIENDS)) {
      return fail(409, 'Friend list is full');
    }
    await updateOwnProfile(me.playerId, (p) => { p.friends[code] = true; });
    await updateOwnProfile(code, (p) => { p.friends[me.playerId] = true; });
    return ok({ friend: { playerId: code, name: target.name, flag: target.flag, level: target.level } });
  }
  async function friendRemove(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Invalid profile');
    if (!PLAYER_ID_RE.test(body.friendId || '')) return fail(400, 'Invalid friend');
    await updateOwnProfile(me.playerId, (p) => { delete p.friends[body.friendId]; });
    await updateOwnProfile(body.friendId, (p) => { delete p.friends[me.playerId]; });
    await deleteInvitesFrom(me.playerId, body.friendId);
    return ok({});
  }
  async function blockPlayer(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Invalid profile');
    if (!PLAYER_ID_RE.test(body.targetId || '')) return fail(400, 'Invalid player');
    if (body.targetId === me.playerId) return fail(400, 'Invalid player');
    const block = body.block !== false;
    if (block && !me.blocked[body.targetId] &&
        Object.keys(me.blocked).length >= MAX_BLOCKED) {
      return fail(409, 'Block list is full');
    }
    await updateOwnProfile(me.playerId, (p) => {
      if (block) {
        p.blocked[body.targetId] = true;
        delete p.friends[body.targetId];
      } else {
        delete p.blocked[body.targetId];
      }
    });
    if (block) {
      // Blocked = invisible + unreachable: purge their pending
      // invites; DM/invite/friend-add/join checks enforce the rest.
      await deleteInvitesFrom(me.playerId, body.targetId);
      await updateOwnProfile(body.targetId, (p) => {
        delete p.friends[me.playerId];
      });
    }
    return ok({ blocked: block });
  }
  async function inviteFriend(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Invalid profile');
    if (!validRoomId(body.roomId)) return fail(400, 'Invalid room code');
    if (!PLAYER_ID_RE.test(body.friendId || '')) return fail(400, 'Invalid friend');
    if (!me.friends[body.friendId]) return fail(403, 'Only friends can be invited');
    if (me.blocked[body.friendId]) return fail(403, 'Cannot invite this player');
    const target = await loadProfile(body.friendId);
    if (!target || target.blocked[me.playerId]) return fail(403, 'Cannot invite this player');
    const room = normalizeRoom(await db.get('rooms/' + body.roomId));
    if (!room || findSeat(room, uid) === -1) {
      return fail(403, 'You must be seated in the room to invite');
    }
    // Invite-flooding guards: expired invites pruned on write, one
    // live invite per sender+room (re-invite refreshes expiry), at
    // most MAX_INVITES_PER_SENDER rooms per sender, inbox capped.
    const t = now();
    const inbox = await db.get('invites/' + body.friendId);
    let pending = 0;
    let mine = 0;
    if (isObj(inbox)) {
      for (const id of Object.keys(inbox)) {
        const inv = inbox[id];
        if (!isObj(inv) || toInt(inv.expires, 0) < t) {
          try { await db.remove('invites/' + body.friendId + '/' + id); }
          catch (err) { /* ignore */ }
          continue;
        }
        pending++;
        if (inv.fromPid === me.playerId) {
          mine++;
          if (inv.roomId === body.roomId) {
            await db.put('invites/' + body.friendId + '/' + id, {
              fromPid: me.playerId, fromName: me.name,
              roomId: body.roomId, ts: t, expires: t + INVITE_TTL_MS
            });
            return ok({ inviteId: id, refreshed: true });
          }
        }
      }
    }
    if (pending >= MAX_PENDING_INVITES || mine >= MAX_INVITES_PER_SENDER) {
      return fail(429, 'Too many invites');
    }
    const inviteId = randomCode(10).toLowerCase();
    await db.put('invites/' + body.friendId + '/' + inviteId, {
      fromPid: me.playerId, fromName: me.name, roomId: body.roomId,
      ts: t, expires: t + INVITE_TTL_MS
    });
    return ok({ inviteId });
  }
  async function listInvites(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Invalid profile');
    const raw = await db.get('invites/' + me.playerId);
    const t = now();
    const invites = [];
    if (isObj(raw)) {
      for (const id of Object.keys(raw)) {
        const inv = raw[id];
        if (!isObj(inv) || !PLAYER_ID_RE.test(inv.fromPid || '') ||
            !validRoomId(inv.roomId) || toInt(inv.expires, 0) < t ||
            me.blocked[inv.fromPid]) {
          try { await db.remove('invites/' + me.playerId + '/' + id); } catch (err) { /* ignore */ }
          continue;
        }
        invites.push({
          inviteId: id, fromPid: inv.fromPid,
          fromName: String(inv.fromName || '').slice(0, MAX_NAME_LEN),
          roomId: inv.roomId, ts: toInt(inv.ts, 0)
        });
      }
    }
    invites.sort((a, b) => b.ts - a.ts);
    return ok({ invites: invites.slice(0, MAX_PENDING_INVITES) });
  }
  async function inviteRespond(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Invalid profile');
    if (typeof body.inviteId !== 'string' || !/^[a-z2-9]{10}$/.test(body.inviteId)) {
      return fail(400, 'Invalid invite');
    }
    const inv = await db.get('invites/' + me.playerId + '/' + body.inviteId);
    if (!isObj(inv) || toInt(inv.expires, 0) < now() ||
        me.blocked[inv.fromPid]) {
      try { await db.remove('invites/' + me.playerId + '/' + body.inviteId); }
      catch (err) { /* ignore */ }
      return fail(404, 'Invite expired');
    }
    await db.remove('invites/' + me.playerId + '/' + body.inviteId);
    return ok({ roomId: body.accept ? inv.roomId : null });
  }

  // ---------------------------------------------------------- moderation
  // Auto chat-mute (Milestone 7): distinct reporters inside 7 days
  // trip tiers (3 -> 1 h, 5 -> 24 h, 8 -> 7 d). State is server-only
  // in secrets/moderation; reporter identity is stored hashed. A
  // muted profile cannot lobby-chat, room-chat or DM until expiry.
  // Appeal path + runbook: docs/MODERATION.md.
  function reporterHash(pid) {
    return sha256Hex('reporter|' + pid).slice(0, 32);
  }
  function normalizeModeration(raw, t) {
    const reports = (isObj(raw) ? toArray(raw.reports) : [])
      .filter((r) => isObj(r) && typeof r.from === 'string' &&
        /^[a-f0-9]{32}$/.test(r.from) && Number.isFinite(r.ts) &&
        t - r.ts < REPORT_WINDOW_MS)
      .map((r) => ({
        from: r.from,
        reason: REPORT_REASONS.includes(r.reason) ? r.reason : 'other',
        ts: Math.floor(r.ts)
      }))
      .slice(-100);
    return {
      reports,
      muteUntil: Math.max(0, toInt(isObj(raw) ? raw.muteUntil : 0, 0))
    };
  }
  async function chatMuteUntil(playerId, t) {
    if (!playerId) return 0;
    try {
      const raw = await db.get('secrets/moderation/targets/' + playerId);
      const mod = normalizeModeration(raw, t);
      return mod.muteUntil > t ? mod.muteUntil : 0;
    } catch (err) {
      return 0;
    }
  }
  async function mutedFail(playerId, t) {
    const until = await chatMuteUntil(playerId, t);
    return until
      ? fail(403, 'Chat is muted for a while', 'chat_muted',
          { muteUntil: until })
      : null;
  }

  // ------------------------------------------------------------- privacy
  async function setPrivacy(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Invalid profile');
    const patch = {};
    for (const key of Object.keys(DEFAULT_PRIVACY)) {
      if (body[key] !== undefined) {
        if (typeof body[key] !== 'boolean') {
          return fail(400, 'Invalid privacy setting');
        }
        patch[key] = body[key];
      }
    }
    if (!Object.keys(patch).length) {
      return fail(400, 'Invalid privacy setting');
    }
    const updated = await updateOwnProfile(me.playerId, (profile) => {
      profile.privacy = Object.assign({}, profile.privacy, patch);
    });
    return ok({ privacy: updated ? updated.privacy : me.privacy });
  }
  /**
   * Public view of another profile, privacy-enforced server-side:
   * friends list only when the owner allows it, blocked list only
   * when the owner opted in (default never), online status only
   * when the owner shows it. Own profile returns everything.
   */
  async function profileView(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    if (!PLAYER_ID_RE.test(body.targetId || '')) {
      return fail(400, 'Invalid player');
    }
    const target = await loadProfile(body.targetId);
    if (!target) return fail(404, 'Player not found');
    let me = null;
    if (body.playerId !== undefined && body.playerId !== null) {
      me = await verifyProfile(body.playerId, body.profileToken);
      if (!me) return fail(403, 'Invalid profile');
    }
    const isSelf = !!(me && me.playerId === target.playerId);
    if (!isSelf && me && target.blocked[me.playerId]) {
      return fail(404, 'Player not found'); // blocked = invisible
    }
    const view = {
      playerId: target.playerId,
      name: target.name,
      avatar: target.avatar,
      flag: target.flag,
      level: target.level,
      rating: target.rating,
      stats: target.stats,
      achievements: target.achievements,
      isFriend: !!(me && me.friends[target.playerId]),
      blockedByMe: !!(me && me.blocked[target.playerId])
    };
    if (isSelf || target.privacy.showFriends) {
      view.friends = Object.keys(target.friends);
    }
    if (isSelf || target.privacy.showBlocked) {
      view.blocked = Object.keys(target.blocked);
    }
    if (isSelf) view.privacy = target.privacy;
    if (isSelf || target.privacy.showOnline) {
      const presence = normalizePresence(await db.get('presence'));
      const t = now();
      view.online = Object.keys(presence).some((u) =>
        presence[u].pid === target.playerId && isPresent(presence, u, t));
    }
    return ok({ profile: view });
  }

  // ------------------------------------------------------------- lobby chat
  const lobbyChatLast = new Map(); // playerId -> last ts (slow mode)
  async function lobbyChat(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Create a profile to chat');
    if (typeof body.text !== 'string') return fail(400, 'Message needed');
    const text = body.text.trim();
    if (text.length < 1 || text.length > MAX_LOBBY_CHAT_LEN) {
      return fail(400, 'Message must be 1-' + MAX_LOBBY_CHAT_LEN + ' characters');
    }
    if (/[\u0000-\u001f\u007f]/.test(text)) return fail(400, 'Invalid characters');
    const t = now();
    const muted = await mutedFail(me.playerId, t);
    if (muted) return muted;
    const last = lobbyChatLast.get(me.playerId) || 0;
    if (t - last < 3000) return fail(429, 'Slow mode: wait a few seconds');
    lobbyChatLast.set(me.playerId, t);
    const entry = {
      id: sha256Hex(me.playerId + '|' + t + '|' + text).slice(0, 16),
      pid: me.playerId, name: me.name, flag: me.flag, level: me.level,
      text: filterProfanity(text), ts: t
    };
    await db.transact('lobbyChat', (raw) => {
      const all = isObj(raw) ? toArray(raw.messages) : [];
      // Retention: last 50 AND max age 24h, pruned on every write
      // (existing duplicate rows age out within a day).
      const messages = all.filter((m) =>
        m && t - toInt(m.ts, 0) <= LOBBY_CHAT_MAX_AGE_MS);
      // Identical text from the same player within 10 minutes is one
      // message, never two (retries, double-taps, repeated test runs
      // under one profile). Compared post-filter, as stored.
      const dupe = messages.some((m) => m && (m.id === entry.id ||
        (m.pid === entry.pid && m.text === entry.text &&
         t - toInt(m.ts, 0) < LOBBY_CHAT_DEDUPE_MS)));
      if (dupe) return { messages: messages.slice(-LOBBY_CHAT_CAP) };
      return { messages: messages.concat([entry]).slice(-LOBBY_CHAT_CAP) };
    });
    return ok({});
  }

  // -------------------------------------------------------------------- DMs
  function dmPairKey(a, b) {
    return [a, b].sort().join('_');
  }
  async function dmPeer(body) {
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return { error: fail(403, 'Invalid profile') };
    if (!PLAYER_ID_RE.test(body.friendId || '')) return { error: fail(400, 'Invalid friend') };
    if (!me.friends[body.friendId]) return { error: fail(403, 'DMs are for friends only') };
    if (me.blocked[body.friendId]) return { error: fail(403, 'You blocked this player') };
    const peer = await loadProfile(body.friendId);
    if (!peer) return { error: fail(404, 'Player not found') };
    if (peer.blocked[me.playerId]) return { error: fail(403, 'Cannot message this player') };
    if (!peer.friends[me.playerId]) return { error: fail(403, 'DMs are for friends only') };
    return { me, peer };
  }
  async function sendDm(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const checked = await dmPeer(body);
    if (checked.error) return checked.error;
    if (typeof body.text !== 'string') return fail(400, 'Message needed');
    const text = body.text.trim();
    if (text.length < 1 || text.length > MAX_LOBBY_CHAT_LEN) {
      return fail(400, 'Message must be 1-' + MAX_LOBBY_CHAT_LEN + ' characters');
    }
    if (/[\u0000-\u001f\u007f]/.test(text)) return fail(400, 'Invalid characters');
    const t = now();
    const muted = await mutedFail(checked.me.playerId, t);
    if (muted) return muted;
    const filtered = filterProfanity(text);
    const key = 'dms/' + dmPairKey(checked.me.playerId, body.friendId);
    const existingRaw = await db.get(key);
    const existing = (isObj(existingRaw) ? toArray(existingRaw.messages) : [])
      .filter((m) => isObj(m) && t - toInt(m.ts, 0) <= DM_MAX_AGE_MS);
    const mine = existing.filter((m) => m.fromPid === checked.me.playerId);
    const lastMine = mine.length ? mine[mine.length - 1] : null;
    if (lastMine && lastMine.text === filtered &&
        t - toInt(lastMine.ts, 0) < DM_DEDUPE_MS) {
      return ok({ deduped: true });
    }
    if (lastMine && t - toInt(lastMine.ts, 0) < DM_SLOW_MS) {
      return fail(429, 'Slow mode: wait a few seconds');
    }
    const entry = {
      fromPid: checked.me.playerId, name: checked.me.name,
      text: filtered, ts: t
    };
    await db.transact(key, (raw) => {
      const messages = (isObj(raw) ? toArray(raw.messages) : [])
        .filter((m) => isObj(m) && t - toInt(m.ts, 0) <= DM_MAX_AGE_MS);
      return { messages: messages.concat([entry]).slice(-DM_CAP) };
    });
    return ok({});
  }
  async function getDms(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const checked = await dmPeer(body);
    if (checked.error) return checked.error;
    const raw = await db.get('dms/' + dmPairKey(checked.me.playerId, body.friendId));
    const t = now();
    const messages = (isObj(raw) ? toArray(raw.messages).filter(isObj) : [])
      .filter((m) => t - toInt(m.ts, 0) <= DM_MAX_AGE_MS)
      .slice(-DM_CAP);
    return ok({ messages });
  }

  // ------------------------------------------------------------------ report
  /**
   * Report flow (Milestone 7): reason categories, server-only queue
   * (reports/, status 'new' for the runbook review), reporter daily
   * cap, same reporter+target deduped for 24 h, and auto chat-mute
   * tiers from DISTINCT reporters (docs/MODERATION.md). Feedback to
   * the reporter says whether action was taken, never tier details.
   */
  async function reportPlayer(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Invalid profile');
    if (!REPORT_REASONS.includes(body.reason)) return fail(400, 'Invalid reason');
    const targetId = typeof body.targetId === 'string' ? body.targetId : '';
    if (!PLAYER_ID_RE.test(targetId) || targetId === me.playerId) {
      return fail(400, 'Invalid player');
    }
    const target = await loadProfile(targetId);
    if (!target) return fail(404, 'Player not found');
    const t = now();
    // Reporter daily cap (report-spam guard), server-only record.
    let capped = false;
    try {
      await db.transact('secrets/moderation/reporters/' + me.playerId,
        (raw) => {
          const stamps = (isObj(raw) ? toArray(raw.stamps) : [])
            .filter((ts) => Number.isFinite(ts) &&
              t - ts < 24 * 60 * 60 * 1000);
          if (stamps.length >= REPORT_DAILY_CAP) {
            capped = true;
            return { stamps, updatedAt: t };
          }
          stamps.push(t);
          return { stamps, updatedAt: t };
        });
    } catch (err) { /* best effort; endpoint rate limit still applies */ }
    if (capped) return fail(429, 'Too many reports today', 'rate_limited');
    const from = reporterHash(me.playerId);
    let duplicate = false;
    let action = 'recorded';
    try {
      await db.transact('secrets/moderation/targets/' + targetId, (raw) => {
        const mod = normalizeModeration(raw, t);
        duplicate = mod.reports.some((r) =>
          r.from === from && t - r.ts < REPORT_DEDUPE_MS);
        if (!duplicate) {
          mod.reports.push({ from, reason: body.reason, ts: t });
          const distinct = new Set(mod.reports.map((r) => r.from)).size;
          for (const tier of MUTE_TIERS) {
            if (distinct >= tier.reports) {
              const until = t + tier.ms;
              if (until > mod.muteUntil) {
                mod.muteUntil = until;
                action = 'chat-restricted';
              }
              break;
            }
          }
        }
        return {
          reports: mod.reports.slice(-100),
          muteUntil: mod.muteUntil,
          updatedAt: t
        };
      });
    } catch (err) { /* queue write below still records the report */ }
    if (!duplicate) {
      const report = {
        fromPid: me.playerId, targetId,
        reason: body.reason, ts: t, status: 'new'
      };
      if (validRoomId(body.roomId)) report.roomId = body.roomId;
      const reportId = t.toString(36) + randomCode(6).toLowerCase();
      await db.put('reports/' + reportId, report);
    }
    return ok({ reported: true, duplicate, action });
  }

  // --------------------------------------------------------- result recording
  /**
   * Record a finished game into profiles exactly once: stats, XP, rating,
   * weekly wins, streak, achievements. Only server-written results count;
   * there is no client intent that submits a score.
   */
  // ------------------------------------------------- integrity (server-only)
  // Anti-farming history lives in secrets/integrity/{pid}: opponent-set
  // hashes + meeting outcomes + suspicious-pattern flags. It is never
  // part of the public profile and never shown to other players.
  function oppSetKey(pids) {
    return sha256Hex('opp|' + pids.slice().sort().join(',')).slice(0, 32);
  }
  function pidHash(pid) {
    return sha256Hex('pid|' + pid).slice(0, 32);
  }
  async function loadIntegrity(pid) {
    try {
      const raw = await db.get('secrets/integrity/' + pid);
      if (!isObj(raw)) return { meetings: [], opponents: [], flags: [] };
      return {
        meetings: toArray(raw.meetings).filter(isObj).map((m) => ({
          ts: toInt(m.ts, 0), won: m.won === true,
          oppKey: String(m.oppKey || '').slice(0, 32)
        })).filter((m) => m.oppKey),
        opponents: toArray(raw.opponents)
          .filter((x) => typeof x === 'string').slice(0, 500),
        flags: toArray(raw.flags).filter((x) => typeof x === 'string')
      };
    } catch (err) {
      return { meetings: [], opponents: [], flags: [] };
    }
  }
  async function saveIntegrity(pid, data, t) {
    try {
      await db.put('secrets/integrity/' + pid, {
        meetings: data.meetings.slice(-200),
        opponents: data.opponents.slice(0, 500),
        flags: data.flags,
        updatedAt: t
      });
    } catch (err) { /* best effort; rating already recorded */ }
  }

  /**
   * Persist replay events captured during a committed room
   * transaction. Events live server-only (secrets/history-events),
   * keyed by moveSeq so a duplicate flush overwrites identically.
   * Best effort: replay recording must never break a live game.
   */
  async function flushHistoryEvents(roomId, startedAt, sink) {
    if (!sink || !sink.length || !startedAt) return;
    for (const event of sink.slice(0, replayCore.MAX_EVENTS)) {
      try {
        await db.put('secrets/history-events/' + roomId + '/' +
          startedAt + '/' + event.q, event);
      } catch (err) { /* best effort */ }
    }
  }

  async function recordGameResult(roomId) {
    let snapshot = null;
    await db.transact('rooms/' + roomId, (raw) => {
      const room = normalizeRoom(raw);
      if (!room || room.status !== 'finished' || !room.state ||
          room.state.winner === null || room.resultRecorded) {
        return undefined;
      }
      room.resultRecorded = true;
      snapshot = room;
      return serializeRoom(room);
    });
    if (!snapshot) return;
    const t = now();
    const winnerSeat = snapshot.state.winner;
    const teamMode = !!(snapshot.options && snapshot.options.teamMode);
    const winTeam = teamMode ? snapshot.state.winningTeam : null;
    const seats = snapshot.seats
      .map((seat, i) => ({ seat, i }))
      .filter((x) => x.seat);
    const isWinnerSeat = (i) => teamMode
      ? (winTeam !== null && i % 2 === winTeam)
      : i === winnerSeat;
    const winners = seats.filter((x) => isWinnerSeat(x.i));
    const losers = seats.filter((x) => !isWinnerSeat(x.i));
    // A seat counts for ranked rating only when a human profile holder
    // actually played it (not a bot seat, not a bot takeover).
    const rankedSeat = (x) =>
      !!(x.seat.pid && !x.seat.bot && !isBotSeatUid(x.seat.uid));
    const rankedWinners = winners.filter(rankedSeat);
    const rankedLosers = losers.filter(rankedSeat);
    // Anti-farming: bot-only / guest-only opposition earns XP and stats
    // but NO ranked rating. Ranked needs profile humans on both sides.
    const ranked = rankedWinners.length > 0 && rankedLosers.length > 0;

    // Season rollover first, so deltas apply to post-reset ratings.
    const currentRating = {};
    for (const x of seats) {
      if (!x.seat.pid || isBotSeatUid(x.seat.uid)) continue;
      const updated = await updateOwnProfile(x.seat.pid, (p) => {
        applySeasonRollover(p, t);
      });
      currentRating[x.i] = updated ? updated.rating : (x.seat.rating || 1000);
    }
    const ratingOf = (x) => currentRating[x.i] || x.seat.rating || 1000;
    const avg = (list) => list.length
      ? list.reduce((sum, x) => sum + ratingOf(x), 0) / list.length : 1000;

    // Repeat-opponent diminishing returns: the game factor is the
    // smallest participant factor, keeping the transfer symmetric.
    const integrity = {};
    let gameFactor = 1;
    if (ranked) {
      for (const x of seats.filter(rankedSeat)) {
        const opponents = (isWinnerSeat(x.i) ? rankedLosers : rankedWinners)
          .map((y) => y.seat.pid);
        const key = oppSetKey(opponents);
        const data = await loadIntegrity(x.seat.pid);
        const recentSame = data.meetings.filter((m) =>
          m.oppKey === key && t - m.ts < progression.REPEAT_WINDOW_MS).length;
        const factor = progression.repeatFactor(recentSame + 1);
        if (factor < gameFactor) gameFactor = factor;
        integrity[x.i] = { data, key, opponents };
      }
    }
    const gain = ranked
      ? Math.round(ratingDelta(avg(rankedWinners), avg(rankedLosers)) * gameFactor)
      : 0;
    // Solo: losers share the winner's gain (zero-sum). 2v2: full team
    // delta per player on each side (also zero-sum across the table).
    const soloLossEach = rankedLosers.length
      ? Math.round(gain / rankedLosers.length) : 0;
    const summary = {};
    for (const { seat, i } of seats) {
      if (!seat.pid || isBotSeatUid(seat.uid)) continue;
      const won = isWinnerSeat(i);
      const captures = snapshot.state.stats.captures[i] || 0;
      const sixes = snapshot.state.stats.sixes[i] || 0;
      const xpGain = 20 + (won ? 50 : 0) + captures * 2 + sixes;
      const delta = !rankedSeat({ seat, i }) ? 0
        : won ? gain : (teamMode ? -gain : -soloLossEach);
      let unlocked = [];
      const integ = integrity[i];
      await updateOwnProfile(seat.pid, (p) => {
        applySeasonRollover(p, t);
        p.stats.played += 1;
        if (won) p.stats.won += 1;
        if (teamMode) {
          p.stats.teamPlayed += 1;
          if (won) p.stats.teamWon += 1;
        }
        p.stats.winStreak = won ? (p.stats.winStreak || 0) + 1 : 0;
        p.stats.bestWinStreak = Math.max(
          p.stats.bestWinStreak || 0, p.stats.winStreak);
        p.stats.captures += captures;
        p.stats.sixes += sixes;
        p.xp += xpGain;
        p.level = levelForXp(p.xp);
        p.rating = progression.clampRating(p.rating + delta);
        p.season.played += 1;
        if (won) p.season.wins += 1;
        p.season.rating = progression.clampRating(p.season.rating + delta);
        if (integ) {
          p.ranked.games += 1;
          const known = new Set(integ.data.opponents);
          integ.opponents.forEach((pid) => known.add(pidHash(pid)));
          p.ranked.opponents = known.size;
        }
        const week = isoWeekKey(t);
        if (p.weekly.week !== week) p.weekly = { week, wins: 0 };
        if (won) p.weekly.wins += 1;
        const today = utcDayKey(t);
        const yesterday = utcDayKey(t - 24 * 3600 * 1000);
        if (p.lastPlayedDay === today) {
          // streak unchanged
        } else if (p.lastPlayedDay === yesterday) {
          p.streak += 1;
        } else {
          p.streak = 1;
        }
        p.lastPlayedDay = today;
        p.lastSeen = t;
        for (const ach of ACHIEVEMENTS) {
          if (!p.achievements.includes(ach.id) && ach.test(p)) {
            p.achievements.push(ach.id);
            unlocked.push(ach.id);
          }
        }
      });
      if (integ) {
        const data = integ.data;
        data.meetings = data.meetings
          .filter((m) => t - m.ts < 30 * progression.REPEAT_WINDOW_MS);
        data.meetings.push({ ts: t, won, oppKey: integ.key });
        const known = new Set(data.opponents);
        integ.opponents.forEach((pid) => known.add(pidHash(pid)));
        data.opponents = Array.from(known);
        const flags = progression.integrityFlags(data.meetings, t);
        flags.forEach((f) => {
          if (!data.flags.includes(f)) data.flags.push(f);
        });
        await saveIntegrity(seat.pid, data, t);
      }
      summary[String(i)] = {
        xpGain, ratingDelta: delta, ranked, achievements: unlocked
      };
    }
    if (Object.keys(summary).length) {
      await db.transact('rooms/' + roomId, (raw) => {
        const room = normalizeRoom(raw);
        if (!room) return undefined;
        room.resultSummary = summary;
        return serializeRoom(room);
      });
    }
    await buildReplay(roomId, snapshot, t);
  }

  /**
   * Build the bounded, versioned replay for a finished game from the
   * server-recorded event log, publish its unguessable id on the room
   * (the share link), and index it in each participant profile's
   * match history. Best effort throughout: a replay failure never
   * un-records a result. Participants + link holders can watch;
   * the replay itself lives server-only (secrets/replays).
   */
  async function buildReplay(roomId, snapshot, t) {
    try {
      if (snapshot.replayId) return snapshot.replayId;
      const startedAt = snapshot.startedAt;
      if (!startedAt) return null;
      const rawEvents = await db.get(
        'secrets/history-events/' + roomId + '/' + startedAt);
      const events = replayCore.normalizeEvents(
        rawEvents, snapshot.options && snapshot.options.piecesPerPlayer);
      if (!events.length) return null;
      const replayId = crypto.randomBytes(18).toString('base64url')
        .slice(0, 24);
      const seats = snapshot.seats.map((seat) => seat ? {
        name: seat.name, bot: !!seat.bot,
        ...(seat.flag ? { flag: seat.flag } : {}),
        ...(seat.level ? { level: seat.level } : {})
      } : null);
      const replay = replayCore.normalizeReplay({
        v: replayCore.SCHEMA,
        id: replayId,
        createdAt: t,
        startedAt,
        finishedAt: snapshot.state.lastMove
          ? snapshot.state.lastMove.ts : t,
        roomId,
        mode: 'online',
        options: snapshot.options,
        seats,
        winner: snapshot.state.winner,
        winningTeam: snapshot.state.winningTeam,
        stats: snapshot.state.stats,
        events
      });
      if (!replay) return null;
      const participants = snapshot.seats
        .map((seat, i) => ({ seat, i }))
        .filter((x) => x.seat && x.seat.pid && !isBotSeatUid(x.seat.uid));
      await db.put('secrets/replays/' + replayId, Object.assign({}, replay, {
        participants: participants.map((x) => x.seat.pid)
      }));
      await db.transact('rooms/' + roomId, (raw) => {
        const room = normalizeRoom(raw);
        if (!room || room.startedAt !== startedAt ||
            room.status !== 'finished') return undefined;
        room.replayId = replayId;
        return serializeRoom(room);
      });
      for (const x of participants) {
        const entry = replayCore.historyEntry(replay, x.i);
        try {
          await db.transact('secrets/history-index/' + x.seat.pid,
            (raw) => replayCore.appendHistory(
              raw, entry, replayCore.MAX_HISTORY, t));
        } catch (err) { /* best effort per participant */ }
      }
      try {
        await db.remove(
          'secrets/history-events/' + roomId + '/' + startedAt);
      } catch (err) { /* sweep cleans up with the room */ }
      return replayId;
    } catch (err) {
      return null;
    }
  }

  // ------------------------------------------------- replay / history
  /** Recent finished games for the verified profile (newest first). */
  async function matchHistory(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const me = await verifyProfile(body.playerId, body.profileToken);
    if (!me) return fail(403, 'Invalid profile');
    const raw = await db.get('secrets/history-index/' + me.playerId);
    return ok({
      history: replayCore.normalizeHistory(
        raw, replayCore.MAX_HISTORY, now())
    });
  }

  /**
   * Fetch one replay by its unguessable id. Anyone holding the share
   * link (or a participant, who receives the id on the finished room
   * and in match history) can watch; there is no listing/enumeration
   * path and participant profile ids are never returned.
   */
  async function replayGet(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    if (typeof body.replayId !== 'string' ||
        !replayCore.REPLAY_ID_RE.test(body.replayId)) {
      return fail(404, 'Replay not found');
    }
    const raw = await db.get('secrets/replays/' + body.replayId);
    const replay = replayCore.normalizeReplay(raw);
    if (!replay) return fail(404, 'Replay not found');
    if (replayCore.isExpired(replay, now())) {
      try { await db.remove('secrets/replays/' + body.replayId); }
      catch (err) { /* best effort */ }
      return fail(410, 'Replay has expired');
    }
    return ok({ replay });
  }

  // ------------------------------------------- operational monitoring
  const CLIENT_ERROR_KINDS = [
    'window-error', 'unhandled-rejection', 'legal-moves',
    'session-create', 'board', 'other'
  ];
  function scrubErrorText(text) {
    return String(text || '')
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, '[email]')
      .replace(/https?:\/\/\S+/g, '[url]')
      .replace(/\b\d{7,}\b/g, '[number]')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .slice(0, 200);
  }
  /**
   * Lightweight client error reporting: kind + scrubbed short message
   * + app version/language only. No uid, no name, no personal data.
   * Stored server-only, hard-capped at the newest 100 entries.
   */
  async function clientError(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const body = payloadOf(input);
    const kind = CLIENT_ERROR_KINDS.includes(body.kind)
      ? body.kind : 'other';
    const entry = {
      kind,
      message: scrubErrorText(body.message),
      version: typeof body.version === 'string'
        ? body.version.slice(0, 16) : '',
      lang: typeof body.lang === 'string' ? body.lang.slice(0, 8) : '',
      ts: now()
    };
    if (!entry.message) return ok({ recorded: false });
    try {
      await db.transact('secrets/client-errors', (raw) => {
        // RTDB may hand arrays back as numeric-key objects.
        const list = toArray(raw)
          .filter((e) => isObj(e) && typeof e.message === 'string');
        const last = list[list.length - 1];
        if (last && last.kind === entry.kind &&
            last.message === entry.message &&
            entry.ts - toInt(last.ts, 0) < 60000) {
          return list; // dedupe a crash loop
        }
        return list.concat([entry]).slice(-100);
      });
    } catch (err) { /* monitoring must never break play */ }
    return ok({ recorded: true });
  }

  /**
   * Health snapshot for operators/smoke tests: counts only, no room
   * ids or player data. stuckRooms = playing rooms with no activity
   * for over 30 minutes (the sweep threshold; see DEPLOYMENT.md).
   */
  async function health(uid, input) {
    const bad = guardUid(uid);
    if (bad) return bad;
    const t = now();
    const roomsRaw = await db.get('rooms');
    const counts = { waiting: 0, playing: 0, finished: 0, stuck: 0 };
    if (isObj(roomsRaw)) {
      for (const id of Object.keys(roomsRaw)) {
        const room = normalizeRoom(roomsRaw[id]);
        if (!room) continue;
        counts[room.status] = (counts[room.status] || 0) + 1;
        if (room.status === 'playing') {
          const last = Math.max(
            room.startedAt || 0,
            room.state && room.state.lastMove
              ? room.state.lastMove.ts || 0 : 0,
            room.state && room.state.dice
              ? room.state.dice.ts || 0 : 0);
          if (last && t - last > PLAYING_ABANDONED_MS) counts.stuck += 1;
        }
      }
    }
    return ok({
      version: SERVER_VERSION,
      time: t,
      rooms: counts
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
    spectateLeave,
    chat,
    hostMute,
    reclaimSeat,
    recoveryRequest,
    recoveryList,
    recoveryDecide,
    claimProfile,
    friendAdd,
    friendRemove,
    blockPlayer,
    inviteFriend,
    listInvites,
    inviteRespond,
    lobbyChat,
    sendDm,
    getDms,
    reportPlayer,
    setPrivacy,
    profileView,
    matchHistory,
    replayGet,
    clientError,
    health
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

module.exports = {
  createService,
  getDefaultService,
  _rollDice,
  DEFAULT_OPTIONS,
  cleanOptions,
  ratingDelta,
  progression,
  applySeasonRollover,
  levelForXp,
  ACHIEVEMENTS,
  EMOTES,
  filterProfanity,
  cleanIdempotencyKey,
  _fail: fail,
  _messageCodes: MESSAGE_CODES,
  _serverVersion: SERVER_VERSION,
  _cleanup: {
    WAITING_CLEANUP_MS, WAITING_MAX_MS,
    PLAYING_ABANDONED_MS, FINISHED_CLEANUP_MS
  },
  _community: {
    MAX_FRIENDS, MAX_BLOCKED, MAX_PENDING_INVITES,
    MAX_INVITES_PER_SENDER, INVITE_TTL_MS, DM_CAP, DM_SLOW_MS,
    DM_DEDUPE_MS, DM_MAX_AGE_MS, ROOM_CHAT_SLOW_MS,
    REPORT_DEDUPE_MS, REPORT_WINDOW_MS, REPORT_DAILY_CAP,
    MUTE_TIERS, DEFAULT_PRIVACY, LOBBY_CHAT_CAP,
    LOBBY_CHAT_MAX_AGE_MS
  }
};
