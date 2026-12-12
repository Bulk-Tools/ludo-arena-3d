'use strict';
/**
 * live-http.test.js — production end-to-end test over HTTPS.
 *
 * Drives the deployed site exactly like a browser does: anonymous auth,
 * presence writes, intent POSTs to /api/<action>, room reads from RTDB.
 * No server password needed — the deployed functions hold it.
 *
 * Run after a deploy:
 *   LUDO_LIVE_HTTP=1 \
 *   LUDO_BASE_URL=https://ludo-arena-3d-neonic-tools.vercel.app \
 *   FIREBASE_API_KEY=<public web api key> \
 *   FIREBASE_DB_URL=https://<project>-default-rtdb.<region>.firebasedatabase.app \
 *   node tests/live-http.test.js
 *
 * Creates 4 anonymous users (3 players + 1 spectator), plays real turns
 * (including a bot seat driven by the host), verifies cheating is
 * rejected (out-of-turn roll, stale moveSeq, direct RTDB write to
 * rooms, unauthenticated intent, unknown action, GET), then cleans up
 * the room, presence entries and the anonymous accounts.
 */

if (process.env.LUDO_LIVE_HTTP !== '1' ||
    !process.env.FIREBASE_API_KEY || !process.env.FIREBASE_DB_URL) {
  console.log('PENDING: live HTTP test needs LUDO_LIVE_HTTP=1, ' +
    'FIREBASE_API_KEY and FIREBASE_DB_URL (LUDO_BASE_URL optional).');
  process.exit(0);
}

const Rules = require('../js/ludo-rules.js');
const Bot = require('../js/bot.js');

const BASE = (process.env.LUDO_BASE_URL ||
  'https://ludo-arena-3d-neonic-tools.vercel.app').replace(/\/$/, '');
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
  if (!data.idToken) throw new Error('anonymous sign-up failed');
  return { uid: data.localId, token: data.idToken };
}

async function intent(user, action, body) {
  const res = await fetch(BASE + '/api/' + action, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + user.token
    },
    body: JSON.stringify(body || {})
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* non-JSON */ }
  return { status: res.status, data };
}

async function readRoom(roomId, token) {
  const res = await fetch(DB_URL + '/rooms/' + roomId + '.json?auth=' + token);
  return res.json();
}

async function main() {
  const A = await anonUser();
  const B = await anonUser();
  const C = await anonUser();
  const D = await anonUser();
  const users = [A, B, C, D];
  let roomId = null;
  // Real clients heartbeat presence every 5 s; without it the server
  // (correctly) treats a seat as disconnected after 60 s and a bot
  // takes over. Mirror the client here.
  const names = new Map([[A, 'TestA'], [B, 'TestB'], [C, 'TestC'], [D, 'TestD']]);
  const heartbeat = setInterval(() => {
    for (const user of users) {
      fetch(DB_URL + '/presence/' + user.uid + '.json?auth=' + user.token, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: names.get(user), ts: Date.now() })
      }).catch(() => {});
    }
  }, 5000);

  try {
    // Presence: own uid writable, someone else's is not.
    for (const [user, name] of [[A, 'TestA'], [B, 'TestB'], [C, 'TestC'], [D, 'TestD']]) {
      const res = await fetch(DB_URL + '/presence/' + user.uid + '.json?auth=' + user.token, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, ts: Date.now() })
      });
      check(res.status === 200, 'presence write own uid (' + name + ')');
    }
    const forged = await fetch(DB_URL + '/presence/' + B.uid + '.json?auth=' + A.token, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Forged', ts: Date.now() })
    });
    check(forged.status === 401 || forged.status === 403,
      'presence write for another uid denied (' + forged.status + ')');

    // Room flow: create, join x2, bot seat, ready, start.
    let r = await intent(A, 'create-room', { name: 'TestA', roomName: 'Live HTTP test' });
    check(r.status === 200 && r.data && r.data.ok === true && !!r.data.roomId,
      'host creates room');
    roomId = r.data.roomId;

    r = await intent(B, 'join-room', { roomId, name: 'TestB' });
    check(r.data && r.data.ok === true, 'player B joins');
    r = await intent(C, 'join-room', { roomId, name: 'TestC' });
    check(r.data && r.data.ok === true, 'player C joins');
    r = await intent(A, 'add-bot', { roomId, seat: 3 });
    check(r.data && r.data.ok === true, 'host adds bot at seat 3');
    r = await intent(B, 'add-bot', { roomId, seat: 3 });
    check(!(r.data && r.data.ok === true), 'non-host add-bot refused');
    await intent(B, 'set-ready', { roomId, ready: true });
    await intent(C, 'set-ready', { roomId, ready: true });
    r = await intent(A, 'start-game', { roomId });
    check(r.data && r.data.ok === true, 'host starts game');

    let room = await readRoom(roomId, A.token);
    check(room && room.status === 'playing' && room.state,
      'room is playing with state');
    check(Array.isArray(room.seats) && room.seats.length === 4,
      'room has 4 seats');

    // Spectator joins and is counted.
    r = await intent(D, 'spectate-join', { roomId, name: 'TestD' });
    check(r.data && r.data.ok === true, 'spectator joins');
    room = await readRoom(roomId, D.token);
    check(room.spectators && Object.keys(room.spectators).length >= 1,
      'spectator counted in room');

    // Cheating must fail.
    room = await readRoom(roomId, A.token);
    const turnSeat = room.state.turn;
    const wrongUser = [A, B, C].find((u, i) => i !== turnSeat) || B;
    r = await intent(wrongUser, 'roll', { roomId });
    check(!(r.data && r.data.ok === true), 'out-of-turn roll refused');

    const directWrite = await fetch(
      DB_URL + '/rooms/' + roomId + '/state.json?auth=' + A.token,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ turn: 0, winner: 0 })
      });
    check(directWrite.status === 401 || directWrite.status === 403,
      'direct client write to rooms denied (' + directWrite.status + ')');

    const noAuth = await fetch(BASE + '/api/roll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId })
    });
    check(noAuth.status === 401, 'unauthenticated intent is 401');

    r = await intent(A, 'set-score', { roomId, score: 9999 });
    check(r.status === 404, 'unknown action is 404');

    const getRes = await fetch(BASE + '/api/roll', { method: 'GET' });
    check(getRes.status === 405, 'GET on intent endpoint is 405');

    // Play real turns: whoever's turn it is rolls and moves legally.
    // Bot seat (3) is driven by the host with an explicit seat field,
    // exactly like the browser client does.
    const seatUser = [A, B, C, A];
    let movesPlayed = 0;
    let staleChecked = false;
    for (let i = 0; i < 160 && movesPlayed < 12; i++) {
      room = await readRoom(roomId, A.token);
      // RTDB drops null fields, so winner is undefined until someone wins.
      if (!room || !room.state || room.state.winner != null) break;
      const seat = room.state.turn;
      const user = seatUser[seat];
      const isBot = seat === 3;
      if (!room.state.dice) {
        r = await intent(user, 'roll', isBot ? { roomId, seat } : { roomId });
        if (!(r.data && r.data.ok === true)) {
          // State can move between our read and the intent (pass or
          // turn-timer auto-act landing first). Re-sync and continue;
          // only a persistent refusal is a failure.
          if (r.data && r.data.error === 'Not your turn') {
            await sleep(200);
            continue;
          }
          check(false, 'roll accepted for seat ' + seat +
            ' (got ' + r.status + ' ' + JSON.stringify(r.data) + ')');
          break;
        }
        await sleep(120);
        room = await readRoom(roomId, A.token);
      }
      if (!room.state.dice) {
        // Roll resolved immediately (e.g. forfeit): tick and continue.
        await intent(A, 'tick', { roomId });
        await sleep(200);
        continue;
      }
      const dice = room.state.dice.value;
      check(dice >= 1 && dice <= 6, 'server dice in 1..6 (' + dice + ')');
      const legal = Rules.legalMoves(room.state.pieces, seat, dice);
      if (!legal.length) {
        // Pass lands via tick once the roll has been visible ~800 ms
        // (PASS_DELAY_MS in the game service).
        await sleep(1000);
        await intent(A, 'tick', { roomId });
        await sleep(200);
        continue;
      }
      const mv = Bot.chooseMove(room.state.pieces, seat, dice, legal);
      const seq = room.state.moveSeq;
      const moveBody = isBot
        ? { roomId, seat, piece: mv.piece, moveSeq: seq }
        : { roomId, piece: mv.piece, moveSeq: seq };
      r = await intent(user, 'move', moveBody);
      if (!(r.data && r.data.ok === true)) {
        // Lost a race with pass/timer resolution; re-sync and continue.
        await sleep(200);
        continue;
      }
      check(true, 'legal move accepted (seat ' + seat + ')');
      movesPlayed++;
      if (!staleChecked) {
        staleChecked = true;
        const replay = await intent(user, 'move', moveBody);
        check(!(replay.data && replay.data.ok === true),
          'replayed move with stale moveSeq refused');
      }
      await sleep(120);
    }
    check(movesPlayed >= 6, 'played at least 6 real moves (' + movesPlayed + ')');

    room = await readRoom(roomId, A.token);
    check(room && room.state && room.state.moveSeq >= movesPlayed,
      'moveSeq advanced with play (' + (room && room.state && room.state.moveSeq) + ')');
  } finally {
    clearInterval(heartbeat);
    // Cleanup: spectator leaves, players leave, presence removed,
    // anonymous accounts deleted.
    if (roomId) {
      await intent(D, 'spectate-leave', { roomId }).catch(() => {});
      await intent(B, 'leave-room', { roomId }).catch(() => {});
      await intent(C, 'leave-room', { roomId }).catch(() => {});
      await intent(A, 'leave-room', { roomId }).catch(() => {});
      await sleep(300);
      const room = await readRoom(roomId, A.token).catch(() => null);
      check(room === null, 'test room deleted after everyone leaves');
    }
    for (const user of users) {
      await fetch(DB_URL + '/presence/' + user.uid + '.json?auth=' + user.token,
        { method: 'DELETE' }).catch(() => {});
      await fetch(
        'https://identitytoolkit.googleapis.com/v1/accounts:delete?key=' + API_KEY,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken: user.token })
        }).catch(() => {});
    }
  }

  console.log('live-http: ' + (checks - failures) + '/' + checks + ' checks passed');
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error('live-http crashed:', err);
  process.exit(1);
});
