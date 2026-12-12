'use strict';
/**
 * progression.test.js — Milestone 8 (v2.8.0): rating/season maths,
 * anti-farming, ranked matchmaking band, host-approve recovery,
 * achievements expansion, season leaderboard, round-8 CSS guards.
 */
const fs = require('fs');
const path = require('path');
const Prog = require('../js/core/progression.js');
const Config = require('../js/core/game-config.js');
const I18N = require('../js/i18n.js');
const { createService, ACHIEVEMENTS } = require('../api/_lib/game-service');

let checks = 0;
let failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) { failures++; console.error('FAIL: ' + label); }
}
const clone = (v) => JSON.parse(JSON.stringify(v));

// ------------------------------------------------------------ pure maths
{
  for (let r = 100; r <= 4000; r += 137) {
    for (let o = 100; o <= 4000; o += 211) {
      const g = Prog.ratingGain(r, o);
      check(g >= 0 && g <= 32, 'maths: gain bounded 0..32');
      const e = Prog.expectedScore(r, o);
      check(e > 0 && e < 1, 'maths: expected in (0,1)');
      check(Math.abs(e + Prog.expectedScore(o, r) - 1) < 1e-9,
        'maths: expected scores complementary (zero-sum basis)');
    }
  }
  check(Prog.ratingGain(1000, 1000) === 16, 'maths: equal ratings gain 16');
  check(Prog.ratingGain(1000, 1400) > Prog.ratingGain(1400, 1000),
    'maths: upset win gains more');
  check(Prog.clampRating(50) === 100 && Prog.clampRating(9999) === 4000,
    'maths: rating clamp');
  check(Prog.repeatFactor(1) === 1 && Prog.repeatFactor(2) === 0.5 &&
    Prog.repeatFactor(3) === 0.25 && Prog.repeatFactor(9) === 0.1,
    'maths: repeat factor ladder');
  check(Prog.seasonKey(Date.UTC(2026, 11, 12)) === '2026-12' &&
    Prog.seasonKey(Date.UTC(2027, 0, 1)) === '2027-01', 'maths: season key');
  check(Prog.seasonsBetween('2026-11', '2027-02') === 3 &&
    Prog.seasonsBetween('2027-02', '2026-11') === 0, 'maths: seasons between');
  check(Prog.softResetRating(1400, 1) === 1200 &&
    Prog.softResetRating(1400, 2) === 1100 &&
    Prog.softResetRating(600, 1) === 800 &&
    Prog.softResetRating(1400, 99) === Prog.softResetRating(1400, 3),
    'maths: soft reset halfway, capped');
  check(Prog.matchBand(0) === 100 && Prog.matchBand(5000) === 200 &&
    Prog.matchBand(60000) === 1000 && Prog.matchBand(-5) === 100,
    'maths: match band widens with wait');
  const t = Date.UTC(2026, 11, 12);
  const farm = Array.from({ length: 8 }, (_, i) => ({
    ts: t - i * 3600000, won: true, oppKey: 'same'
  }));
  check(Prog.integrityFlags(farm, t).includes('repeat-opponent-wins'),
    'integrity: 8 wins vs same set in 24h flagged');
  const honest = Array.from({ length: 20 }, (_, i) => ({
    ts: t - i * 3600000, won: i % 2 === 0, oppKey: 'opp' + i
  }));
  check(Prog.integrityFlags(honest, t).length === 0,
    'integrity: varied opponents, 50% wins not flagged');
  const ids = ACHIEVEMENTS.map((a) => a.id);
  ['team-win-1', 'team-wins-10', 'wins-100', 'games-100',
   'captures-1000', 'win-streak-3', 'win-streak-5', 'rating-1500']
    .forEach((id) => check(ids.includes(id), 'achievements: ' + id));
}

// ------------------------------------------------------------ fake world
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
function makeWorld(t) {
  const db = makeFakeDb();
  const clock = { t: t || Date.UTC(2026, 11, 12, 12) };
  const service = createService({
    db, now: () => clock.t,
    randomInt: () => 3,
    turnMs: 30000, awayMs: 15000, takeoverMs: 60000
  });
  return { db, clock, service };
}
async function putProfile(w, pid, extra) {
  await w.db.put('players/' + pid, Object.assign({
    name: pid, avatar: 'star', flag: '', xp: 0, level: 1, rating: 1000,
    stats: { played: 0, won: 0, captures: 0, sixes: 0 },
    weekly: { week: '', wins: 0 }, streak: 0, lastPlayedDay: '',
    achievements: [], friends: {}, blocked: {},
    createdAt: w.clock.t, lastSeen: w.clock.t
  }, extra || {}));
}
/** Solo room one move from a Red win (piece 3 at 53, dice 3). */
async function craftWinRoom(w, roomId, seatExtra) {
  const uids = ['alice', 'bob', 'carol', 'dave'];
  const names = ['Alice', 'Bob', 'Carol', 'Dave'];
  const seats = {};
  for (let i = 0; i < 4; i++) {
    seats[String(i)] = Object.assign(
      { uid: uids[i], name: names[i], bot: false, ready: true },
      (seatExtra && seatExtra[i]) || {});
    await w.db.put('presence/' + uids[i], { name: names[i], ts: w.clock.t });
  }
  await w.db.put('rooms/' + roomId, {
    name: 'Crafted', host: 'alice', status: 'playing',
    createdAt: w.clock.t, startedAt: w.clock.t,
    options: Config.normalizeOptions({}),
    seats, spectators: {}, chat: [], muted: {},
    state: {
      turn: 0, dice: { value: 3, ts: w.clock.t },
      pieces: [[56, 56, 56, 53], [0, -1, -1, -1],
               [0, -1, -1, -1], [0, -1, -1, -1]],
      moveSeq: 7, winner: null, winningTeam: null, lastMove: null,
      sixStreak: 0,
      stats: { captures: [5, 0, 0, 0], sixes: [2, 0, 0, 0] }
    },
    log: [{ e: 'gameStarted' }]
  });
}

async function serverTests() {
  // Bot-only opposition: stats/XP yes, ranked rating NO.
  {
    const w = makeWorld();
    await putProfile(w, 'AAAA2222');
    await craftWinRoom(w, 'BOTWIN', [
      { pid: 'AAAA2222', rating: 1000 },
      { uid: 'bot-1', bot: true }, { uid: 'bot-2', bot: true },
      { uid: 'bot-3', bot: true }
    ]);
    const res = await w.service.move('alice',
      { roomId: 'BOTWIN', piece: 3, moveSeq: 7 });
    check(res.status === 200, 'anti-farm: winning move vs bots accepted');
    const p = await w.db.get('players/AAAA2222');
    check(p.rating === 1000 && p.stats.played === 1 && p.stats.won === 1 &&
      p.xp > 0, 'anti-farm: bot game gives XP/stats, no rating');
    const raw = await w.db.get('rooms/BOTWIN');
    check(raw.resultSummary['0'].ranked === false &&
      raw.resultSummary['0'].ratingDelta === 0,
      'anti-farm: summary marks unranked, delta 0');
    check(p.achievements.includes('first-win'),
      'achievements: first-win still unlocks vs bots');
  }

  // Profile vs profile: zero-sum, season, ranked counts, integrity secret.
  {
    const w = makeWorld();
    await putProfile(w, 'AAAA2222');
    await putProfile(w, 'BBBB3333');
    await craftWinRoom(w, 'PVPWIN', [
      { pid: 'AAAA2222', rating: 1000 }, { pid: 'BBBB3333', rating: 1000 },
      { uid: 'bot-2', bot: true }, { uid: 'bot-3', bot: true }
    ]);
    await w.service.move('alice', { roomId: 'PVPWIN', piece: 3, moveSeq: 7 });
    let a = await w.db.get('players/AAAA2222');
    let b = await w.db.get('players/BBBB3333');
    check(a.rating === 1016 && b.rating === 984,
      'rating: equal profiles transfer 16 (zero-sum)');
    check(a.season.key === '2026-12' && a.season.wins === 1 &&
      a.season.played === 1 && a.season.rating === 1016,
      'season: current-season record updated');
    check(a.ranked.games === 1 && a.ranked.opponents === 1 &&
      b.ranked.opponents === 1, 'anti-farm: ranked counts recorded');
    check(!('integrity' in a) && !JSON.stringify(a).includes('oppKey'),
      'anti-farm: integrity detail not in public profile');
    const secret = await w.db.get('secrets/integrity/AAAA2222');
    check(secret && secret.meetings.length === 1 &&
      secret.opponents.length === 1,
      'anti-farm: integrity history server-only');

    // Immediate rematch vs same opponent: diminishing returns (x0.5).
    await craftWinRoom(w, 'PVPWN2', [
      { pid: 'AAAA2222', rating: a.rating },
      { pid: 'BBBB3333', rating: b.rating },
      { uid: 'bot-2', bot: true }, { uid: 'bot-3', bot: true }
    ]);
    await w.service.move('alice', { roomId: 'PVPWN2', piece: 3, moveSeq: 7 });
    a = await w.db.get('players/AAAA2222');
    b = await w.db.get('players/BBBB3333');
    const expected = Math.round(Prog.ratingGain(1016, 984) * 0.5);
    check(a.rating === 1016 + expected && b.rating === 984 - expected,
      'anti-farm: repeat meeting within 24h halved (' + expected + ')');
  }

  // Season rollover soft reset + achievement thresholds.
  {
    const w = makeWorld(Date.UTC(2027, 0, 5, 12));
    await putProfile(w, 'AAAA2222', {
      rating: 1490,
      stats: {
        played: 99, won: 99, captures: 999, sixes: 0,
        teamPlayed: 9, teamWon: 9, winStreak: 4, bestWinStreak: 4
      },
      season: { key: '2026-11', wins: 9, played: 20, rating: 1490 }
    });
    await putProfile(w, 'BBBB3333', { rating: 1245 });
    await craftWinRoom(w, 'SEASON', [
      { pid: 'AAAA2222', rating: 1490 }, { pid: 'BBBB3333', rating: 1245 },
      { uid: 'bot-2', bot: true }, { uid: 'bot-3', bot: true }
    ]);
    await w.service.move('alice', { roomId: 'SEASON', piece: 3, moveSeq: 7 });
    const a = await w.db.get('players/AAAA2222');
    // 2 seasons elapsed: 1490 -> 1245 -> 1123 (soft reset), then +gain.
    const gain = Prog.ratingGain(1123, 1245);
    check(a.rating === 1123 + gain,
      'season: soft reset over 2 seasons then delta (' + a.rating + ')');
    check(a.season.key === '2027-01' && a.season.wins === 1 &&
      a.season.played === 1, 'season: fresh season record after rollover');
    ['wins-100', 'games-100', 'win-streak-5'].forEach((id) =>
      check(a.achievements.includes(id), 'achievements: unlock ' + id));
  }

  // Ranked matchmaking band: far room held, then wide fallback.
  {
    const w = makeWorld();
    const s = w.service;
    const host = await s.claimProfile('hostuid', { name: 'Host' });
    const guest = await s.claimProfile('guestuid', { name: 'Guest' });
    const room = await s.createRoom('hostuid', {
      name: 'Host', roomName: 'Far Room',
      playerId: host.body.playerId, profileToken: host.body.profileToken
    });
    const raw = await w.db.get('rooms/' + room.body.roomId);
    raw.seats['0'].rating = 2000; // far above guest's 1000
    await w.db.put('rooms/' + room.body.roomId, raw);
    const waiting = await s.quickMatch('guestuid', {
      name: 'Guest', waitMs: 0,
      playerId: guest.body.playerId, profileToken: guest.body.profileToken
    });
    check(waiting.status === 200 && waiting.body.waiting === true &&
      waiting.body.band === 100,
      'matchmaking: far room held while band is tight');
    const wide = await s.quickMatch('guestuid', {
      name: 'Guest', waitMs: 20000,
      playerId: guest.body.playerId, profileToken: guest.body.profileToken
    });
    check(wide.status === 200 && wide.body.roomId === room.body.roomId &&
      wide.body.matchQuality === 'wide',
      'matchmaking: after max wait, nearest room joined as wide');
  }
  {
    const w = makeWorld();
    const s = w.service;
    await s.createRoom('hostuid', { name: 'Host', roomName: 'Close Room' });
    const joined = await s.quickMatch('guestuid', { name: 'Guest', waitMs: 0 });
    check(joined.status === 200 && joined.body.matchQuality === 'close' &&
      joined.body.seat !== null,
      'matchmaking: close room joined immediately');
    const fresh = await makeWorld().service.quickMatch('solo', { name: 'Solo' });
    check(fresh.status === 200 && fresh.body.matchQuality === 'new-room',
      'matchmaking: no rooms -> new arena, labelled');
  }

  // Host-approve recovery: full flow + abuse cases.
  {
    const w = makeWorld();
    const s = w.service;
    await craftWinRoom(w, 'RECOVR', [
      {}, { bot: true }, {}, { uid: 'bot-9', bot: true }
    ]);
    // Active human seat / pure bot seat / wrong name all refused.
    check((await s.recoveryRequest('mallory',
      { roomId: 'RECOVR', seat: 2, name: 'Carol' })).status === 403,
      'recovery: active human seat refused');
    check((await s.recoveryRequest('mallory',
      { roomId: 'RECOVR', seat: 3, name: 'Dave' })).status === 403,
      'recovery: pure bot seat refused');
    check((await s.recoveryRequest('mallory',
      { roomId: 'RECOVR', seat: 1, name: 'NotBob' })).status === 403,
      'recovery: wrong name refused');
    const req = await s.recoveryRequest('bobnew',
      { roomId: 'RECOVR', seat: 1, name: 'Bob' });
    check(req.status === 200 && req.body.requestId,
      'recovery: taken-over seat request accepted');
    const dup = await s.recoveryRequest('bobnew2',
      { roomId: 'RECOVR', seat: 1, name: 'Bob' });
    check(dup.status === 429, 'recovery: one pending request per seat');
    check((await s.recoveryList('carol', { roomId: 'RECOVR' })).status === 403,
      'recovery: non-host cannot list');
    const list = await s.recoveryList('alice', { roomId: 'RECOVR' });
    check(list.status === 200 && list.body.requests.length === 1 &&
      !('uid' in list.body.requests[0]),
      'recovery: host lists pending without requester uid');
    const pending = await s.recoveryRequest('bobnew',
      { roomId: 'RECOVR', requestId: req.body.requestId });
    check(pending.body.status === 'pending',
      'recovery: claim before approval stays pending');
    check((await s.recoveryDecide('carol', {
      roomId: 'RECOVR', requestId: req.body.requestId, approve: true
    })).status === 403, 'recovery: non-host cannot decide');
    const decided = await s.recoveryDecide('alice', {
      roomId: 'RECOVR', requestId: req.body.requestId, approve: true
    });
    check(decided.status === 200 && decided.body.status === 'approved',
      'recovery: host approves');
    check((await s.recoveryRequest('mallory',
      { roomId: 'RECOVR', requestId: req.body.requestId })).status === 404,
      'recovery: another uid cannot claim the approval');
    const claimed = await s.recoveryRequest('bobnew',
      { roomId: 'RECOVR', requestId: req.body.requestId });
    check(claimed.status === 200 && claimed.body.seat === 1 &&
      claimed.body.rejoinCode,
      'recovery: claim returns seat + fresh rejoin secrets');
    const raw = await w.db.get('rooms/RECOVR');
    check(raw.seats['1'].uid === 'bobnew' && raw.seats['1'].bot === false &&
      raw.log.some((l) => l && l.e === 'recoveryApproved'),
      'recovery: seat transferred, audit event logged');
    const audit = await w.db.get('secrets/recovery/RECOVR');
    const rec = audit.requests[req.body.requestId];
    check(rec.status === 'claimed' && rec.decidedBy === 'alice' &&
      rec.decidedAt > 0, 'recovery: server-only audit record complete');
  }
  {
    const w = makeWorld();
    const s = w.service;
    await craftWinRoom(w, 'RECOV2', [{}, { bot: true }, {}, {}]);
    const req = await s.recoveryRequest('bobnew',
      { roomId: 'RECOV2', seat: 1, name: 'Bob' });
    await s.recoveryDecide('alice', {
      roomId: 'RECOV2', requestId: req.body.requestId, approve: false
    });
    const claim = await s.recoveryRequest('bobnew',
      { roomId: 'RECOV2', requestId: req.body.requestId });
    check(claim.status === 403 && claim.body.code === 'recovery_declined',
      'recovery: declined claim refused with code');
    const raw = await w.db.get('rooms/RECOV2');
    check(raw.seats['1'].uid === 'bob' &&
      raw.log.some((l) => l && l.e === 'recoveryDeclined'),
      'recovery: decline keeps seat, audit event logged');
  }
}

// ------------------------------------------------------------ client bits
{
  global.window = {
    I18N, LudoProgression: Prog,
    addEventListener() {}, location: { origin: 'x', pathname: '/' },
    localStorage: { getItem: () => null, setItem() {} },
    matchMedia: () => ({ matches: false })
  };
  global.document = {
    getElementById: () => null, querySelectorAll: () => [],
    addEventListener() {},
    createElement: () => ({
      style: {}, classList: { add() {}, toggle() {} },
      setAttribute() {}, appendChild() {}
    })
  };
  global.localStorage = global.window.localStorage;
  delete require.cache[require.resolve('../js/community.js')];
  require('../js/community.js');
  const C = global.window.Community;
  const season = Prog.seasonKey(Date.now());
  const players = {
    P1: { name: 'A', rating: 1500, stats: { played: 10, won: 5 },
      season: { key: season, wins: 3, played: 4, rating: 1200 },
      ranked: { games: 5, opponents: 4 } },
    P2: { name: 'B', rating: 1600, stats: { played: 10, won: 9 },
      season: { key: '2020-01', wins: 99, played: 99, rating: 2000 },
      ranked: { games: 9, opponents: 1 } },
    P3: { name: 'C', rating: 1100, stats: { played: 3, won: 1 },
      season: { key: season, wins: 1, played: 2, rating: 1050 },
      ranked: { games: 3, opponents: 3 } }
  };
  const seasonRows = C.leaderboardRows(players, 'season');
  check(seasonRows.length === 2 && seasonRows[0].playerId === 'P1',
    'leaderboard: season tab only current season, sorted by season wins');
  const ratingRows = C.leaderboardRows(players, 'rating');
  check(ratingRows.length === 2 &&
    !ratingRows.some((r) => r.playerId === 'P2'),
    'leaderboard: rating tab hides low distinct-opponent farmers');
  check(I18N.LANGS.every((l) =>
    Object.keys(I18N.STRINGS[l.code]).length === 528),
    'i18n: 528 keys x9');
  const css = fs.readFileSync(path.join(__dirname, '..', 'css/style.css'), 'utf8');
  check(css.includes('[dir="rtl"] .semantic-board') &&
    css.includes('.semantic-board summary') &&
    /semantic-board \{[^}]*pointer-events: auto/.test(css) &&
    css.includes('body:has(.semantic-board[open]) .move-log'),
    'round-8: board-controls clickable, physical-left RTL, log hidden when open');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  check(html.includes('data-lb="season"') &&
    html.includes('js/core/progression.js'),
    'client: season tab + progression script wired');
}

serverTests().then(() => {
  console.log('progression: ' + (checks - failures) + '/' + checks +
    ' checks passed' + (failures ? ' (' + failures + ' FAILED)' : ''));
  if (failures) process.exit(1);
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
