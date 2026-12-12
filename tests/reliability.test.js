'use strict';
/*
 * reliability.test.js — Milestone 5 online reliability + round-6 fixes.
 * Disconnect/reconnect matrix, room lifecycle cleanup, latency
 * instrumentation, concurrent-duplicate / stale / spectator abuse,
 * rate-limit behaviour, error-code catalogue, and a local soak test.
 * All mocked/in-memory: no network, no live Firebase.
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { createService, _messageCodes, _cleanup } =
  require('../api/_lib/game-service');
const ratelimit = require('../api/_lib/ratelimit');
const Net = require('../js/net.js');
const Offline = require('../js/core/offline.js');
const I18N = require('../js/i18n.js');

let checks = 0;
function check(cond, label) {
  checks++;
  assert(cond, label);
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

function makeFakeDb() {
  const tree = {};
  const parts = (p) => String(p).split('/').filter((s) => s.length > 0);
  function getAt(path_) {
    let node = tree;
    for (const p of parts(path_)) {
      if (node === null || typeof node !== 'object') return null;
      node = node[p];
      if (node === undefined) return null;
    }
    return clone(node === undefined ? null : node);
  }
  function setAt(path_, value) {
    const ps = parts(path_);
    let node = tree;
    for (let i = 0; i < ps.length - 1; i++) {
      if (typeof node[ps[i]] !== 'object' || node[ps[i]] === null) node[ps[i]] = {};
      node = node[ps[i]];
    }
    const key = ps[ps.length - 1];
    if (value === null || value === undefined) delete node[key];
    else node[key] = clone(value);
  }
  return {
    tree,
    async get(p) { return getAt(p); },
    async put(p, v) { setAt(p, v); return clone(v); },
    async patch(p, partial) {
      const cur = getAt(p) || {};
      for (const k of Object.keys(partial)) {
        if (partial[k] === null) delete cur[k]; else cur[k] = clone(partial[k]);
      }
      setAt(p, cur);
      return clone(cur);
    },
    async remove(p) { setAt(p, null); return null; },
    async transact(p, fn) {
      const cur = getAt(p);
      const next = fn(clone(cur));
      if (next === undefined) return { committed: false, value: cur };
      setAt(p, next);
      return { committed: true, value: getAt(p) };
    }
  };
}

function makeWorld() {
  const db = makeFakeDb();
  const clock = { t: 1700000000000 };
  const diceQueue = [];
  let seed = 123456789;
  const service = createService({
    db,
    now: () => clock.t,
    randomInt: () => {
      if (diceQueue.length) return diceQueue.shift();
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 1 + (seed % 6);
    },
    turnMs: 30000, awayMs: 15000, takeoverMs: 60000
  });
  return {
    db, clock, diceQueue, service,
    advance(ms) { clock.t += ms; },
    async presence(uid, ageMs) {
      await db.put('presence/' + uid,
        { name: uid, ts: clock.t - (ageMs || 0) });
    },
    async room(id) { return db.get('rooms/' + id); },
    seat(raw, i) {
      return raw && raw.seats ? (raw.seats[String(i)] || raw.seats[i] || null) : null;
    }
  };
}

async function startedRoom(w, options) {
  const s = w.service;
  await w.presence('alice'); await w.presence('bob');
  const created = await s.createRoom('alice',
    { name: 'Alice', options: options || undefined });
  assert(created.status === 200, 'create: ' + JSON.stringify(created.body));
  const roomId = created.body.roomId;
  assert((await s.joinRoom('bob', { roomId, name: 'Bob' })).status === 200);
  assert((await s.startGame('alice', { roomId })).status === 200);
  return { roomId, created };
}

async function craftRoom(w, roomId, overrides) {
  const t = w.clock.t;
  const room = Object.assign({
    name: 'Crafted', host: 'alice', status: 'playing',
    createdAt: t, startedAt: t,
    seats: {
      '0': { uid: 'alice', name: 'Alice', bot: false, ready: true },
      '1': { uid: 'bob', name: 'Bob', bot: false, ready: true },
      '2': null, '3': null
    },
    spectators: {},
    state: {
      turn: 0, dice: null,
      pieces: [[-1, -1, -1, -1], [-1, -1, -1, -1],
        [-1, -1, -1, -1], [-1, -1, -1, -1]],
      moveSeq: 0, winner: null, lastMove: null, sixStreak: 0
    },
    log: ['Room created']
  }, overrides || {});
  await w.db.put('rooms/' + roomId, room);
  return room;
}

(async () => {
  /* ================= round-6 fixes (static + lifecycle) ================= */
  const html = read('index.html');
  const css = read('css/style.css');
  const mainJs = read('js/main.js');
  const actionsAt = html.indexOf('class="hud-actions"');
  const pauseAt = html.indexOf('id="btn-pause-hud"');
  const leaveAt = html.indexOf('id="btn-leave-hud"');
  check(actionsAt !== -1 && pauseAt > actionsAt && leaveAt > pauseAt,
    'R6-1: Pause+Leave share one hud-actions row, Pause beside Leave');
  check(html.indexOf('id="btn-pause-hud"') ===
    html.lastIndexOf('id="btn-pause-hud"'),
    'R6-1: exactly one Pause button (no covered duplicate)');
  const m5css = css.slice(css.indexOf('Milestone 5 + round-6'));
  check(m5css.includes('.hud-actions') && m5css.includes('min-height: 44px') &&
    m5css.includes('position: static'),
    'R6-1: actions row positioned once, buttons static >=44px');
  check(!/\.hud-pause \{\n  position: absolute;\n  top: calc\(118px/.test(m5css),
    'R6-1: Pause no longer at chat-pill position in the M5 layer');
  check(mainJs.includes("canPause: activeKind === 'local' && playing"),
    'R6-1: Pause visible in offline/pass games (canPause wiring)');
  check(!mainJs.includes("storageRemove(OFFLINE_SAVE_KEY);\n    currentOfflineSetup = null;\n  }\n  activeSession = null;"),
    'R6-2: Leave no longer destroys the offline save');
  check(mainJs.includes('Leave in an offline game is pause-and-exit') &&
    mainJs.includes("roomNow.status === 'finished'"),
    'R6-2: Leave keeps save, finished game clears it');
  check(mainJs.includes("storageRemove(OFFLINE_SAVE_KEY);\n    renderResumeCard();"),
    'R6-2: explicit Discard still clears the save');
  // Save lifecycle functional: leave (keep) -> resume; discard -> gone;
  // finished -> no save.
  {
    const setup = Offline.normalizeSetup({
      mode: 'pass',
      seats: [{ type: 'human', name: 'Ali' }, { type: 'human', name: 'Sara' },
        { type: 'empty', name: '' }, { type: 'empty', name: '' }],
      options: {}
    });
    const room = {
      id: 'OFFTEST1', status: 'playing',
      seats: [{ uid: 'a', name: 'Ali' }, { uid: 'b', name: 'Sara' }, null, null],
      options: setup.options,
      state: {
        turn: 1, dice: { value: 4, by: 'a', seq: 3, ts: 1000 },
        pieces: [[0, -1, -1, -1], [5, -1, -1, -1],
          [-1, -1, -1, -1], [-1, -1, -1, -1]],
        moveSeq: 3, winner: null, lastMove: { ts: 1000 }, sixStreak: 0
      }
    };
    const storage = {};
    const save = Offline.makeSave(setup, room, 2000);
    check(!!save, 'R6-2: unfinished offline game produces a save');
    storage.save = JSON.stringify(save); // Leave: keep
    const resumed = Offline.prepareRestore(
      Offline.parseSave(storage.save), 999999);
    check(resumed && resumed.room.state.turn === 1 &&
      resumed.room.state.dice.value === 4 &&
      resumed.room.state.pieces[1][0] === 5,
      'R6-2: resume after Leave restores turn/dice/pieces');
    delete storage.save; // explicit Discard
    check(Offline.parseSave(storage.save || null) === null,
      'R6-2: Discard removes the save');
    const finished = clone(room);
    finished.status = 'finished';
    finished.state.winner = 0;
    check(Offline.makeSave(setup, finished, 3000) === null,
      'R6-2: finished game produces no save');
  }
  check(mainJs.includes("t('passYourTurn'") &&
    mainJs.includes("t('passRolledTap'") &&
    mainJs.includes("t('passRolledNoMoves'") &&
    mainJs.includes("currentOfflineSetup.mode === 'pass'"),
    'R6-3: pass-and-play banner names the current human');
  check(mainJs.includes("banner = passMode ? t('passYourTurn', { name: myNameNow }) : t('yourTurn')"),
    'R6-3: vs-computer banner unchanged (yourTurn)');
  for (const lang of I18N.LANGS) {
    const strings = I18N.STRINGS[lang.code];
    for (const key of ['passYourTurn', 'passRolledTap', 'passRolledNoMoves',
      'connection', 'latencyMs', 'latencyUnknown', 'connGood', 'connFair',
      'connPoor', 'errNetwork', 'errRateLimited', 'errRoomNotFound',
      'errNotYourTurn', 'errIllegalMove', 'errStaleMove', 'errDiceRolled',
      'errRollFirst', 'errGameNotPlaying', 'errGameFinished', 'errHostOnly',
      'errSeatTaken', 'errRejoinCode', 'errServer', 'errUnauthorized']) {
      check(typeof strings[key] === 'string' && strings[key].length > 0,
        'R6/M5 i18n ' + lang.code + ' has ' + key);
    }
    check(strings.passYourTurn.includes('{name}') &&
      strings.passRolledTap.includes('{name}') &&
      strings.passRolledTap.includes('{n}') &&
      strings.latencyMs.includes('{n}'),
      'R6/M5 i18n placeholders ' + lang.code);
  }
  const keyCounts = I18N.LANGS.map((l) => Object.keys(I18N.STRINGS[l.code]).length);
  check(new Set(keyCounts).size === 1,
    'i18n parity: equal key counts ' + keyCounts.join(','));
  I18N.setLang('ur');
  check(I18N.t('passYourTurn', { name: 'علی' }).includes('علی') &&
    I18N.t('passYourTurn', { name: 'علی' }).includes('باری'),
    'R6-3: Urdu pass banner natural (باری)');
  I18N.setLang('en');
  check(html.includes('id="btn-update-dismiss"') &&
    mainJs.includes('btn-update-dismiss') &&
    mainJs.includes('}, 20000)') &&
    mainJs.includes("classList.remove('has-update-banner')"),
    'R6-4: update toast dismissible + auto-hides');
  check(m5css.includes('.update-banner') &&
    m5css.includes('pointer-events: none') &&
    m5css.includes('.update-banner button') &&
    m5css.includes('pointer-events: auto'),
    'R6-4: update toast never blocks taps (buttons only)');
  check(m5css.indexOf('.update-banner') !== -1 &&
    /top: calc\(64px/.test(m5css),
    'R6-4: update toast top-centre, clear of bottom sheets/controls');

  /* ================= disconnect / reconnect matrix ================= */
  {
    // Drop mid-turn (before roll): takeover after 60s, reclaim on return.
    const w = makeWorld(); const s = w.service;
    const { roomId } = await startedRoom(w);
    await w.presence('alice', 61000); // alice dropped
    await w.presence('bob', 0);
    let tick = await s.tick('bob', { roomId });
    check(tick.body.acted === true, 'matrix: tick acts after drop');
    let raw = await w.room(roomId);
    check(w.seat(raw, 0).bot === true,
      'matrix: dropped mid-turn seat taken over by bot');
    check(raw.host === 'bob', 'matrix: host migrated to present player');
    await w.presence('alice', 0); // alice back
    tick = await s.tick('alice', { roomId });
    raw = await w.room(roomId);
    check(w.seat(raw, 0).bot === false && w.seat(raw, 0).uid === 'alice',
      'matrix: returning player reclaims seat via own tick');
  }
  {
    // Drop mid-roll (dice pending): timer auto-acts, game never stuck.
    const w = makeWorld(); const s = w.service;
    const { roomId } = await startedRoom(w);
    w.diceQueue.push(6);
    const roll = await s.roll('alice', { roomId });
    check(roll.status === 200 && roll.body.value === 6, 'matrix: roll lands');
    await w.presence('alice', 61000);
    await w.presence('bob', 0);
    w.advance(31000); // turn timer expires with dice pending
    await w.presence('bob', 0);
    await s.tick('bob', { roomId });
    const raw = await w.room(roomId);
    check(raw.state.moveSeq >= 1 && raw.state.dice === null,
      'matrix: mid-roll drop auto-moved by tick, dice cleared');
  }
  {
    // Host drop in waiting room: migration, room survives.
    const w = makeWorld(); const s = w.service;
    await w.presence('alice'); await w.presence('bob');
    const created = await s.createRoom('alice', { name: 'Alice' });
    const roomId = created.body.roomId;
    await s.joinRoom('bob', { roomId, name: 'Bob' });
    await w.presence('alice', 20000); // host away >15s
    await w.presence('bob', 0);
    await s.tick('bob', { roomId });
    const raw = await w.room(roomId);
    check(raw && raw.host === 'bob',
      'matrix: waiting-room host drop migrates host');
  }
  {
    // Spectator drop: pruned; spectator actions rejected throughout.
    const w = makeWorld(); const s = w.service;
    const { roomId } = await startedRoom(w);
    await w.presence('dave');
    const spec = await s.spectateJoin('dave', { roomId, name: 'Dave' });
    check(spec.status === 200 && spec.body.spectator === true,
      'matrix: spectator joins');
    for (const [label, res] of [
      ['roll', await s.roll('dave', { roomId })],
      ['move', await s.move('dave', { roomId, piece: 0, moveSeq: 0 })],
      ['start', await s.startGame('dave', { roomId })],
      ['addBot', await s.addBot('dave', { roomId, seat: 2 })],
      ['setReady', await s.setReady('dave', { roomId, ready: true })]
    ]) {
      check(res.status >= 400 && res.body.ok === false,
        'matrix: spectator ' + label + ' rejected');
    }
    check((await s.roll('dave', { roomId })).body.code === 'not_your_turn',
      'matrix: spectator roll code not_your_turn');
    w.advance(181000);
    await w.presence('alice'); await w.presence('bob');
    await s.tick('alice', { roomId });
    const raw = await w.room(roomId);
    check(!raw.spectators || !raw.spectators.dave,
      'matrix: dropped spectator pruned');
  }
  {
    // Reclaim: wrong code, right code, rotation, expired (room gone).
    const w = makeWorld(); const s = w.service;
    const { roomId, created } = await startedRoom(w);
    check(!!created.body.rejoinCode, 'matrix: rejoin code issued');
    const wrong = await s.reclaimSeat('mallory',
      { roomId, code: 'ZZZZZZZZ' });
    check(wrong.status === 403 &&
      wrong.body.code === 'invalid_rejoin_code',
      'matrix: wrong reclaim code rejected generically');
    const right = await s.reclaimSeat('alice-new-phone',
      { roomId, code: created.body.rejoinCode });
    check(right.status === 200 && right.body.seat === 0,
      'matrix: right reclaim code restores seat on new phone');
    check(right.body.rejoinCode &&
      right.body.rejoinCode !== created.body.rejoinCode,
      'matrix: reclaim rotates the code');
    const oldCode = await s.reclaimSeat('mallory2',
      { roomId, code: created.body.rejoinCode });
    check(oldCode.status === 403, 'matrix: old code dead after rotation');
    const expired = await s.reclaimSeat('alice-new-phone',
      { roomId: 'GONE22', code: right.body.rejoinCode });
    check(expired.status === 403 &&
      expired.body.code === 'invalid_rejoin_code',
      'matrix: reclaim into deleted room fails generically (expired seat)');
  }

  /* ================= room lifecycle cleanup ================= */
  {
    const w = makeWorld(); const s = w.service;
    // Playing + abandoned + inactive >30m -> deleted.
    await craftRoom(w, 'DEAD22', {
      createdAt: w.clock.t - 40 * 60000, startedAt: w.clock.t - 40 * 60000,
      state: {
        turn: 0, dice: null,
        pieces: [[0, -1, -1, -1], [0, -1, -1, -1],
          [-1, -1, -1, -1], [-1, -1, -1, -1]],
        moveSeq: 4, winner: null,
        lastMove: { seat: 1, piece: 0, from: -1, to: 0, captured: [],
          ts: w.clock.t - 31 * 60000 },
        sixStreak: 0
      }
    });
    await w.presence('alice', 3600000); await w.presence('bob', 3600000);
    const res = await s.tick('carol', { roomId: 'DEAD22' });
    check(res.body.deleted === true && (await w.room('DEAD22')) === null,
      'cleanup: abandoned playing room deleted (stuck-room sweep)');
    // Same age but a human is present -> kept.
    await craftRoom(w, 'LIVE22', {
      createdAt: w.clock.t - 40 * 60000, startedAt: w.clock.t - 40 * 60000,
      state: {
        turn: 0, dice: null,
        pieces: [[0, -1, -1, -1], [0, -1, -1, -1],
          [-1, -1, -1, -1], [-1, -1, -1, -1]],
        moveSeq: 4, winner: null,
        lastMove: { seat: 1, piece: 0, from: -1, to: 0, captured: [],
          ts: w.clock.t - 31 * 60000 },
        sixStreak: 0
      }
    });
    await w.presence('alice', 0); await w.presence('bob', 3600000);
    const kept = await s.tick('alice', { roomId: 'LIVE22' });
    check(kept.body.deleted === false && (await w.room('LIVE22')) !== null,
      'cleanup: old playing room with present human kept');
    // Fresh spectator watching bots -> kept.
    await craftRoom(w, 'WATCH2', {
      createdAt: w.clock.t - 40 * 60000, startedAt: w.clock.t - 40 * 60000,
      spectators: { dave: { name: 'Dave', ts: w.clock.t - 1000 } },
      state: {
        turn: 0, dice: null,
        pieces: [[0, -1, -1, -1], [0, -1, -1, -1],
          [-1, -1, -1, -1], [-1, -1, -1, -1]],
        moveSeq: 4, winner: null,
        lastMove: { seat: 1, piece: 0, from: -1, to: 0, captured: [],
          ts: w.clock.t - 31 * 60000 },
        sixStreak: 0
      }
    });
    await w.presence('alice', 3600000); await w.presence('bob', 3600000);
    const watched = await s.tick('dave', { roomId: 'WATCH2' });
    check(watched.body.deleted === false,
      'cleanup: fresh spectator keeps bot game alive');
    // Recent activity, nobody present -> kept (rejoin window).
    await craftRoom(w, 'RECENT', {
      createdAt: w.clock.t - 10 * 60000, startedAt: w.clock.t - 10 * 60000
    });
    const recent = await s.tick('carol', { roomId: 'RECENT' });
    check(recent.body.deleted === false,
      'cleanup: recently active playing room kept for rejoin');
    // Waiting hard cap even with host present.
    await craftRoom(w, 'OLDWAI', {
      status: 'waiting', state: null,
      createdAt: w.clock.t - _cleanup.WAITING_MAX_MS - 1000,
      startedAt: null
    });
    await w.presence('alice', 0);
    const capped = await s.tick('alice', { roomId: 'OLDWAI' });
    check(capped.body.deleted === true,
      'cleanup: waiting room hard cap deletes even with host present');
    check(_cleanup.PLAYING_ABANDONED_MS === 30 * 60000 &&
      _cleanup.FINISHED_CLEANUP_MS === 30 * 60000,
      'cleanup: TTL constants as documented');
  }

  /* ================= concurrency / stale / abuse ================= */
  {
    const w = makeWorld(); const s = w.service;
    const { roomId } = await startedRoom(w);
    w.diceQueue.push(6, 2, 2, 2);
    // Concurrent duplicate roll, SAME idempotency key: applied once.
    const [r1, r2] = await Promise.all([
      s.roll('alice', { roomId, idempotencyKey: 'dup-roll-00001' }),
      s.roll('alice', { roomId, idempotencyKey: 'dup-roll-00001' })
    ]);
    check(r1.status === 200 && r2.status === 200 &&
      r1.body.value === r2.body.value,
      'abuse: concurrent duplicate roll same key, same result');
    check([r1, r2].filter((r) => r.body.idempotentReplay).length === 1,
      'abuse: exactly one concurrent roll is the replay');
    // Concurrent duplicate move, same key: applied once.
    const [m1, m2] = await Promise.all([
      s.move('alice', { roomId, piece: 0, moveSeq: 0, idempotencyKey: 'dup-move-00001' }),
      s.move('alice', { roomId, piece: 0, moveSeq: 0, idempotencyKey: 'dup-move-00001' })
    ]);
    check(m1.status === 200 && m2.status === 200,
      'abuse: concurrent duplicate move same key both ok');
    let raw = await w.room(roomId);
    check(raw.state.moveSeq === 1,
      'abuse: concurrent duplicate move applied exactly once');
    // Concurrent rolls, DIFFERENT keys: one wins, one conflicts.
    // (alice rolled 6 -> extra turn, still alice, no dice now)
    const [c1, c2] = await Promise.all([
      s.roll('alice', { roomId, idempotencyKey: 'race-roll-0001' }),
      s.roll('alice', { roomId, idempotencyKey: 'race-roll-0002' })
    ]);
    const statuses = [c1.status, c2.status].sort();
    check(statuses[0] === 200 && statuses[1] === 409,
      'abuse: concurrent rolls different keys -> one 200 one 409');
    const loser = c1.status === 409 ? c1 : c2;
    check(loser.body.code === 'dice_already_rolled',
      'abuse: losing concurrent roll code dice_already_rolled');
    // Stale client: old moveSeq rejected with specific code (dice is
    // pending from the race winner, so the stale check is reached).
    const stale = await s.move('alice',
      { roomId, piece: 1, moveSeq: 0, idempotencyKey: 'stale-move-001' });
    check(stale.status === 409 && stale.body.code === 'stale_move',
      'abuse: stale moveSeq rejected (stale_move)');
    // Spectator flood: state untouched.
    await s.spectateJoin('dave', { roomId, name: 'Dave' });
    const before = JSON.stringify((await w.room(roomId)).state);
    let rejected = 0;
    for (let i = 0; i < 50; i++) {
      const res = await s.roll('dave',
        { roomId, idempotencyKey: 'spec-flood-' + i });
      if (res.status >= 400) rejected++;
    }
    check(rejected === 50, 'abuse: 50 spectator rolls all rejected');
    check(JSON.stringify((await w.room(roomId)).state) === before,
      'abuse: spectator flood left state untouched');
    raw = await w.room(roomId);
    check(Object.keys(raw.idem || {}).length <= 32,
      'abuse: idempotency records bounded');
  }
  {
    // Rate limiter behaviour (mocked clock).
    ratelimit._reset();
    let allowed = 0;
    for (let i = 0; i < 50; i++) {
      if (ratelimit.allow('uid-x', 40, 10000, 1000000, 'roll')) allowed++;
    }
    check(allowed === 40, 'ratelimit: per-uid bucket caps at limit');
    check(ratelimit.allow('uid-x', 40, 10000, 1000000 + 10001, 'roll') === true,
      'ratelimit: window slides, caller recovers');
    check(ratelimit.allow('uid-y', 40, 10000, 1000000, 'roll') === true,
      'ratelimit: other uid unaffected');
    ratelimit._reset();
    const headers = { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' };
    let ipAllowed = 0;
    for (let i = 0; i < 30; i++) {
      if (ratelimit.allowIp(headers, 18, 10000, 2000000, 'create')) ipAllowed++;
    }
    check(ipAllowed === 18,
      'ratelimit: per-IP bucket caps uid rotation from one address');
    check(ratelimit.allowIp({}, 18, 10000, 2000000, 'create') === true,
      'ratelimit: missing IP allowed (per-uid still applies)');
    ratelimit._reset();
  }

  /* ================= latency instrumentation ================= */
  {
    const stats = Net._latencyStats;
    check(stats([]).quality === 'unknown' && stats([]).medianMs === null,
      'latency: no samples = unknown');
    const good = stats([{ ms: 100 }, { ms: 200 }, { ms: 240 }]);
    check(good.medianMs === 200 && good.quality === 'good',
      'latency: median <=250ms = good');
    check(stats([{ ms: 700 }]).quality === 'fair',
      'latency: median 700ms = fair (boundary)');
    check(stats([{ ms: 701 }]).quality === 'poor',
      'latency: median >700ms = poor');
    const many = stats(Array.from({ length: 20 }, (_, i) => ({ ms: i * 10 })));
    check(many.samples === 20 && many.p95Ms === 190 && many.lastMs === 190,
      'latency: p95 + last computed');
    // Online session records RTT on existing intents (fake firebase).
    let nowMs = 5000000;
    const user = { uid: 'lat-uid', getIdToken: async () => 'tok' };
    const fakeDb = {
      ref: () => ({
        on: () => {}, off: () => {},
        onDisconnect: () => ({ remove: async () => {}, cancel: async () => {} }),
        set: async () => {}, remove: async () => {},
        once: async () => ({ val: () => null })
      })
    };
    const app = { database: () => fakeDb, auth: () => ({ currentUser: user }) };
    global.window = {
      firebase: {
        apps: [app], app: () => app,
        initializeApp: () => app,
        database: () => fakeDb, auth: () => ({ currentUser: user })
      }
    };
    const session = Net.createOnlineSession({
      config: { apiKey: 'test-key', databaseURL: 'https://example.firebasedatabase.app' },
      name: 'Lat',
      now: () => nowMs,
      scheduler: {
        setTimeout: (fn) => setTimeout(fn, 0), clearTimeout: () => {},
        setInterval: () => 0, clearInterval: () => {}
      },
      fetchImpl: async () => {
        nowMs += 180; // simulated server RTT
        return {
          status: 200,
          json: async () => ({ ok: true, acted: false })
        };
      }
    });
    const res = await session.intent('tick', { roomId: 'ABC123' });
    check(res && res.ok === true, 'latency: intent succeeds via fake fetch');
    check(session.latency.samples === 1 &&
      session.latency.medianMs === 180 &&
      session.latency.quality === 'good',
      'latency: RTT recorded from existing tick intent, no ping endpoint');
    check(session.latencySamples().length === 1 &&
      session.latencySamples()[0].action === 'tick',
      'latency: sample carries action name');
    if (session.destroy) await session.destroy();
    delete global.window;
    const communityJs = read('js/community.js');
    check(communityJs.includes("t('connection')") &&
      communityJs.includes('sess.latency') &&
      communityJs.includes("t('latencyMs'"),
      'latency: Settings shows connection readout');
  }

  /* ================= error catalogue ================= */
  {
    const doc = read('docs/ERRORS.md');
    for (const code of Object.values(_messageCodes)) {
      check(doc.includes('`' + code + '`'),
        'errors: docs/ERRORS.md catalogues ' + code);
    }
    for (const code of ['invalid_request', 'unauthorized', 'forbidden',
      'not_found', 'conflict', 'payload_too_large', 'rate_limited',
      'server_error', 'method_not_allowed', 'unknown_action',
      'invalid_json', 'idempotency_conflict', 'reclaim_rate_limited',
      'network_error']) {
      check(doc.includes('`' + code + '`'),
        'errors: docs/ERRORS.md catalogues ' + code);
    }
    check(mainJs.includes('ERROR_MESSAGE_KEYS') &&
      mainJs.includes('session.lastErrorCode'),
      'errors: client maps codes to localised messages');
  }

  /* ===== v3.1.5: dead RTDB socket, HTTPS fallback (12 Dec outage) ===== */
  {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const rawRoom = {
      name: 'Diag', host: 'sock-uid', status: 'waiting',
      createdAt: Date.now(),
      seats: { 0: { uid: 'sock-uid', name: 'Diag', bot: false, ready: true } },
      state: null, log: []
    };
    const user = { uid: 'sock-uid', getIdToken: async () => 'tok' };
    // Socket listeners NEVER fire: .info/connected stays silent,
    // exactly like Saud + Muse browser on 12 Dec.
    const fakeDb = {
      ref: () => ({
        on: () => {}, off: () => {},
        onDisconnect: () => ({ remove: async () => {}, cancel: async () => {} }),
        set: async () => {}, remove: async () => {},
        once: () => new Promise(() => {})
      }),
      goOnline: () => {}
    };
    const app = { database: () => fakeDb, auth: () => ({ currentUser: user }) };
    global.window = { firebase: {
      apps: [app], app: () => app, initializeApp: () => app,
      database: () => fakeDb, auth: () => ({ currentUser: user })
    } };
    const calls = [];
    const session = Net.createOnlineSession({
      config: { apiKey: 'test-key', databaseURL: 'https://example.firebasedatabase.app' },
      name: 'Diag', connectTimeoutMs: 30, restPollMs: 60000,
      roomPollMs: 60000, heartbeatMs: 60000,
      fetchImpl: async (url, opts) => {
        calls.push((opts && opts.method || 'GET') + ' ' + url);
        const json = async () => {
          if (url.includes('/api/create-room')) {
            return { ok: true, roomId: 'ROOM1', role: { seat: 0, host: true } };
          }
          if (url.includes('/rooms/ROOM1.json')) return rawRoom;
          if (url.includes('/rooms.json')) return { ROOM1: rawRoom };
          if (url.includes('/presence.json')) return { 'sock-uid': { ts: Date.now() } };
          return {};
        };
        return { ok: true, status: 200, json };
      }
    });
    const states = [];
    session.onConnectionState((st) => states.push(st));
    let listed = null;
    session.listRooms((rooms) => { listed = rooms; });
    await session.joinPresence();
    await sleep(200);
    check(session.connectionState === 'connected' &&
      session.transportMode === 'rest',
      'v3.1.5: dead socket + working HTTPS -> connected via REST fallback');
    check(listed && listed.length === 1 && listed[0].id === 'ROOM1',
      'v3.1.5: Live rooms populated by REST polling, not empty');
    check(calls.some((c) => c.startsWith('PUT ') && c.includes('/presence/sock-uid.json')),
      'v3.1.5: presence written over HTTPS when socket is down');
    const roomId = await session.createRoom('Diag', {});
    check(roomId === 'ROOM1' && session.room() && session.room().id === 'ROOM1',
      'v3.1.5: create-room enters via REST snapshot, never silent return');
    check(session.roomId() === 'ROOM1', 'v3.1.5: session exposes roomId');
    await session.destroy();

    // HTTPS dead too: must reach failed (banner + Retry), never
    // sit on Connecting forever; retryConnection reports honestly.
    const dead = Net.createOnlineSession({
      config: { apiKey: 'test-key', databaseURL: 'https://example.firebasedatabase.app' },
      name: 'Diag', connectTimeoutMs: 30, heartbeatMs: 60000,
      fetchImpl: async () => { throw new Error('offline'); }
    });
    await dead.joinPresence().catch(() => {});
    await sleep(200);
    check(dead.connectionState === 'failed',
      'v3.1.5: socket + HTTPS dead -> failed state, not infinite Connecting');
    check(await dead.retryConnection() === false &&
      dead.connectionState === 'failed',
      'v3.1.5: Retry button path re-probes and reports failure');
    await dead.destroy();
    delete global.window;
    const mainJs2 = read('js/main.js');
    const indexHtml = read('index.html');
    check(indexHtml.includes('btn-banner-retry') &&
      mainJs2.includes('retryConnection') &&
      mainJs2.includes('clearStaleActiveSession'),
      'v3.1.5: banner Retry button + stale current-game flag cleared');
  }

  /* ================= soak: many rooms/games, no stuck state ================= */
  {
    const w = makeWorld(); const s = w.service;
    const heapBefore = process.memoryUsage().heapUsed;
    // Concurrent room creation: unique codes, no collisions.
    await w.presence('alice');
    const created = await Promise.all(Array.from({ length: 30 }, (_, i) =>
      s.createRoom('host-' + i, { name: 'Host' + i })));
    check(created.every((r) => r.status === 200),
      'soak: 30 concurrent creates succeed');
    check(new Set(created.map((r) => r.body.roomId)).size === 30,
      'soak: concurrent room codes unique');
    // Full games driven by tick alone (timer auto-act), 2 pieces each.
    let finished = 0;
    for (let g = 0; g < 24; g++) {
      const host = 'soak-host-' + g;
      await w.presence(host);
      const c = await s.createRoom(host, {
        name: 'Soak' + g,
        options: { piecesPerPlayer: 2, turnSeconds: 15 }
      });
      assert(c.status === 200, 'soak create ' + g);
      const roomId = c.body.roomId;
      assert((await s.addBot(host, { roomId, seat: 1 })).status === 200);
      assert((await s.startGame(host, { roomId })).status === 200);
      let raw = await w.room(roomId);
      let ticks = 0;
      while (raw && raw.status === 'playing' && ticks < 600) {
        w.advance(16000);
        await w.presence(host);
        await s.tick(host, { roomId });
        raw = await w.room(roomId);
        ticks++;
      }
      check(raw && raw.status === 'finished',
        'soak: game ' + g + ' finished via tick (ticks=' + ticks + ')');
      if (raw && raw.status === 'finished') finished++;
      check(raw.log.length <= 30, 'soak: log capped in game ' + g);
      // Cleanup sweep after TTL removes it; nothing stuck.
      w.advance(_cleanup.FINISHED_CLEANUP_MS + 1000);
      const swept = await s.tick(host, { roomId });
      check(swept.body.deleted === true && (await w.room(roomId)) === null,
        'soak: finished room ' + g + ' swept after TTL');
    }
    check(finished === 24, 'soak: all 24 games finished, none stuck');
    // Abandoned waiting rooms from concurrent creates sweep away.
    w.advance(_cleanup.WAITING_CLEANUP_MS + 1000);
    let sweptWaiting = 0;
    for (const r of created) {
      const res = await s.tick('carol', { roomId: r.body.roomId });
      if (res.body.deleted) sweptWaiting++;
    }
    check(sweptWaiting === 30,
      'soak: all 30 abandoned waiting rooms swept');
    const roomsLeft = Object.keys(w.db.tree.rooms || {}).length;
    check(roomsLeft === 0, 'soak: no rooms left behind');
    const heapDeltaMb =
      (process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024);
    check(heapDeltaMb < 64,
      'soak: heap growth bounded (' + heapDeltaMb.toFixed(1) + ' MB)');
  }

  console.log('reliability: ' + checks + '/' + checks + ' checks passed');
})().catch((err) => {
  console.error('FAIL:', err && err.message);
  process.exit(1);
});
