'use strict';
/**
 * live-api.test.js — live multiplayer test through the real /api
 * intent flow against the production Firebase project.
 *
 * STATUS: PENDING parent setup. Needs, in the environment:
 *   LUDO_LIVE=1
 *   FIREBASE_API_KEY, FIREBASE_DB_URL, SERVER_EMAIL, SERVER_PASSWORD
 *     (same values as the Vercel env vars)
 *   LUDO_RULES_PUBLISHED=1   (only after database.rules.json is
 *     published with the real server uid — enables the
 *     direct-client-write-must-be-denied check)
 * Without them it prints PENDING and exits 0.
 *
 * What it does when armed: creates 4 anonymous-auth users (3 players +
 * 1 spectator), drives the actual api/*.js handlers in-process with
 * their real ID tokens, plays scripted moves, checks state sync via
 * RTDB reads, host-leave migration, then deletes the test room,
 * presence entries, and the anonymous accounts themselves.
 */

if (process.env.LUDO_LIVE !== '1' ||
    !process.env.FIREBASE_API_KEY || !process.env.FIREBASE_DB_URL ||
    !process.env.SERVER_EMAIL || !process.env.SERVER_PASSWORD) {
  console.log('PENDING: live API test needs LUDO_LIVE=1 and ' +
    'FIREBASE_API_KEY, FIREBASE_DB_URL, SERVER_EMAIL, SERVER_PASSWORD.');
  console.log('PENDING: direct-write-denied check also needs ' +
    'LUDO_RULES_PUBLISHED=1 after database.rules.json is published.');
  process.exit(0);
}

const Rules = require('../js/ludo-rules.js');
const Bot = require('../js/bot.js');

const API_KEY = process.env.FIREBASE_API_KEY;
const DB_URL = process.env.FIREBASE_DB_URL.replace(/\/$/, '');

let checks = 0;
let failures = 0;
function check(cond, label) {
  checks++;
  if (cond) console.log('ok - ' + label);
  else { failures++; console.log('FAIL - ' + label); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function anonUser() {
  const res = await fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=' + API_KEY,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ returnSecureToken: true })
    });
  const data = await res.json();
  if (!data.idToken) throw new Error('anonymous sign-up failed: ' + JSON.stringify(data));
  return { uid: data.localId, token: data.idToken };
}

function callHandler(handler, token, body) {
  return new Promise((resolve, reject) => {
    const req = {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body
    };
    const res = {
      code: 0,
      payload: null,
      status(c) { this.code = c; return this; },
      json(b) { this.payload = b; resolve({ status: this.code, body: b }); return this; },
      setHeader() { return this; }
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

const actionEndpoint = require('../api/action.js');
function endpoint(action) {
  return (req, res) => actionEndpoint({ query: { action }, ...req }, res);
}
const api = {
  createRoom: endpoint('create-room'),
  joinRoom: endpoint('join-room'),
  leaveRoom: endpoint('leave-room'),
  addBot: endpoint('add-bot'),
  startGame: endpoint('start-game'),
  roll: endpoint('roll'),
  move: endpoint('move'),
  tick: endpoint('tick'),
  spectateJoin: endpoint('spectate-join'),
  spectateLeave: endpoint('spectate-leave')
};

async function readRoom(roomId, token) {
  const res = await fetch(DB_URL + '/rooms/' + roomId + '.json?auth=' + token);
  return res.json();
}

async function writePresence(user, name) {
  await fetch(DB_URL + '/presence/' + user.uid + '.json?auth=' + user.token, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, ts: Date.now() })
  });
}

async function main() {
  const [alice, bob, carol, dana] = await Promise.all(
    [anonUser(), anonUser(), anonUser(), anonUser()]);
  const players = [
    { user: alice, name: 'LiveAlice' },
    { user: bob, name: 'LiveBob' },
    { user: carol, name: 'LiveCarol' }
  ];
  let roomId = null;
  const heartbeat = setInterval(() => {
    for (const p of players) writePresence(p.user, p.name).catch(() => {});
    writePresence(dana, 'LiveDana').catch(() => {});
  }, 4000);

  try {
    for (const p of players) await writePresence(p.user, p.name);
    await writePresence(dana, 'LiveDana');

    let r = await callHandler(api.createRoom, alice.token,
      { name: 'LiveAlice', roomName: 'Live API Test' });
    check(r.status === 200 && r.body.ok && r.body.roomId, 'create-room ok');
    roomId = r.body.roomId;

    r = await callHandler(api.joinRoom, bob.token, { roomId, name: 'LiveBob' });
    check(r.body.ok && r.body.role.seat === 1, 'bob seated at 1');
    r = await callHandler(api.joinRoom, carol.token, { roomId, name: 'LiveCarol' });
    check(r.body.ok && r.body.role.seat === 2, 'carol seated at 2');
    r = await callHandler(api.spectateJoin, dana.token, { roomId, name: 'LiveDana' });
    check(r.body.ok && r.body.role.spectator === true, 'dana spectating');
    r = await callHandler(api.addBot, alice.token, { roomId, seat: 3 });
    check(r.body.ok, 'host added bot');
    r = await callHandler(api.startGame, alice.token, { roomId });
    check(r.body.ok, 'host started game');

    // Scripted play through intents only. Bot seat driven by host.
    async function playUntil(targetSeq, timeoutMs, driver) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        const room = await readRoom(roomId, driver.token);
        if (!room || !room.state) { await sleep(300); continue; }
        if (room.state.moveSeq >= targetSeq) return room;
        const turn = room.state.turn;
        const seat = room.seats[turn] || room.seats[String(turn)];
        await callHandler(api.tick, driver.token, { roomId });
        if (!room.state.dice) {
          if (seat && seat.bot) {
            await callHandler(api.roll, driver.token, { roomId, seat: turn });
          } else if (players[turn]) {
            await callHandler(api.roll, players[turn].user.token, { roomId });
          }
        } else {
          const pieces = room.state.pieces;
          const legal = Rules.legalMoves(pieces, turn, room.state.dice.value);
          if (legal.length) {
            const mv = Bot.chooseMove(pieces, turn, room.state.dice.value, legal, Math.random);
            if (seat && seat.bot) {
              await callHandler(api.move, driver.token,
                { roomId, seat: turn, piece: mv.piece, moveSeq: room.state.moveSeq });
            } else if (players[turn]) {
              await callHandler(api.move, players[turn].user.token,
                { roomId, piece: mv.piece, moveSeq: room.state.moveSeq });
            }
          }
        }
        await sleep(350);
      }
      return null;
    }

    const room1 = await playUntil(12, 120000, alice);
    check(!!room1, 'played to moveSeq >= 12 through intents');
    if (room1) {
      console.log('state moveSeq=' + room1.state.moveSeq +
        ' pieces=' + JSON.stringify(room1.state.pieces));
    }

    // Cheating attempt: direct client write to game state.
    if (process.env.LUDO_RULES_PUBLISHED === '1') {
      const res = await fetch(DB_URL + '/rooms/' + roomId + '/state.json?auth=' + bob.token, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ turn: 1, pieces: [[56, 56, 56, 56]], moveSeq: 999, winner: 1 })
      });
      check(res.status === 401 || res.status === 403,
        'direct client write to rooms/{id}/state DENIED by rules (HTTP ' + res.status + ')');
    } else {
      console.log('PENDING: direct-write-denied check (rules not yet published)');
    }

    // Host leave -> migration -> game continues.
    const seqBefore = (await readRoom(roomId, bob.token)).state.moveSeq;
    r = await callHandler(api.leaveRoom, alice.token, { roomId });
    check(r.body.ok, 'host left');
    await sleep(800);
    const room2 = await readRoom(roomId, bob.token);
    check(room2 && room2.host === bob.uid, 'host migrated to bob');
    check(room2 && (room2.seats[0] || room2.seats['0']).bot === true,
      'departed host seat is bot');
    players[0] = null; // alice out; bob drives bots now
    const room3 = await playUntil(seqBefore + 4, 90000, bob).catch(() => null);
    check(!!room3, 'game continued after host leave');
  } finally {
    clearInterval(heartbeat);
    // Cleanup: leave intents, then server-side delete via game-service db.
    for (const p of players) {
      if (p) await callHandler(api.leaveRoom, p.user.token, { roomId }).catch(() => {});
    }
    await callHandler(api.spectateLeave, dana.token, { roomId }).catch(() => {});
    const { serverDb } = require('../api/_lib/db.js');
    const db = serverDb();
    if (roomId) await db.remove('rooms/' + roomId).catch(() => {});
    for (const u of [alice, bob, carol, dana]) {
      await db.remove('presence/' + u.uid).catch(() => {});
      await fetch('https://identitytoolkit.googleapis.com/v1/accounts:delete?key=' + API_KEY, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: u.token })
      }).catch(() => {});
    }
    const gone = roomId ? await db.get('rooms/' + roomId) : null;
    check(gone === null, 'test room deleted');
  }

  console.log(checks + ' checks, ' + failures + ' failures');
  console.log(failures === 0 ? 'LIVE API TEST PASS' : 'LIVE API TEST FAIL');
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('LIVE API TEST ERROR:', e && e.stack || e);
  process.exit(1);
});
