'use strict';
/**
 * stabilisation.test.js — Milestone 1 (v2.1.0) core stabilisation:
 * fail-closed client legal moves (static), idempotent roll/move/start/
 * rematch/reclaim, structured errors, persistent reclaim throttling,
 * per-IP rate buckets, DB backoff, deployment validation.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  createService, cleanIdempotencyKey, _fail
} = require('../api/_lib/game-service');
const ratelimit = require('../api/_lib/ratelimit');
const { backoffDelay, makeDb } = require('../api/_lib/db');

let checks = 0;
let failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL: ' + label);
  }
}
function clone(v) {
  return v === undefined ? null : JSON.parse(JSON.stringify(v));
}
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
      const current = getAt(p) || {};
      for (const k of Object.keys(partial)) {
        if (partial[k] === null) delete current[k];
        else current[k] = clone(partial[k]);
      }
      setAt(p, current);
      return clone(current);
    },
    async remove(p) { setAt(p, null); return null; },
    async transact(p, fn) {
      const current = getAt(p);
      const next = fn(clone(current));
      if (next === undefined) return { committed: false, value: current };
      setAt(p, next);
      return { committed: true, value: getAt(p) };
    }
  };
}
function makeWorld(db) {
  const clock = { t: 1700000000000 };
  const diceQueue = [];
  const service = createService({
    db: db || makeFakeDb(),
    now: () => clock.t,
    randomInt: () => (diceQueue.length ? diceQueue.shift() : 6)
  });
  return { db: db || null, clock, diceQueue, service };
}
async function startedRoom(w) {
  const created = await w.service.createRoom('host1', { name: 'Host' });
  const roomId = created.body.roomId;
  const joined = await w.service.joinRoom('guest1', { roomId, name: 'Guest' });
  return { roomId, created, joined };
}

(async () => {
  // ------------------------------------------- fail-closed client (static)
  const mainJs = fs.readFileSync(
    path.join(__dirname, '..', 'js', 'main.js'), 'utf8');
  check(!/return \[0, 1, 2, 3\]\.map/.test(mainJs),
    'permissive all-pieces-selectable fallback removed');
  check(mainJs.includes('reportRulesFailure') &&
    mainJs.includes('failing closed'),
    'rules failure reported + fails closed');
  check(mainJs.includes('activeSession.resync'),
    'rules failure requests fresh authoritative state');
  check(/canRoll = isMyTurn && !state\.dice && !rulesFailed/.test(mainJs) &&
    /canMove = isMyTurn && !!state\.dice && !rulesFailed/.test(mainJs),
    'dice and pieces disabled while rules failed');
  const netJs = fs.readFileSync(
    path.join(__dirname, '..', 'js', 'net.js'), 'utf8');
  check(netJs.includes('intentIdempotent') &&
    netJs.includes('newIdempotencyKey'),
    'client generates idempotency keys with bounded retry');
  check(netJs.includes('"reconnecting"') && netJs.includes('"recovering"') &&
    netJs.includes('"failed"') && netJs.includes('"connecting"'),
    'connection lifecycle states present in net layer');
  check(mainJs.includes('onConnectionState'),
    'connection lifecycle surfaced in UI banner');

  // ------------------------------------------------ structured errors
  check(_fail(400, 'x').body.code === 'invalid_request', '400 code');
  check(_fail(403, 'x').body.code === 'forbidden', '403 code');
  check(_fail(404, 'x').body.code === 'not_found', '404 code');
  check(_fail(409, 'x').body.code === 'conflict', '409 code');
  check(_fail(429, 'x').body.code === 'rate_limited', '429 code');
  check(_fail(403, 'x', 'custom_code').body.code === 'custom_code',
    'explicit code preserved');
  check(_fail(400, 'x').body.ok === false &&
    _fail(400, 'x').body.error === 'x', 'error shape {ok,error,code}');

  // ---------------------------------------------- idempotency key shape
  check(cleanIdempotencyKey(undefined) === null, 'missing key = legacy');
  check(cleanIdempotencyKey('abcd1234') === 'abcd1234', 'valid key accepted');
  check(cleanIdempotencyKey('short') === false, 'short key rejected');
  check(cleanIdempotencyKey('has spaces in it') === false,
    'key with spaces rejected');
  check(cleanIdempotencyKey('x'.repeat(65)) === false, 'long key rejected');
  check(cleanIdempotencyKey(12345678) === false, 'non-string key rejected');

  // --------------------------------------- idempotent start/roll/move
  {
    const db = makeFakeDb();
    const w = makeWorld(db);
    w.db = db;
    const { roomId } = await startedRoom(w);

    const start1 = await w.service.startGame('host1',
      { roomId, idempotencyKey: 'start-key-0001' });
    check(start1.status === 200, 'start with key works');
    const start2 = await w.service.startGame('host1',
      { roomId, idempotencyKey: 'start-key-0001' });
    check(start2.status === 200 && start2.body.idempotentReplay === true,
      'duplicate start replays original result');
    const start3 = await w.service.startGame('host1', { roomId });
    check(start3.status === 409 &&
      start3.body.code === 'game_already_started',
      'start without key still conflicts after start (specific code)');

    w.diceQueue.push(6, 3);
    const roll1 = await w.service.roll('host1',
      { roomId, idempotencyKey: 'roll-key-00001' });
    check(roll1.status === 200 && roll1.body.value === 6, 'roll with key');
    const roomAfterRoll = await db.get('rooms/' + roomId);
    const roll2 = await w.service.roll('host1',
      { roomId, idempotencyKey: 'roll-key-00001' });
    check(roll2.status === 200 && roll2.body.value === 6 &&
      roll2.body.idempotentReplay === true,
      'duplicate roll returns original dice, no re-roll');
    const roomAfterDup = await db.get('rooms/' + roomId);
    check(JSON.stringify(roomAfterDup.state) ===
      JSON.stringify(roomAfterRoll.state),
      'duplicate roll does not change state');
    check(w.diceQueue.length === 1, 'duplicate roll consumed no dice');
    check(!JSON.stringify(roomAfterDup).includes('roll-key-00001'),
      'raw idempotency key never stored in public room');

    const move1 = await w.service.move('host1', {
      roomId, piece: 0, moveSeq: 0, idempotencyKey: 'move-key-00001'
    });
    check(move1.status === 200 && move1.body.moveSeq === 1, 'move with key');
    const move2 = await w.service.move('host1', {
      roomId, piece: 0, moveSeq: 0, idempotencyKey: 'move-key-00001'
    });
    check(move2.status === 200 && move2.body.idempotentReplay === true &&
      move2.body.moveSeq === 1,
      'duplicate move replays instead of stale-move conflict');
    const roomAfterMove = await db.get('rooms/' + roomId);
    check(roomAfterMove.state.moveSeq === 1 &&
      roomAfterMove.state.pieces[0][0] === 0,
      'duplicate move applied exactly once');
    const conflict = await w.service.move('host1', {
      roomId, piece: 1, moveSeq: 0, idempotencyKey: 'move-key-00001'
    });
    check(conflict.status === 409 &&
      conflict.body.code === 'idempotency_conflict',
      'same key, different request = 409 idempotency_conflict');
    const badKey = await w.service.roll('host1',
      { roomId, idempotencyKey: 'no' });
    check(badKey.status === 400, 'invalid idempotency key rejected');
    const otherUid = await w.service.roll('guest1',
      { roomId, idempotencyKey: 'roll-key-00001' });
    check(otherUid.status !== 200 || !otherUid.body.idempotentReplay,
      'idempotency record is scoped to the caller uid');
  }

  // ------------------------------------------- idempotent rematch
  {
    const db = makeFakeDb();
    const w = makeWorld(db);
    const { roomId } = await startedRoom(w);
    await w.service.startGame('host1', { roomId });
    const raw = await db.get('rooms/' + roomId);
    raw.status = 'finished';
    raw.state.winner = 0;
    await db.put('rooms/' + roomId, raw);
    const first = await w.service.rematch('host1',
      { roomId, idempotencyKey: 'rematch-key-01' });
    check(first.status === 200, 'rematch with key works');
    const dup = await w.service.rematch('host1',
      { roomId, idempotencyKey: 'rematch-key-01' });
    check(dup.status === 200 && dup.body.idempotentReplay === true,
      'duplicate rematch replays original result');
    const noKey = await w.service.rematch('host1', { roomId });
    check(noKey.status === 409, 'rematch without key still conflicts');
  }

  // ------------------------------------------- idempotent reclaim
  {
    const db = makeFakeDb();
    const w = makeWorld(db);
    const { roomId, joined } = await startedRoom(w);
    const first = await w.service.reclaimSeat('newphone', {
      roomId, code: joined.body.rejoinCode,
      idempotencyKey: 'reclaim-key-01'
    });
    check(first.status === 200 && first.body.rejoinCode,
      'reclaim with key works and rotates code');
    const retry = await w.service.reclaimSeat('newphone', {
      roomId, code: joined.body.rejoinCode,
      idempotencyKey: 'reclaim-key-01'
    });
    check(retry.status === 200 && retry.body.idempotentReplay === true &&
      retry.body.rejoinCode === first.body.rejoinCode,
      'duplicate reclaim returns original result incl. rotated code');
    const stranger = await w.service.reclaimSeat('stranger', {
      roomId, code: joined.body.rejoinCode,
      idempotencyKey: 'reclaim-key-01'
    });
    check(stranger.status === 403,
      'reclaim replay scoped to uid + presented secret');
    const room = await db.get('rooms/' + roomId);
    check(!JSON.stringify(room).includes(first.body.rejoinCode),
      'rotated rejoin code absent from public room');
  }

  // ------------------------------- persistent reclaim throttling
  {
    const db = makeFakeDb();
    const w = makeWorld(db);
    const { roomId, joined } = await startedRoom(w);
    // 5 failures from one uid, across two service instances sharing the
    // db (simulating different serverless instances).
    for (let i = 0; i < 3; i++) {
      const r = await w.service.reclaimSeat('attacker',
        { roomId, code: 'ZZZZZZZ' + (i + 2) });
      check(r.status === 403, 'wrong code 403 (' + (i + 1) + ')');
    }
    const w2 = makeWorld(db);
    w2.clock.t = w.clock.t;
    for (let i = 0; i < 2; i++) {
      await w2.service.reclaimSeat('attacker',
        { roomId, code: 'YYYYYYY' + (i + 2) });
    }
    const blocked = await w2.service.reclaimSeat('attacker',
      { roomId, code: joined.body.rejoinCode });
    check(blocked.status === 429 &&
      blocked.body.code === 'reclaim_rate_limited',
      'per-uid limit persists across instances');
    const stored = await db.get('secrets/reclaimAttempts/' + roomId);
    check(stored && stored.failures.length === 5,
      'failures persisted in server-only secrets node');
    check(!JSON.stringify(stored).includes('attacker'),
      'only hashed uid stored in attempt records');
    // Owner on a new uid is not locked out by the attacker's failures.
    const owner = await w2.service.reclaimSeat('owner-new-phone',
      { roomId, code: joined.body.rejoinCode });
    check(owner.status === 200,
      'legitimate owner not locked out by attacker failures');
    // Expiry: after the window, records prune away.
    w.clock.t += 11 * 60 * 1000;
    const w3 = makeWorld(db);
    w3.clock.t = w.clock.t;
    await w3.service.reclaimSeat('someone', { roomId, code: 'ZZZZZZZ2' });
    const after = await db.get('secrets/reclaimAttempts/' + roomId);
    check(after && after.failures.length === 1,
      'expired attempt records pruned');
  }
  {
    // Global soft limit: wrong codes throttled, correct code still works.
    const db = makeFakeDb();
    const w = makeWorld(db);
    const { roomId, joined } = await startedRoom(w);
    let lastWrong = null;
    for (let i = 0; i < 21; i++) {
      lastWrong = await w.service.reclaimSeat('rotating-' + i,
        { roomId, code: 'ZZZZZZZ2' });
    }
    check(lastWrong.status === 429,
      'global soft limit throttles wrong codes (429)');
    const owner = await w.service.reclaimSeat('owner2',
      { roomId, code: joined.body.rejoinCode });
    check(owner.status === 200,
      'correct code still works past global soft limit');
  }

  // ------------------------------------------------- per-IP rate buckets
  {
    ratelimit._reset();
    const headers = { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' };
    check(ratelimit.clientIpFromHeaders(headers) === '203.0.113.7',
      'first x-forwarded-for hop used');
    check(ratelimit.clientIpFromHeaders({}) === null, 'missing IP = null');
    check(ratelimit.hashIp('203.0.113.7') !== '203.0.113.7' &&
      /^[a-f0-9]{64}$/.test(ratelimit.hashIp('203.0.113.7')),
      'IP hashed before bucketing');
    let allowed = 0;
    for (let i = 0; i < 5; i++) {
      if (ratelimit.allowIp(headers, 3, 10000, 1000, 'create')) allowed++;
    }
    check(allowed === 3, 'per-IP bucket caps rotating identities');
    check(ratelimit.allowIp({ 'x-forwarded-for': '198.51.100.9' },
      3, 10000, 1000, 'create') === true, 'different IP has own bucket');
    check(ratelimit.allowIp({}, 1, 10000, 1000, 'create') === true,
      'missing IP allowed (per-uid limit still applies)');
    check(ratelimit.allow('uid-a', 2, 10000, 1000, 'create') === true &&
      ratelimit.allow('uid-a', 2, 10000, 1000, 'create') === true &&
      ratelimit.allow('uid-a', 2, 10000, 1000, 'create') === false,
      'per-uid bucket unchanged');
    ratelimit._reset();
  }

  // -------------------------------------------------------- DB backoff
  {
    check(backoffDelay(0, 50, 1000, () => 0) === 50, 'backoff attempt 0');
    check(backoffDelay(1, 50, 1000, () => 0) === 100, 'backoff doubles');
    check(backoffDelay(10, 50, 1000, () => 0) === 1000, 'backoff capped');
    const jittered = backoffDelay(0, 50, 1000, () => 0.999);
    check(jittered >= 50 && jittered < 100, 'backoff jitter bounded');

    // Transient 503 then success, with injected sleep (no real waiting).
    const sleeps = [];
    let calls = 0;
    const realFetch = global.fetch;
    global.fetch = async () => {
      calls++;
      if (calls < 3) {
        return { ok: false, status: 503, headers: { get: () => null },
          text: async () => '' };
      }
      return { ok: true, status: 200, headers: { get: () => null },
        text: async () => '{"hello":1}' };
    };
    try {
      const db = makeDb({
        dbUrl: 'https://example.invalid',
        getToken: async () => 'test-token',
        sleep: async (ms) => { sleeps.push(ms); },
        random: () => 0
      });
      const value = await db.get('rooms/ABC123');
      check(value && value.hello === 1 && calls === 3,
        'transient 503 retried then succeeds');
      check(sleeps.length === 2 && sleeps[1] > sleeps[0],
        'retry delays back off exponentially');
    } finally {
      global.fetch = realFetch;
    }
  }

  // ------------------------------------------- deployment validation
  {
    const out = execFileSync(process.execPath,
      [path.join(__dirname, '..', 'scripts', 'validate-deploy.js')],
      { encoding: 'utf8' });
    check(out.includes('validate-deploy: OK'),
      'validate-deploy passes on the repo');
    const ci = fs.readFileSync(
      path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
    check(ci.includes('node-version: 20') && ci.includes('npm run test:all') &&
      !ci.includes('test:live'),
      'CI workflow: Node 20 + full suite incl i18n/a11y gates, no live suites');
    check(!ci.includes('test:live'), 'CI excludes live tests');
  }

  console.log('stabilisation: ' + (checks - failures) + '/' + checks +
    ' checks passed');
  if (failures > 0) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
