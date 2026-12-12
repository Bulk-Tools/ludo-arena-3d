// Ludo Arena 3D — multiplayer session flow test.
// Plain Node, no framework: node tests/net-flow.test.js
// One shared memoryTransport simulates Firebase for 4 sessions
// (3 humans + 1 spectator), with a manually advanced fake scheduler,
// fake clock and seeded dice, so the run is fully deterministic.
"use strict";

const fs = require("fs");
const path = require("path");
const rules = require("../js/ludo-rules.js");
const bot = require("../js/bot.js");
const Net = require("../js/net.js");

let checks = 0;
let failures = 0;
function check(cond, label) {
  checks++;
  if (cond) {
    console.log("ok - " + label);
  } else {
    failures++;
    console.error("FAIL - " + label);
  }
}
function checkEq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  check(a === e, label + (a === e ? "" : " (got " + a + ", want " + e + ")"));
}

// ------------------------------------------------------------- fake time
let fakeNow = 1700000000000;
const timers = new Map();
let nextTimerId = 1;
const scheduler = {
  setTimeout(fn, ms) {
    const id = nextTimerId++;
    timers.set(id, { at: fakeNow + Math.max(0, ms), fn, interval: 0 });
    return id;
  },
  clearTimeout(id) { timers.delete(id); },
  setInterval(fn, ms) {
    const id = nextTimerId++;
    timers.set(id, { at: fakeNow + Math.max(1, ms), fn, interval: Math.max(1, ms) });
    return id;
  },
  clearInterval(id) { timers.delete(id); },
  advance(ms) {
    const target = fakeNow + ms;
    let guard = 0;
    for (;;) {
      let bestId = null;
      let best = null;
      for (const [id, t] of timers) {
        if (t.at <= target && (best === null || t.at < best.at)) {
          best = t;
          bestId = id;
        }
      }
      if (best === null) break;
      if (++guard > 200000) throw new Error("fake scheduler runaway");
      fakeNow = best.at;
      if (best.interval) best.at += best.interval;
      else timers.delete(bestId);
      best.fn();
    }
    fakeNow = target;
  }
};

function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function flush(n) {
  for (let i = 0; i < (n || 4); i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function main() {
  // ------------------------------------------------ transport unit checks
  const t2 = Net.memoryTransport();
  const seen = [];
  const unsub = t2.onValue("a/b", (v) => seen.push(v));
  await t2.set("a/b", { x: 1 });
  await flush(2);
  checkEq(seen, [null, { x: 1 }], "memory onValue: immediate + change");
  await t2.update("a/b", { y: 2, x: null });
  checkEq(await t2.get("a/b"), { y: 2 }, "memory update: merge + null deletes");
  const abort = await t2.transaction("a/b", () => undefined);
  check(abort.committed === false && abort.value.y === 2, "memory transaction abort");
  const commit = await t2.transaction("a/b", (cur) => ({ y: cur.y + 1 }));
  check(commit.committed === true && commit.value.y === 3, "memory transaction commit");
  const copy = await t2.get("a/b");
  copy.y = 999;
  check((await t2.get("a/b")).y === 3, "memory transport deep-clones reads");
  unsub();
  await t2.set("presence/zz", { name: "Zed", ts: 1 });
  t2.onDisconnectRemove("presence/zz");
  await t2._simulateDisconnect("zz");
  check((await t2.get("presence/zz")) === null, "memory _simulateDisconnect removes presence");

  // Server-authoritative design: there is deliberately no client
  // transport that can write rooms — online play goes through
  // createOnlineSession intents only.
  check(typeof Net.createOnlineSession === "function" &&
        Net.firebaseTransport === undefined,
    "no client room-write transport exists (server-authoritative)");
  const cfgText = fs.readFileSync(path.join(__dirname, "..", "js", "firebase-config.js"), "utf8");
  check(cfgText.includes("FIREBASE_CONFIG") && cfgText.includes("FIREBASE_CONFIGURED") &&
        cfgText.includes("apiKey") && cfgText.includes("databaseURL"),
    "firebase-config.js defines FIREBASE_CONFIG + FIREBASE_CONFIGURED");

  // ------------------------------------------------------------ sessions
  const transport = Net.memoryTransport();
  function makeSession(uid, name, seed) {
    return Net.createSession(transport, {
      uid, name, rules, bot, scheduler,
      random: makeRng(seed),
      now: () => fakeNow,
      turnMs: 30000,
      botDelayMs: [700, 1200],
      heartbeatMs: 30000,
      awayMs: 15000,
      takeoverMs: 60000
    });
  }
  const A = makeSession("uid-alice", "Alice", 101);
  const B = makeSession("uid-bob", "Bob", 202);
  const C = makeSession("uid-carol", "Carol", 303);
  const D = makeSession("uid-dana", "Dana", 404); // spectator throughout

  const onlineCounts = [];
  A.onOnline((n) => onlineCounts.push(n));
  await Promise.all([A.joinPresence(), B.joinPresence(), C.joinPresence(), D.joinPresence()]);
  await flush();
  check(A.onlineCount() === 4, "online count is 4 after all joinPresence");
  check(onlineCounts[onlineCounts.length - 1] === 4, "onOnline reported 4");

  let roomSummaries = [];
  const unsubList = A.listRooms((rooms) => { roomSummaries = rooms; });
  await flush();
  checkEq(roomSummaries, [], "listRooms starts empty");

  const roomId = await A.createRoom("Arena Test");
  await flush();
  check(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/.test(roomId),
    "room id is a 6-char unambiguous code: " + roomId);
  checkEq(A.role(), { seat: 0, spectator: false, host: true }, "creator is host at seat 0");
  check(A.room().status === "waiting" && A.room().seats[0].ready === true,
    "new room waiting, host ready");
  check(A.room().log.some((l) => l && l.e === "roomCreated"), "log has roomCreated event");
  check(roomSummaries.length === 1 && roomSummaries[0].id === roomId &&
        roomSummaries[0].spectatorCount === 0, "listRooms shows the new room");
  unsubList();

  const roleB = await B.joinRoom(roomId);
  await flush();
  check(roleB.seat === 1 && !roleB.spectator && !roleB.host, "B joined at seat 1");
  await B.setReady(true);
  await flush();
  check(A.room().seats[1].ready === true, "B ready flag visible to host");

  const roleD = await D.spectateRoom(roomId);
  await flush();
  check(roleD.spectator === true && roleD.seat === null, "D spectates");
  check(A.room().spectatorCount === 1, "spectator count 1");

  const roleC1 = await C.spectateRoom(roomId);
  await flush();
  check(roleC1.spectator === true && A.room().spectatorCount === 2,
    "C spectates first (count 2)");
  await C.leaveRoom();
  await flush();
  check(A.room().spectatorCount === 1, "C leaves spectate (count back to 1)");
  const roleC = await C.joinRoom(roomId);
  await flush();
  check(roleC.seat === 2, "C joins as player at seat 2");
  await C.setReady(true);

  check((await A.addBot(3)) === true, "host adds bot at seat 3");
  await flush();
  const botSeat = A.room().seats[3];
  check(botSeat.bot === true && botSeat.ready === true &&
        botSeat.uid === "bot-3-" + roomId &&
        botSeat.name === rules.COLORS[3] + " Bot",
    "bot seat shape: " + JSON.stringify(botSeat));
  check((await A.addBot(3)) === false, "addBot on occupied seat refused");
  check((await B.addBot(3)) === false, "addBot by non-host refused");

  // Spectator-side invariant tracking for the whole game.
  let movesCompleted = 0;
  let prevSeq = null;
  const seenSeqs = [];
  const violations = [];
  D.onRoom((room) => {
    if (!room || !room.state) return;
    const st = room.state;
    if (!room.seats[st.turn]) violations.push("turn is empty seat " + st.turn);
    if (st.dice && st.dice.seq !== st.moveSeq) {
      violations.push("dice.seq " + st.dice.seq + " != moveSeq " + st.moveSeq);
    }
    if (room.log.length > 30) violations.push("log over 30");
    const shapeOk = Array.isArray(st.pieces) && st.pieces.length === 4 &&
      st.pieces.every((row) => Array.isArray(row) && row.length === 4 &&
        row.every((p) => Number.isInteger(p) && p >= -1 && p <= 56));
    if (!shapeOk) violations.push("pieces shape " + JSON.stringify(st.pieces));
    if (prevSeq === null) {
      prevSeq = st.moveSeq;
      seenSeqs.push(st.moveSeq);
    } else if (st.moveSeq !== prevSeq) {
      if (st.moveSeq !== prevSeq + 1) {
        violations.push("moveSeq jumped " + prevSeq + " -> " + st.moveSeq);
      }
      if (st.lastMove && st.lastMove.piece >= 0) movesCompleted++;
      prevSeq = st.moveSeq;
      seenSeqs.push(st.moveSeq);
    }
  });

  check((await A.startGame()) === true, "host starts the game");
  await flush();
  check(A.room().status === "playing" && A.room().state.turn === 0 &&
        A.room().state.moveSeq === 0 && A.room().state.dice === null,
    "game playing, turn seat 0, moveSeq 0");
  checkEq(A.room().state.pieces,
    [[-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]],
    "all pieces in base at start");
  check(A.room().log.some((l) => l && l.e === "gameStarted"), "log has gameStarted event");

  // ------------------------------------------------------------- autoplay
  const humanRng = makeRng(999);
  let activeHumans = [A, B, C];
  async function humanAct() {
    for (const s of activeHumans) {
      const room = s.room();
      const role = s.role();
      if (!room || room.status !== "playing" || !room.state || role.seat === null) continue;
      const seat = room.seats[role.seat];
      if (!seat || seat.bot || seat.uid !== s.uid) continue;
      if (room.state.turn !== role.seat || room.state.winner !== null) continue;
      if (!room.state.dice) {
        await s.roll();
      } else {
        const legal = rules.legalMoves(room.state.pieces, role.seat, room.state.dice.value);
        if (legal.length) {
          const mv = bot.chooseMove(room.state.pieces, role.seat,
            room.state.dice.value, legal, humanRng);
          if (mv) await s.move(mv.piece);
        }
      }
      await flush(2);
    }
  }
  async function playUntil(predicate, label, maxSteps) {
    for (let step = 0; step < (maxSteps || 4000); step++) {
      await flush(2);
      if (predicate()) return true;
      await humanAct();
      scheduler.advance(200);
      await flush(2);
      if (predicate()) return true;
    }
    check(false, "playUntil timed out: " + label);
    return false;
  }
  function piecesOf(s) { return JSON.stringify(s.room().state.pieces); }

  await playUntil(() => movesCompleted >= 12, "12 moves");
  await flush(10);
  check(movesCompleted >= 12, "at least 12 moves completed (" + movesCompleted + ")");
  check(piecesOf(A) === piecesOf(B) && piecesOf(B) === piecesOf(C) &&
        piecesOf(C) === piecesOf(D),
    "pieces identical across all 4 sessions at quiescence");
  check(A.room().state.moveSeq === D.room().state.moveSeq,
    "spectator moveSeq matches host (" + D.room().state.moveSeq + ")");

  // ------------------------------------------------- host leaves mid-game
  const movesAtLeave = movesCompleted;
  await A.leaveRoom();
  await flush();
  check(A.role().seat === null, "A role cleared after leaveRoom");
  check(B.room().host === B.uid && B.role().host === true,
    "host migrated A -> B on leave");
  check(B.room().seats[0].bot === true && B.room().seats[0].uid === A.uid,
    "A's seat converted to bot, game continues");
  activeHumans = [B, C];
  await playUntil(() => movesCompleted >= movesAtLeave + 4, "4 moves after host leave");
  await flush(10);
  check(movesCompleted >= movesAtLeave + 4,
    "game continued 4 more moves after host leave (" + movesCompleted + ")");
  check(piecesOf(B) === piecesOf(C) && piecesOf(C) === piecesOf(D),
    "pieces identical across B/C/D after host leave");

  // ---------------------------------------------- B crashes, bot takeover
  B._crash(); // timers/listeners stop, nothing written
  await transport._dropPresence(B.uid); // Firebase onDisconnect equivalent
  await flush();
  check(C.onlineCount() === 3, "online count drops to 3 after B crash");
  activeHumans = [C];
  await playUntil(
    () => C.room() && C.room().seats[1] && C.room().seats[1].bot === true,
    "B seat bot takeover", 3000);
  await flush();
  check(C.room().seats[1].bot === true, "B's seat became bot after takeoverMs");
  check(C.room().host === C.uid && C.role().host === true,
    "host migrated B -> C after awayMs");
  const movesAtTakeover = movesCompleted;
  await playUntil(() => movesCompleted >= movesAtTakeover + 4, "4 moves after takeover");
  check(movesCompleted >= movesAtTakeover + 4,
    "game still progresses with 3 bot seats (" + movesCompleted + " moves)");

  // ------------------------------------------------------------ B rejoins
  const B2 = makeSession(B.uid, "Bob", 555);
  await B2.joinPresence();
  const roleB2 = await B2.joinRoom(roomId);
  await flush();
  check(roleB2.seat === 1 && roleB2.spectator === false, "B rejoins and reclaims seat 1");
  check(C.room().seats[1].bot === false, "reclaimed seat bot flag cleared");
  check(C.room().host === C.uid, "host stays C after B rejoins");
  activeHumans = [B2, C];
  const movesAtRejoin = movesCompleted;
  await playUntil(() => movesCompleted >= movesAtRejoin + 2, "2 moves after rejoin");
  await flush(10);
  check(movesCompleted >= movesAtRejoin + 2, "game progresses after rejoin");
  check(piecesOf(B2) === piecesOf(C) && piecesOf(C) === piecesOf(D),
    "pieces identical across B2/C/D at end");
  checkEq(violations, [], "no state invariant violations seen by spectator");
  check(seenSeqs[seenSeqs.length - 1] === D.room().state.moveSeq &&
        seenSeqs.length === D.room().state.moveSeq + 1,
    "spectator observed every moveSeq 0.." + D.room().state.moveSeq);
  check(D.room().log.length <= 30, "log capped at 30 (" + D.room().log.length + ")");

  // ------------------------------------------------------------- quickMatch
  const G = makeSession("uid-gina", "Gina", 606);
  const H = makeSession("uid-hugo", "Hugo", 707);
  await Promise.all([G.joinPresence(), H.joinPresence()]);
  await flush();
  const gRoom = await G.createRoom("Quick Room");
  await flush();
  const hRoom = await H.quickMatch();
  await flush();
  check(hRoom === gRoom && H.role().seat === 1,
    "quickMatch joins existing waiting room at seat 1");
  await H.leaveRoom();
  await G.leaveRoom();
  await flush();
  check((await transport.get("rooms/" + gRoom)) === null,
    "waiting room deleted when host leaves with no humans left");

  const I = makeSession("uid-ivy", "Ivy", 808);
  await I.joinPresence();
  await flush();
  const iRoom = await I.quickMatch();
  await flush();
  check(iRoom !== gRoom && iRoom !== roomId && I.role().seat === 0 &&
        I.role().host === true && I.room().status === "waiting",
    "quickMatch creates a room when none is waiting");

  await Promise.all([A.destroy(), B2.destroy(), C.destroy(), D.destroy(),
    G.destroy(), H.destroy(), I.destroy()]);
  await flush();

  console.log("\n" + checks + " checks, " + failures + " failures, " +
    movesCompleted + " piece moves played, final moveSeq " +
    (seenSeqs.length ? seenSeqs[seenSeqs.length - 1] : "?"));
  if (failures > 0) process.exit(1);
  console.log("ALL PASS");
}

main().catch((err) => {
  console.error("TEST ERROR:", err && err.stack || err);
  process.exit(1);
});
