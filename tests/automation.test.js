/*
 * automation.test.js — v3.1.0 easy gameplay (Saud 12 Dec 20:12):
 * auto-move/auto-roll decisions, tap correction, dice randomness
 * (rejection sampling + chi-square), Pakistani/Urdu rules audit,
 * and static guards for leave-confirm / safe PWA update / landing
 * connecting state / need-based tick.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const Automation = require('../js/core/automation.js');
const DiceRandom = require('../js/core/dice-random.js');
const Settings = require('../js/core/settings.js');
const G = require('../js/core/board-geometry.js');
const Rules = require('../js/ludo-rules.js');
const Service = require('../api/_lib/game-service.js');
const I18N = require('../js/i18n.js');

let checks = 0, failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) { failures++; console.error('FAIL:', label); }
}
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const move = (piece, from, to, extra) => Object.assign({
  seat: 0, piece, from, to, captures: [],
  leavesBase: from === -1, reachesHome: to === 56
}, extra || {});

/* ---- auto-move: one real choice only ---- */
check(Automation.chooseAutoMove([]) === null, 'no legal move: no auto-move');
check(Automation.chooseAutoMove([move(2, 10, 13)]).piece === 2,
  'single legal move auto-plays');
check(Automation.chooseAutoMove([
  move(0, -1, 0), move(1, -1, 0), move(2, -1, 0), move(3, -1, 0)
]).piece === 0, 'roll 6 with only base pieces: auto-pick first base piece');
check(Automation.chooseAutoMove([
  move(0, 10, 16), move(1, 10, 16)
]).piece === 0, 'stacked identical outcome auto-plays');
check(Automation.chooseAutoMove([
  move(0, -1, 0), move(1, 10, 16)
]) === null, 'base vs track on a 6 is a real choice: no auto-move');
check(Automation.chooseAutoMove([
  move(0, 10, 13), move(1, 20, 23)
]) === null, 'two different moves: no auto-move');
check(Automation.chooseAutoMove([
  move(0, 10, 13, { captures: [{ seat: 1, piece: 0 }] }),
  move(1, 10, 13)
]) === null, 'capture vs plain from same square is a real choice');

/* ---- settings defaults ---- */
{
  const d = Settings.defaults(false);
  check(d.v === 4 && d.autoMove === true && d.autoRollOffline === true &&
    d.autoRollOnline === false && d.haptics === true,
    'automation defaults: move on, roll offline on / online off, haptics on');
  const migrated = Settings.migrate({ v: 3, boardStyle: '3d' }, false);
  check(migrated.boardStyle === '3d' && migrated.autoMove === true &&
    migrated.autoRollOnline === false, 'v3 settings migrate with automation');
  check(Settings.migrate({ autoMove: 'yes' }, false).autoMove === true,
    'corrupt autoMove falls back to default');
  check(Automation.shouldAutoRoll(d, 'local') === true &&
    Automation.shouldAutoRoll(d, 'online') === false,
    'shouldAutoRoll honours offline/online split');
}

/* ---- tap correction ---- */
{
  const pieces = [[10, -1, -1, -1], [-1, -1, -1, -1],
    [-1, -1, -1, -1], [-1, -1, -1, -1]];
  const cell = G.gridPosFor(0, 10, 0);
  const near = G.nearestLegalTap(pieces, cell[0] + 0.8, cell[1],
    new Set([0]));
  check(near && near.seat === 0 && near.piece === 0,
    'nearest legal pawn within generous radius is corrected');
  check(G.nearestLegalTap(pieces, cell[0] + 1.2, cell[1],
    new Set([0])) === null, 'far tap is not forced onto a pawn');
  check(G.nearestLegalTap(pieces, cell[0], cell[1], new Set()) === null,
    'no highlighted pawn: no correction');
}

/* ---- dice randomness ---- */
{
  const bytes = [255, 254, 253, 252, 251, 0, 5, 6];
  check(DiceRandom.rollDie(() => bytes.shift()) === 6,
    'bytes 252..255 rejected, 251 -> 6 (no modulo bias)');
  check(DiceRandom.rollDie(() => bytes.shift()) === 1, 'byte 0 -> 1');
  check(DiceRandom.rollDie(() => bytes.shift()) === 6, 'byte 5 -> 6');
  check(DiceRandom.rollDie(() => bytes.shift()) === 1, 'byte 6 -> 1');

  function chiSquare(roll, n, label) {
    const counts = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < n; i++) {
      const v = roll();
      if (!(v >= 1 && v <= 6)) { check(false, label + ' face in 1..6'); return; }
      counts[v - 1]++;
    }
    const expected = n / 6;
    const chi2 = counts.reduce((sum, c) =>
      sum + ((c - expected) * (c - expected)) / expected, 0);
    // df=5; 25 is far in the tail (p<0.001) so this is not flaky,
    // while a biased/predictable generator fails loudly.
    check(chi2 < 25, label + ' distribution chi2=' + chi2.toFixed(2) +
      ' counts=' + counts.join(','));
  }
  chiSquare(() => DiceRandom.rollDie(), 60000, 'offline crypto dice');
  chiSquare(() => Service._rollDice(), 60000, 'server crypto.randomInt dice');

  const service = read('api/_lib/game-service.js');
  check(service.includes('crypto.randomInt(1, 7)'),
    'server dice use crypto.randomInt(1, 7), fresh entropy per roll');
  const net = read('js/net.js');
  check(net.includes('diceRandom.rollDie()'),
    'offline dice use crypto rejection sampling in production');
}

/* ---- Pakistani/Urdu general rules audit ---- */
{
  const base = [[-1, -1, -1, -1], [-1, -1, -1, -1],
    [-1, -1, -1, -1], [-1, -1, -1, -1]];
  check(Rules.legalMoves(base, 0, 5).length === 0,
    'rule: piece opens only on 6');
  check(Rules.legalMoves(base, 0, 6).length === 4,
    'rule: 6 opens a base piece');
  // Capture sends home (Red 9+3=12 abs12, Yellow rel38 abs12).
  const capPieces = [[9, -1, -1, -1], [-1, -1, -1, -1],
    [38, -1, -1, -1], [-1, -1, -1, -1]];
  const cap = Rules.legalMoves(capPieces, 0, 3)
    .find((m) => m.piece === 0);
  check(cap && cap.captures.length === 1 &&
    Rules.applyMove(capPieces, 0, cap)[2][0] === -1,
    'rule: capture sends opponent home');
  check(Rules.extraTurnEarned(6, null) &&
    Rules.extraTurnEarned(3, cap) &&
    Rules.extraTurnEarned(2, move(0, 54, 56)),
    'rule: extra turn on 6 / capture / reaching home');
  // Safe star + start, blockade cannot be crossed or captured,
  // exact finish, home column private — covered in rules.test.js;
  // assert the audit surface exists here too.
  check(Rules.SAFE_ABS.join(',') === '0,8,13,21,26,34,39,47',
    'rule: start + star squares safe');
  const blockPieces = [[9, -1, -1, -1], [-1, -1, -1, -1],
    [38, 38, -1, -1], [-1, -1, -1, -1]];
  check(!Rules.legalMoves(blockPieces, 0, 3).some((m) => m.piece === 0) &&
    !Rules.legalMoves(blockPieces, 0, 6).some((m) => m.piece === 0),
    'rule: block of 2 cannot be landed on/captured or crossed');
  check(Rules.legalMoves([[54, -1, -1, -1], [-1], [-1], [-1]], 0, 3)
    .every((m) => m.piece !== 0),
    'rule: exact roll needed to finish');
  check(Rules.absSquare(0, 53) === null,
    'rule: home column is private/safe');
  const main = read('js/main.js');
  const net = read('js/net.js');
  check(main.includes('threeSixesYou') && net.includes('sixStreak >= 2'),
    'rule: three consecutive 6s cancel the turn (local + server)');
  // How to Play documents the audit in English + Urdu.
  check(I18N.STRINGS.en.howto6.includes('home column is safe') &&
    /[\u0600-\u06FF]/.test(I18N.STRINGS.ur.howto6),
    'How to Play rules audit in English + Urdu');
  check(I18N.STRINGS.en.fair6.includes('equal chance') &&
    /[\u0600-\u06FF]/.test(I18N.STRINGS.ur.fair6),
    'Fair Play dice fairness note in English + Urdu');
}

/* ---- static guards: error correction / safe update / tick ---- */
{
  const main = read('js/main.js');
  check(main.includes('scheduleAutomation') &&
    main.includes('chooseAutoMove') &&
    main.includes("boardCall('startRollPreview')") &&
    main.includes("boardCall('nudgeWrongTap'"),
    'main: automation + instant dice preview + wrong-tap nudge wired');
  check(main.includes('confirmLeave') &&
    main.includes('isUpdateSafePoint') &&
    main.includes('updateRefreshArmed') &&
    main.includes("UI.setOnlineState('connecting')"),
    'main: leave confirm + safe-point update + connecting state');
  check(main.includes('lastHudRenderKey') &&
    main.includes('lastBoardUiKey'),
    'main: HUD/board diff guards (chat never repaints pawns)');
  const net = read('js/net.js');
  check(net.includes('function tickNeeded()') &&
    net.includes('lastRoomEmitKey') &&
    net.includes('Auto-rejoin seat'),
    'net: need-based tick + snapshot diff + auto-rejoin');
  const ui = read('js/ui.js');
  check(ui.includes('function setOnlineState') &&
    ui.includes("state === 'unavailable'"),
    'ui: connecting never implies online unavailable');
  const index = read('index.html');
  check(index.includes('id="leave-confirm"') &&
    index.includes('js/core/automation.js') &&
    index.includes('js/core/dice-random.js'),
    'index: leave modal + automation/dice cores loaded');
  const community = read('js/community.js');
  check(community.includes("t('automation')") &&
    community.includes('lastRoomChatKey'),
    'community: automation toggles + chat diff guard');
  const codes = Object.keys(I18N.STRINGS);
  check(codes.every((c) => Object.keys(I18N.STRINGS[c]).length === 528),
    '528 i18n keys x9');
  for (const key of ['automation', 'autoMove', 'autoRollOffline',
    'autoRollOnline', 'haptics', 'leaveGameConfirm', 'howto6', 'fair6']) {
    check(codes.every((c) => typeof I18N.STRINGS[c][key] === 'string' &&
      I18N.STRINGS[c][key].length > 0), 'i18n key ' + key + ' x9');
  }
}

console.log('automation: ' + (checks - failures) + '/' + checks +
  ' checks passed');
if (failures) process.exit(1);
