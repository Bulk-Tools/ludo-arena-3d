'use strict';
/**
 * fuzz.test.js — seeded property/fuzz tests (Milestone 2 + fix pack).
 *
 * Deterministic (mulberry32, fixed seeds): failures reproduce exactly.
 * Covers: rules-engine invariants over random legal games in every
 * options variant, payload validators under malformed input (never
 * throw, always structured), options cleaning, dice-orientation
 * mapping, transport contract, error manager, i18n completeness
 * (key parity + no hardcoded lobby strings), and chat/log dedupe.
 * Time-budgeted: whole file runs in a few seconds.
 */
const fs = require('fs');
const path = require('path');
const rules = require('../js/ludo-rules.js');
const bot = require('../js/bot.js');
const gameConfig = require('../js/core/game-config.js');
const validation = require('../js/core/validation.js');
const diceOrientation = require('../js/core/dice-orientation.js');
const transport = require('../js/transport/transport.js');
const ErrorManager = require('../js/services/error-manager.js');
const I18N = require('../js/i18n.js');
const Net = require('../js/net.js');
const { createLocalTransport } = require('../js/transport/local-transport.js');

let checks = 0;
let failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) { failures++; console.error('FAIL: ' + label); }
}
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const root = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

(async () => {
  // ------------------------------------------ rules property: full games
  const variants = [
    {}, { piecesPerPlayer: 2 }, { piecesPerPlayer: 3 },
    { exactFinish: false }, { captureBonus: false },
    { sixBonus: false }, { piecesPerPlayer: 2, exactFinish: false }
  ];
  let games = 0;
  let totalMoves = 0;
  for (let v = 0; v < variants.length; v++) {
    const options = gameConfig.cleanOptions(variants[v]);
    for (let g = 0; g < 12; g++) {
      const rng = mulberry32(1000 * v + g * 77 + 13);
      const n = options.piecesPerPlayer;
      let pieces = [0, 1, 2, 3].map(() => Array(n).fill(-1));
      let turn = 0;
      let winner = null;
      let sixStreak = 0;
      for (let step = 0; step < 4000 && winner === null; step++) {
        const dice = 1 + Math.floor(rng() * 6);
        const legal = rules.legalMoves(pieces, turn, dice, options);
        // Invariants on every offered move.
        for (const m of legal) {
          check(m.from >= -1 && m.from <= 56 && m.to >= 0 && m.to <= 56,
            'move bounds v' + v);
          check(pieces[turn][m.piece] === m.from, 'move from matches board');
          for (const cap of m.captures) {
            check(cap.seat !== turn, 'never capture own piece');
            const abs = rules.absSquare(cap.seat, pieces[cap.seat][cap.piece]);
            check(abs !== null && !rules.isSafeAbs(abs),
              'never capture on safe square');
            check(abs === rules.absSquare(turn, m.to),
              'capture lands on victim square');
          }
          if (m.from === -1) check(dice === 6 && m.to === 0, 'base exit needs 6');
        }
        const forfeit = options.sixBonus && dice === 6 && sixStreak >= 2;
        if (forfeit || legal.length === 0) {
          sixStreak = dice === 6 && options.sixBonus && !forfeit
            ? sixStreak + 1 : 0;
          if (!(dice === 6 && options.sixBonus && !forfeit)) {
            turn = (turn + 1) % 4;
          }
          continue;
        }
        const mv = bot.chooseMove(pieces, turn, dice, legal, rng,
          ['easy', 'normal', 'hard'][g % 3]);
        check(legal.includes(mv), 'bot picks a legal move');
        const before = JSON.stringify(pieces);
        pieces = rules.applyMove(pieces, turn, mv);
        check(JSON.stringify(pieces) !== before || mv.from === mv.to,
          'applyMove changes board');
        totalMoves++;
        for (const row of pieces) {
          check(row.length === n, 'row length stable');
          for (const pos of row) {
            check(Number.isInteger(pos) && pos >= -1 && pos <= 56,
              'piece position in range');
          }
        }
        if (rules.isWinner(pieces, turn)) { winner = turn; break; }
        const extra = rules.extraTurnEarned(dice, mv, options);
        sixStreak = dice === 6 ? sixStreak + 1 : 0;
        if (!extra) turn = (turn + 1) % 4;
      }
      check(winner !== null, 'game terminates with winner v' + v + ' g' + g);
      if (winner !== null) {
        check(pieces[winner].every((p) => p === 56), 'winner all home');
        for (let s = 0; s < 4; s++) {
          if (s !== winner) check(!rules.isWinner(pieces, s), 'single winner');
        }
      }
      games++;
    }
  }
  console.log('fuzz games: ' + games + ', moves: ' + totalMoves);

  // ------------------------------- validators: malformed input never throws
  const rng = mulberry32(424242);
  const junk = [
    undefined, null, 0, -1, 3.14, NaN, Infinity, '', 'x', 'A'.repeat(500),
    [], [1, [2]], {}, { a: 1 }, true, false, () => {}, Symbol.iterator,
    '\u0000\u001f', '<script>', 'ABCDEFGH', 'ABC123', 12345678, -0,
    { piecesPerPlayer: '4' }, { piecesPerPlayer: 4, evil: 1 },
    { turnSeconds: 30, private: 'yes' }, '😀'.repeat(40)
  ];
  function randomJunk() {
    if (rng() < 0.5) return junk[Math.floor(rng() * junk.length)];
    const chars = 'ABCabc012 <>&"\'_-😀\u0007';
    let s = '';
    const len = Math.floor(rng() * 40);
    for (let i = 0; i < len; i++) s += chars[Math.floor(rng() * chars.length)];
    return s;
  }
  const validators = [
    () => validation.cleanName(randomJunk()),
    () => validation.cleanRoomName(randomJunk()),
    () => validation.validUid(randomJunk()),
    () => validation.validRoomId(randomJunk()),
    () => validation.validPlayerId(randomJunk()),
    () => validation.validSeat(randomJunk()),
    () => validation.validPiece(randomJunk()),
    () => validation.cleanIdempotencyKey(randomJunk()),
    () => validation.cleanChatText(randomJunk(), 120),
    () => validation.cleanChatText(randomJunk(), randomJunk()),
    () => validation.payloadOf(randomJunk()),
    () => validation.toInt(randomJunk(), -1),
    () => validation.toArray(randomJunk()),
    () => validation.filterProfanity(String(randomJunk())),
    () => gameConfig.cleanOptions(randomJunk()),
    () => gameConfig.normalizeOptions(randomJunk()),
    () => gameConfig.normalizeStoredOptions(randomJunk()),
    () => rules.legalMoves([[0, 10], [-1], [56], [51]], 0,
      Math.floor(rng() * 10) - 2, randomJunk()),
    () => rules.extraTurnEarned(Math.floor(rng() * 8), null, randomJunk())
  ];
  for (let i = 0; i < 4000; i++) {
    for (const fn of validators) {
      let threw = false;
      try { fn(); } catch (e) { threw = true; }
      check(!threw, 'validator never throws');
    }
  }
  // Structured outcomes: cleanOptions null-or-valid, names null-or-clean.
  for (let i = 0; i < 500; i++) {
    const o = gameConfig.cleanOptions(randomJunk());
    check(o === null ||
      (gameConfig.PIECES_CHOICES.includes(o.piecesPerPlayer) &&
       gameConfig.TURN_SECONDS_CHOICES.includes(o.turnSeconds)),
      'cleanOptions structured');
    const name = validation.cleanName(randomJunk());
    check(name === null ||
      (name.length >= 1 && name.length <= 24 &&
       !validation.BAD_NAME_CHARS_RE.test(name)), 'cleanName structured');
    const norm = gameConfig.normalizeOptions(randomJunk());
    check(gameConfig.PIECES_CHOICES.includes(norm.piecesPerPlayer),
      'normalizeOptions always valid');
  }
  for (const [name, preset] of Object.entries(gameConfig.PRESETS)) {
    check(gameConfig.cleanOptions(preset) !== null, 'preset valid: ' + name);
  }

  // ------------------------------------------------ dice orientation (H)
  for (let value = 1; value <= 6; value++) {
    for (const yaw of [0, 0.35, -0.4, 0.8, -0.8, 1.57, 3.14, -2.2]) {
      check(diceOrientation.topFaceForQuaternion(
        diceOrientation.quaternionFor(value, yaw)) === value,
        'die top face ' + value + ' yaw ' + yaw);
    }
    const n = diceOrientation.normalForValue(value);
    const opp = diceOrientation.normalForValue(7 - value);
    check(n[0] === -opp[0] && n[1] === -opp[1] && n[2] === -opp[2],
      'opposite faces sum to 7: ' + value);
  }

  // ------------------------------------------------ transport contract
  const local = createLocalTransport({ uid: 'fuzz-u1', name: 'Fuzz' });
  check(transport.assertTransport(local).ok, 'local transport satisfies contract');
  check(!transport.assertTransport(null).ok, 'null transport rejected');
  check(!transport.assertTransport({}).ok, 'empty transport rejected');
  local.destroy();
  const memory = Net.createSession(Net.memoryTransport(),
    { uid: 'fuzz-u2', name: 'Fuzz' });
  check(transport.assertTransport(memory).ok, 'memory session satisfies contract');
  memory.destroy();

  // ------------------------------------------------ error manager
  ErrorManager.clear();
  let toasted = null;
  ErrorManager.setToastHandler((m) => { toasted = m; });
  const entry = ErrorManager.report(new Error('boom'), 'fuzz',
    { toast: 'user msg' });
  check(entry.context === 'fuzz' && entry.message === 'boom', 'error entry');
  check(toasted === 'user msg', 'error toast handler');
  check(ErrorManager.report(null, null).message === 'unknown error',
    'error manager total on null');
  ErrorManager.setToastHandler(null);

  // ------------------------------------------------ i18n completeness (B)
  const langs = Object.keys(I18N.STRINGS);
  check(langs.length === 9, 'nine languages');
  const enKeys = Object.keys(I18N.STRINGS.en);
  for (const lang of langs) {
    const missing = enKeys.filter((k) => !(k in I18N.STRINGS[lang]));
    check(missing.length === 0, lang + ' has every key (' + missing + ')');
    for (const k of enKeys) {
      check(typeof I18N.STRINGS[lang][k] === 'string' &&
        I18N.STRINGS[lang][k].length > 0, lang + '.' + k + ' non-empty');
    }
  }
  // Every t('key') used in client code exists.
  const usedKeys = new Set();
  for (const rel of ['js/main.js', 'js/ui.js', 'js/community.js']) {
    for (const m of read(rel).matchAll(/\bt\('([A-Za-z0-9]+)'/g)) {
      usedKeys.add(m[1]);
    }
  }
  for (const key of usedKeys) {
    check(key in I18N.STRINGS.en, 'used i18n key exists: ' + key);
  }
  // Every data-i18n key in index.html exists; no hardcoded visible text
  // nodes without data-i18n (brand/WhatsApp/numbers allowlisted).
  const html = read('index.html')
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<style[\s\S]*?<\/style>/g, '');
  for (const m of html.matchAll(/data-i18n(?:-placeholder)?="([A-Za-z0-9]+)"/g)) {
    check(m[1] in I18N.STRINGS.en, 'data-i18n key exists: ' + m[1]);
  }
  const allowText = /^(Ludo Arena 3D|WhatsApp|RED WINS|—|·|\d+s?|e\.g\. Saud|Ludo Arena 3D — Play Ludo Online)$/;
  for (const m of html.matchAll(/<([a-z0-9]+)([^>]*)>([^<]+)<\/\1>/g)) {
    const text = m[3].trim();
    if (!text || !/[A-Za-z]{2,}/.test(text)) continue;
    if (allowText.test(text)) continue;
    check(m[2].includes('data-i18n'),
      'index text translated: "' + text.slice(0, 50) + '"');
  }
  // Language switch re-renders dynamic surfaces (stale-label guard).
  const mainJs = read('js/main.js');
  check(mainJs.includes('refreshLanguage'), 'setLanguage re-renders community');
  check(mainJs.includes('UI.renderRooms(lobbyRooms'),
    'setLanguage re-renders rooms');

  // ------------------------------------------ fix-pack static regressions
  const communityJs = read('js/community.js');
  const css = read('css/style.css');
  const boardJs = read('js/board3d.js');
  check(/var chatOpen = false;/.test(communityJs),
    'A: room chat starts collapsed at every size');
  check(css.includes('top: calc(118px') &&
    css.includes('max-height: calc(100dvh - 118px - 150px)'),
    'A: desktop chat top-right below Leave, capped above dice zone');
  check(communityJs.includes('dedupeChat'), 'C: chat dedupe present');
  check(communityJs.includes('Number(p.stats.played) <= 0'),
    'D: zero-game profiles hidden from leaderboard');
  check(boardJs.includes('0x63e6ff') && !boardJs.includes('emissive: 0xffb300'),
    'E: highlight is white-cyan, not gold');
  check(boardJs.includes('CylinderGeometry(0.78'),
    'F: enlarged piece hit proxy');
  check(boardJs.includes('bestDist = 0.16'),
    'F: nearest-highlighted-piece tap fallback');
  check(boardJs.includes('DiceOrientation.quaternionFor'),
    'H: board uses tested dice orientation');
  check(css.includes('.lobby-footer.lobby-links') &&
    css.includes('.invite-banner, .reconnect-banner { pointer-events: none; }'),
    'K: footer links clickable, banners never block');
  check(mainJs.includes("t('youRolled', { n: state.dice.value }) + ' — ' + t('tapPiece')"),
    'G: banner always states next action');

  console.log('fuzz: ' + (checks - failures) + '/' + checks + ' checks passed');
  if (failures > 0) process.exit(1);
})().catch((err) => {
  console.error('fuzz crashed:', err);
  process.exit(1);
});
