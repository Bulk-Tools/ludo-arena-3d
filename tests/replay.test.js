'use strict';
/*
 * replay.test.js — Milestone 10 (v3.0.0): replay/history core,
 * server-recorded finished-game replays + profile match history,
 * share-link privacy, expiry, offline history recording, client
 * error reporting bounds, health action, release statics.
 * All mocked/in-memory: no network, no live Firebase.
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const Replay = require('../js/core/replay.js');
const I18N = require('../js/i18n.js');
const { createService } = require('../api/_lib/game-service');

let checks = 0;
function check(cond, label) {
  checks++;
  assert(cond, label);
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

// ------------------------------------------------------------ core
{
  const ev = Replay.makeEvent({
    q: 3, s: 0, d: 6, p: 1, m: 0, f: -1, t: 0,
    c: [[1, 2], [9, 9], 'x'], pieces: [[0, -1], [56], [], null],
    turn: 0, w: null, wt: null
  }, 2);
  check(ev.c.length === 1 && ev.c[0][0] === 1, 'core: captures whitelisted');
  check(ev.pieces.length === 4 && ev.pieces[0].length === 2 &&
    ev.pieces[3][0] === -1, 'core: pieces normalised to 4 rows');
  check(Replay.normalizeEvent({ q: 0, s: 9, d: 3 }) === null,
    'core: forged seat rejected');
  check(Replay.normalizeEvent({ q: 0, s: 0, d: 7 }) === null,
    'core: forged dice rejected');
  const list = Replay.normalizeEvents({
    2: { q: 2, s: 1, d: 2, p: -1, pieces: [[-1], [-1], [-1], [-1]] },
    0: { q: 0, s: 0, d: 6, p: 0, f: -1, t: 0, pieces: [[0], [-1], [-1], [-1]] },
    1: { q: 0, s: 0, d: 1, p: 0, pieces: [[9], [-1], [-1], [-1]] }
  }, 1 === 1 ? 2 : 2);
  check(list.length === 2 && list[0].q === 0 && list[1].q === 2,
    'core: RTDB object events sorted + deduped by seq');

  const replay = Replay.normalizeReplay({
    v: 1, id: 'abcdefghijkl', createdAt: 1000, startedAt: 900,
    finishedAt: 2000, mode: 'online',
    options: { piecesPerPlayer: 2, teamMode: true },
    seats: [{ name: 'A', bot: false, pid: 'SECRET1' }, null,
      { name: 'C', bot: true }, { name: 'D', bot: false }],
    winner: 0, winningTeam: 0,
    stats: { captures: [1, 0, 0, 0], sixes: [2, 0, 0, 0] },
    events: [
      { q: 0, s: 0, d: 6, p: 0, f: -1, t: 0, turn: 0,
        pieces: [[0, -1], [-1, -1], [-1, -1], [-1, -1]] },
      { q: 1, s: 0, d: 1, p: 0, f: 55, t: 56, turn: 0, w: 0, wt: 0,
        pieces: [[56, 56], [-1, -1], [-1, -1], [56, 56]] }
    ],
    participants: ['SECRET1']
  });
  check(replay && !JSON.stringify(replay).includes('SECRET1'),
    'core: normalizeReplay strips participant pids');
  check(Replay.stateAt(replay, -1).pieces[0][0] === -1 &&
    Replay.stateAt(replay, 0).pieces[0][0] === 0 &&
    Replay.stateAt(replay, 99).winner === 0,
    'core: stateAt start/mid/end clamped');
  check(Replay.isExpired(replay, 1000 + Replay.REPLAY_TTL_MS + 1) &&
    !Replay.isExpired(replay, 1000 + 1000), 'core: 90-day expiry');
  const entry = Replay.historyEntry(replay, 2);
  check(entry.won === true && entry.teamMode && entry.moves === 2,
    'core: team history entry won for teammate');
  check(Replay.historyEntry(replay, 1).won === false,
    'core: history entry lost for opponent');
  let hist = [];
  for (let i = 0; i < 60; i++) {
    hist = Replay.appendHistory(hist, {
      id: 'replayid' + String(i).padStart(4, '0'), ts: 1000 + i,
      names: ['A'], moves: 1
    }, Replay.MAX_HISTORY, 2000);
  }
  check(hist.length === Replay.MAX_HISTORY && hist[0].ts === 1059,
    'core: history capped newest-first');
  check(Replay.normalizeReplay({ v: 2, id: 'abcdefghijkl' }) === null,
    'core: unknown schema rejected');
}

// ------------------------------------------------------------ server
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
    // RTDB prunes empty ancestors.
    const stack = [tree];
    let cur = tree;
    for (let i = 0; i < ps.length - 1; i++) {
      cur = cur[ps[i]];
      if (cur === undefined) break;
      stack.push(cur);
    }
    for (let i = stack.length - 1; i > 0; i--) {
      if (stack[i] && typeof stack[i] === 'object' &&
          Object.keys(stack[i]).length === 0) {
        delete stack[i - 1][ps[i - 1]];
      }
    }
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

async function serverTests() {
  const db = makeFakeDb();
  const clock = { t: 1700000000000 };
  const diceQueue = [];
  const service = createService({
    db, now: () => clock.t,
    randomInt: () => (diceQueue.length ? diceQueue.shift() : 6),
    turnMs: 30000, awayMs: 15000, takeoverMs: 60000
  });
  const s = service;
  await db.put('presence/alice', { ts: clock.t });
  await db.put('presence/bob', { ts: clock.t });
  const host = await s.claimProfile('alice', { name: 'Alice' });
  const guest = await s.claimProfile('bob', { name: 'Bob' });
  check(host.body.playerId && guest.body.playerId, 'server: profiles claimed');
  const created = await s.createRoom('alice', {
    name: 'Alice', playerId: host.body.playerId,
    profileToken: host.body.profileToken,
    options: { piecesPerPlayer: 2 }
  });
  assert(created.status === 200, JSON.stringify(created.body));
  const roomId = created.body.roomId;
  assert((await s.joinRoom('bob', {
    roomId, name: 'Bob', playerId: guest.body.playerId,
    profileToken: guest.body.profileToken
  })).status === 200);
  assert((await s.startGame('alice', { roomId })).status === 200);

  // Pass event: Alice rolls 3 with all pieces in base -> no move.
  diceQueue.push(3);
  assert((await s.roll('alice', { roomId })).status === 200);
  clock.t += 1000;
  await s.tick('alice', { roomId });
  let room = await db.get('rooms/' + roomId);
  check(room.state.turn === 1 && room.state.moveSeq === 1,
    'server: pass resolved by tick');

  // Seed near-finish, Bob passes, Alice rolls 1 and finishes.
  room.state.pieces = [[55, 56], [-1, -1], [-1, -1], [-1, -1]];
  room.state.turn = 1;
  room.state.dice = null;
  await db.put('rooms/' + roomId, room);
  diceQueue.push(2);
  assert((await s.roll('bob', { roomId })).status === 200);
  clock.t += 1000;
  await s.tick('bob', { roomId });
  diceQueue.push(1);
  assert((await s.roll('alice', { roomId })).status === 200);
  room = await db.get('rooms/' + roomId);
  const moved = await s.move('alice', {
    roomId, piece: 0, moveSeq: room.state.moveSeq
  });
  assert(moved.status === 200, JSON.stringify(moved.body));
  check(moved.body.winner === 0, 'server: winning move recorded');

  room = await db.get('rooms/' + roomId);
  check(room.status === 'finished' && room.replayId &&
    Replay.REPLAY_ID_RE.test(room.replayId),
    'server: replay id published on finished room');
  const replayId = room.replayId;
  check(!(await db.get('secrets/history-events/' + roomId)),
    'server: raw event log cleaned after replay build');

  const got = await s.replayGet('stranger-uid', { replayId });
  check(got.status === 200 && got.body.replay.events.length === 3,
    'server: link holder can fetch replay (3 events)');
  check(got.body.replay.events[0].p === -1 &&
    got.body.replay.events[2].w === 0,
    'server: events cover pass -> winning move');
  check(!JSON.stringify(got.body).includes(host.body.playerId) &&
    !JSON.stringify(got.body).includes('participants'),
    'server: replay response carries no participant pids');
  check((await s.replayGet('stranger-uid', { replayId: 'nope' })).status === 404,
    'server: malformed replay id 404');
  check((await s.replayGet('stranger-uid',
    { replayId: 'abcdefghijklmnopqrstuvwx' })).status === 404,
    'server: unknown replay id 404 (no enumeration)');

  const hist = await s.matchHistory('alice', {
    playerId: host.body.playerId, profileToken: host.body.profileToken
  });
  check(hist.status === 200 && hist.body.history.length === 1 &&
    hist.body.history[0].id === replayId &&
    hist.body.history[0].won === true &&
    hist.body.history[0].names.includes('Bob'),
    'server: winner match history entry');
  const histBob = await s.matchHistory('bob', {
    playerId: guest.body.playerId, profileToken: guest.body.profileToken
  });
  check(histBob.body.history[0].won === false,
    'server: loser match history entry');
  check((await s.matchHistory('alice', {
    playerId: host.body.playerId, profileToken: 'wrong-token-123456'
  })).status === 403, 'server: history needs profile proof');

  // Expiry: age the replay past TTL.
  const stored = await db.get('secrets/replays/' + replayId);
  stored.createdAt = clock.t - Replay.REPLAY_TTL_MS - 1;
  await db.put('secrets/replays/' + replayId, stored);
  const expired = await s.replayGet('alice', { replayId });
  check(expired.status === 410 &&
    expired.body.code === 'replay_expired',
    'server: expired replay 410 + code');
  check(!(await db.get('secrets/replays/' + replayId)),
    'server: expired replay deleted on access');

  // Client errors: bounded, scrubbed, deduped, no uid stored.
  await s.clientError('alice', {
    kind: 'window-error',
    message: 'boom for alice@example.com at https://x.test/?a=1 id 123456789',
    version: '3.0.0', lang: 'ur'
  });
  await s.clientError('alice', {
    kind: 'window-error',
    message: 'boom for alice@example.com at https://x.test/?a=1 id 123456789',
    version: '3.0.0', lang: 'ur'
  });
  for (let i = 0; i < 120; i++) {
    await s.clientError('alice', { kind: 'other', message: 'e' + i });
  }
  const errors = await db.get('secrets/client-errors');
  check(Array.isArray(errors) && errors.length === 100,
    'server: client errors capped at 100');
  check(!JSON.stringify(errors).includes('alice@example.com') &&
    !JSON.stringify(errors).includes('123456789') &&
    !JSON.stringify(errors).includes('"alice"'),
    'server: client errors scrubbed, no uid/personal data');

  // Health: counts only.
  const health = await s.health('alice', {});
  check(health.status === 200 && health.body.version === '3.1.1' &&
    health.body.rooms.finished === 1 && health.body.rooms.stuck === 0,
    'server: health version + room counts');
  check(!JSON.stringify(health.body).includes(roomId),
    'server: health leaks no room ids');
}

// ------------------------------------------------------------ offline
async function offlineTests() {
  const Rules = require('../js/ludo-rules.js');
  const Bot = require('../js/bot.js');
  global.LudoRules = Rules;
  global.LudoBot = Bot;
  const LocalTransport = require('../js/transport/local-transport.js');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let x = 1234567;
  const random = () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 4294967296;
  };
  const local = LocalTransport.createOfflineTransport({
    setup: {
      mode: 'pass',
      seats: [
        { type: 'human', name: 'Amina' },
        { type: 'human', name: 'Bilal' },
        { type: 'empty', name: '' },
        { type: 'empty', name: '' }
      ],
      options: { piecesPerPlayer: 2, turnSeconds: 0 }
    },
    ownerUid: 'owner-replay', ownerSeat: 0,
    sessionOpts: {
      rules: Rules, bot: Bot, random, botDelayMs: 1,
      heartbeatMs: 100000,
      scheduler: {
        setTimeout: (fn) => setTimeout(fn, 0),
        clearTimeout: (id) => clearTimeout(id),
        setInterval: () => 0,
        clearInterval: () => {}
      }
    }
  });
  await local.ready;
  await local.startGame();
  for (let i = 0; i < 60; i++) {
    const room = local.room();
    if (!room || room.status !== 'playing') break;
    const turn = room.state.turn;
    if (!room.state.dice) await local.roll();
    else {
      const legal = Rules.legalMoves(
        room.state.pieces, turn, room.state.dice.value, room.options);
      if (legal.length) await local.move(legal[0].piece);
      else await wait(25);
    }
    if (local.room().history && local.room().history.length >= 6) break;
  }
  const room = local.room();
  check(room && Array.isArray(room.history) && room.history.length >= 4,
    'offline: history events recorded on device room');
  check(room.history.every((e, i) => e.q === i),
    'offline: history seq contiguous from 0 (shared-tree dedupe)');
  const replay = Replay.normalizeReplay({
    v: 1, id: 'local-test-1234', createdAt: Date.now(),
    mode: 'offline', options: room.options,
    seats: room.seats.map((seat) => seat
      ? { name: seat.name, bot: !!seat.bot } : null),
    winner: room.state.winner, winningTeam: room.state.winningTeam,
    stats: room.state.stats, events: room.history
  });
  check(!!replay, 'offline: local replay normalises for viewer');
  const save = local.pause();
  check(save && save.room.history.length === room.history.length,
    'offline: pause save carries replay history');
  await local.destroy();
}

// ------------------------------------------------------------ statics
{
  const html = read('index.html');
  const main = read('js/main.js');
  const community = read('js/community.js');
  const action = read('api/action.js');
  const vercel = JSON.parse(read('vercel.json'));
  const pkg = JSON.parse(read('package.json'));
  check(pkg.version === '3.1.1', 'static: version 3.1.1');
  for (const name of ['match-history', 'replay-get', 'client-error', 'health']) {
    check(action.includes("'" + name + "'"), 'static: action ' + name);
    check(vercel.rewrites.some((r) => r.source === '/api/' + name),
      'static: rewrite ' + name);
  }
  check(html.includes('id="match-history"') &&
    html.includes('id="replay-overlay"') &&
    html.includes('id="btn-watch-replay"') &&
    html.includes('js/core/replay.js'),
    'static: history panel + viewer + script wired');
  check(html.includes('rel="canonical"') &&
    html.includes('property="og:image" content="https://'),
    'static: SEO/social meta absolute');
  check(main.includes('function openReplayById') &&
    main.includes('function renderMatchHistory') &&
    main.includes("params.get('replay')") &&
    main.includes("activeKind === 'local'"),
    'static: viewer + deep link + offline error-report guard');
  check(community.includes("s.intent('match-history'") &&
    community.includes("s.intent('replay-get'"),
    'static: community history/replay intents');
  const codes = I18N.LANGS.map((l) => l.code);
  check(codes.every((c) =>
    Object.keys(I18N.STRINGS[c]).length === 527),
    'static: 527 i18n keys x9');
  for (const key of ['matchHistory', 'watchReplay', 'replayTitle',
    'errReplayNotFound', 'historyWon']) {
    check(codes.every((c) => !!I18N.STRINGS[c][key]),
      'static: key ' + key + ' in all languages');
  }
  const sw = read('sw.js');
  check(sw.includes("'./js/core/replay.js'") &&
    sw.includes("ludo-arena-v3.1.1"),
    'static: SW shell + cache v3.1.1');
}

(async () => {
  await serverTests();
  await offlineTests();
  console.log('replay: ' + checks + '/' + checks + ' checks passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
