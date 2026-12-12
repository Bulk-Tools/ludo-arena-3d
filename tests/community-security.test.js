'use strict';
/*
 * community-security.test.js — Milestone 7 Community & social +
 * Milestone 9 Security & privacy + play-test round-9 guards (v2.9.0).
 * Abuse cases: spam, invite flooding, DM flooding, block evasion
 * limits, report tiers/brigading guards; privacy enforcement;
 * public-data minimisation; lobby load simulation; static guards
 * for shared team preference, RTL anchors, SRI/CSP. All in-memory.
 */
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { createService, _community } = require('../api/_lib/game-service');

let checks = 0;
function check(cond, label) {
  checks++;
  assert(cond, label);
}
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const clone = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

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
  let seed = 987654321;
  const service = createService({
    db,
    now: () => clock.t,
    randomInt: () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 1 + (seed % 6);
    },
    turnMs: 30000, awayMs: 15000, takeoverMs: 60000
  });
  return { db, clock, service, advance(ms) { clock.t += ms; } };
}
async function makeProfile(w, uid, name) {
  const res = await w.service.claimProfile(uid, { name });
  assert(res.status === 200, 'claim ' + name + ': ' + JSON.stringify(res.body));
  return {
    uid, name,
    playerId: res.body.playerId,
    profileToken: res.body.profileToken,
    creds(extra) {
      return Object.assign(
        { playerId: this.playerId, profileToken: this.profileToken }, extra);
    }
  };
}
async function friendUp(w, a, b) {
  const res = await w.service.friendAdd(a.uid,
    a.creds({ friendCode: b.playerId }));
  assert(res.status === 200, 'friendAdd: ' + JSON.stringify(res.body));
}
const fakePid = (i) => {
  const alpha = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  let n = i;
  for (let k = 0; k < 8; k++) { out += alpha[n % alpha.length]; n = Math.floor(n / alpha.length); }
  return out;
};

async function main() {
  // ---------- social split + legacy migration (M9 minimisation)
  {
    const w = makeWorld();
    const a = await makeProfile(w, 'uid-a', 'Alice');
    const b = await makeProfile(w, 'uid-b', 'Bob');
    await friendUp(w, a, b);
    const pub = await w.db.get('players/' + a.playerId);
    check(!('friends' in pub) && !('blocked' in pub) &&
      !('privacy' in pub) && !('lastSeen' in pub) &&
      !('lastPlayedDay' in pub),
      'public profile carries no social/activity fields');
    const social = await w.db.get('secrets/social/' + a.playerId);
    check(social && social.friends[b.playerId] === true,
      'friends live in server-only secrets/social');
    check(social.privacy.showFriends === true &&
      social.privacy.showBlocked === false &&
      social.privacy.showOnline === true, 'privacy defaults');
    // Legacy shape: friends/blocked back in public node, no social.
    pub.friends = { [b.playerId]: true };
    pub.blocked = { [fakePid(7)]: true };
    pub.lastSeen = w.clock.t;
    await w.db.put('players/' + a.playerId, pub);
    await w.db.remove('secrets/social/' + a.playerId);
    const res = await w.service.claimProfile('uid-a',
      a.creds({ name: 'Alice' }));
    check(res.status === 200 && res.body.profile.friends[b.playerId],
      'legacy friends still read during migration');
    const pub2 = await w.db.get('players/' + a.playerId);
    check(!('friends' in pub2) && !('blocked' in pub2),
      'legacy public social stripped on next profile write');
    const social2 = await w.db.get('secrets/social/' + a.playerId);
    check(social2.friends[b.playerId] && social2.blocked[fakePid(7)],
      'legacy social migrated whole into secrets/social');
  }

  // ---------- privacy enforcement matrix
  {
    const w = makeWorld();
    const a = await makeProfile(w, 'uid-a', 'Alice');
    const b = await makeProfile(w, 'uid-b', 'Bob');
    const c = await makeProfile(w, 'uid-c', 'Carol');
    await friendUp(w, a, b);
    await w.db.put('presence/uid-a', { ts: w.clock.t, pid: a.playerId });
    let view = (await w.service.profileView('uid-c',
      c.creds({ targetId: a.playerId }))).body.profile;
    check(Array.isArray(view.friends) && view.friends.includes(b.playerId),
      'friends visible by default');
    check(view.blocked === undefined, 'blocked hidden by default');
    check(view.online === true, 'online visible by default');
    let res = await w.service.setPrivacy('uid-a',
      a.creds({ showFriends: false, showOnline: false }));
    check(res.status === 200 && res.body.privacy.showFriends === false,
      'set-privacy applies');
    view = (await w.service.profileView('uid-c',
      c.creds({ targetId: a.playerId }))).body.profile;
    check(view.friends === undefined && view.online === undefined,
      'friends+online hidden after toggle off');
    res = await w.service.setPrivacy('uid-a',
      a.creds({ showBlocked: true }));
    view = (await w.service.profileView('uid-c',
      c.creds({ targetId: a.playerId }))).body.profile;
    check(Array.isArray(view.blocked), 'blocked shown only on opt-in');
    view = (await w.service.profileView('uid-a',
      a.creds({ targetId: a.playerId }))).body.profile;
    check(view.privacy && view.friends && view.online !== undefined,
      'own view always complete');
    res = await w.service.setPrivacy('uid-a',
      a.creds({ showFriends: 'yes' }));
    check(res.status === 400, 'non-boolean privacy rejected');
    res = await w.service.setPrivacy('uid-a',
      { playerId: a.playerId, profileToken: 'wrong', showFriends: true });
    check(res.status === 403, 'privacy needs profile token');
    // Blocker invisibility.
    await w.service.blockPlayer('uid-a',
      a.creds({ targetId: c.playerId, block: true }));
    res = await w.service.profileView('uid-c',
      c.creds({ targetId: a.playerId }));
    check(res.status === 404, 'blocked viewer sees player-not-found');
  }

  // ---------- friend/block caps
  {
    const w = makeWorld();
    const a = await makeProfile(w, 'uid-a', 'Alice');
    const b = await makeProfile(w, 'uid-b', 'Bob');
    const friends = {};
    for (let i = 0; i < _community.MAX_FRIENDS; i++) friends[fakePid(i)] = true;
    const social = await w.db.get('secrets/social/' + a.playerId);
    social.friends = friends;
    await w.db.put('secrets/social/' + a.playerId, social);
    let res = await w.service.friendAdd('uid-a',
      a.creds({ friendCode: b.playerId }));
    check(res.status === 409 && res.body.code === 'friend_list_full',
      'friend cap enforced');
    const blocked = {};
    for (let i = 0; i < _community.MAX_BLOCKED; i++) blocked[fakePid(1000 + i)] = true;
    social.blocked = blocked;
    await w.db.put('secrets/social/' + a.playerId, social);
    res = await w.service.blockPlayer('uid-a',
      a.creds({ targetId: b.playerId, block: true }));
    check(res.status === 409 && res.body.code === 'block_list_full',
      'block cap enforced');
    res = await w.service.blockPlayer('uid-a',
      a.creds({ targetId: a.playerId, block: true }));
    check(res.status === 400, 'self-block rejected');
  }

  // ---------- invite flooding
  {
    const w = makeWorld();
    const a = await makeProfile(w, 'uid-a', 'Alice');
    const b = await makeProfile(w, 'uid-b', 'Bob');
    await friendUp(w, a, b);
    const rooms = [];
    for (let i = 0; i < 4; i++) {
      const created = await w.service.createRoom('uid-a',
        a.creds({ name: 'Alice' }));
      assert(created.status === 200, JSON.stringify(created.body));
      rooms.push(created.body.roomId);
    }
    let first = await w.service.inviteFriend('uid-a',
      a.creds({ friendId: b.playerId, roomId: rooms[0] }));
    check(first.status === 200, 'invite ok');
    const again = await w.service.inviteFriend('uid-a',
      a.creds({ friendId: b.playerId, roomId: rooms[0] }));
    check(again.body.inviteId === first.body.inviteId &&
      again.body.refreshed === true, 'same sender+room deduped/refresh');
    await w.service.inviteFriend('uid-a',
      a.creds({ friendId: b.playerId, roomId: rooms[1] }));
    await w.service.inviteFriend('uid-a',
      a.creds({ friendId: b.playerId, roomId: rooms[2] }));
    const fourth = await w.service.inviteFriend('uid-a',
      a.creds({ friendId: b.playerId, roomId: rooms[3] }));
    check(fourth.status === 429 && fourth.body.code === 'invite_limit',
      'per-sender invite cap');
    // Expiry: after TTL the inbox purges on read.
    w.advance(_community.INVITE_TTL_MS + 1000);
    const list = await w.service.listInvites('uid-b', b.creds({}));
    check(list.body.invites.length === 0, 'expired invites pruned');
    // Inbox cap.
    const inbox = {};
    for (let i = 0; i < _community.MAX_PENDING_INVITES; i++) {
      inbox['inv' + i] = {
        fromPid: fakePid(2000 + i), fromName: 'X', roomId: rooms[0],
        ts: w.clock.t, expires: w.clock.t + 60000
      };
    }
    await w.db.put('invites/' + b.playerId, inbox);
    const capped = await w.service.inviteFriend('uid-a',
      a.creds({ friendId: b.playerId, roomId: rooms[0] }));
    check(capped.status === 429, 'inbox cap enforced');
    // Block purges pending invites + refuses new ones.
    await w.db.remove('invites/' + b.playerId);
    await w.service.inviteFriend('uid-a',
      a.creds({ friendId: b.playerId, roomId: rooms[0] }));
    await w.service.blockPlayer('uid-b',
      b.creds({ targetId: a.playerId, block: true }));
    const after = await w.service.listInvites('uid-b', b.creds({}));
    check(after.body.invites.length === 0,
      'block purges pending invites');
    const refused = await w.service.inviteFriend('uid-a',
      a.creds({ friendId: b.playerId, roomId: rooms[0] }));
    check(refused.status === 403, 'blocked sender cannot invite');
  }

  // ---------- DM flooding / retention
  {
    const w = makeWorld();
    const a = await makeProfile(w, 'uid-a', 'Alice');
    const b = await makeProfile(w, 'uid-b', 'Bob');
    const c = await makeProfile(w, 'uid-c', 'Carol');
    await friendUp(w, a, b);
    let res = await w.service.sendDm('uid-c',
      c.creds({ friendId: a.playerId, text: 'hi stranger' }));
    check(res.status === 403, 'DM strangers refused (block evasion limit)');
    res = await w.service.sendDm('uid-a',
      a.creds({ friendId: b.playerId, text: 'hello' }));
    check(res.status === 200, 'DM ok');
    res = await w.service.sendDm('uid-a',
      a.creds({ friendId: b.playerId, text: 'hello' }));
    check(res.body.deduped === true, 'identical DM deduped');
    res = await w.service.sendDm('uid-a',
      a.creds({ friendId: b.playerId, text: 'spam spam' }));
    check(res.status === 429, 'DM slow mode');
    w.advance(_community.DM_SLOW_MS + 1);
    res = await w.service.sendDm('uid-a',
      a.creds({ friendId: b.playerId, text: 'second' }));
    check(res.status === 200, 'DM after slow mode ok');
    // Retention: seed an ancient message, read filters it out.
    const key = [a.playerId, b.playerId].sort().join('_');
    const raw = await w.db.get('dms/' + key);
    raw.messages.unshift({
      fromPid: a.playerId, name: 'Alice', text: 'ancient',
      ts: w.clock.t - _community.DM_MAX_AGE_MS - 1000
    });
    await w.db.put('dms/' + key, raw);
    const got = await w.service.getDms('uid-b',
      b.creds({ friendId: a.playerId }));
    check(!got.body.messages.some((m) => m.text === 'ancient'),
      'DM retention prunes >90 days');
    check(got.body.messages.length <= _community.DM_CAP, 'DM cap');
  }

  // ---------- lobby chat load simulation + retention/dedupe
  {
    const w = makeWorld();
    const posters = [];
    for (let i = 0; i < 25; i++) {
      posters.push(await makeProfile(w, 'uid-p' + i, 'Poster' + i));
    }
    // Seed one ancient message that retention must prune.
    await w.db.put('lobbyChat', {
      messages: [{
        id: 'old', pid: posters[0].playerId, name: 'Poster0',
        flag: '', level: 1, text: 'ancient',
        ts: w.clock.t - _community.LOBBY_CHAT_MAX_AGE_MS - 1000
      }]
    });
    for (let i = 0; i < 500; i++) {
      const p = posters[i % posters.length];
      w.advance(3100); // respect per-profile slow mode
      const res = await w.service.lobbyChat(p.uid,
        p.creds({ text: 'load message ' + i }));
      assert(res.status === 200, 'lobby load ' + i + ': ' +
        JSON.stringify(res.body));
    }
    const lobby = await w.db.get('lobbyChat');
    check(lobby.messages.length === _community.LOBBY_CHAT_CAP,
      'lobby history capped at 50 under load');
    check(!lobby.messages.some((m) => m.text === 'ancient'),
      'lobby retention prunes >24 h');
    check(lobby.messages[lobby.messages.length - 1].text ===
      'load message 499', 'newest lobby message retained');
    // Identical-text dedupe inside 10 min.
    const p = posters[0];
    w.advance(3100);
    await w.service.lobbyChat(p.uid, p.creds({ text: 'same words' }));
    w.advance(3100);
    await w.service.lobbyChat(p.uid, p.creds({ text: 'same words' }));
    const lobby2 = await w.db.get('lobbyChat');
    check(lobby2.messages.filter((m) => m.text === 'same words')
      .length === 1, 'lobby identical-text dedupe retained');
  }

  // ---------- reports: dedupe, daily cap, tiers, muted surfaces
  {
    const w = makeWorld();
    const target = await makeProfile(w, 'uid-t', 'Target');
    const friend = await makeProfile(w, 'uid-f', 'Friend');
    await friendUp(w, target, friend);
    const reporters = [];
    for (let i = 0; i < 3; i++) {
      reporters.push(await makeProfile(w, 'uid-r' + i, 'Reporter' + i));
    }
    let res = await w.service.reportPlayer('uid-r0',
      reporters[0].creds({ targetId: target.playerId, reason: 'abuse' }));
    check(res.body.action === 'recorded', 'first report recorded');
    res = await w.service.reportPlayer('uid-r0',
      reporters[0].creds({ targetId: target.playerId, reason: 'spam' }));
    check(res.body.duplicate === true,
      'same reporter+target deduped 24 h (no brigading by one)');
    await w.service.reportPlayer('uid-r1',
      reporters[1].creds({ targetId: target.playerId, reason: 'abuse' }));
    res = await w.service.reportPlayer('uid-r2',
      reporters[2].creds({ targetId: target.playerId, reason: 'abuse' }));
    check(res.body.action === 'chat-restricted',
      '3 distinct reporters trip tier 1 + reporter feedback');
    const queue = await w.db.get('reports');
    check(Object.keys(queue).length === 3 &&
      Object.values(queue).every((r) => r.status === 'new'),
      'server-only queue holds deduped reports with status');
    const mod = await w.db.get('secrets/moderation/targets/' +
      target.playerId);
    check(mod.muteUntil > w.clock.t &&
      mod.reports.every((r) => /^[a-f0-9]{32}$/.test(r.from)),
      'mute set; reporter identity hashed');
    // Muted on every chat surface.
    res = await w.service.lobbyChat('uid-t',
      target.creds({ text: 'hello lobby' }));
    check(res.status === 403 && res.body.code === 'chat_muted' &&
      res.body.muteUntil > w.clock.t, 'muted: lobby chat refused');
    res = await w.service.sendDm('uid-t',
      target.creds({ friendId: friend.playerId, text: 'hi' }));
    check(res.status === 403 && res.body.code === 'chat_muted',
      'muted: DM refused');
    const created = await w.service.createRoom('uid-t',
      target.creds({ name: 'Target' }));
    res = await w.service.chat('uid-t',
      { roomId: created.body.roomId, text: 'room hello' });
    check(res.status === 403 && res.body.code === 'chat_muted',
      'muted: room chat refused');
    // Game itself never blocked; mute expires automatically.
    w.advance(61 * 60 * 1000);
    res = await w.service.lobbyChat('uid-t',
      target.creds({ text: 'back again' }));
    check(res.status === 200, 'mute expires automatically (appeal path)');
    // Self/invalid reports + daily cap.
    res = await w.service.reportPlayer('uid-r0',
      reporters[0].creds({ targetId: reporters[0].playerId, reason: 'abuse' }));
    check(res.status === 400, 'self-report rejected');
    const spammer = await makeProfile(w, 'uid-s', 'Spammer');
    for (let i = 0; i < _community.REPORT_DAILY_CAP; i++) {
      const victim = await makeProfile(w, 'uid-v' + i, 'Victim' + i);
      const r = await w.service.reportPlayer('uid-s',
        spammer.creds({ targetId: victim.playerId, reason: 'other' }));
      assert(r.status === 200, 'report ' + i);
    }
    res = await w.service.reportPlayer('uid-s',
      spammer.creds({ targetId: target.playerId, reason: 'other' }));
    check(res.status === 429, 'reporter daily cap');
  }

  // ---------- block consistency: join / spectate / quick match
  {
    const w = makeWorld();
    const a = await makeProfile(w, 'uid-a', 'Alice');
    const b = await makeProfile(w, 'uid-b', 'Bob');
    const created = await w.service.createRoom('uid-a',
      a.creds({ name: 'Alice' }));
    const roomId = created.body.roomId;
    await w.service.blockPlayer('uid-a',
      a.creds({ targetId: b.playerId, block: true }));
    let res = await w.service.joinRoom('uid-b',
      b.creds({ roomId, name: 'Bob' }));
    check(res.status === 403 && res.body.code === 'blocked_room',
      'blocked player cannot join blocker room (generic)');
    res = await w.service.spectateJoin('uid-b',
      b.creds({ roomId, name: 'Bob' }));
    check(res.status === 403 && res.body.code === 'blocked_room',
      'blocked player cannot spectate blocker room');
    res = await w.service.quickMatch('uid-b', b.creds({ name: 'Bob' }));
    check(!res.body.roomId || res.body.roomId !== roomId,
      'quick match never seats block relationship together');
    // Reverse direction: blocker cannot join blocked player's room.
    const created2 = await w.service.createRoom('uid-b',
      b.creds({ name: 'Bob' }));
    res = await w.service.joinRoom('uid-a',
      a.creds({ roomId: created2.body.roomId, name: 'Alice' }));
    check(res.status === 403 && res.body.code === 'blocked_room',
      'blocker cannot join blocked player room either');
    // Guest without profile: documented residual, still joinable.
    res = await w.service.joinRoom('uid-guest', { roomId, name: 'Guest' });
    check(res.status === 200, 'guest join unchanged (documented limit)');
  }

  // ---------- room chat shape, host mute seat-keyed, dice seat
  {
    const w = makeWorld();
    const a = await makeProfile(w, 'uid-a', 'Alice');
    const created = await w.service.createRoom('uid-a',
      a.creds({ name: 'Alice' }));
    const roomId = created.body.roomId;
    await w.service.joinRoom('uid-b', { roomId, name: 'Bob' });
    let res = await w.service.chat('uid-a', { roomId, text: 'hi all' });
    check(res.status === 200, 'room chat ok');
    res = await w.service.chat('uid-a', { roomId, text: 'spam' });
    check(res.status === 429, 'room chat slow mode');
    let room = await w.db.get('rooms/' + roomId);
    const entry = room.chat[room.chat.length - 1];
    check(entry.pid === a.playerId && !('uid' in entry),
      'room chat carries pid, never uid');
    res = await w.service.hostMute('uid-a',
      { roomId, seat: 1, muted: true });
    check(res.status === 200, 'host mute ok');
    room = await w.db.get('rooms/' + roomId);
    check(room.muted && room.muted['1'] === true &&
      !Object.keys(room.muted).some((k) => k.includes('uid')),
      'host mute keyed by seat, not uid');
    w.advance(1300);
    res = await w.service.chat('uid-b', { roomId, text: 'muted?' });
    check(res.status === 403, 'host-muted seat cannot chat');
    await w.service.startGame('uid-a', { roomId });
    res = await w.service.roll('uid-a', { roomId });
    check(res.status === 200, 'roll ok');
    room = await w.db.get('rooms/' + roomId);
    check(room.state.dice.by === 0,
      'dice roller is seat index, not uid');
  }

  // ---------- static guards: round-9 + SRI/CSP/rules/i18n
  {
    const index = read('index.html');
    check((index.match(/data-team-pref/g) || []).length === 4,
      'all 4 team checkboxes share the preference hook');
    const main = read('js/main.js');
    check(main.includes('syncTeamPreference') &&
      main.includes("querySelectorAll('[data-team-pref]')"),
      'shared team preference sync wired');
    check(main.includes("vsHintTeam"), 'team-aware offline hint wired');
    const i18n = read('js/i18n.js');
    check((i18n.match(/vsHintTeam:/g) || []).length === 9,
      'vsHintTeam in all 9 languages');
    for (const key of ['privacyShowFriends', 'privacyShowBlocked',
      'privacyShowOnline', 'errChatMuted', 'errBlockedRoom',
      'reportActionTaken']) {
      check((i18n.match(new RegExp(key + ':', 'g')) || []).length === 9,
        key + ' ×9');
    }
    const css = read('css/style.css');
    check(/\[dir="rtl"\] \.semantic-board \{[^}]*left: calc\(10px/.test(css),
      'board-controls physical-left in RTL (Roll stays clear)');
    const hudBlocks = css.match(/\.hud-actions \{[^}]*\}/g) || [];
    check(hudBlocks.length >= 3 &&
      hudBlocks.every((b) => !b.includes('inset-inline')),
      'hud-actions physical right in every breakpoint/direction');
    check((index.match(/integrity="sha384-/g) || []).length === 3,
      'SRI on all 3 external Firebase scripts');
    const vercel = JSON.parse(read('vercel.json'));
    const csp = vercel.headers[0].headers
      .find((h) => h.key === 'Content-Security-Policy').value;
    check(csp.includes("worker-src 'self'") &&
      csp.includes("object-src 'none'"), 'CSP audit locks present');
    check(vercel.rewrites.length === 37, '37 action rewrites (v3.0.0: +match-history, replay-get, client-error, health)');
    const rules = JSON.parse(read('database.rules.json'));
    check(rules.rules.presence.$uid['.validate']
      .includes("hasChildren(['ts'])"),
      'presence validate ts-only (name minimised away)');
    check(rules.rules.secrets['.read'].includes('auth.uid'),
      'secrets/social server-only by rules');
    const community = read('js/community.js');
    check(community.includes("set-privacy") &&
      community.includes("profile-view"),
      'privacy UI + profile view wired client-side');
    const net = read('js/net.js');
    check(net.includes('profile.showOnline !== false'),
      'presence pid follows online toggle');
  }

  console.log('community-security: ' + checks + ' checks passed');
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
