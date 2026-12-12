'use strict';
/**
 * team.test.js — 2v2 team mode (v2.7.0): rules matrix, full bot games,
 * server authority (incl. teammate-capture / early-control cheating),
 * quick-match separation, chat team tags, team result recording,
 * offline 2v2, events/i18n and a fuzz variant. Plain Node.
 * Run: node tests/team.test.js (exit 1 on any failure)
 */
const fs = require('fs');
const path = require('path');
const Rules = require('../js/ludo-rules.js');
const Bot = require('../js/bot.js');
const Config = require('../js/core/game-config.js');
const Offline = require('../js/core/offline.js');
const Events = require('../js/core/events.js');
const I18N = require('../js/i18n.js');
const { createService } = require('../api/_lib/game-service');
global.LudoRules = Rules;
global.LudoBot = Bot;
const LocalTransport = require('../js/transport/local-transport.js');

let checks = 0;
let failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) { failures++; console.error('FAIL: ' + label); }
}
const TEAM = { teamMode: true };
function clone(v) { return JSON.parse(JSON.stringify(v)); }
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// ---------------------------------------------------------- config
{
  const strict = Config.cleanOptions({ teamMode: true });
  check(strict && strict.teamMode === true, 'config: strict accepts teamMode');
  check(Config.cleanOptions({ teamMode: 'yes' }) === null,
    'config: strict rejects non-boolean teamMode');
  check(Config.cleanOptions({ teamMode: true, bogus: 1 }) === null,
    'config: strict still rejects unknown keys');
  check(Config.normalizeOptions({}).teamMode === false,
    'config: teamMode defaults false');
  check(Config.normalizeOptions({ teamMode: 1 }).teamMode === false,
    'config: lenient teamMode only true boolean');
  check(Config.PRESETS.team && Config.PRESETS.team.teamMode === true,
    'config: team preset');
  check(JSON.stringify(Config.TEAMS) === '[[0,2],[1,3]]' &&
    Config.teamOfSeat(2) === 0 && Config.teammateSeat(1) === 3,
    'config: teams are opposite seats');
}

// ---------------------------------------------------------- rules matrix
{
  check(Rules.teamOfSeat(0) === 0 && Rules.teamOfSeat(2) === 0 &&
    Rules.teamOfSeat(1) === 1 && Rules.teamOfSeat(3) === 1, 'rules: teamOfSeat');
  check(Rules.isTeammate(0, 2, TEAM) && !Rules.isTeammate(0, 2, {}) &&
    !Rules.isTeammate(0, 1, TEAM), 'rules: isTeammate only in team mode');
  check(JSON.stringify(Rules.enemySeats(0, TEAM)) === '[1,3]',
    'rules: enemy seats exclude teammate');

  // Teammate landing: coexist + team blockade, never capture.
  let pieces = [[20, -1, -1, -1], [-1, -1, -1, -1], [49, -1, -1, -1], [-1, -1, -1, -1]];
  let mv = Rules.legalMoves(pieces, 0, 3, TEAM).find((m) => m.piece === 0);
  check(mv && mv.captures.length === 0 && mv.formsBlockade === true,
    'rules: landing on teammate coexists, forms team blockade');
  mv = Rules.legalMoves(pieces, 0, 3, {}).find((m) => m.piece === 0);
  check(mv && mv.captures.length === 1 && mv.captures[0].seat === 2,
    'rules: solo landing still captures (unchanged)');

  // Single enemy capture in team mode.
  pieces = [[20, -1, -1, -1], [10, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]];
  // green rel10 abs23; red 20+3=23
  mv = Rules.legalMoves(pieces, 0, 3, TEAM).find((m) => m.piece === 0);
  check(mv && mv.captures.length === 1 && mv.captures[0].seat === 1,
    'rules: lone enemy captured in team mode');

  // Enemy TEAM blockade (one green + one blue) bars pass and landing.
  pieces = [[12, -1, -1, -1], [2, -1, -1, -1], [-1, -1, -1, -1], [28, -1, -1, -1]];
  check(Rules.legalMoves(pieces, 0, 5, TEAM).every((m) => m.piece !== 0),
    'rules: cannot pass enemy team blockade');
  check(Rules.legalMoves(pieces, 0, 3, TEAM).every((m) => m.piece !== 0),
    'rules: cannot land on enemy team blockade');
  check(Rules.legalMoves(pieces, 0, 5, {}).some((m) => m.piece === 0),
    'rules: solo pass over two colours unchanged');

  // Teammate blockade never bars the teammate (pass + land).
  pieces = [[12, -1, -1, -1], [-1, -1, -1, -1], [41, 41, -1, -1], [-1, -1, -1, -1]];
  // yellow rel41 abs15 (two pieces); red 12 -> 15 land, 12->17 pass
  check(Rules.legalMoves(pieces, 0, 3, TEAM).some((m) => m.piece === 0),
    'rules: teammate may land on teammate blockade');
  check(Rules.legalMoves(pieces, 0, 5, TEAM).some((m) => m.piece === 0),
    'rules: teammate may pass teammate blockade');

  // Entry: enemy team blockade on start bars entry; teammate there fine.
  pieces = [[-1, -1, -1, -1], [39, -1, -1, -1], [-1, -1, -1, -1], [13, -1, -1, -1]];
  // green rel39 abs0, blue rel13 abs0 -> team blockade on red start
  check(Rules.legalMoves(pieces, 0, 6, TEAM).length === 0,
    'rules: enemy team blockade bars base entry');
  pieces = [[-1, -1, -1, -1], [-1, -1, -1, -1], [26, 26, -1, -1], [-1, -1, -1, -1]];
  check(Rules.legalMoves(pieces, 0, 6, TEAM).length === 4,
    'rules: teammate pieces on start do not bar entry');

  // Safe square: enemy + teammate coexist, no capture.
  pieces = [[5, -1, -1, -1], [47, -1, -1, -1], [34, -1, -1, -1], [-1, -1, -1, -1]];
  // abs8 safe: green rel47 abs8, yellow rel34 abs8; red 5+3=8
  mv = Rules.legalMoves(pieces, 0, 3, TEAM).find((m) => m.piece === 0);
  check(mv && mv.captures.length === 0, 'rules: safe square unchanged in team mode');

  // Finished seat controls teammate; team win needs both home.
  pieces = [[56, 56, 56, 56], [-1, -1, -1, -1], [10, -1, -1, -1], [-1, -1, -1, -1]];
  check(Rules.seatFinished(pieces, 0) && !Rules.teamFinished(pieces, 0) &&
    Rules.winningTeam(pieces, TEAM) === null,
    'rules: one finished seat is not a team win');
  check(Rules.effectiveSeat(pieces, 0, TEAM) === 2 &&
    Rules.effectiveSeat(pieces, 2, TEAM) === 2 &&
    Rules.effectiveSeat(pieces, 0, {}) === 0,
    'rules: effectiveSeat hands control to teammate');
  const legal = Rules.legalMovesForTurn(pieces, 0, 3, TEAM);
  check(legal.length === 1 && legal[0].seat === 2 && legal[0].piece === 0,
    'rules: legalMovesForTurn moves teammate pieces');
  pieces[2] = [56, 56, 56, 56];
  check(Rules.winningTeam(pieces, TEAM) === 0, 'rules: both home = team win');
  check(Rules.winningTeam(pieces, {}) === null, 'rules: no winningTeam solo');
}

// ---------------------------------------------------------- bot games 2v2
{
  for (const [seed, difficulty] of [[11, 'easy'], [22, 'normal'], [33, 'hard'],
                                    [44, 'normal'], [55, 'hard'], [66, 'easy']]) {
    const rng = seeded(seed);
    const pieces = [[-1, -1, -1, -1], [-1, -1, -1, -1],
                    [-1, -1, -1, -1], [-1, -1, -1, -1]];
    let turn = 0;
    let sixStreak = 0;
    let moves = 0;
    let teammateCaptures = 0;
    let winnerTeam = null;
    while (winnerTeam === null && moves < 20000) {
      const dice = 1 + Math.floor(rng() * 6);
      sixStreak = dice === 6 ? sixStreak + 1 : 0;
      if (sixStreak >= 3) { // three sixes forfeit
        sixStreak = 0;
        turn = (turn + 1) % 4;
        continue;
      }
      const eff = Rules.effectiveSeat(pieces, turn, TEAM);
      const legal = Rules.legalMoves(pieces, eff, dice, TEAM);
      if (!legal.length) { turn = (turn + 1) % 4; continue; }
      const mv = Bot.chooseMove(clone(pieces), eff, dice, legal, rng,
        difficulty, { teamMode: true, controllerSeat: turn });
      (mv.captures || []).forEach((c) => {
        if (c.seat % 2 === eff % 2) teammateCaptures++;
      });
      const next = Rules.applyMove(clone(pieces), eff, mv);
      for (let s = 0; s < 4; s++) pieces[s] = next[s];
      moves++;
      winnerTeam = Rules.winningTeam(pieces, TEAM);
      if (winnerTeam !== null) break;
      if (!Rules.extraTurnEarned(dice, mv, TEAM)) turn = (turn + 1) % 4;
    }
    check(winnerTeam === 0 || winnerTeam === 1,
      'bot game ' + difficulty + '/' + seed + ' reaches a team winner (' + moves + ' moves)');
    check(teammateCaptures === 0, 'bot game: zero teammate captures');
    check(Rules.teamFinished(pieces, winnerTeam),
      'bot game: both teammates home at win');
  }
}

// ---------------------------------------------------------- fuzz variant
{
  const rng = seeded(20261212);
  let bad = 0;
  for (let i = 0; i < 20000; i++) {
    const pieces = [0, 1, 2, 3].map(() =>
      [0, 1, 2, 3].map(() => Math.floor(rng() * 58) - 1));
    const turn = Math.floor(rng() * 4);
    const dice = 1 + Math.floor(rng() * 6);
    const eff = Rules.effectiveSeat(pieces, turn, TEAM);
    const legal = Rules.legalMovesForTurn(pieces, turn, dice, TEAM);
    for (const mv of legal) {
      if (mv.seat !== eff) bad++;
      if ((mv.captures || []).some((c) => c.seat % 2 === eff % 2)) bad++;
      if ((mv.captures || []).length > 1) bad++;
    }
  }
  check(bad === 0, 'fuzz: 20000 team positions, no teammate capture / wrong seat');
}

// ---------------------------------------------------------- server
function makeFakeDb() {
  const tree = {};
  const parts = (p) => String(p).split('/').filter(Boolean);
  function getAt(path) {
    let node = tree;
    for (const p of parts(path)) {
      if (node === null || typeof node !== 'object') return null;
      node = node[p];
      if (node === undefined) return null;
    }
    return clone(node === undefined ? null : node);
  }
  function setAt(path, value) {
    const ps = parts(path);
    let node = tree;
    for (let i = 0; i < ps.length - 1; i++) {
      if (typeof node[ps[i]] !== 'object' || node[ps[i]] === null) node[ps[i]] = {};
      node = node[ps[i]];
    }
    if (value === null || value === undefined) delete node[ps[ps.length - 1]];
    else node[ps[ps.length - 1]] = clone(value);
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
  const service = createService({
    db,
    now: () => clock.t,
    randomInt: () => {
      if (!diceQueue.length) throw new Error('dice queue empty');
      return diceQueue.shift();
    },
    turnMs: 30000, awayMs: 15000, takeoverMs: 60000
  });
  return { db, clock, diceQueue, service };
}
function teamRoomState(pieces, turn, diceValue) {
  return {
    turn, dice: diceValue ? { value: diceValue, ts: 1700000000000 } : null,
    pieces, moveSeq: 7, winner: null, winningTeam: null, lastMove: null,
    sixStreak: 0,
    stats: { captures: [0, 0, 0, 0], sixes: [0, 0, 0, 0] }
  };
}
async function craftTeamRoom(w, roomId, pieces, turn, diceValue, seatExtra) {
  const seats = {};
  const uids = ['alice', 'bob', 'carol', 'dave'];
  const names = ['Alice', 'Bob', 'Carol', 'Dave'];
  for (let i = 0; i < 4; i++) {
    seats[String(i)] = Object.assign(
      { uid: uids[i], name: names[i], bot: false, ready: true },
      (seatExtra && seatExtra[i]) || {});
    await w.db.put('presence/' + uids[i], { name: names[i], ts: w.clock.t });
  }
  await w.db.put('rooms/' + roomId, {
    id: roomId, name: 'Team Crafted', host: 'alice', status: 'playing',
    createdAt: w.clock.t, startedAt: w.clock.t,
    options: Object.assign(Config.normalizeOptions({}), { teamMode: true }),
    seats, spectators: {}, chat: [], muted: {},
    state: teamRoomState(pieces, turn, diceValue),
    log: [{ e: 'teamGameStarted' }]
  });
}

async function serverTests() {
  // Create + start gate: 2v2 needs four filled seats.
  {
    const w = makeWorld();
    const s = w.service;
    await w.db.put('presence/alice', { name: 'Alice', ts: w.clock.t });
    await w.db.put('presence/bob', { name: 'Bob', ts: w.clock.t });
    const created = await s.createRoom('alice',
      { name: 'Alice', roomName: 'Team Room', options: { teamMode: true } });
    check(created.status === 200, 'server: create team room');
    const roomId = created.body.roomId;
    let raw = await w.db.get('rooms/' + roomId);
    check(raw.options.teamMode === true, 'server: teamMode stored in options');
    await s.joinRoom('bob', { roomId, name: 'Bob' });
    const early = await s.startGame('alice', { roomId });
    check(early.status === 409 && early.body.code === 'need_four_players',
      'server: 2v2 start with 2 seats rejected need_four_players');
    await s.addBot('alice', { roomId, seat: 2 });
    const stillEarly = await s.startGame('alice', { roomId });
    check(stillEarly.status === 409, 'server: 2v2 start with 3 seats rejected');
    await s.addBot('alice', { roomId, seat: 3 });
    const started = await s.startGame('alice', { roomId });
    check(started.status === 200, 'server: 2v2 starts with 4 seats (bots fill)');
    raw = await w.db.get('rooms/' + roomId);
    check(raw.status === 'playing' && raw.state.winningTeam === null &&
      raw.log.some((l) => l && l.e === 'teamGameStarted'),
      'server: teamGameStarted event + winningTeam null');
    // Chat team tag is server-derived; spoofed team ignored.
    const chatRes = await s.chat('alice',
      { roomId, text: 'hi team', team: 1, seat: 3 });
    check(chatRes.status === 200, 'server: chat accepted');
    raw = await w.db.get('rooms/' + roomId);
    const entry = (raw.chat || []).find((m) => m.text === 'hi team');
    check(entry && entry.seat === 0 && entry.team === 0,
      'server: chat team derived from seat, spoof ignored');
    // Rematch gate also needs four (remove a bot while waiting is not
    // possible mid-game; craft finished room below covers rematch path
    // via start gate code shared with rematch).
  }

  // Teammate capture attempt: landing on teammate must NOT capture.
  {
    const w = makeWorld();
    await craftTeamRoom(w, 'TEAMAB',
      [[20, -1, -1, -1], [-1, -1, -1, -1], [49, -1, -1, -1], [-1, -1, -1, -1]],
      0, 3);
    const res = await w.service.move('alice',
      { roomId: 'TEAMAB', piece: 0, moveSeq: 7 });
    check(res.status === 200, 'server: move onto teammate accepted as coexist');
    const raw = await w.db.get('rooms/TEAMAB');
    check(raw.state.pieces[2][0] === 49 && raw.state.pieces[0][0] === 23 &&
      raw.state.lastMove.captured.length === 0,
      'server: teammate piece NOT captured');
  }

  // Early teammate control cheating: red not finished, piece index that
  // only exists as a yellow move must be judged against red's pieces.
  {
    const w = makeWorld();
    await craftTeamRoom(w, 'TEAMCD',
      [[-1, -1, -1, -1], [-1, -1, -1, -1], [10, -1, -1, -1], [-1, -1, -1, -1]],
      0, 3);
    const res = await w.service.move('alice',
      { roomId: 'TEAMCD', piece: 0, moveSeq: 7, seat: 2 });
    check(res.status >= 400, 'server: early teammate control rejected');
    const raw = await w.db.get('rooms/TEAMCD');
    check(raw.state.pieces[2][0] === 10, 'server: teammate piece unmoved by cheat');
  }

  // Finished seat controls teammate server-side.
  {
    const w = makeWorld();
    await craftTeamRoom(w, 'TEAMEF',
      [[56, 56, 56, 56], [-1, -1, -1, -1], [10, -1, -1, -1], [-1, -1, -1, -1]],
      0, 3);
    const res = await w.service.move('alice',
      { roomId: 'TEAMEF', piece: 0, moveSeq: 7 });
    check(res.status === 200, 'server: finished seat moves teammate piece');
    const raw = await w.db.get('rooms/TEAMEF');
    check(raw.state.pieces[2][0] === 13 &&
      raw.state.lastMove.seat === 2 && raw.state.lastMove.controllerSeat === 0,
      'server: lastMove records effective + controller seat');
    check(raw.status === 'playing' && raw.state.winner === null,
      'server: game continues until team wins');
  }

  // Team win + result recording for both teammates.
  {
    const w = makeWorld();
    const pids = ['AAAA2222', 'BBBB3333', 'CCCC4444', 'DDDD5555'];
    for (const pid of pids) {
      await w.db.put('players/' + pid, {
        playerId: pid, name: pid, xp: 0, level: 1, rating: 1000,
        stats: { played: 0, won: 0, captures: 0, sixes: 0 },
        weekly: { week: '', wins: 0 }, streak: 0, lastPlayedDay: '',
        achievements: [], friends: {}, blocked: {},
        createdAt: w.clock.t, lastSeen: w.clock.t
      });
    }
    await craftTeamRoom(w, 'TEAMGH',
      [[56, 56, 56, 56], [0, -1, -1, -1], [56, 56, 56, 53], [0, -1, -1, -1]],
      0, 3, pids.map((pid) => ({ pid, rating: 1000, level: 1 })));
    const res = await w.service.move('alice',
      { roomId: 'TEAMGH', piece: 3, moveSeq: 7 });
    check(res.status === 200 && res.body.winningTeam === 0,
      'server: winning move returns winningTeam');
    const raw = await w.db.get('rooms/TEAMGH');
    check(raw.status === 'finished' && raw.state.winningTeam === 0 &&
      raw.log.some((l) => l && l.e === 'teamWon' && l.team === 0),
      'server: finished + teamWon event');
    const profs = [];
    for (const pid of pids) profs.push(await w.db.get('players/' + pid));
    check(profs[0].stats.won === 1 && profs[2].stats.won === 1 &&
      profs[1].stats.won === 0 && profs[3].stats.won === 0 &&
      profs.every((p) => p.stats.played === 1),
      'server: both teammates get the win, opponents the loss');
    check(profs[0].rating > 1000 && profs[0].rating === profs[2].rating &&
      profs[1].rating < 1000 && profs[1].rating === profs[3].rating,
      'server: team rating delta equal per side');
    check(raw.resultSummary && raw.resultSummary['0'] &&
      raw.resultSummary['2'] && raw.resultSummary['1'],
      'server: result summary per player');
  }

  // Quick match separation.
  {
    const w = makeWorld();
    const s = w.service;
    for (const u of ['alice', 'bob', 'carol']) {
      await w.db.put('presence/' + u, { name: u, ts: w.clock.t });
    }
    const teamRoom = await s.createRoom('alice',
      { name: 'Alice', roomName: 'Team QM', options: { teamMode: true } });
    const soloQm = await s.quickMatch('bob', { name: 'Bob' });
    check(soloQm.status === 200 && soloQm.body.roomId !== teamRoom.body.roomId,
      'server: solo quick match never joins a team room');
    const teamQm = await s.quickMatch('carol', { name: 'Carol', teamMode: true });
    check(teamQm.status === 200 && teamQm.body.roomId === teamRoom.body.roomId,
      'server: team quick match joins waiting team room');
    const w2 = makeWorld();
    await w2.db.put('presence/eve', { name: 'Eve', ts: w2.clock.t });
    const fresh = await w2.service.quickMatch('eve',
      { name: 'Eve', teamMode: true });
    const rawFresh = await w2.db.get('rooms/' + fresh.body.roomId);
    check(fresh.status === 200 && rawFresh.options.teamMode === true,
      'server: team quick match creates team room when none waiting');
  }

  // Tick auto-act in team mode (bot takeover seat finished -> moves
  // teammate pieces, never freezes).
  {
    const w = makeWorld();
    await craftTeamRoom(w, 'TEAMJK',
      [[56, 56, 56, 56], [-1, -1, -1, -1], [10, -1, -1, -1], [-1, -1, -1, -1]],
      0, 3);
    // Make seat 0 a bot-driven seat and expire the turn timer.
    const raw0 = await w.db.get('rooms/TEAMJK');
    raw0.seats['0'].bot = true;
    raw0.state.dice.ts = w.clock.t - 31000;
    await w.db.put('rooms/TEAMJK', raw0);
    await w.service.tick('bob', { roomId: 'TEAMJK' });
    const raw = await w.db.get('rooms/TEAMJK');
    check(raw.state.pieces[2][0] === 13 && raw.state.turn === 1,
      'server: tick auto-act moves teammate pieces and advances turn');
  }
}

// ---------------------------------------------------------- offline
async function offlineTests() {
  const vsTeam = {
    mode: 'computer',
    seats: [
      { type: 'human', name: 'Saud' }, { type: 'bot', name: 'CPU' },
      { type: 'bot', name: 'CPU' }, { type: 'bot', name: 'CPU' }
    ],
    options: { teamMode: true }
  };
  check(!!Offline.normalizeSetup(vsTeam), 'offline: vs-computer 2v2 setup valid');
  const vsEmpty = clone(vsTeam);
  vsEmpty.seats[3] = { type: 'empty', name: '' };
  check(Offline.normalizeSetup(vsEmpty) === null,
    'offline: team setup with empty seat rejected');
  const passTeam = {
    mode: 'pass',
    seats: [
      { type: 'human', name: 'A' }, { type: 'human', name: 'B' },
      { type: 'bot', name: 'CPU' }, { type: 'bot', name: 'CPU' }
    ],
    options: { teamMode: true }
  };
  check(!!Offline.normalizeSetup(passTeam), 'offline: pass 2v2 setup valid');

  // Local engine: finished human controls bot teammate to team win.
  const setup = Offline.normalizeSetup({
    mode: 'pass',
    seats: [
      { type: 'human', name: 'Ali' }, { type: 'human', name: 'Bob' },
      { type: 'human', name: 'Cid' }, { type: 'bot', name: 'CPU' }
    ],
    options: { teamMode: true, turnSeconds: 0 }
  });
  const roomId = 'OFFTEAM1';
  const restored = {
    id: roomId, name: 'Pass and Play', host: 'local-owner',
    status: 'playing', createdAt: Date.now(), startedAt: Date.now(),
    options: clone(setup.options),
    seats: [
      { uid: 'local-owner', name: 'Ali', bot: false, ready: true },
      { uid: 'local-pass-seat-1-local-owner', name: 'Bob', bot: false, ready: true },
      { uid: 'local-pass-seat-2-local-owner', name: 'Cid', bot: false, ready: true },
      { uid: 'bot-3-' + roomId, name: 'CPU', bot: true, ready: true }
    ],
    spectators: {}, chat: [], muted: {},
    state: {
      turn: 0, dice: { value: 3, ts: Date.now(), seq: 9 },
      pieces: [[56, 56, 56, 56], [0, -1, -1, -1],
               [56, 56, 56, 53], [0, -1, -1, -1]],
      moveSeq: 9, winner: null, winningTeam: null, lastMove: null,
      sixStreak: 0, stats: { captures: [0, 0, 0, 0], sixes: [0, 0, 0, 0] }
    },
    log: [{ e: 'teamGameStarted' }]
  };
  check(Offline.validRoomSnapshot(clone(restored), setup),
    'offline: team saved-game snapshot valid');
  const proxy = LocalTransport.createOfflineTransport({
    setup, restoredRoom: restored, ownerUid: 'local-owner', ownerSeat: 0,
    sessionOpts: { rules: Rules, bot: Bot, botDelayMs: 1, heartbeatMs: 100000 }
  });
  await proxy.ready;
  const moved = await proxy.move(3);
  check(moved !== false, 'offline: finished human move accepted');
  const room = proxy.room();
  check(room.status === 'finished' && room.state.winningTeam === 0 &&
    room.state.pieces[2][3] === 56,
    'offline: teammate piece finished, team wins');
  const stats = Offline.recordResult(null, setup, room, 0);
  check(stats.won === 1 && stats.profiles.Ali.won === 1 &&
    stats.profiles.Cid.won === 1 && stats.profiles.Bob.won === 0,
    'offline: both human teammates credited with win');
  await proxy.leaveRoom();
}

// ---------------------------------------------------------- events/i18n/UI
{
  check(Events.TYPES.includes('teamWon') &&
    Events.TYPES.includes('seatFinished') &&
    Events.TYPES.includes('teamGameStarted'), 'events: team types registered');
  const ev = Events.make('teamWon', { s: 2, team: 0 });
  check(ev.team === 0 && ev.s === 2, 'events: team field kept');
  check(Events.make('teamWon', { s: 2, team: 5 }).team === undefined,
    'events: invalid team dropped');
  for (const lang of I18N.LANGS) {
    I18N.setLang(lang.code);
    for (const e of [{ e: 'teamGameStarted' },
                     { e: 'seatFinished', s: 2, team: 0 },
                     { e: 'teamWon', s: 0, team: 1 }]) {
      const text = I18N.renderEvent(e);
      check(text.length > 3 && !text.includes('{'),
        'i18n ' + lang.code + ': ' + e.e + ' renders');
    }
    for (const key of ['teamMode', 'teamModeHint', 'teamA', 'teamB',
                       'needFourPlayers', 'teamTurnBanner',
                       'teamControlling', 'teamWins', 'yourTeamWon',
                       'teamRulesTitle', 'teamRulesBody', 'teamQuick']) {
      check(typeof I18N.STRINGS[lang.code][key] === 'string' &&
        I18N.STRINGS[lang.code][key].length > 2,
        'i18n ' + lang.code + ': key ' + key);
    }
  }
  I18N.setLang('en');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  for (const id of ['quick-team', 'opt-team', 'vs-team', 'pass-team']) {
    check(html.includes('id="' + id + '"'), 'html: control #' + id);
  }
  const playPanel = html.slice(html.indexOf('data-menu-panel="play"'),
    html.indexOf('data-menu-panel="social"'));
  check(playPanel.includes('quick-team') && playPanel.includes('opt-team') &&
    playPanel.includes('vs-team') && playPanel.includes('pass-team'),
    'html: team controls inside Play menu (<=2 taps)');
  const main = fs.readFileSync(path.join(__dirname, '..', 'js/main.js'), 'utf8');
  check(main.includes('legalMovesForTurn') && main.includes('effectiveSeatNow') &&
    main.includes('need_four_players'), 'main: effective-seat play wired');
  const community = fs.readFileSync(
    path.join(__dirname, '..', 'js/community.js'), 'utf8');
  check(community.includes('teamRulesBody') && community.includes('teamChatTag'),
    'community: How to Play team rules + chat team tag');
  const ui = fs.readFileSync(path.join(__dirname, '..', 'js/ui.js'), 'utf8');
  check(ui.includes('team-group-head') && ui.includes('tag-team'),
    'ui: grouped lobby + team badges');
}

(async () => {
  await serverTests();
  await offlineTests();
  console.log('team: ' + (checks - failures) + '/' + checks + ' checks passed');
  if (failures) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
