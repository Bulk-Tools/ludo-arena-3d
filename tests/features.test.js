'use strict';
/**
 * features.test.js — v2.0.0 feature pack tests (plain Node).
 * Options, chat, rejoin, profiles/friends/invites, lobby chat, DMs,
 * reports, rating/XP/achievements, bot difficulty,
 * i18n completeness and PWA manifest validity.
 */
const fs = require('fs');
const path = require('path');
const {
  createService, cleanOptions, ratingDelta, levelForXp, filterProfanity
} = require('../api/_lib/game-service');
const rules = require('../js/ludo-rules.js');
const bot = require('../js/bot.js');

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
function makeWorld() {
  const db = makeFakeDb();
  const clock = { t: 1700000000000 };
  const diceQueue = [];
  const service = createService({
    db,
    now: () => clock.t,
    randomInt: () => (diceQueue.length ? diceQueue.shift() : 6)
  });
  return { db, clock, diceQueue, service };
}

(async () => {
  // ---------------------------------------------------------- options unit
  check(cleanOptions(undefined).piecesPerPlayer === 4, 'default options standard');
  check(cleanOptions({ piecesPerPlayer: 5 }) === null, 'pieces 5 rejected');
  check(cleanOptions({ turnSeconds: 45 }) === null, 'turnSeconds 45 rejected');
  check(cleanOptions({ captureBonus: 'yes' }) === null, 'non-boolean bonus rejected');
  check(cleanOptions({ botDifficulty: 'insane' }) === null, 'bad difficulty rejected');
  check(cleanOptions({ hack: true }) === null, 'unknown option key rejected');
  check(cleanOptions({ piecesPerPlayer: 2, private: true }).private === true, 'valid options accepted');

  // rules variants
  const bouncePieces = [[54, -1], [-1, -1], [-1, -1], [-1, -1]];
  check(rules.legalMoves(bouncePieces, 0, 5).length === 0, 'exact finish blocks overshoot');
  const bounced = rules.legalMoves(bouncePieces, 0, 5, { exactFinish: false });
  check(bounced.length === 1 && bounced[0].to === 53, 'bounce-back 54+5 -> 53');
  check(rules.extraTurnEarned(6, null) === true, 'six bonus default');
  check(rules.extraTurnEarned(6, null, { sixBonus: false }) === false, 'six bonus off');
  const capMove = { captures: [{ seat: 1, piece: 0 }], reachesHome: false };
  check(rules.extraTurnEarned(3, capMove) === true, 'capture bonus default');
  check(rules.extraTurnEarned(3, capMove, { captureBonus: false }) === false, 'capture bonus off');
  check(rules.isWinner([[56, 56], [-1], [-1], [-1]], 0) === true, '2-piece winner');
  check(ratingDelta(1000, 1000) === 16, 'rating delta even match = 16');
  check(ratingDelta(1200, 1000) < 16 && ratingDelta(800, 1000) > 16, 'rating delta favours underdog');
  check(levelForXp(0) === 1 && levelForXp(100) === 2 && levelForXp(400) === 3, 'level curve');
  check(filterProfanity('you shit head') === 'you *** head', 'profanity filtered');

  // bot difficulty sanity: hard takes the capture, easy sometimes misses
  const botPieces = [[20, -1, -1, -1], [10, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]];
  // Red at 20 (abs 20), Green at 10 (abs 23); roll 3 captures.
  const legal = rules.legalMoves(botPieces, 0, 3);
  check(legal.some((m) => m.captures.length > 0), 'capture move exists');
  let hardCaptures = 0;
  for (let i = 0; i < 50; i++) {
    const mv = bot.chooseMove(botPieces, 0, 3, legal, Math.random, 'hard');
    if (mv.captures.length > 0) hardCaptures++;
  }
  check(hardCaptures === 50, 'hard bot always captures (' + hardCaptures + '/50)');
  let easyMisses = 0;
  const manyPieces = [[20, 30, 40, 45], [10, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]];
  const manyLegal = rules.legalMoves(manyPieces, 0, 3);
  for (let i = 0; i < 200; i++) {
    const mv = bot.chooseMove(manyPieces, 0, 3, manyLegal, Math.random, 'easy');
    if (mv.captures.length === 0) easyMisses++;
  }
  check(easyMisses > 40, 'easy bot often misses capture (' + easyMisses + '/200)');

  // ------------------------------------------- room options + private rooms
  {
    const w = makeWorld();
    const bad = await w.service.createRoom('host1', { name: 'Host', options: { piecesPerPlayer: 9 } });
    check(bad.status === 400, 'invalid options rejected at create');
    const created = await w.service.createRoom('host1', {
      name: 'Host', options: { piecesPerPlayer: 2, private: true, turnSeconds: 15 }
    });
    check(created.status === 200 && created.body.rejoinToken && created.body.rejoinCode,
      'create returns rejoin token+code once');
    const room = await w.db.get('rooms/' + created.body.roomId);
    check(room.options.piecesPerPlayer === 2 && room.options.private === true, 'options stored');
    check(!JSON.stringify(room).includes(created.body.rejoinToken), 'token never in room payload');
    check(!JSON.stringify(room).includes(created.body.rejoinCode), 'code never in room payload');
    // quick match must skip the private room and create its own
    const qm = await w.service.quickMatch('guest1', { name: 'Guest' });
    check(qm.status === 200 && qm.body.roomId !== created.body.roomId,
      'quick match excludes private rooms');
    // spoofed options after start: no intent mutates options
    await w.service.addBot('host1', { roomId: created.body.roomId, seat: 1 });
    await w.service.startGame('host1', { roomId: created.body.roomId });
    const started = await w.db.get('rooms/' + created.body.roomId);
    check(started.state.pieces[0].length === 2, '2-piece game state');
    check(started.options.turnSeconds === 15, 'options immutable after start');
  }

  // ------------------------------------------------------------- room chat
  {
    const w = makeWorld();
    const created = await w.service.createRoom('host1', { name: 'Host' });
    const roomId = created.body.roomId;
    const outsider = await w.service.chat('stranger', { roomId, text: 'hi' });
    check(outsider.status === 403, 'non-member chat refused');
    const okChat = await w.service.chat('host1', { roomId, text: 'hello shit' });
    check(okChat.status === 200, 'member chat accepted');
    let room = await w.db.get('rooms/' + roomId);
    check(room.chat[0].text === 'hello ***', 'chat profanity filtered server-side');
    const tooLong = await w.service.chat('host1', { roomId, text: 'x'.repeat(121) });
    check(tooLong.status === 400, 'oversized chat refused');
    const badEmote = await w.service.chat('host1', { roomId, emote: 'evil' });
    check(badEmote.status === 400, 'unknown emote refused');
    w.clock.t += 1300; // room-chat slow mode (v2.9.0)
    const emote = await w.service.chat('host1', { roomId, emote: 'gg' });
    check(emote.status === 200, 'preset emote accepted');
    // spectator can chat; host mute blocks
    await w.service.spectateJoin('spec1', { roomId, name: 'Watcher' });
    const specChat = await w.service.chat('spec1', { roomId, text: 'nice' });
    check(specChat.status === 200, 'spectator chat accepted');
    // Role tags (Saud 12 Dec 14:33): server-derived, never client-claimed.
    room = await w.db.get('rooms/' + roomId);
    const hostMsg = room.chat.find((m) => m.name === 'Host' && m.text);
    check(room.chat.every((m) => !('uid' in m)),
      'room chat carries no uid (v2.9.0 minimisation)');
    check(hostMsg.role === 'player' && hostMsg.seat === 0 && hostMsg.host === true,
      'player chat carries seat + host role tag');
    const specMsg = room.chat.find((m) => m.name === 'Watcher');
    check(specMsg.role === 'spectator' && specMsg.seat === null && specMsg.host === false,
      'spectator chat carries spectator role tag');
    w.clock.t += 1300;
    const spoof = await w.service.chat('spec1', {
      roomId, text: 'trust me', role: 'player', seat: 0, host: true
    });
    check(spoof.status === 200, 'spoof-attempt chat still accepted as spectator');
    room = await w.db.get('rooms/' + roomId);
    const spoofMsg = room.chat.find((m) => m.text === 'trust me');
    check(spoofMsg.role === 'spectator' && spoofMsg.seat === null && spoofMsg.host === false,
      'spoofed role/seat/host in payload ignored');
    w.clock.t += 1300;
    const guestSpoof = await w.service.chat('host1', {
      roomId, text: 'host here', role: 'spectator', seat: null, host: false
    });
    check(guestSpoof.status === 200, 'host chat accepted');
    room = await w.db.get('rooms/' + roomId);
    const hostMsg2 = room.chat.find((m) => m.text === 'host here');
    check(hostMsg2.role === 'player' && hostMsg2.seat === 0 && hostMsg2.host === true,
      'host cannot downgrade own tag via payload either');
    await w.service.joinRoom('guest1', { roomId, name: 'Guest' });
    const mute = await w.service.hostMute('host1', { roomId, seat: 1, muted: true });
    check(mute.status === 200, 'host mute works');
    const mutedChat = await w.service.chat('guest1', { roomId, text: 'spam' });
    check(mutedChat.status === 403, 'muted player chat refused');
    const notHostMute = await w.service.hostMute('guest1', { roomId, seat: 0, muted: true });
    check(notHostMute.status === 403, 'non-host mute refused');
    room = await w.db.get('rooms/' + roomId);
    check(room.chat.length <= 30, 'chat capped');
  }

  // ---------------------------------------------------------------- rejoin
  {
    const w = makeWorld();
    const created = await w.service.createRoom('host1', { name: 'Host' });
    const roomId = created.body.roomId;
    const joined = await w.service.joinRoom('guest1', { roomId, name: 'Guest' });
    check(joined.body.rejoinCode && joined.body.rejoinToken, 'join returns rejoin secrets');
    await w.service.addBot('host1', { roomId, seat: 2 });
    await w.service.startGame('host1', { roomId });
    // wrong code refused, generic
    const wrong = await w.service.reclaimSeat('newphone', { roomId, code: 'ABCDEFGH' });
    check(wrong.status === 403, 'wrong rejoin code refused');
    // reclaim guest seat by code on a new uid
    const reclaimed = await w.service.reclaimSeat('newphone', {
      roomId, code: joined.body.rejoinCode
    });
    check(reclaimed.status === 200 && reclaimed.body.seat === 1, 'code reclaim transfers seat');
    check(reclaimed.body.rejoinCode !== joined.body.rejoinCode, 'code rotates after reclaim');
    const room = await w.db.get('rooms/' + roomId);
    check(room.seats[1].uid === 'newphone' && room.seats[1].bot === false, 'seat uid transferred');
    check(room.log.some((l) => l && l.e === 'rejoined'), 'rejoin logged (structured event)');
    // old code dead
    const oldCode = await w.service.reclaimSeat('thirdphone', {
      roomId, code: joined.body.rejoinCode
    });
    check(oldCode.status === 403, 'old code dead after rotation');
    // old uid cannot act for the seat
    w.diceQueue.push(6, 6, 6, 6);
    // host rolls+moves or passes; just verify guest-old-uid roll refused on guest turn path
    const oldRoll = await w.service.roll('guest1', { roomId });
    check(oldRoll.status === 403, 'old uid roll refused after reclaim');
    // host reclaim by token restores host
    const hostBack = await w.service.reclaimSeat('hostnew', {
      roomId, token: created.body.rejoinToken
    });
    check(hostBack.status === 200 && hostBack.body.host === true, 'host reclaim restores host');
    const room2 = await w.db.get('rooms/' + roomId);
    check(room2.host === 'hostnew', 'host field transferred');
    // rate limit: 5 failures then 429
    for (let i = 0; i < 5; i++) {
      await w.service.reclaimSeat('brute', { roomId, code: 'ZZZZZZZ' + (i + 2) });
    }
    const limited = await w.service.reclaimSeat('brute', { roomId, code: 'ZZZZZZZ9' });
    check(limited.status === 429, 'reclaim rate limited after 5 failures');
    // secrets absent from room read
    check(!JSON.stringify(room2).includes('tokenHash'), 'no hashes in room payload');
    // RTDB array coercion regression: numeric seat keys come back as an
    // ARRAY from real RTDB (caught live 12 Dec: reclaim always 403).
    const w2 = makeWorld();
    const c2 = await w2.service.createRoom('h', { name: 'H' });
    const j2 = await w2.service.joinRoom('g', { roomId: c2.body.roomId, name: 'G' });
    const secNode = w2.db.tree.secrets.rooms[c2.body.roomId];
    w2.db.tree.secrets.rooms[c2.body.roomId] = [secNode['0'], secNode['1']];
    const rec2 = await w2.service.reclaimSeat('newphone2', {
      roomId: c2.body.roomId, code: j2.body.rejoinCode
    });
    check(rec2.status === 200 && rec2.body.seat === 1,
      'reclaim works when RTDB returns secrets as array');
  }

  // ------------------------------------------------- profile/friends/invite
  {
    const w = makeWorld();
    const a = await w.service.claimProfile('uidA', {
      name: 'Alice', avatar: 'gem', flag: 'PK',
      stats: { played: 999, won: 999 }, rating: 3000 // spoof attempt
    });
    check(a.status === 200 && a.body.playerId && a.body.profileToken, 'profile created');
    check(a.body.profile.stats.won === 0 && a.body.profile.rating === 1000,
      'client-submitted stats ignored');
    const b = await w.service.claimProfile('uidB', { name: 'Bob', flag: 'IN' });
    const wrongToken = await w.service.claimProfile('uidX', {
      playerId: a.body.playerId, profileToken: 'wrong-token-wrong-token', name: 'Hacked'
    });
    check(wrongToken.status === 403, 'wrong profile token cannot edit');
    const renamed = await w.service.claimProfile('uidA2', {
      playerId: a.body.playerId, profileToken: a.body.profileToken, name: 'Alice2'
    });
    check(renamed.status === 200 && renamed.body.profile.name === 'Alice2',
      'profile code moves profile to new phone');
    // friends
    const add = await w.service.friendAdd('uidA', {
      playerId: a.body.playerId, profileToken: a.body.profileToken,
      friendCode: b.body.playerId
    });
    check(add.status === 200, 'friend add by code');
    const bProfile = await w.db.get('players/' + b.body.playerId);
    check(!('friends' in bProfile),
      'friends not in public profile (v2.9.0 minimisation)');
    const bSocial = await w.db.get('secrets/social/' + b.body.playerId);
    check(bSocial.friends[a.body.playerId] === true,
      'friendship stored both sides (server-only social)');
    // invite flow
    const created = await w.service.createRoom('uidA', {
      name: 'Alice2', playerId: a.body.playerId, profileToken: a.body.profileToken
    });
    check(created.status === 200, 'create with profile');
    const room = await w.db.get('rooms/' + created.body.roomId);
    check(room.seats[0].pid === a.body.playerId, 'seat carries pid');
    const spoofSeat = await w.service.joinRoom('uidEvil', {
      roomId: created.body.roomId, name: 'Evil',
      playerId: b.body.playerId, profileToken: 'forged-forged-forged'
    });
    check(spoofSeat.status === 403, 'seat pid impersonation refused');
    const invite = await w.service.inviteFriend('uidA', {
      playerId: a.body.playerId, profileToken: a.body.profileToken,
      friendId: b.body.playerId, roomId: created.body.roomId
    });
    check(invite.status === 200, 'invite friend');
    const invites = await w.service.listInvites('uidB', {
      playerId: b.body.playerId, profileToken: b.body.profileToken
    });
    check(invites.body.invites.length === 1, 'friend sees invite');
    const accept = await w.service.inviteRespond('uidB', {
      playerId: b.body.playerId, profileToken: b.body.profileToken,
      inviteId: invites.body.invites[0].inviteId, accept: true
    });
    check(accept.body.roomId === created.body.roomId, 'invite accept returns room');
    // DMs friend-only
    const dm = await w.service.sendDm('uidA', {
      playerId: a.body.playerId, profileToken: a.body.profileToken,
      friendId: b.body.playerId, text: 'hello friend'
    });
    check(dm.status === 200, 'DM to friend works');
    const dms = await w.service.getDms('uidB', {
      playerId: b.body.playerId, profileToken: b.body.profileToken,
      friendId: a.body.playerId
    });
    check(dms.body.messages.length === 1, 'DM fetched via intent');
    const c = await w.service.claimProfile('uidC', { name: 'Carol' });
    const dmStranger = await w.service.sendDm('uidC', {
      playerId: c.body.playerId, profileToken: c.body.profileToken,
      friendId: a.body.playerId, text: 'spam'
    });
    check(dmStranger.status === 403, 'DM from non-friend refused');
    // block stops DM + invite
    await w.service.blockPlayer('uidB', {
      playerId: b.body.playerId, profileToken: b.body.profileToken,
      targetId: a.body.playerId, block: true
    });
    const dmBlocked = await w.service.sendDm('uidA', {
      playerId: a.body.playerId, profileToken: a.body.profileToken,
      friendId: b.body.playerId, text: 'still here?'
    });
    check(dmBlocked.status === 403, 'block stops DMs instantly');
    // lobby chat slow mode + filter
    const lc1 = await w.service.lobbyChat('uidA', {
      playerId: a.body.playerId, profileToken: a.body.profileToken, text: 'hi shit'
    });
    check(lc1.status === 200, 'lobby chat accepted');
    const lc2 = await w.service.lobbyChat('uidA', {
      playerId: a.body.playerId, profileToken: a.body.profileToken, text: 'again'
    });
    check(lc2.status === 429, 'lobby chat slow mode');
    w.clock.t += 4000;
    const lobby = await w.db.get('lobbyChat');
    check(lobby.messages[0].text === 'hi ***', 'lobby chat filtered');
    // report
    const report = await w.service.reportPlayer('uidA', {
      playerId: a.body.playerId, profileToken: a.body.profileToken,
      targetId: b.body.playerId, reason: 'abuse'
    });
    check(report.status === 200, 'report stored');
    const reports = await w.db.get('reports');
    check(Object.keys(reports).length === 1, 'report in private node');
  }

  // ------------------------------------------- full game result recording
  {
    const w = makeWorld();
    const a = await w.service.claimProfile('uidA', { name: 'Alice' });
    const b = await w.service.claimProfile('uidB', { name: 'Bob' });
    const created = await w.service.createRoom('uidA', {
      name: 'Alice', playerId: a.body.playerId, profileToken: a.body.profileToken,
      options: { piecesPerPlayer: 2 }
    });
    const roomId = created.body.roomId;
    await w.service.joinRoom('uidB', {
      roomId, name: 'Bob', playerId: b.body.playerId, profileToken: b.body.profileToken
    });
    await w.service.startGame('uidA', { roomId });
    // Craft a near-win state directly in the fake db (server state), then
    // play the winning move through the real intent path.
    const room = await w.db.get('rooms/' + roomId);
    room.state.pieces = [[56, 53], [-1, -1], [-1, -1], [-1, -1]];
    room.state.turn = 0;
    room.state.dice = { value: 3, by: 'uidA', seq: room.state.moveSeq, ts: w.clock.t };
    await w.db.put('rooms/' + roomId, room);
    const moved = await w.service.move('uidA', {
      roomId, piece: 1, moveSeq: room.state.moveSeq
    });
    check(moved.status === 200 && moved.body.winner === 0, 'winning move');
    const pa = await w.db.get('players/' + a.body.playerId);
    const pb = await w.db.get('players/' + b.body.playerId);
    check(pa.stats.played === 1 && pa.stats.won === 1, 'winner stats recorded');
    check(pb.stats.played === 1 && pb.stats.won === 0, 'loser stats recorded');
    check(pa.rating === 1016 && pb.rating === 984, 'rating updated zero-sum (' + pa.rating + '/' + pb.rating + ')');
    check(pa.xp >= 70 && pa.achievements.includes('first-win'), 'XP + first-win badge');
    check(pa.streak === 1, 'daily streak started');
    const finished = await w.db.get('rooms/' + roomId);
    check(finished.resultSummary && finished.resultSummary['0'].ratingDelta === 16,
      'result summary on room for winner screen');
    // Idempotent: ticking a finished room must not double-record.
    await w.service.tick('uidA', { roomId });
    const pa2 = await w.db.get('players/' + a.body.playerId);
    check(pa2.stats.played === 1, 'result recorded exactly once');
    // Rematch carries options.
    const rematch = await w.service.rematch('uidA', { roomId });
    check(rematch.status === 200, 'rematch works');
    const rematched = await w.db.get('rooms/' + roomId);
    check(rematched.options.piecesPerPlayer === 2 &&
      rematched.state.pieces[0].length === 2, 'rematch keeps options');
  }

  // ------------------------------------------------------ i18n + PWA files
  const i18nPath = path.join(__dirname, '..', 'js', 'i18n.js');
  if (fs.existsSync(i18nPath)) {
    const i18n = require(i18nPath);
    const langs = Object.keys(i18n.STRINGS);
    check(langs.length === 9, 'nine languages shipped (' + langs.join(',') + ')');
    const enKeys = Object.keys(i18n.STRINGS.en).sort();
    for (const lang of langs) {
      const keys = Object.keys(i18n.STRINGS[lang]).sort();
      check(JSON.stringify(keys) === JSON.stringify(enKeys),
        'i18n keys complete for ' + lang);
    }
    check(i18n.RTL_LANGS.includes('ur') && i18n.RTL_LANGS.includes('ar'), 'RTL languages marked');
  } else {
    check(false, 'js/i18n.js exists');
  }
  const manifestPath = path.join(__dirname, '..', 'manifest.webmanifest');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    check(!!manifest.name && Array.isArray(manifest.icons) && manifest.icons.length >= 2,
      'PWA manifest valid with icons');
    for (const icon of manifest.icons) {
      check(fs.existsSync(path.join(__dirname, '..', icon.src)), 'icon exists: ' + icon.src);
    }
  } else {
    check(false, 'manifest.webmanifest exists');
  }
  const rulesJson = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'database.rules.json'), 'utf8')
  );
  for (const node of ['secrets', 'reports', 'dms', 'invites']) {
    // Server-only read+write: ".read": false would also lock out the game
    // server itself (caught live 12 Dec); public must never read these.
    check(rulesJson.rules[node]['.read'] ===
      "auth != null && auth.uid === '__SERVER_UID__'",
      node + '/ readable by server only');
    check(rulesJson.rules[node]['.write'] ===
      "auth != null && auth.uid === '__SERVER_UID__'",
      node + '/ writable by server only');
  }
  check(rulesJson.rules.players['.read'] === true, 'players/ public read');
  check(rulesJson.rules.lobbyChat['.read'] === true, 'lobbyChat/ public read');

  // ------------------------------------------- responsive static checks
  const css = fs.readFileSync(
    path.join(__dirname, '..', 'css', 'style.css'), 'utf8');
  const html = fs.readFileSync(
    path.join(__dirname, '..', 'index.html'), 'utf8');
  check(html.includes('width=device-width, initial-scale=1, viewport-fit=cover'),
    'viewport meta with viewport-fit=cover');
  check(css.includes('100dvh'), 'dvh layout for mobile browser chrome');
  check(css.includes('env(safe-area-inset'), 'safe-area insets used');
  check(/@media \(pointer: coarse\)/.test(css) && css.includes('min-height: 44px'),
    'touch targets at least 44px on coarse pointers');
  check(/@media \(pointer: coarse\)[\s\S]*?font-size: 16px/.test(css),
    'inputs 16px on touch (no iOS auto-zoom)');
  check(css.includes('@media (max-width: 760px)') &&
    css.includes('@media (max-width: 480px)') &&
    css.includes('@media (max-width: 380px)'),
    'phone breakpoints present');
  check(css.includes('@media (max-height: 500px)'),
    'short landscape breakpoint present');
  check(css.includes('grid-template-columns: 1fr 1fr'),
    'player cards 2x2 on portrait phones');
  const manifest2 = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'manifest.webmanifest'), 'utf8'));
  check(manifest2.orientation === 'any' && manifest2.display === 'standalone',
    'PWA installable portrait + landscape');
  const communityJs = fs.readFileSync(
    path.join(__dirname, '..', 'js', 'community.js'), 'utf8');
  check(communityJs.includes('visualViewport'),
    'chat lifts above on-screen keyboard');
  check(/var chatOpen = false;/.test(communityJs),
    'room chat starts collapsed at every size (never covers dice)');


  // ---------------- round-2 play-test regression pack (v2.2.1) --------
  const mainJs = fs.readFileSync(
    path.join(__dirname, '..', 'js', 'main.js'), 'utf8');
  const uiJs = fs.readFileSync(
    path.join(__dirname, '..', 'js', 'ui.js'), 'utf8');
  const boardJs = fs.readFileSync(
    path.join(__dirname, '..', 'js', 'board3d.js'), 'utf8');
  const swJs = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');

  // Item 1: chat collapsed in markup itself + reset on room/game entry
  // + geometry that can never cover dice/Roll/Leave.
  check(/id="chat-toggle"[^>]*aria-expanded="false"/.test(html) &&
    /id="chat-body"[^>]*hidden/.test(html),
    'R1: chat markup ships collapsed (no expanded flash)');
  check(communityJs.includes('function resetChat()') &&
    (mainJs.match(/resetChat\(\)/g) || []).length >= 2,
    'R1: chat reset on new room and on game start');
  check(css.includes('top: calc(118px') &&
    css.includes('.chat-panel:has(#chat-body[hidden]) { width: auto; }'),
    'R1: desktop chat below Leave, compact pill when collapsed');

  // Item 2 functional: server dedupe 10min + retention 24h/50.
  {
    const w2 = makeWorld();
    const p = await w2.service.claimProfile('uidL', { name: 'Lobby' });
    const creds = { playerId: p.body.playerId, profileToken: p.body.profileToken };
    await w2.db.put('lobbyChat', { messages: [
      { id: 'old1', pid: 'x', name: 'Old', text: 'ancient',
        ts: w2.clock.t - 25 * 3600 * 1000 },
      { id: 'fresh1', pid: 'y', name: 'Fresh', text: 'recent',
        ts: w2.clock.t - 3600 * 1000 }
    ] });
    let r = await w2.service.lobbyChat('uidL',
      Object.assign({}, creds, { text: 'hello lobby' }));
    check(r.status === 200, 'R2: lobby chat accepted');
    w2.clock.t += 4000; // past slow mode, inside dedupe window
    r = await w2.service.lobbyChat('uidL',
      Object.assign({}, creds, { text: 'hello lobby' }));
    check(r.status === 200, 'R2: identical repeat accepted quietly');
    let lobby = await w2.db.get('lobbyChat');
    check(lobby.messages.filter((m) => m.text === 'hello lobby').length === 1,
      'R2: identical text same player deduped within 10 min');
    check(!lobby.messages.some((m) => m.text === 'ancient') &&
      lobby.messages.some((m) => m.text === 'recent'),
      'R2: retention prunes >24h, keeps fresh');
    w2.clock.t += 11 * 60 * 1000; // dedupe window passed
    await w2.service.lobbyChat('uidL',
      Object.assign({}, creds, { text: 'hello lobby' }));
    lobby = await w2.db.get('lobbyChat');
    check(lobby.messages.filter((m) => m.text === 'hello lobby').length === 2,
      'R2: same text allowed again after 10 min');
  }

  // Items 2a/3 functional via community.js loaded with stubs.
  {
    global.window = {
      I18n: require('../js/i18n.js'),
      addEventListener() {}, location: { origin: 'x', pathname: '/' },
      localStorage: { getItem: () => null, setItem() {} }
    };
    global.document = {
      getElementById: () => null, querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => ({ style: {}, classList: { add() {}, toggle() {} },
        setAttribute() {}, appendChild() {} })
    };
    global.localStorage = global.window.localStorage;
    delete require.cache[require.resolve('../js/community.js')];
    require('../js/community.js');
    const C = global.window.Community;
    const fixture = {
      z1: { name: 'LiveTestA', stats: { played: 0, won: 0 }, rating: 1000 },
      z2: { name: 'LiveTestB', stats: { played: 0, won: 0 }, rating: 1000 },
      pro: { name: 'Pro', stats: { played: 5, won: 3 }, rating: 1200,
        weekly: { wins: 2 }, ranked: { games: 5, opponents: 4 } },
      mid: { name: 'Mid', stats: { played: 3, won: 0 }, rating: 900,
        ranked: { games: 3, opponents: 3 } }
    };
    for (const mode of ['wins', 'weekly', 'rating']) {
      const rows = C.leaderboardRows(fixture, mode);
      check(rows.length === 2 && rows.every((r) => r.stats.played > 0),
        'R3: zero-game hidden on ' + mode + ' tab');
    }
    check(C.leaderboardRows(fixture, 'wins')[0].name === 'Pro',
      'R3: leaderboard sorted by wins');
    const dupes = [
      { pid: '1', name: 'LiveTestA', text: 'hi', ts: 1 },
      { pid: '2', name: 'LiveTestA', text: 'hi', ts: 2 },
      { pid: '3', name: 'LiveTestA', text: 'hi', ts: 3 },
      { pid: '3', name: 'LiveTestA', text: 'yo', ts: 4 },
      { pid: '4', name: 'Other', text: 'hi', ts: 5 }
    ];
    check(C.dedupeChat(dupes, true).length === 3,
      'R2: client collapses consecutive identical sender+text');
    check(C.dedupeChat(dupes, false).length === 5,
      'R2: room chat keeps legit repeats');
  }

  // Item 4: hardened hardcoded-string scan (prose literals in render
  // code) + index.html text nodes must carry data-i18n.
  {
    const allow = ['Ludo Arena 3D'];
    function proseHits(file) {
      let src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
      src = src.replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      const hits = [];
      const re = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
      let m;
      while ((m = re.exec(src))) {
        const s = m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]);
        if (!s || !/\s/.test(s.trim())) continue;
        const clean = s.replace(/\$\{[^}]*\}/g, 'X');
        if (/^[a-z0-9\-_ ]+$/.test(clean)) continue; // class/id lists
        if (/^[A-Za-z0-9\-_./:]+$/.test(clean)) continue; // paths/keys
        if (/^[#([]/.test(clean)) continue; // selectors/media queries
        if (allow.includes(clean)) continue;
        const words = clean.split(/\s+/)
          .filter((w) => /[A-Za-z]{2,}/.test(w));
        if (words.length < 2) continue;
        const lineStart = src.lastIndexOf('\n', m.index) + 1;
        const line = src.slice(lineStart, src.indexOf('\n', m.index));
        if (/console\.|new Error|throw/.test(line)) continue;
        hits.push(file + ': ' + clean);
      }
      return hits;
    }
    const hits = ['js/ui.js', 'js/community.js', 'js/main.js']
      .reduce((acc, f) => acc.concat(proseHits(f)), []);
    if (hits.length) console.error('hardcoded prose: ' + hits.join(' | '));
    check(hits.length === 0,
      'R4: no hardcoded prose strings in ui/community/main');
    const noScript = html.replace(/<script[\s\S]*?<\/script>/g, '');
    const textRe = /<([^>]+)>([^<]+)</g;
    let tm; const bare = [];
    while ((tm = textRe.exec(noScript))) {
      const text = tm[2].trim();
      if (!/[A-Za-z]{2,}/.test(text)) continue;
      if (tm[1].includes('data-i18n')) continue;
      if (['Ludo Arena', 'WhatsApp'].includes(text)) continue;
      bare.push(text);
    }
    if (bare.length) console.error('bare html text: ' + bare.join(' | '));
    check(bare.length === 0, 'R4: every index.html text node is data-i18n');
    check(mainJs.includes('window.Community.refreshLanguage') &&
      mainJs.includes('UI.setColorPicker(selectedSeat)') &&
      mainJs.includes('UI.renderOnline(undefined)'),
      'R4: language change re-renders all panels');
  }

  // Item 5: constant highlight, no off phase.
  check(boardJs.includes('emissiveIntensity = active ? 0.12 : 0') &&
    boardJs.includes('depthTest: false') &&
    boardJs.includes('0xffffff') && boardJs.includes('0x63e6ff') &&
    !boardJs.includes('ring.material.opacity'),
    'R5: constant white/cyan double ring + emissive floor');
  // Item 6: footer stacking + banners click-through.
  check(css.includes('.invite-banner, .reconnect-banner { pointer-events: none; }') &&
    /\.lobby-links \.link-btn \{[^}]*z-index: 5/.test(css),
    'R6: footer links above overlays, banners click-through');
  // Item 7: toast clear on turn change.
  check(uiJs.includes('function clearToasts()') &&
    mainJs.includes('UI.clearToasts()'),
    'R7: toasts cleared on turn change');
  // Item 8: tap priority + forgiving window, cancel is not a tap.
  check(boardJs.includes('const glowingHit') &&
    boardJs.includes('bestDist = 0.16') &&
    boardJs.includes('performance.now() - downInfo.t < 800') &&
    boardJs.includes("addEventListener('pointercancel'"),
    'R8: glowing piece wins raycast, nearest fallback, 800ms tap');
  // Root cause guard: SW network-first so fixes take effect live.
  check(swJs.includes("ludo-arena-v" + require('../package.json').version) &&
    swJs.indexOf('fetch(event.request)') <
      swJs.indexOf('caches.match(event.request)'),
    'R0: service worker network-first, cache tracks version');


  // ---------------- round-3 play-test + Nastaliq pack (v2.2.2) -------
  {
    const pkg = JSON.parse(fs.readFileSync(
      path.join(__dirname, '..', 'package.json'), 'utf8'));
    const versionJs = fs.readFileSync(
      path.join(__dirname, '..', 'js/core/version.js'), 'utf8');
    const i18nJs = fs.readFileSync(
      path.join(__dirname, '..', 'js/i18n.js'), 'utf8');
    const vercel = fs.readFileSync(
      path.join(__dirname, '..', 'vercel.json'), 'utf8');

    // 1: visible version, one synced constant (footer + Settings).
    check(pkg.version === '3.2.0' &&
      require('../js/core/version.js') === pkg.version &&
      versionJs.includes("return '" + pkg.version + "';") &&
      html.includes('id="app-version"') && html.includes('>v' + pkg.version + '<') &&
      html.indexOf('js/core/version.js') < html.indexOf('js/community.js') &&
      communityJs.includes('window.LudoVersion') &&
      communityJs.includes("t('versionLabel'") &&
      mainJs.includes('function renderVersion()'),
      'V1: version visible in footer + Settings/About, synced constant');

    // 2: legacy lobby duplicates collapse by normalised name+text,
    // ignoring pid/level/flag/ts/id, even when non-consecutive and
    // when one copy carries a trailing test timestamp.
    global.window = {
      I18N: require('../js/i18n.js'),
      addEventListener() {}, location: { origin: 'x', pathname: '/' },
      localStorage: { getItem: () => null, setItem() {} }
    };
    global.document = {
      getElementById: () => null, querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => ({ style: {}, classList: { add() {}, toggle() {} },
        setAttribute() {}, appendChild() {} })
    };
    global.localStorage = global.window.localStorage;
    delete require.cache[require.resolve('../js/community.js')];
    require('../js/community.js');
    const C2 = global.window.Community;
    const legacy = [
      { id: 'a1', pid: 'p1', name: 'LiveTestA', flag: 'PK', level: 1,
        text: 'Assalamu alaikum! Live test', ts: 1000 },
      { id: 'b1', pid: 'p9', name: 'Someone', flag: '', level: 4,
        text: 'hello', ts: 2000 },
      { id: 'a2', pid: 'p2', name: ' livetestA ', flag: 'IN', level: 7,
        text: 'Assalamu   alaikum! Live test.', ts: 3000 },
      { id: 'a3', pid: 'p3', name: '🇵🇰 LiveTestA · Lv 3', flag: 'PK',
        level: 3, text: 'Assalamu alaikum! Live test 1765530000000.',
        ts: 4000 },
      { id: 'a4', pid: 'p4', name: 'LiveTestA', flag: '', level: 1,
        text: 'Assalamu alaikum! Live test', ts: 5000 },
      { id: 'a5', pid: 'p5', name: 'LiveTestA', flag: 'GB', level: 2,
        text: 'Assalamu alaikum! Live test', ts: 6000 },
      { id: 'a6', pid: 'p6', name: 'LiveTestA', flag: '', level: 1,
        text: 'Assalamu alaikum! Live test', ts: 7000 },
      { id: 'c1', pid: 'p7', name: 'LiveTestB', flag: '', level: 1,
        text: 'Assalamu alaikum! Live test', ts: 8000 }
    ];
    const collapsed = C2.dedupeChat(legacy, true);
    check(collapsed.length === 3 &&
      collapsed.filter((m) => m.name.includes('LiveTestA')).length === 1,
      'V2: legacy lobby duplicates collapse to one (name+text only)');
    check(C2.dedupeChat(legacy, false).length === legacy.length,
      'V2: room chat still keeps legitimate repeats');

    // 3: room-count + level strings localised; scan catches Lv/counts.
    const I2 = require('../js/i18n.js');
    I2.setLang('ur');
    check(I2.t('roomCountOne') === '1 کمرہ' &&
      I2.t('roomCountMany', { n: 3 }) === '3 کمرے' &&
      I2.t('levelShort', { n: 1 }) === 'درجہ 1',
      'V3: Urdu room count + level abbreviation localised');
    I2.setLang('en');
    const scanFiles = ['js/ui.js', 'js/community.js', 'js/main.js'];
    let scanHits = [];
    for (const file of scanFiles) {
      let src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/.*$/gm, '$1');
      const litRe = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
      let m;
      while ((m = litRe.exec(src))) {
        const s = m[1] !== undefined ? m[1] : (m[2] !== undefined ? m[2] : m[3]);
        if (/\bLv\b/.test(s) || /\b\d+\s+rooms?\b/i.test(s) ||
            /\{n\}\s+rooms?\b/i.test(s) || /^\s*rooms?\b/i.test(s) &&
            /\s/.test(s.trim())) scanHits.push(file + ': ' + s);
      }
    }
    if (scanHits.length) console.error('count/Lv literals: ' + scanHits.join(' | '));
    check(scanHits.length === 0 &&
      uiJs.includes("tPlural('roomCount'") &&
      communityJs.includes("t('levelShort'"),
      'V3: scan catches hardcoded Lv / room-count strings');

    // 4-6: snapshot-derived legal/banner/highlight/toast clearing.
    check(mainJs.includes('const legal = legalMovesNow();') &&
      !mainJs.includes('animBacklog > 0 || legal.length') &&
      !/canMove[\s\S]{0,160}animBacklog/.test(mainJs) &&
      mainJs.includes("t('youRolled', { n: state.dice.value }) + ' — ' + t('noMoves')") &&
      mainJs.includes("t('passRolledNoMoves'"),
      'V4/V5: legal + banner from snapshot only, no-move state atomic');
    check(mainJs.includes('lastTurnSnapshotKey') &&
      mainJs.includes('snapshotKey !== lastTurnSnapshotKey') &&
      /snapshotKey !== lastTurnSnapshotKey\) \{[\s\S]{0,300}UI\.clearToasts\(\)/.test(mainJs) &&
      mainJs.includes('processStateSync(room);\n  updateTurnUi();') &&
      !mainJs.includes('if (animBacklog === 0) updateTurnUi();'),
      'V6: toast+highlight cleared on snapshot change, UI updates now');
    check(boardJs.includes('RingGeometry(0.68, 0.86, 64)') &&
      boardJs.includes('RingGeometry(0.54, 0.68, 64)') &&
      boardJs.includes('ring.position.y = 0.2') &&
      boardJs.includes('function syncHighlightVisuals()') &&
      /function setHighlights[\s\S]{0,200}syncHighlightVisuals\(\)/.test(boardJs) &&
      boardJs.includes('highlightSet.has(seat * 4 + idx)') &&
      boardJs.includes('Math.max(1, o.group.scale.x)'),
      'V4: ring outside base socket, raised, applied synchronously');

    // 7: own zero-game row hidden + first-game hint.
    const lbFixture = {
      me: { name: 'Me', stats: { played: 0, won: 0 }, rating: 1000 },
      pro: { name: 'Pro', stats: { played: 5, won: 3 }, rating: 1200 }
    };
    check(C2.leaderboardRows(lbFixture, 'wins').length === 1 &&
      C2.leaderboardHintNeeded(lbFixture, 'me', null) === true &&
      C2.leaderboardHintNeeded(lbFixture, 'pro', null) === false &&
      C2.leaderboardHintNeeded({}, 'me',
        { stats: { played: 0 } }) === true &&
      C2.leaderboardHintNeeded({}, null, null) === false &&
      communityJs.includes("t('firstGameLeaderboardHint')"),
      'V7: own zero-game row hidden, first-game hint shown');

    // 8: Nastaliq/Naskh dynamic loading + CSP + CSS line-height.
    const appended = [];
    global.document = {
      documentElement: {},
      head: { appendChild: (n) => appended.push(n) },
      createElement: () => ({})
    };
    global.window = { localStorage: { getItem: () => null, setItem() {} } };
    delete require.cache[require.resolve('../js/i18n.js')];
    const I3 = require('../js/i18n.js');
    I3.setLang('en');
    check(appended.length === 0, 'V8: no script font for English');
    I3.setLang('ur');
    I3.setLang('ur');
    check(appended.length === 1 &&
      appended[0].href.includes('family=Noto+Nastaliq+Urdu') &&
      appended[0].href.includes('display=swap') &&
      appended[0].rel === 'stylesheet',
      'V8: Noto Nastaliq Urdu injected once, only on Urdu selection');
    I3.setLang('ar');
    check(appended.length === 2 &&
      appended[1].href.includes('family=Noto+Naskh+Arabic'),
      'V8: Arabic loads Noto Naskh Arabic the same way');
    check(vercel.includes('https://fonts.googleapis.com') &&
      vercel.includes('https://fonts.gstatic.com') &&
      css.includes('html[lang="ur"]') &&
      css.includes('"Noto Nastaliq Urdu"') &&
      css.includes('line-height: 2.0') &&
      css.includes('html[lang="ar"]') &&
      css.includes('"Noto Naskh Arabic"'),
      'V8: CSP font origins + Nastaliq CSS with tall line-height');

    // 9: natural Urdu terminology, consistent across all strings.
    const urText = Object.values(I3.STRINGS.ur).join(' ');
    const banned = ['پانسہ', 'مہرہ', 'مہرے', 'گرفتاری', 'کیپچر', 'لیول'];
    check(banned.every((w) => !urText.includes(w)) &&
      !/(^|\s)روم(\s|۔|،|$)/.test(urText) &&
      ['پاسا', 'گوٹی', 'باری', 'کاٹ', 'گھر', 'جیت', 'کمرہ', 'کھلاڑی']
        .every((w) => urText.includes(w)),
      'V9: Urdu uses پاسا/گوٹی/باری/کاٹنا/گھر/جیت/کمرہ/کھلاڑی only');
    check(Object.keys(I3.STRINGS).every((code) =>
      Object.keys(I3.STRINGS[code]).length === 528),
      'V9: 528 keys in all 9 languages (M3 + cycle 1 + M4 + M5 + M6 + 2v2 + M8 + M7/M9 + M10 replay)');
  }

  // ---- Milestone 3: menu-first UX + smoothness (v2.3.0) ----
  {
    const menuMap = fs.readFileSync(
      path.join(__dirname, '..', 'docs', 'MENU-MAP.md'), 'utf8');
    // Nav: 4 categories, bottom bar + PC side rail, lobby-only.
    check(['play', 'social', 'compete', 'me'].every((m) =>
      html.includes('data-menu="' + m + '"') &&
      html.includes('data-menu-panel="' + m + '"')) &&
      html.includes('id="main-nav"') &&
      uiJs.includes('initMenu') && uiJs.includes('setMenu') &&
      uiJs.includes("nav.hidden = name !== 'lobby'") &&
      css.includes('.main-nav') && css.includes('min-width: 900px') &&
      css.includes('var(--safe-bottom)'),
      'M3: Play/Social/Compete/Me nav + panels, hidden in game');
    // <=5 primary choices on Play; sheets start hidden (disclosure).
    const primary = (html.match(/data-primary-choice/g) || []).length;
    check(primary >= 1 && primary <= 5 &&
      html.includes('id="create-sheet" class="menu-sheet" hidden') &&
      html.includes('id="vs-sheet" class="menu-sheet" hidden') &&
      html.includes('aria-expanded="false"'),
      'M3: Play has ' + primary + ' primary choices (<=5), sheets collapsed');
    // Reachability: every mapped feature id inside its panel.
    const panelOf = (id) => {
      const at = html.indexOf('id="' + id + '"');
      if (at === -1) return null;
      const before = html.slice(0, at);
      const panels = [...before.matchAll(/data-menu-panel="(\w+)"/g)];
      return panels.length ? panels[panels.length - 1][1] : null;
    };
    const reach = {
      play: ['btn-quick', 'btn-create', 'room-options', 'btn-vs-computer',
        'color-picker', 'btn-rejoin-open', 'rooms-list', 'lobby-name-input'],
      social: ['friends-list', 'btn-add-friend', 'lobby-chat-lines',
        'btn-lobby-chat-send'],
      compete: ['leaderboard-list', 'local-stats'],
      me: ['profile-card']
    };
    check(Object.entries(reach).every(([panel, ids]) =>
      ids.every((id) => panelOf(id) === panel)) &&
      (html.match(/data-open-modal=/g) || []).length === 4 &&
      menuMap.includes('Reachability checklist'),
      'M3: no feature lost — every id reachable in its menu (<=2 taps)');
    // Smoothness: render modes + scroll pause + DPR caps + blur cap.
    check(boardJs.includes('RENDER_INTERVAL_MS') &&
      boardJs.includes("lobby: 33") && boardJs.includes('covered: 66') &&
      boardJs.includes('setLobbyScrolling') &&
      boardJs.includes("window.innerWidth < 760 ? 1.5 : 1.75") &&
      mainJs.includes("{ passive: true }") &&
      mainJs.includes("boardCall('setRenderMode', mode)") &&
      css.includes('content-visibility: auto') &&
      css.includes('backdrop-filter: blur(4px)') &&
      !css.includes('@keyframes dot-pulse {\n  0% { box-shadow'),
      'M3: board throttled/paused on scroll, DPR+blur capped, lists virtualised');
    // FPS meter setting + overlay.
    check(html.includes('id="fps-meter"') &&
      communityJs.includes("'showFps', 'fpsMeter'") &&
      mainJs.includes('setFpsMeter') && mainJs.includes("t('fpsDetail'"),
      'M3: FPS meter toggle in Settings + overlay');
    // Round-4 minor fixes.
    check(communityJs.includes('refreshOpenModal') &&
      communityJs.includes('modalReopen') &&
      (boardJs.match(/emissiveIntensity = active \? 0\.12/g) || []).length === 2 &&
      !boardJs.includes('emissiveIntensity = active ? 0.9') &&
      css.includes('line-height: 2.0') && css.includes('line-height: 1.95'),
      'M3: settings modal live-language, softer highlight, Nastaliq air');
    // Touch targets for nav + choices.
    check(css.includes('.main-nav-btn') && css.includes('min-height: 52px') &&
      css.includes('.menu-choice'),
      'M3: nav/choice touch targets >=44px');
  }


  // ---- ChatGPT review cycle 1 (v2.3.0, pre-push) ----
  {
    const Perf = require('../js/core/perf.js');
    const I4 = require('../js/i18n.js');

    // 1: chat bottom sheet 3 states; new messages never auto-open.
    global.window = {
      I18N: I4, addEventListener() {},
      location: { origin: 'x', pathname: '/' },
      localStorage: { getItem: () => null, setItem() {} },
      matchMedia: () => ({ matches: true })
    };
    global.document = {
      getElementById: () => null, querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => ({ style: {}, classList: { add() {}, toggle() {} },
        setAttribute() {}, appendChild() {} })
    };
    global.localStorage = global.window.localStorage;
    delete require.cache[require.resolve('../js/community.js')];
    require('../js/community.js');
    const next = global.window.Community.nextChatState;
    check(next('closed', 'newMessage', true) === 'peek' &&
      next('peek', 'newMessage', true) === 'peek' &&
      next('expanded', 'newMessage', true) === 'expanded' &&
      next('closed', 'newMessage', false) === 'closed' &&
      next('peek', 'peekTap', true) === 'expanded' &&
      next('closed', 'toggle', true) === 'expanded' &&
      next('expanded', 'toggle', true) === 'closed' &&
      next('expanded', 'swipeDown', true) === 'closed' &&
      next('expanded', 'close', true) === 'closed' &&
      next('peek', 'peekDismiss', true) === 'closed' &&
      next('expanded', 'reset', true) === 'closed',
      'C1: chat closed/peek/expanded machine, never auto-opens');
    check(html.includes('id="chat-peek"') &&
      html.includes('id="chat-peek-open"') &&
      html.includes('id="chat-close"') &&
      communityJs.includes('chatPeekDismissedFor') &&
      communityJs.includes("'touchstart'") &&
      communityJs.includes('visualViewport') &&
      css.includes('.chat-peek') &&
      css.includes('data-chat-state="expanded"') &&
      css.includes('@media (min-width: 761px)') ,
      'C1: peek preview + close + swipe-down + keyboard lift wired');

    // 2: quality profiles, auto-select, degradation, settings options.
    check(Perf.chooseQualityProfile({}) === 'balanced' &&
      Perf.chooseQualityProfile({ hardwareConcurrency: 2 }) === 'low' &&
      Perf.chooseQualityProfile({ deviceMemory: 2 }) === 'low' &&
      Perf.chooseQualityProfile({ saveData: true }) === 'low' &&
      Perf.chooseQualityProfile({ effectiveType: '2g' }) === 'low' &&
      Perf.chooseQualityProfile({ hardwareConcurrency: 8,
        deviceMemory: 8, screenWidth: 1440,
        devicePixelRatio: 2 }) === 'high' &&
      Perf.chooseQualityProfile({ hardwareConcurrency: 8,
        deviceMemory: 4, screenWidth: 390,
        devicePixelRatio: 3 }) === 'balanced' &&
      Perf.resolveQuality('balanced', {}) === 'balanced' &&
      Perf.resolveQuality('bogus', {}) === 'balanced' &&
      Perf.degradeQuality('high') === 'balanced' &&
      Perf.degradeQuality('balanced') === 'low' &&
      Perf.degradeQuality('low') === 'low' &&
      Perf.pixelRatioFor('balanced', 3, 390) === 1.5 &&
      Perf.pixelRatioFor('balanced', 3, 1440) === 1.75 &&
      Perf.pixelRatioFor('low', 3, 1440) === 1 &&
      Perf.pixelRatioFor('high', 3, 390) === 2 &&
      Perf.profileFor('low').shadows === false &&
      Perf.shadowMapSizeFor('balanced', 390) === 1024 &&
      Perf.shadowMapSizeFor('high', 390) === 2048,
      'C2: Low/Balanced/High profiles + conservative auto-select');
    check(communityJs.includes("['balanced', t('qualityBalanced')]") &&
      boardJs.includes('resolveQuality') &&
      boardJs.includes('degradeQuality') &&
      boardJs.includes('qualityState') &&
      html.includes('js/core/perf.js') &&
      swJs.includes('./js/core/perf.js'),
      'C2: Settings Auto/Low/Balanced/High, board applies + degrades');

    // 3: FPS meter frame-time detail.
    const stats = Perf.frameStats(
      [16, 16, 17, 16, 100, 16, 17, 16, 16, 200]);
    check(stats.count === 10 && stats.medianMs === 16 &&
      stats.p95Ms === 200 && stats.longFrames === 2 &&
      stats.fps > 0 && Perf.frameStats([]).fps === 0 &&
      Perf.frameStats([16.7, 16.7]).longFrames === 0,
      'C3: frameStats median/p95/long-frame math');
    check(mainJs.includes('frameStats') &&
      mainJs.includes("t('fpsDetail'") &&
      Object.keys(I4.STRINGS).every((c) =>
        ['{n}', '{median}', '{p95}', '{long}'].every((ph) =>
          I4.STRINGS[c].fpsDetail.includes(ph))),
      'C3: meter shows FPS + median + p95 + long in all languages');

    // 4: empty states explain the next step everywhere.
    check(communityJs.includes("t('lobbyChatEmpty')") &&
      communityJs.includes("t('roomChatEmpty')") &&
      communityJs.includes("t('dmEmpty')") &&
      communityJs.includes("t('noFriendsYet')") &&
      communityJs.includes("t('noRankedYet')") &&
      communityJs.includes('invites-empty') &&
      html.includes('id="invites-empty"') &&
      html.includes("data-i18n=\"noRooms\"") &&
      mainJs.includes("t('noStatsYet')") &&
      I4.STRINGS.en.noLiveGames.includes('Quick Match') &&
      Object.keys(I4.STRINGS).every((c) =>
        ['lobbyChatEmpty', 'roomChatEmpty', 'dmEmpty', 'noInvites',
         'noStatsYet', 'noFriendsYet', 'noRooms', 'noRankedYet',
         'noLiveGames'].every((k) =>
          typeof I4.STRINGS[c][k] === 'string' &&
          I4.STRINGS[c][k].length > 10)),
      'C4: friends/rooms/leaderboard/chat/DM/invites/stats empties');

    // 5: connection indicators from presence heartbeat.
    global.window = { I18N: I4 };
    global.document = {
      querySelector: () => null, querySelectorAll: () => [],
      createElement: () => ({ style: {}, setAttribute() {},
        appendChild() {}, addEventListener() {} })
    };
    delete require.cache[require.resolve('../js/ui.js')];
    require('../js/ui.js');
    const conn = global.window.UI.seatConnectionState;
    const now = 1000000;
    check(conn(null, {}, now, 'me') === 'empty' &&
      conn({ uid: 'bot-1-X', bot: true }, {}, now, 'me') === 'online' &&
      conn({ uid: 'me' }, {}, now, 'me') === 'online' &&
      conn({ uid: 'a' }, null, now, 'me') === 'online' &&
      conn({ uid: 'a' }, { a: { ts: now - 5000 } }, now, 'me') === 'online' &&
      conn({ uid: 'a' }, { a: { ts: now - 30000 } }, now, 'me') === 'away' &&
      conn({ uid: 'a' }, { a: { ts: now - 90000 } }, now, 'me') === 'reconnecting' &&
      conn({ uid: 'a', bot: true },
        { a: { ts: now } }, now, 'me') === 'reconnecting' &&
      conn({ uid: 'a' }, {}, now, 'me') === 'reconnecting',
      'C5: online/away/reconnecting thresholds mirror server');
    check(uiJs.includes('connectionDot') &&
      uiJs.includes("t('spectatorsCount'") &&
      mainJs.includes('presenceMapNow') &&
      mainJs.includes('refreshConnectionIndicators') &&
      css.includes('.conn-dot.is-away') &&
      css.includes('.conn-dot.is-reconnecting'),
      'C5: dots in room + HUD, spectator count for players too');

    // 6: on-demand rendering decision.
    const base = { renderMode: 'full', intervalMs: 0, now: 1000,
      lastRenderAt: 0, reducedMotion: true };
    check(Perf.shouldRenderFrame(base) === false &&
      Perf.shouldRenderFrame({ ...base, sceneDirty: true }) === true &&
      Perf.shouldRenderFrame({ ...base, animating: true }) === true &&
      Perf.shouldRenderFrame({ ...base, cameraMoving: true }) === true &&
      Perf.shouldRenderFrame({ ...base, pulsing: true }) === true &&
      Perf.shouldRenderFrame({ ...base, reducedMotion: false }) === true &&
      Perf.shouldRenderFrame({ ...base, documentHidden: true,
        sceneDirty: true }) === false &&
      Perf.shouldRenderFrame({ renderMode: 'lobby',
        lobbyScrolling: true, sceneDirty: true }) === false &&
      Perf.shouldRenderFrame({ renderMode: 'covered', intervalMs: 66,
        now: 100, lastRenderAt: 90, sceneDirty: true }) === false &&
      Perf.shouldRenderFrame({ renderMode: 'covered', intervalMs: 66,
        now: 200, lastRenderAt: 90, sceneDirty: true }) === true,
      'C6: static reduced-motion frames skipped, motion never');
    check(boardJs.includes('shouldRenderFrame') &&
      boardJs.includes('markSceneDirty') &&
      boardJs.includes('sceneDirty = false'),
      'C6: board dirty-flag wiring (mutators mark, frame clears)');
  }

  console.log('features: ' + (checks - failures) + '/' + checks + ' checks passed');
  if (failures > 0) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
