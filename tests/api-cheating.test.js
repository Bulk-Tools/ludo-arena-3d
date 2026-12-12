'use strict';
/**
 * api-cheating.test.js — server-authoritative API tests (plain Node).
 *
 * Drives api/_lib/game-service.js with an in-memory fake db, a fake clock
 * and a scripted dice queue. The point is adversarial: every way a client
 * might try to influence dice, turns, pieces, winner or seats without
 * server permission must be rejected, while the honest intent flow works.
 *
 * Run: node tests/api-cheating.test.js   (exit 1 on any failure)
 */

const assert = require('assert');
const { createService, _rollDice } = require('../api/_lib/game-service');
const ratelimit = require('../api/_lib/ratelimit');
const { makeDb } = require('../api/_lib/db');
const auth = require('../api/_lib/auth');

let checks = 0;
let failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL: ' + label);
  }
}
function expectStatus(result, status, label) {
  check(
    result && result.status === status,
    label + ' (expected HTTP ' + status + ', got ' +
      (result ? result.status + ' ' + JSON.stringify(result.body) : result) + ')'
  );
}
function expectRejected(result, label) {
  check(
    result && result.status >= 400 && result.status < 500 && result.body.ok === false,
    label + ' (expected 4xx rejection, got ' +
      (result ? result.status + ' ' + JSON.stringify(result.body) : result) + ')'
  );
}

// ------------------------------------------------------------- fake db
// In-memory JSON tree with the same contract as api/_lib/db.js.
// transact is atomic: fn sees a deep clone, undefined aborts, null deletes.

function clone(v) {
  return v === undefined ? null : JSON.parse(JSON.stringify(v));
}
function makeFakeDb() {
  const tree = {};
  function parts(path) {
    return String(path).split('/').filter((s) => s.length > 0);
  }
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
      if (typeof node[ps[i]] !== 'object' || node[ps[i]] === null) {
        node[ps[i]] = {};
      }
      node = node[ps[i]];
    }
    const key = ps[ps.length - 1];
    if (value === null || value === undefined) delete node[key];
    else node[key] = clone(value);
  }
  return {
    tree,
    async get(path) {
      return getAt(path);
    },
    async put(path, value) {
      setAt(path, value);
      return clone(value);
    },
    async patch(path, partial) {
      const current = getAt(path) || {};
      for (const k of Object.keys(partial)) {
        if (partial[k] === null) delete current[k];
        else current[k] = clone(partial[k]);
      }
      setAt(path, current);
      return clone(current);
    },
    async remove(path) {
      setAt(path, null);
      return null;
    },
    async transact(path, fn) {
      const current = getAt(path);
      const next = fn(clone(current));
      if (next === undefined) return { committed: false, value: current };
      setAt(path, next);
      return { committed: true, value: getAt(path) };
    }
  };
}

// ------------------------------------------------------------- world setup

function makeWorld() {
  const db = makeFakeDb();
  const clock = { t: 1700000000000 };
  const diceQueue = [];
  const service = createService({
    db,
    now: () => clock.t,
    randomInt: (a, b) => {
      assert.strictEqual(a, 1);
      assert.strictEqual(b, 7);
      if (diceQueue.length === 0) throw new Error('dice queue empty');
      return diceQueue.shift();
    },
    turnMs: 30000,
    awayMs: 15000,
    takeoverMs: 60000
  });
  return {
    db,
    clock,
    diceQueue,
    service,
    advance(ms) {
      clock.t += ms;
    },
    async presence(uid, name, ageMs) {
      await db.put('presence/' + uid, {
        name: name || uid,
        ts: clock.t - (ageMs || 0)
      });
    },
    async room(roomId) {
      return db.get('rooms/' + roomId);
    },
    seat(raw, i) {
      if (!raw || !raw.seats) return null;
      return raw.seats[String(i)] || raw.seats[i] || null;
    }
  };
}

async function craftRoom(world, roomId, overrides) {
  const t = world.clock.t;
  const room = Object.assign(
    {
      name: 'Crafted',
      host: 'alice',
      status: 'playing',
      createdAt: t,
      startedAt: t,
      seats: {
        '0': { uid: 'alice', name: 'Alice', bot: false, ready: true },
        '1': { uid: 'bob', name: 'Bob', bot: false, ready: true },
        '2': null,
        '3': null
      },
      spectators: {},
      state: {
        turn: 0,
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
      },
      log: ['Room created']
    },
    overrides || {}
  );
  await world.db.put('rooms/' + roomId, room);
  return room;
}

// ------------------------------------------------------------- honest flow

async function honestFlowAndCheating() {
  const w = makeWorld();
  const s = w.service;
  await w.presence('alice', 'Alice');
  await w.presence('bob', 'Bob');
  await w.presence('carol', 'Carol');
  await w.presence('dave', 'Dave');

  const created = await s.createRoom('alice', { name: 'Alice', roomName: 'Test Room' });
  expectStatus(created, 200, 'create room');
  check(created.body.seat === 0 && created.body.host === true, 'creator is host seat 0');
  const roomId = created.body.roomId;
  check(/^[A-Z2-9]{6}$/.test(roomId), 'room code shape');

  expectStatus(await s.joinRoom('bob', { roomId, name: 'Bob' }), 200, 'bob joins');
  const carol = await s.joinRoom('carol', { roomId, name: 'Carol' });
  check(carol.body.seat === 2, 'carol takes lowest free seat 2');
  const dave = await s.spectateJoin('dave', { roomId, name: 'Dave' });
  check(dave.body.spectator === true && dave.body.seat === null, 'dave spectates');

  // Lobby cheating: only the host controls bots and start.
  expectRejected(await s.addBot('bob', { roomId, seat: 3 }), 'addBot by non-host rejected');
  expectStatus(await s.addBot('alice', { roomId, seat: 3 }), 200, 'host adds bot');
  expectRejected(await s.removeBot('bob', { roomId, seat: 3 }), 'removeBot by non-host rejected');
  expectRejected(await s.addBot('alice', { roomId, seat: 1 }), 'addBot on taken seat rejected');
  expectRejected(await s.removeBot('alice', { roomId, seat: 1 }), 'removeBot on human seat rejected');
  expectStatus(await s.setReady('bob', { roomId, ready: true }), 200, 'bob ready');
  expectRejected(await s.setReady('dave', { roomId, ready: true }), 'spectator setReady rejected');
  expectRejected(await s.startGame('bob', { roomId }), 'start by non-host rejected');
  expectStatus(await s.startGame('alice', { roomId }), 200, 'host starts');
  expectRejected(await s.startGame('alice', { roomId }), 'double start rejected');
  expectRejected(await s.addBot('alice', { roomId, seat: 3 }), 'addBot after start rejected');

  let raw = await w.room(roomId);
  check(raw.status === 'playing' && raw.state.turn === 0, 'game playing, Red to move');
  check(raw.state.moveSeq === 0 && raw.state.dice === null, 'fresh state');

  // Out-of-turn and spoofed intents.
  expectRejected(await s.roll('bob', { roomId }), 'out-of-turn roll rejected');
  expectRejected(await s.roll('dave', { roomId }), 'spectator roll rejected');
  expectRejected(await s.move('alice', { roomId, piece: 0, moveSeq: 0 }), 'move with no dice rejected');

  // Alice rolls 3: no piece can leave base.
  w.diceQueue.push(3);
  const roll1 = await s.roll('alice', { roomId });
  expectStatus(roll1, 200, 'alice rolls');
  check(roll1.body.value === 3, 'server dice value returned');
  expectRejected(await s.roll('alice', { roomId }), 'roll twice rejected');
  raw = await w.room(roomId);
  const seq = raw.state.moveSeq;
  expectRejected(
    await s.move('alice', { roomId, piece: 0, moveSeq: seq + 99 }),
    'stale moveSeq rejected'
  );
  expectRejected(
    await s.move('alice', { roomId, piece: 0, moveSeq: seq }),
    'illegal move (base needs 6) rejected'
  );
  expectRejected(
    await s.move('bob', { roomId, piece: 0, moveSeq: seq }),
    'out-of-turn move rejected'
  );
  expectRejected(
    await s.move('bob', { roomId, piece: 0, moveSeq: seq, seat: 0 }),
    'move for another player seat (spoof) rejected'
  );
  expectRejected(
    await s.roll('bob', { roomId, seat: 0 }),
    'roll for another player seat (spoof) rejected'
  );

  // Pass resolves only after the roll has been visible >800ms.
  const earlyTick = await s.tick('dave', { roomId });
  check(earlyTick.body.acted === false, 'tick before pass delay does nothing');
  w.advance(801);
  const passTick = await s.tick('dave', { roomId });
  check(passTick.body.acted === true, 'tick resolves no-move pass');
  raw = await w.room(roomId);
  check(raw.state.turn === 1 && raw.state.dice === null, 'turn passed to Green');
  check(raw.state.lastMove && raw.state.lastMove.pass === true, 'pass marker written');

  // Bob rolls 6, leaves base, extra turn; rolls 2, advances.
  w.diceQueue.push(6);
  expectStatus(await s.roll('bob', { roomId }), 200, 'bob rolls 6');
  raw = await w.room(roomId);
  const bobMove = await s.move('bob', { roomId, piece: 0, moveSeq: raw.state.moveSeq });
  expectStatus(bobMove, 200, 'bob leaves base');
  check(bobMove.body.to === 0 && bobMove.body.turn === 1, 'extra turn after 6');
  w.diceQueue.push(2);
  await s.roll('bob', { roomId });
  raw = await w.room(roomId);
  await s.move('bob', { roomId, piece: 0, moveSeq: raw.state.moveSeq });
  raw = await w.room(roomId);
  check(raw.state.pieces[1][0] === 2 && raw.state.turn === 2, 'bob advanced to 2, Yellow next');

  // Carol rolls 1, passes. Bot seat (Blue) is next.
  w.diceQueue.push(1);
  await s.roll('carol', { roomId });
  w.advance(801);
  await s.tick('alice', { roomId });
  raw = await w.room(roomId);
  check(raw.state.turn === 3, 'turn reached bot seat');

  // Bot driving: non-host cannot while host is present; host can.
  expectRejected(await s.roll('bob', { roomId, seat: 3 }), 'bot-seat roll by non-host (host present) rejected');
  expectRejected(await s.roll('dave', { roomId, seat: 3 }), 'bot-seat roll by spectator rejected');
  w.diceQueue.push(6);
  const botRoll = await s.roll('alice', { roomId, seat: 3 });
  expectStatus(botRoll, 200, 'host drives bot roll');
  raw = await w.room(roomId);
  expectRejected(
    await s.move('bob', { roomId, piece: 0, moveSeq: raw.state.moveSeq, seat: 3 }),
    'bot-seat move by non-host rejected'
  );
  expectStatus(
    await s.move('alice', { roomId, piece: 0, moveSeq: raw.state.moveSeq, seat: 3 }),
    200,
    'host drives bot move'
  );
  w.diceQueue.push(4);
  await s.roll('alice', { roomId, seat: 3 });
  raw = await w.room(roomId);
  await s.move('alice', { roomId, piece: 0, moveSeq: raw.state.moveSeq, seat: 3 });
  raw = await w.room(roomId);
  check(raw.state.pieces[3][0] === 4 && raw.state.turn === 0, 'bot advanced, back to Red');
  check(raw.log.length <= 30, 'log capped at 30');

  // Joining a playing room spectates; leaving as spectator works.
  await w.presence('eve', 'Eve');
  const eve = await s.joinRoom('eve', { roomId, name: 'Eve' });
  check(eve.body.spectator === true, 'late joiner spectates');
  expectStatus(await s.spectateLeave('eve', { roomId }), 200, 'spectator leaves');
  expectStatus(await s.leaveRoom('dave', { roomId }), 200, 'dave leaves room');
  raw = await w.room(roomId);
  check(!raw.spectators || !raw.spectators.dave, 'spectator entry removed');

  // Invalid inputs.
  expectStatus(await s.joinRoom('eve', { roomId: 'ZZZZZZ', name: 'Eve' }), 404, 'join nonexistent room 404');
  expectStatus(await s.joinRoom('eve', { roomId: 'abc123', name: 'Eve' }), 400, 'bad roomId 400');
  expectStatus(await s.joinRoom('eve', { roomId: 'ABC12', name: 'Eve' }), 400, 'short roomId 400');
  expectStatus(await s.createRoom('eve', { name: 'x'.repeat(25) }), 400, 'name too long 400');
  expectStatus(await s.createRoom('eve', { name: 'Bad<Name' }), 400, 'name with < 400');
  expectStatus(await s.createRoom('eve', { name: 'Eve', roomName: 'y'.repeat(41) }), 400, 'roomName too long 400');
  expectStatus(await s.move('alice', { roomId, piece: 9, moveSeq: 0 }), 400, 'piece 9 is 400');
  expectStatus(await s.roll('alice', { roomId, seat: 9 }), 400, 'seat 9 is 400');
  expectStatus(await s.setReady('alice', { roomId, ready: 'yes' }), 400, 'ready non-boolean 400');
  expectStatus(await s.tick('alice', { roomId: 'nope!' }), 400, 'tick bad roomId 400');
  expectStatus(await s.tick('alice', { roomId: 'ZZZZZZ' }), 404, 'tick missing room 404');
}

// ------------------------------------------------- crafted-state scenarios

async function winnerAndOvershoot() {
  const w = makeWorld();
  const s = w.service;
  await w.presence('alice', 'Alice');
  await w.presence('bob', 'Bob');

  // Overshoot: 55 + 2 > 56 is illegal; piece and dice must be untouched.
  await craftRoom(w, 'OVER99', {
    state: {
      turn: 0, dice: null,
      pieces: [[55, 56, 56, 56], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
      moveSeq: 7, winner: null, lastMove: null, sixStreak: 0
    }
  });
  w.diceQueue.push(2);
  await s.roll('alice', { roomId: 'OVER99' });
  expectRejected(
    await s.move('alice', { roomId: 'OVER99', piece: 0, moveSeq: 7 }),
    'overshoot move rejected'
  );
  let raw = await w.room('OVER99');
  check(raw.state.pieces[0][0] === 55 && raw.state.dice.value === 2,
    'overshoot left state untouched');

  // Winner is set only by the server transition that finishes piece 4.
  await craftRoom(w, 'WINNER', {
    state: {
      turn: 0, dice: null,
      pieces: [[54, 56, 56, 56], [10, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
      moveSeq: 3, winner: null, lastMove: null, sixStreak: 0
    }
  });
  w.diceQueue.push(2);
  await s.roll('alice', { roomId: 'WINNER' });
  const winMove = await s.move('alice', { roomId: 'WINNER', piece: 0, moveSeq: 3 });
  expectStatus(winMove, 200, 'winning move accepted');
  check(winMove.body.winner === 0, 'winner reported by server');
  raw = await w.room('WINNER');
  check(raw.status === 'finished' && raw.state.winner === 0, 'room finished with winner');
  expectRejected(
    await s.move('alice', { roomId: 'WINNER', piece: 1, moveSeq: raw.state.moveSeq }),
    'move after finished rejected'
  );
  expectRejected(await s.roll('alice', { roomId: 'WINNER' }), 'roll after finished rejected');
  expectRejected(await s.rematch('bob', { roomId: 'WINNER' }), 'rematch by non-host rejected');
  expectStatus(await s.rematch('alice', { roomId: 'WINNER' }), 200, 'host rematch');
  raw = await w.room('WINNER');
  check(
    raw.status === 'playing' && raw.state.winner === null &&
      raw.state.pieces[0].every((p) => p === -1) && raw.state.moveSeq === 0,
    'rematch resets state'
  );
  expectRejected(await s.rematch('alice', { roomId: 'WINNER' }), 'second rematch rejected');
}

async function tickScenarios() {
  const w = makeWorld();
  const s = w.service;
  await w.presence('alice', 'Alice');
  await w.presence('bob', 'Bob');
  await w.presence('carol', 'Carol');

  // Three 6s: the third 6 cannot be spent, even before tick resolves it.
  await craftRoom(w, 'SIX666', {
    state: {
      turn: 0, dice: null,
      pieces: [[10, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
      moveSeq: 5, winner: null, lastMove: null, sixStreak: 2
    }
  });
  w.diceQueue.push(6);
  await s.roll('alice', { roomId: 'SIX666' });
  expectRejected(
    await s.move('alice', { roomId: 'SIX666', piece: 0, moveSeq: 5 }),
    'third-6 move rejected before tick'
  );
  w.advance(801);
  const forfeitTick = await s.tick('bob', { roomId: 'SIX666' });
  check(forfeitTick.body.acted === true, 'tick applies three-6s forfeit');
  let raw = await w.room('SIX666');
  check(
    raw.state.turn === 1 && raw.state.sixStreak === 0 &&
      raw.state.lastMove.forfeit === true && raw.state.pieces[0][0] === 10,
    'forfeit passes turn, piece unmoved'
  );

  // Expired turn, no dice: tick rolls server dice and auto-moves.
  await craftRoom(w, 'TICK22', {
    startedAt: w.clock.t - 31000,
    state: {
      turn: 0, dice: null,
      pieces: [[-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
      moveSeq: 0, winner: null,
      lastMove: { seat: 1, piece: -1, from: -1, to: -1, captured: [], ts: w.clock.t - 31000, pass: true },
      sixStreak: 0
    }
  });
  w.diceQueue.push(6);
  const autoTick = await s.tick('bob', { roomId: 'TICK22' });
  check(autoTick.body.acted === true, 'expired turn auto-acts');
  raw = await w.room('TICK22');
  check(
    raw.state.dice === null && raw.state.moveSeq === 1 &&
      raw.state.pieces[0].filter((p) => p === 0).length === 1,
    'auto-act rolled 6 and left base'
  );

  // Expired turn with dice already rolled: tick moves with the bot.
  await craftRoom(w, 'TICK33', {
    state: {
      turn: 1,
      dice: { value: 6, by: 'bob', seq: 0, ts: w.clock.t - 31000 },
      pieces: [[-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
      moveSeq: 0, winner: null, lastMove: null, sixStreak: 0
    }
  });
  await s.tick('alice', { roomId: 'TICK33' });
  raw = await w.room('TICK33');
  check(
    raw.state.pieces[1].filter((p) => p === 0).length === 1 &&
      raw.state.dice === null,
    'expired dice turn auto-moves'
  );

  // Takeover after stale presence, then reclaim on fresh presence.
  await craftRoom(w, 'TAKE22', {
    seats: {
      '0': { uid: 'alice', name: 'Alice', bot: false, ready: true },
      '1': { uid: 'bob', name: 'Bob', bot: false, ready: true },
      '2': { uid: 'carol', name: 'Carol', bot: false, ready: true },
      '3': null
    }
  });
  await w.presence('alice', 'Alice', 0);
  await w.presence('bob', 'Bob', 61000);
  await w.presence('carol', 'Carol', 0);
  await s.tick('carol', { roomId: 'TAKE22' });
  raw = await w.room('TAKE22');
  check(w.seat(raw, 1).bot === true, 'stale player taken over by bot');
  check(w.seat(raw, 0).bot === false && w.seat(raw, 2).bot === false,
    'present players not taken over');
  await w.presence('bob', 'Bob', 0);
  // Presence alone must not flip the seat back: a player who explicitly
  // left still has fresh presence in the lobby. Only Bob's own tick
  // (he is back in the room) reclaims the seat.
  await s.tick('carol', { roomId: 'TAKE22' });
  raw = await w.room('TAKE22');
  check(w.seat(raw, 1).bot === true,
    'fresh presence alone does not reclaim (explicit leaver stays bot)');
  await s.tick('bob', { roomId: 'TAKE22' });
  raw = await w.room('TAKE22');
  check(w.seat(raw, 1).bot === false, 'returning player reclaims seat on own tick');

  // Host migration when host presence goes stale.
  await craftRoom(w, 'HOST22', { status: 'waiting', state: null });
  await w.presence('alice', 'Alice', 20000);
  await w.presence('bob', 'Bob', 0);
  await s.tick('bob', { roomId: 'HOST22' });
  raw = await w.room('HOST22');
  check(raw.host === 'bob', 'host migrated to present human');

  // Driver fallback: host stale, lowest present human drives the bot.
  await craftRoom(w, 'DRIV22', {
    seats: {
      '0': { uid: 'alice', name: 'Alice', bot: false, ready: true },
      '1': { uid: 'bob', name: 'Bob', bot: false, ready: true },
      '2': { uid: 'bot-2-DRIV22', name: 'Yellow Bot', bot: true, ready: true },
      '3': null
    },
    state: {
      turn: 2, dice: null,
      pieces: [[-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
      moveSeq: 0, winner: null, lastMove: null, sixStreak: 0
    }
  });
  await w.presence('alice', 'Alice', 20000);
  await w.presence('bob', 'Bob', 0);
  w.diceQueue.push(3);
  const driven = await s.roll('bob', { roomId: 'DRIV22', seat: 2 });
  expectStatus(driven, 200, 'lowest present human drives bot when host stale');
  check(driven.body.value === 3, 'driven bot roll value from server');

  // Cleanup: abandoned waiting room and old finished room are deleted.
  await craftRoom(w, 'OLDW22', {
    status: 'waiting', state: null, createdAt: w.clock.t - 6 * 60 * 1000
  });
  await w.presence('alice', 'Alice', 200000);
  await w.presence('bob', 'Bob', 200000);
  const cleanup = await s.tick('carol', { roomId: 'OLDW22' });
  check(cleanup.body.deleted === true, 'abandoned waiting room deleted');
  check((await w.room('OLDW22')) === null, 'waiting room gone from db');

  await craftRoom(w, 'OLDF22', {
    status: 'finished',
    state: {
      turn: 0, dice: null,
      pieces: [[56, 56, 56, 56], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
      moveSeq: 9, winner: 0,
      lastMove: { seat: 0, piece: 3, from: 54, to: 56, captured: [], ts: w.clock.t - 31 * 60 * 1000 },
      sixStreak: 0
    }
  });
  const finCleanup = await s.tick('carol', { roomId: 'OLDF22' });
  check(finCleanup.body.deleted === true, 'old finished room deleted');
}

async function leaveQuickAndFull() {
  const w = makeWorld();
  const s = w.service;
  await w.presence('alice', 'Alice');
  await w.presence('bob', 'Bob');
  await w.presence('eve', 'Eve');

  // Host leaves waiting room: host migrates, seat frees.
  const created = await s.createRoom('alice', { name: 'Alice' });
  const roomId = created.body.roomId;
  await s.joinRoom('bob', { roomId, name: 'Bob' });
  await s.leaveRoom('alice', { roomId });
  let raw = await w.room(roomId);
  check(raw.host === 'bob' && w.seat(raw, 0) === null, 'host migrated on leave');
  // Last human leaves: room deleted even though it existed.
  await s.leaveRoom('bob', { roomId });
  check((await w.room(roomId)) === null, 'room deleted when last human leaves');

  // Bot-only room must not linger after the only human leaves.
  const solo = await s.createRoom('alice', { name: 'Alice' });
  await s.addBot('alice', { roomId: solo.body.roomId, seat: 1 });
  await s.addBot('alice', { roomId: solo.body.roomId, seat: 2 });
  await s.leaveRoom('alice', { roomId: solo.body.roomId });
  check((await w.room(solo.body.roomId)) === null, 'bot-only room deleted on leave');

  // Full waiting room: joiner spectates.
  await craftRoom(w, 'FULL22', {
    status: 'waiting', state: null,
    seats: {
      '0': { uid: 'alice', name: 'Alice', bot: false, ready: true },
      '1': { uid: 'bob', name: 'Bob', bot: false, ready: true },
      '2': { uid: 'carol', name: 'Carol', bot: false, ready: true },
      '3': { uid: 'dave', name: 'Dave', bot: false, ready: true }
    }
  });
  const fullJoin = await s.joinRoom('eve', { roomId: 'FULL22', name: 'Eve' });
  check(fullJoin.body.spectator === true, 'joining full room spectates');
  // Reclaim: a seated player rejoining keeps their seat.
  const reclaim = await s.joinRoom('bob', { roomId: 'FULL22', name: 'Bobby' });
  check(reclaim.body.seat === 1, 'seated player reclaims seat');
  raw = await w.room('FULL22');
  check(w.seat(raw, 1).name === 'Bobby', 'reclaim updates name');

  // Quick match joins the waiting room with a free seat...
  const w2 = makeWorld();
  await w2.presence('alice', 'Alice');
  await w2.presence('eve', 'Eve');
  const hostRoom = await w2.service.createRoom('alice', { name: 'Alice' });
  const matched = await w2.service.quickMatch('eve', { name: 'Eve' });
  check(
    matched.body.roomId === hostRoom.body.roomId && matched.body.seat === 1,
    'quick match joins waiting room'
  );
  // ...and creates an Arena room when none is waiting.
  const w3 = makeWorld();
  await w3.presence('eve', 'Eve');
  const fresh = await w3.service.quickMatch('eve', { name: 'Eve' });
  expectStatus(fresh, 200, 'quick match creates when empty');
  check(fresh.body.seat === 0 && fresh.body.host === true, 'quick match creator is host');
  raw = await w3.room(fresh.body.roomId);
  check(/^Arena \d{4}$/.test(raw.name), 'quick match room auto-named');
}

// ------------------------------------------------------------ unit checks

function diceDistribution() {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 10000; i++) {
    const value = _rollDice();
    check(value >= 1 && value <= 6, 'dice in 1..6');
    counts[value]++;
  }
  for (let face = 1; face <= 6; face++) {
    check(
      counts[face] >= 1300 && counts[face] <= 2000,
      'dice face ' + face + ' roughly uniform (' + counts[face] + '/10000)'
    );
  }
  console.log('dice distribution (10000 rolls): ' + counts.slice(1).join(', '));
}

function rateLimiter() {
  ratelimit._reset();
  const t0 = 1000000;
  check(ratelimit.allow('u1', 3, 10000, t0) === true, 'ratelimit 1st allowed');
  check(ratelimit.allow('u1', 3, 10000, t0 + 1) === true, 'ratelimit 2nd allowed');
  check(ratelimit.allow('u1', 3, 10000, t0 + 2) === true, 'ratelimit 3rd allowed');
  check(ratelimit.allow('u1', 3, 10000, t0 + 3) === false, 'ratelimit 4th blocked');
  check(ratelimit.allow('u2', 3, 10000, t0 + 3) === true, 'ratelimit per-uid');
  check(ratelimit.allow('u1', 3, 10000, t0 + 10001) === true, 'ratelimit window slides');
  check(ratelimit.allow('', 3, 10000, t0) === false, 'ratelimit empty uid blocked');
  ratelimit._reset();
}

async function dbTransact() {
  // Simulate RTDB REST: first conditional write conflicts (412), the
  // retry must re-read and re-apply fn against the fresh value.
  const originalFetch = global.fetch;
  const calls = [];
  let stored = { count: 1 };
  let etagSeq = 0;
  global.fetch = async (url, opts) => {
    calls.push({ url: String(url), method: opts.method, headers: opts.headers });
    if (opts.method === 'GET') {
      etagSeq++;
      return {
        ok: true, status: 200,
        headers: { get: (h) => (h.toLowerCase() === 'etag' ? 'etag-' + etagSeq : null) },
        text: async () => JSON.stringify(stored)
      };
    }
    if (opts.headers['if-match'] === 'etag-1') {
      stored = { count: 10 }; // a concurrent writer won
      return {
        ok: false, status: 412,
        headers: { get: () => null },
        text: async () => JSON.stringify(stored)
      };
    }
    stored = JSON.parse(opts.body);
    return {
      ok: true, status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify(stored)
    };
  };
  try {
    const db = makeDb({
      dbUrl: 'https://example.firebasedatabase.app/',
      getToken: async () => 'test-token'
    });
    const seen = [];
    const res = await db.transact('rooms/ABCDEF', (current) => {
      seen.push(current.count);
      return { count: current.count + 1 };
    });
    check(res.committed === true && res.value.count === 11,
      'transact retries on 412 and applies to fresh value');
    check(seen.join(',') === '1,10', 'transact fn re-ran with fresh value');
    const aborted = await db.transact('rooms/ABCDEF', () => undefined);
    check(aborted.committed === false && aborted.value.count === 11,
      'transact abort returns current value');
  } finally {
    global.fetch = originalFetch;
  }
}

async function authChecks() {
  process.env.FIREBASE_API_KEY = 'test-api-key';
  process.env.SERVER_EMAIL = 'server@example.com';
  process.env.SERVER_PASSWORD = 'test-password';
  const originalFetch = global.fetch;
  let lookupCalls = 0;
  let signInCalls = 0;
  global.fetch = async (url) => {
    if (String(url).includes('accounts:lookup')) {
      lookupCalls++;
      return {
        ok: true, status: 200,
        json: async () => ({ users: [{ localId: 'player-uid-1' }] })
      };
    }
    signInCalls++;
    return {
      ok: true, status: 200,
      json: async () => ({ idToken: 'server-token-1', expiresIn: '3600' })
    };
  };
  try {
    const req = { headers: { authorization: 'Bearer player-token' } };
    check((await auth.verifyPlayer(req)) === 'player-uid-1', 'verifyPlayer returns uid');
    check((await auth.verifyPlayer(req)) === 'player-uid-1', 'verifyPlayer cached');
    check(lookupCalls === 1, 'verifyPlayer cache skips second lookup');
    let threw401 = false;
    try {
      await auth.verifyPlayer({ headers: {} });
    } catch (err) {
      threw401 = err.status === 401;
    }
    check(threw401, 'verifyPlayer without token throws 401');
    check((await auth.serverToken()) === 'server-token-1', 'serverToken signs in');
    check((await auth.serverToken()) === 'server-token-1', 'serverToken cached');
    check(signInCalls === 1, 'serverToken cache skips second sign-in');
  } finally {
    global.fetch = originalFetch;
    delete process.env.FIREBASE_API_KEY;
    delete process.env.SERVER_EMAIL;
    delete process.env.SERVER_PASSWORD;
  }
}

async function concurrentIntents() {
  const w = makeWorld();
  const s = w.service;
  await w.presence('alice', 'Alice');
  await w.presence('bob', 'Bob');
  await craftRoom(w, 'RACE22', {});
  // Two simultaneous rolls: exactly one commits, one dice value exists.
  w.diceQueue.push(6, 6);
  const rolls = await Promise.all([
    s.roll('alice', { roomId: 'RACE22' }),
    s.roll('alice', { roomId: 'RACE22' })
  ]);
  check(
    rolls.filter((r) => r.status === 200).length === 1 &&
      rolls.filter((r) => r.status === 409).length === 1,
    'concurrent double roll: one wins, one 409'
  );
  // Two simultaneous moves with the same moveSeq: exactly one applies.
  const raw = await w.room('RACE22');
  const moves = await Promise.all([
    s.move('alice', { roomId: 'RACE22', piece: 0, moveSeq: raw.state.moveSeq }),
    s.move('alice', { roomId: 'RACE22', piece: 1, moveSeq: raw.state.moveSeq })
  ]);
  check(
    moves.filter((r) => r.status === 200).length === 1 &&
      moves.filter((r) => r.status >= 400).length === 1,
    'concurrent double move: one wins, one rejected'
  );
  const after = await w.room('RACE22');
  check(
    after.state.pieces[0].filter((p) => p === 0).length === 1 &&
      after.state.moveSeq === raw.state.moveSeq + 1,
    'double move applied exactly once'
  );
}

async function endpointChecks() {
  const actionEndpoint = require('../api/action');
  const rollEndpoint = (req, res) =>
    actionEndpoint({ query: { action: 'roll' }, ...req }, res);
  function mockRes() {
    return {
      statusCode: null,
      payload: null,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return this; }
    };
  }
  let res = mockRes();
  await rollEndpoint({ method: 'GET', headers: {}, body: {} }, res);
  check(res.statusCode === 405 && res.payload.ok === false, 'endpoint GET is 405');
  check(res.headers['Cache-Control'] === 'no-store', 'endpoint sends no-store');
  res = mockRes();
  await rollEndpoint({ method: 'POST', headers: {}, body: '{not json' }, res);
  check(res.statusCode === 400, 'endpoint invalid JSON is 400');
  res = mockRes();
  await rollEndpoint({ method: 'POST', headers: {}, body: { roomId: 'ABCDEF' } }, res);
  check(res.statusCode === 401 && res.payload.ok === false, 'endpoint without token is 401');
  res = mockRes();
  await rollEndpoint(
    { method: 'POST', headers: {}, body: { pad: 'x'.repeat(9000) } },
    res
  );
  check(res.statusCode === 413, 'endpoint oversized body is 413');
  res = mockRes();
  await actionEndpoint(
    { method: 'POST', headers: {}, body: {}, query: { action: 'set-score' } },
    res
  );
  check(res.statusCode === 404 && res.payload.ok === false, 'unknown action is 404');
  res = mockRes();
  await actionEndpoint({ method: 'POST', headers: {}, body: {} }, res);
  check(res.statusCode === 404, 'missing action is 404');
}

// ------------------------------------------------------------------- main

(async () => {
  await honestFlowAndCheating();
  await winnerAndOvershoot();
  await tickScenarios();
  await leaveQuickAndFull();
  diceDistribution();
  rateLimiter();
  await dbTransact();
  await authChecks();
  await concurrentIntents();
  await endpointChecks();
  console.log(
    'api-cheating: ' + (checks - failures) + '/' + checks + ' checks passed'
  );
  if (failures > 0) {
    console.error(failures + ' check(s) FAILED');
    process.exit(1);
  }
})().catch((err) => {
  console.error('api-cheating crashed:', err);
  process.exit(1);
});
