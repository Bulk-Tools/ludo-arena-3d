'use strict';
/**
 * live-v2.test.js — production checks for the v2 feature pack over HTTPS:
 * profiles, friends, lobby chat, DMs, room options, room chat, and
 * phone-death rejoin (code reclaim + rotation + old-owner lockout).
 *
 * Same gating as live-http.test.js:
 *   LUDO_LIVE_HTTP=1 FIREBASE_API_KEY=... FIREBASE_DB_URL=... \
 *   node tests/live-v2.test.js
 *
 * Creates clearly-named LiveTest profiles (zero stats, so leaderboards
 * are unaffected), one friendly lobby-chat message, then cleans up the
 * room, presence and anonymous accounts.
 */

if (process.env.LUDO_LIVE_HTTP !== '1' ||
    !process.env.FIREBASE_API_KEY || !process.env.FIREBASE_DB_URL) {
  console.log('PENDING: live v2 test needs LUDO_LIVE_HTTP=1, ' +
    'FIREBASE_API_KEY and FIREBASE_DB_URL.');
  process.exit(0);
}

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

async function main() {
  const A = await anonUser();
  const B = await anonUser();
  const C = await anonUser(); // B's "new phone"
  const users = [A, B, C];
  let roomId = null;
  const heartbeat = setInterval(() => {
    for (const user of users) {
      fetch(DB_URL + '/presence/' + user.uid + '.json?auth=' + user.token, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'LiveTest', ts: Date.now() })
      }).catch(() => {});
    }
  }, 5000);

  try {
    for (const user of users) {
      await fetch(DB_URL + '/presence/' + user.uid + '.json?auth=' + user.token, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'LiveTest', ts: Date.now() })
      });
    }

    // Profiles (client-submitted stats must be ignored).
    let r = await intent(A, 'claim-profile', {
      name: 'LiveTestA', avatar: 'gem', flag: 'PK',
      stats: { played: 999, won: 999 }, rating: 3000
    });
    check(r.status === 200 && r.data.playerId && r.data.profileToken,
      'profile A created');
    check(r.data.profile.stats.won === 0 && r.data.profile.rating === 1000,
      'spoofed stats/rating ignored');
    const profA = r.data;
    r = await intent(B, 'claim-profile', { name: 'LiveTestB', flag: 'PK' });
    check(r.status === 200 && r.data.playerId, 'profile B created');
    const profB = r.data;
    r = await intent(C, 'claim-profile', {
      playerId: profA.playerId, profileToken: 'forged-forged-forged',
      name: 'Hacked'
    });
    check(r.status === 403, 'wrong profile token refused live');

    // Friends + DM.
    r = await intent(A, 'friend-add', {
      playerId: profA.playerId, profileToken: profA.profileToken,
      friendCode: profB.playerId
    });
    check(r.status === 200, 'friend add by code live');
    r = await intent(A, 'send-dm', {
      playerId: profA.playerId, profileToken: profA.profileToken,
      friendId: profB.playerId, text: 'Assalamu alaikum, live test DM'
    });
    check(r.status === 200, 'DM to friend live');
    r = await intent(B, 'get-dms', {
      playerId: profB.playerId, profileToken: profB.profileToken,
      friendId: profA.playerId
    });
    check(r.status === 200 && r.data.messages.length >= 1, 'DM fetched live');
    const dmDirect = await fetch(DB_URL + '/dms.json?auth=' + B.token);
    check(dmDirect.status === 401, 'DMs node not publicly readable');

    // Lobby chat: unique text per run so repeated live tests never
    // stack identical rows (round-2 item 2), then assert server
    // dedupe of an identical repeat from the same player.
    const lobbyText = 'Assalamu alaikum! Live test ' + Date.now() + '.';
    r = await intent(A, 'lobby-chat', {
      playerId: profA.playerId, profileToken: profA.profileToken,
      text: lobbyText
    });
    check(r.status === 200, 'lobby chat accepted live');
    await sleep(3200); // pass slow mode, still inside dedupe window
    r = await intent(A, 'lobby-chat', {
      playerId: profA.playerId, profileToken: profA.profileToken,
      text: lobbyText
    });
    check(r.status === 200, 'lobby chat repeat accepted (deduped)');
    const lobby = await (await fetch(DB_URL + '/lobbyChat.json')).json();
    const msgs = (lobby && lobby.messages) || [];
    check(msgs.filter((m) => m.text === lobbyText).length === 1,
      'lobby chat message stored exactly once (dedupe)');
    check(msgs.every((m) => Date.now() - (m.ts || 0) <= 24 * 3600 * 1000 + 60000),
      'lobby chat retention: nothing older than 24h');

    // Room with options + private; rejoin secrets issued once.
    r = await intent(A, 'create-room', {
      name: 'LiveTestA', roomName: 'Live v2 test',
      playerId: profA.playerId, profileToken: profA.profileToken,
      options: { piecesPerPlayer: 2, private: true, turnSeconds: 15 }
    });
    check(r.status === 200 && r.data.roomId && r.data.rejoinCode &&
      r.data.rejoinToken, 'private options room created with rejoin secrets');
    roomId = r.data.roomId;
    let room = await (await fetch(
      DB_URL + '/rooms/' + roomId + '.json?auth=' + A.token)).json();
    check(room.options.piecesPerPlayer === 2 && room.options.private === true,
      'options stored live');
    check(!JSON.stringify(room).includes(r.data.rejoinToken) &&
      !JSON.stringify(room).includes(r.data.rejoinCode),
      'rejoin secrets absent from public room payload');
    const secretsDirect = await fetch(DB_URL + '/secrets.json?auth=' + A.token);
    check(secretsDirect.status === 401, 'secrets node locked live');

    r = await intent(B, 'join-room', {
      roomId, name: 'LiveTestB',
      playerId: profB.playerId, profileToken: profB.profileToken
    });
    check(r.status === 200 && r.data.rejoinCode, 'B joins private room by code');
    const bCode = r.data.rejoinCode;

    // Room chat.
    r = await intent(B, 'chat', { roomId, text: 'Good luck, have fun!' });
    check(r.status === 200, 'room chat accepted live');
    room = await (await fetch(
      DB_URL + '/rooms/' + roomId + '.json?auth=' + A.token)).json();
    check(JSON.stringify(room.chat || []).includes('Good luck'),
      'room chat stored in room');

    // Phone-death rejoin: C (new phone) reclaims B's seat with the code.
    r = await intent(C, 'reclaim-seat', { roomId, code: 'ABCDEFGH' });
    check(r.status === 403, 'wrong rejoin code refused live');
    r = await intent(C, 'reclaim-seat', { roomId, code: bCode });
    check(r.status === 200 && r.data.rejoinCode &&
      r.data.rejoinCode !== bCode, 'rejoin by code works and rotates');
    room = await (await fetch(
      DB_URL + '/rooms/' + roomId + '.json?auth=' + A.token)).json();
    const seatUids = (room.seats || []).map((s) => s && s.uid);
    check(seatUids.includes(C.uid) && !seatUids.includes(B.uid),
      'seat transferred to new phone, old phone locked out');
    r = await intent(B, 'reclaim-seat', { roomId, code: bCode });
    check(r.status === 403, 'old rejoin code dead after rotation');
  } finally {
    clearInterval(heartbeat);
    if (roomId) {
      await intent(C, 'leave-room', { roomId }).catch(() => {});
      await intent(A, 'leave-room', { roomId }).catch(() => {});
      await sleep(300);
      const room = await (await fetch(
        DB_URL + '/rooms/' + roomId + '.json?auth=' + A.token))
        .json().catch(() => null);
      check(room === null, 'v2 test room deleted after cleanup');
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

  console.log('live-v2: ' + (checks - failures) + '/' + checks + ' checks passed');
  if (failures > 0) process.exit(1);
}

main().catch((err) => {
  console.error('live-v2 crashed:', err);
  process.exit(1);
});
