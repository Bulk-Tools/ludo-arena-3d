/*
 * local-first.test.js — v3.2.0 (Saud 12 Dec 22:50: dice roll
 * unrealistic, piece movement lagging/not animated, local
 * database first then sync to server in own time but secured,
 * copy big online Ludo animation/dice).
 * Queue/idempotency/reconcile, optimistic rollback maths,
 * animation timing/state machine, dice settle = server value.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const LS = require('../js/core/local-store.js');
const AC = require('../js/core/anim-core.js');

let checks = 0, failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) { failures++; console.error('FAIL:', label); }
}
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

(async () => {
  /* ---- sanitize: intents only, no trusted results/secrets ---- */
  check(LS.sanitizeIntent('roll', { roomId: 'ABC123' }) !== null,
    'roll intent accepted');
  check(LS.sanitizeIntent('move',
    { roomId: 'ABC123', piece: 2, moveSeq: 7 }) !== null,
    'move intent accepted');
  check(LS.sanitizeIntent('chat',
    { roomId: 'ABC123', text: 'salam' }) !== null, 'chat intent accepted');
  check(LS.sanitizeIntent('winner', { roomId: 'ABC123' }) === null,
    'non-intent action rejected');
  check(LS.sanitizeIntent('move', { roomId: 'ABC123', piece: 9, moveSeq: 1 }) === null,
    'out-of-range piece rejected');
  const forged = LS.sanitizeIntent('roll', {
    roomId: 'ABC123', dice: 6, value: 6, winner: 0, pieces: [[56]],
    token: 'x', rejoinCode: 'y', profileToken: 'z', score: 999
  });
  check(forged && !('dice' in forged) && !('value' in forged) &&
    !('winner' in forged) && !('pieces' in forged) &&
    !('token' in forged) && !('rejoinCode' in forged) &&
    !('profileToken' in forged) && !('score' in forged),
    'forged results + secrets stripped from intent');
  const stripped = LS.stripSecrets(
    { room: { id: 'A', rejoinToken: 't', nested: { password: 'p', ok: 1 } } }, 0);
  check(!JSON.stringify(stripped).includes('rejoinToken') &&
    !JSON.stringify(stripped).includes('password') &&
    stripped.room.nested.ok === 1,
    'snapshot stripSecrets recursive');

  /* ---- queue: dedupe, persistence, backoff, ack/fail ---- */
  let clock = 100000;
  const adapter = LS.memoryAdapter();
  const queue = LS.createQueue(adapter, { now: () => clock });
  const r1 = await queue.enqueue('roll',
    { roomId: 'ROOM1', idempotencyKey: 'key-1' });
  const r1again = await queue.enqueue('roll',
    { roomId: 'ROOM1', idempotencyKey: 'key-1' });
  check(r1.idempotencyKey === 'key-1' &&
    r1again.idempotencyKey === 'key-1' &&
    (await queue.size()) === 1,
    'same idempotency key enqueues once (double-tap safe)');
  // Reload: new queue over same adapter sees the pending intent.
  const queue2 = LS.createQueue(adapter, { now: () => clock });
  check((await queue2.pending()).length === 1,
    'queue survives reload (persisted adapter)');
  check((await queue2.due()).length === 1, 'fresh intent is due');
  const failed = await queue2.fail('key-1', false);
  check(failed.attempts === 1 && failed.nextAt === clock + 400,
    'transient fail backs off 400ms');
  check((await queue2.due()).length === 0, 'backed-off intent not due');
  clock += 401;
  check((await queue2.due()).length === 1, 'intent due after backoff');
  check(LS.backoffMs(0) === 400 && LS.backoffMs(1) === 800 &&
    LS.backoffMs(2) === 1600 && LS.backoffMs(20) === 20000,
    'backoff schedule exponential capped 20s');
  await queue2.ack('key-1');
  check((await queue2.size()) === 0, 'ack removes intent');
  const perm = await queue2.enqueue('move',
    { roomId: 'ROOM1', piece: 0, moveSeq: 3, idempotencyKey: 'key-2' });
  const permFailed = await queue2.fail(perm.idempotencyKey, true);
  check(permFailed.status === 'failed' &&
    (await queue2.pending()).length === 0,
    'permanent rejection marks failed, never replays');
  // Stale same-turn intent replaced by newer choice.
  await queue2.enqueue('move',
    { roomId: 'ROOM2', piece: 0, moveSeq: 5, idempotencyKey: 'old' });
  await queue2.enqueue('move',
    { roomId: 'ROOM2', piece: 1, moveSeq: 5, idempotencyKey: 'new' });
  const room2 = (await queue2.pending())
    .filter((r) => r.roomId === 'ROOM2');
  check(room2.length === 1 && room2[0].idempotencyKey === 'new',
    'newer same-turn move replaces stale queued move');

  /* ---- local store facade: snapshot + events, no secrets ---- */
  const store = LS.createLocalStore(LS.memoryAdapter());
  await store.saveSnapshot('ROOM1',
    { id: 'ROOM1', state: { pieces: [[0, -1, -1, -1]] }, token: 'no' });
  const snap = await store.loadSnapshot('ROOM1');
  check(snap && snap.id === 'ROOM1' && !('token' in snap),
    'snapshot saved/loaded without secrets');
  await store.recordEvent({ type: 'intent-queued', action: 'roll', secret: 'x' });
  const events = await store.events();
  check(events.length === 1 && !JSON.stringify(events).includes('secret'),
    'animation events recorded, secrets stripped');

  /* ---- reconcile: server wins, smooth vs snap ---- */
  const server = { pieces: [[6, -1, -1, -1], [-1, -1, -1, -1],
    [-1, -1, -1, -1], [-1, -1, -1, -1]] };
  check(LS.reconcile(server, server.pieces).correction === 'none',
    'prediction matched server: no correction');
  const smooth = LS.reconcile(server,
    [[5, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]]);
  check(smooth.correction === 'smooth' && smooth.diffs.length === 1 &&
    smooth.diffs[0].from === 5 && smooth.diffs[0].to === 6 &&
    smooth.state === server,
    'small diff: smooth correction, server state wins');
  const snapRec = LS.reconcile(server,
    [[56, 56, 56, 56], [56, 56, 56, 56], [-1, -1, -1, -1], [-1, -1, -1, -1]]);
  check(snapRec.correction === 'snap', 'forged prediction: snap to server');

  /* ---- dice: settle only on server value, realistic tumble ---- */
  check(AC.DICE_MIN_MS >= 700 && AC.DICE_MIN_MS <= 900,
    'dice tumble 700-900ms');
  check(!AC.shouldSettle(10000, null) && !AC.shouldSettle(10000, 0) &&
    !AC.shouldSettle(10000, 7),
    'dice never settles without a valid server value');
  check(!AC.shouldSettle(AC.DICE_MIN_MS - 1, 6) &&
    AC.shouldSettle(AC.DICE_MIN_MS, 6),
    'dice settles at minimum tumble once server value exists');
  check(AC.settleRemainingMs(0, null) === Infinity,
    'slow server: dice keeps tumbling (no freeze, no guess)');
  let prevFace = null, repeats = 0, faces = new Set();
  for (let t = 0; t <= AC.DICE_MIN_MS; t += 16) {
    const f = AC.faceAt(t, 42);
    faces.add(f);
    if (f === prevFace) repeats++;
    prevFace = f;
    check(f >= 1 && f <= 6, 'tumble face in 1..6 at ' + t + 'ms');
  }
  check(faces.size >= 4, 'tumble shows varied faces');
  check(AC.faceIntervalAt(0) < AC.faceIntervalAt(AC.DICE_MIN_MS),
    'face flips decelerate');
  const pose0 = AC.dicePose(120, 'tumble', 0);
  const poseSettle = AC.dicePose(900, 'settle', 1);
  check(Math.abs(poseSettle.y) < 0.01 && Math.abs(poseSettle.rotate) < 0.01,
    'settle pose lands flat');
  check(pose0.shadowScale <= 1 && pose0.shadowOpacity <= 0.5,
    'shadow shrinks/fades as dice rises');

  /* ---- piece movement timing/poses ---- */
  check(AC.stepMs(1) >= 180 && AC.stepMs(1) <= 220,
    'single hop 180-220ms');
  check(AC.moveDurationMs(6) >= 850 && AC.moveDurationMs(6) <= 1250,
    'six hops ~1s, scaled by distance');
  check(AC.stepMs(6) < AC.stepMs(1), 'per-step time scales down with distance');
  const mid = AC.hopPose(0.5), land = AC.hopPose(0.91), rest = AC.hopPose(1);
  check(mid.lift > 0.4, 'hop arcs up mid-square');
  check(land.scaleY < 1 && land.scaleX > 1, 'squash on landing');
  check(Math.abs(rest.lift) < 0.01 && Math.abs(rest.scaleY - 1) < 0.01,
    'hop ends at rest pose');
  check(AC.capturePose(0.5).lift > 1 && AC.capturePose(1).rotate === 540,
    'capture flies high and spins home');
  check(JSON.stringify(AC.pathPositions(-1, 0)) === '[0]',
    'leaving base path');
  check(JSON.stringify(AC.pathPositions(10, 16)) === '[11,12,13,14,15,16]',
    'forward path step by step');
  check(JSON.stringify(AC.pathPositions(54, 53)) === '[55,56,55,54,53]',
    'bounce-back path up to 56 and back');

  /* ---- animation queue: order kept, speed up not teleport ---- */
  const q = AC.createAnimQueue();
  q.enqueue('a'); q.enqueue('b'); q.enqueue('c');
  check(q.shift() === 'a' && q.shift() === 'b' && q.size() === 1,
    'animation queue preserves order');
  const q2 = AC.createAnimQueue();
  check(q2.timeScale() === 1, 'idle queue normal speed');
  q2.enqueue(1); q2.enqueue(2); q2.enqueue(3); q2.enqueue(4);
  check(q2.timeScale() > 1.5, 'behind queue speeds up instead of skipping');

  /* ---- static wiring guards ---- */
  const main = read('js/main.js');
  const board2d = read('js/board2d.js');
  const index = read('index.html');
  const css = read('css/style.css');
  const sw = read('sw.js');
  check(index.includes('js/core/local-store.js') &&
    index.includes('js/core/anim-core.js') &&
    sw.includes("'./js/core/local-store.js'") &&
    sw.includes("'./js/core/anim-core.js'"),
    'local-store + anim-core loaded and in SW shell');
  check(index.includes('id="dice-shadow"') &&
    css.includes('.dice-side-top') && css.includes('.dice-shadow'),
    '3D-look dice faces + ground shadow present');
  check(main.includes("queueIntent('roll'") &&
    main.includes("queueIntent('move'") &&
    main.includes("queueIntent('chat'"),
    'roll/move/chat all queue locally first');
  check(main.includes('predictedMove') &&
    main.includes('animateRollback') &&
    main.includes('prediction-confirmed'),
    'optimistic prediction + rollback + confirm wired');
  check(board2d.includes('AC.shouldSettle') &&
    board2d.includes('AC.faceAt') &&
    board2d.includes('AC.hopPose') &&
    board2d.includes('AC.capturePose'),
    'board uses anim-core dice/hop/capture');
  check(!main.includes('localStorage.setItem(\'ludoIntent'),
    'intents live in IndexedDB store, not ad-hoc localStorage');

  console.log('local-first: ' + (checks - failures) + '/' + checks +
    ' checks passed');
  if (failures) process.exit(1);
})().catch((e) => { console.error(e); process.exit(1); });
