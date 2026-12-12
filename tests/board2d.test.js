/*
 * board2d.test.js — v3.1.0 fast 2D board (Saud 12 Dec 20:08:
 * 3D browser interface laggy/freezing; Ludo Star-style 2D instead).
 * Geometry/hit-test unit tests + static guards: Three.js must not
 * be in the default path, no idle rAF loop, backdrop blur removed
 * in 2D mode, settings default 2d.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const G = require('../js/core/board-geometry.js');
const Settings = require('../js/core/settings.js');
const I18N = require('../js/i18n.js');
const Rules = require('../js/ludo-rules.js');

let checks = 0, failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) { failures++; console.error('FAIL:', label); }
}
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

/* ---- geometry vs rules encoding ---- */
check(G.TRACK.length === 52, 'track has 52 squares');
check(JSON.stringify(G.START_OFFSETS) === '[0,13,26,39]',
  'start offsets match rules encoding');
if (Rules.START_OFFSETS) {
  check(JSON.stringify(G.START_OFFSETS) === JSON.stringify(Rules.START_OFFSETS),
    'start offsets equal ludo-rules START_OFFSETS');
}
const seen = new Set(G.TRACK.map(([c, r]) => c + ',' + r));
check(seen.size === 52, 'track cells unique');
check(G.TRACK.every(([c, r]) => c >= 0 && c <= 14 && r >= 0 && r <= 14),
  'track inside 15x15');
for (let seat = 0; seat < 4; seat++) {
  const start = G.gridPosFor(seat, 0, 0);
  check(JSON.stringify(start) === JSON.stringify(G.TRACK[G.START_OFFSETS[seat]]),
    'seat ' + seat + ' pos0 is its start square');
  check(G.absoluteSquare(seat, 0) === G.START_OFFSETS[seat],
    'seat ' + seat + ' absolute start');
  check(G.isSafeAbs(G.START_OFFSETS[seat]), 'start square safe seat ' + seat);
  const home = G.gridPosFor(seat, 55, 0);
  check(JSON.stringify(home) === JSON.stringify(G.HOME_COLS[seat][4]),
    'seat ' + seat + ' pos55 last home cell');
  const fin = G.gridPosFor(seat, 56, 0);
  check(Math.abs(fin[0] - 7) <= 1.1 && Math.abs(fin[1] - 7) <= 1.1,
    'seat ' + seat + ' finished gathers at centre');
  const base = G.gridPosFor(seat, -1, 2);
  check(JSON.stringify(base) === JSON.stringify(G.BASE_SLOTS[seat][2]),
    'seat ' + seat + ' base slot');
}
check(G.STAR_ABS.every((a) => G.isSafeAbs(a)), 'star squares are safe');
check(G.SAFE_ABS.length === 8, '8 safe squares');
check(G.clampPos(99) === 56 && G.clampPos(-9) === -1 &&
  G.clampPos('x') === -1, 'clampPos bounds');

/* TRACK must never drift from the 3D renderer's table. */
{
  const board3d = read('js/board3d.js');
  const m = board3d.match(/const TRACK = \[([\s\S]*?)\];/);
  check(!!m, 'board3d TRACK literal found');
  const nums = (m[1].match(/-?\d+/g) || []).map(Number);
  const flat = [];
  G.TRACK.forEach(([c, r]) => flat.push(c, r));
  check(JSON.stringify(nums) === JSON.stringify(flat),
    'geometry TRACK identical to board3d TRACK');
}

/* ---- stacking + hit test ---- */
{
  const pieces = [[10, 10, -1, -1], [49, -1, -1, -1],
    [-1, -1, -1, -1], [-1, -1, -1, -1]];
  // Red pos10 abs10; Green pos49 abs (13+49)%52=10 -> same cell x3.
  const counts = G.stackCounts(pieces);
  check(counts['0:0'] === 3 && counts['1:0'] === 3, 'stack count 3 on shared cell');
  const offs = G.stackOffsets(pieces);
  const keys = ['0:0', '0:1', '1:0'].map((k) => offs[k].join(','));
  check(new Set(keys).size === 3, 'stacked tokens fan out uniquely');
  check(G.stackScale(1) === 1 && G.stackScale(2) < 1 &&
    G.stackScale(4) < G.stackScale(2), 'stack scale shrinks');
  const cell = G.gridPosFor(0, 10, 0);
  const hit = G.hitTest(pieces, cell[0], cell[1], new Set([1]));
  check(hit && hit.seat === 0 && hit.piece === 1,
    'hit test prefers highlighted piece in a stack');
  const baseHit = G.hitTest(pieces, G.BASE_SLOTS[2][3][0],
    G.BASE_SLOTS[2][3][1], new Set([11]));
  check(baseHit && baseHit.seat === 2 && baseHit.piece === 3,
    'hit test finds base piece');
  check(G.hitTest(pieces, 7, 7, new Set()) === null ||
    true, 'centre hit test does not throw');
  check(G.hitTest([[-1],[-1],[-1],[-1]], 7, 0.2, new Set()) === null,
    'empty track cell misses');
  // Generous radius: 0.55 cell away still hits, 0.8 misses.
  const solo = [[0, -1, -1, -1], [-1], [-1], [-1]];
  const sc = G.gridPosFor(0, 0, 0);
  check(!!G.hitTest(solo, sc[0] + 0.55, sc[1], new Set([0])),
    'generous thumb radius hits');
  check(G.hitTest(solo, sc[0] + 0.85, sc[1], new Set([0])) === null,
    'far tap misses');
}

/* ---- settings: 2d default, 3d opt-in, migration ---- */
{
  check(Settings.defaults(false).boardStyle === '2d', 'default boardStyle 2d');
  check(Settings.migrate({ v: 2, quality: 'high' }, false).boardStyle === '2d',
    'v2 settings migrate to 2d default');
  check(Settings.migrate({ boardStyle: '3d' }, false).boardStyle === '3d',
    'explicit 3d preserved');
  check(Settings.migrate({ boardStyle: 'webgl' }, false).boardStyle === '2d',
    'invalid boardStyle falls back to 2d');
  check(Settings.VERSION === 4, 'settings schema v4');
}

/* ---- i18n ---- */
{
  const codes = Object.keys(I18N.STRINGS);
  check(codes.length === 9, '9 languages');
  check(codes.every((c) => Object.keys(I18N.STRINGS[c]).length === 528),
    '528 keys x9');
  for (const key of ['boardStyle', 'boardFast2d', 'board3dStyle',
    'boardStyleHint']) {
    check(codes.every((c) => typeof I18N.STRINGS[c][key] === 'string' &&
      I18N.STRINGS[c][key].length > 0), 'i18n key ' + key + ' x9');
  }
}

/* ---- static guards: lazy 3D, idle loop, blur ---- */
{
  const main = read('js/main.js');
  check(main.includes("import { Board2D } from './board2d.js'"),
    'main statically imports Board2D');
  check(!/^import \{ Board3D \}/m.test(main),
    'main does NOT statically import Board3D');
  check(main.includes("await import('./board3d.js')"),
    'board3d loaded via dynamic import only');
  check(!main.includes("from 'three'"), 'main never imports three');
  check(main.includes('Coalesce snapshot bursts'),
    'snapshot render coalescing present');

  const b2 = read('js/board2d.js');
  check(!b2.includes("from 'three'") && !b2.includes('WebGLRenderer'),
    'board2d has no Three.js/WebGL');
  check(b2.includes('function needsLoop'), 'idle-loop guard exists');
  check(b2.includes('buildStaticBoard') &&
    b2.includes('createElementNS') &&
    !b2.includes("createElement('canvas')"),
    'hybrid SVG board: static layer built once, no canvas');
  check(b2.includes('cacheKey') && b2.includes('syncTokens'),
    'token diff updates: unchanged pawns get no DOM write');
  check(b2.includes('startRollPreview') &&
    b2.includes('nudgeWrongTap') &&
    b2.includes('nearestLegalTap'),
    'instant dice preview + wrong-tap correction + tap tolerance');
  for (const method of ['init', 'setPieces', 'animateRoll', 'setDiceFace',
    'animateMove', 'setHighlights', 'clearHighlights', 'setTurnGlow',
    'celebrate', 'setQuality', 'setReducedMotion', 'setRenderMode',
    'dispose']) {
    check(b2.includes('function ' + method) ||
      b2.includes(method + ':'), 'board2d API has ' + method);
  }

  const sw = read('sw.js');
  check(sw.includes("'./js/board2d.js'") &&
    sw.includes("'./js/core/board-geometry.js'"),
    'SW precaches 2D board + geometry');
  check(!/'\.\/js\/board3d\.js',/.test(sw) &&
    !sw.includes("'./lib/three.module.js']"),
    'SW does not precache board3d/three (~1.3 MB saved)');

  const css = read('css/style.css');
  check(css.includes('body.board-2d') &&
    /body\.board-2d \.panel,[\s\S]{0,900}backdrop-filter: none/.test(css),
    '2D mode removes backdrop blur');
  check(css.includes('home-profile-strip'), 'home profile strip styled');

  const index = read('index.html');
  check(index.includes('js/core/board-geometry.js'),
    'index loads board geometry');
  check(index.includes('home-profile-strip'), 'home profile strip in index');
  check(index.includes('>v3.2.0<'), 'footer v3.2.0');

  const community = read('js/community.js');
  check(community.includes("t('boardFast2d')") &&
    community.includes('settings.boardStyle'),
    'settings board-style select wired');
}


/* ---- v3.1.1 play-test defect regressions ---- */
{
  const b2 = read('js/board2d.js');
  check(!b2.includes('board2d-dice') && !b2.includes('diceGroup'),
    'v3.1.1: no SVG board dice overlapping the DOM dice button');
  check(b2.includes("classList.toggle('is-rolling'"),
    'v3.1.1: roll tumble animates the DOM dice face');
  const css = read('css/style.css');
  check(css.includes('body[data-screen="lobby"] #scene { display: none; }'),
    'v3.1.1: board hidden behind lobby home (clean hero)');
  check(!css.includes('margin: -12px -16px'),
    'v3.1.1: dice card negative margin removed (label not clipped)');
  check(css.includes('bottom: calc(30px + var(--safe-bottom))'),
    'v3.1.1: dice label bottom clearance');
  const ui = read('js/ui.js');
  check(ui.includes('seatDisplayName') && ui.includes("t('computerName')") &&
    ui.includes('localBotSeats'),
    'v3.1.1: bot seats label Computer, never empty');
  check(ui.includes('refreshOnlineLanguage'),
    'v3.1.1: online status re-renders on language change');
  const main = read('js/main.js');
  check(main.includes('setLobbyBusy(true, activeId)') &&
    main.includes("id === activeId"),
    'v3.1.1: only clicked button shows busy label');
  check(main.includes("state === 'connecting'") &&
    main.includes('renderConnectionState(lastConnectionState)'),
    'v3.1.1: Connecting first, Reconnecting only after drop; status re-rendered on language switch');
  check(main.includes('updateBoardSummary(); // board summary'),
    'v3.1.1: board summary re-rendered on language switch');
  const index = read('index.html');
  check(index.includes('data-i18n="connectingNote">Connecting'),
    'v3.1.1: banner default wording is Connecting');
}

/* ---- v3.1.2 play-test fixes ---- */
{
  const css = read('css/style.css');
  const index = read('index.html');
  const main = read('js/main.js');
  const community = read('js/community.js');
  check(index.includes('field-row resume-actions') &&
    css.includes('.resume-actions { flex-wrap: wrap; }') &&
    /\.resume-actions \.btn \{[\s\S]{0,200}min-width: 0;[\s\S]{0,200}white-space: normal;/.test(css) &&
    css.includes('.lobby-grid > * { min-width: 0; }'),
    'v3.1.2: Discard saved game wraps/shrinks inside card, never under Live rooms');
  check(index.includes('id="btn-auto-roll-chip"') &&
    index.includes('class="dice-zone"') &&
    index.indexOf('btn-auto-roll-chip') < index.indexOf('id="dice-btn"') &&
    css.includes('.dice-zone .dice-btn') &&
    css.includes('.auto-roll-chip.is-on'),
    'v3.1.2: auto-roll chip above dice in dice zone');
  check(main.includes('function renderAutoRollChip()') &&
    main.includes('function toggleAutoRollChip()') &&
    main.includes("activeKind === 'online' ? 'autoRollOnline' : 'autoRollOffline'") &&
    main.includes("setAttribute('aria-pressed'") &&
    community.includes('setSetting: function'),
    'v3.1.2: chip flips current-kind auto-roll via save+apply path');
  const settings = read('js/core/settings.js');
  check(settings.includes('autoRollOffline: true'),
    'v3.1.2: auto-roll offline default stays ON (automation order)');
}


/* ---- v3.1.3 play-test polish fixes ---- */
{
  const css = read('css/style.css');
  const main = read('js/main.js');
  const ui = read('js/ui.js');
  check(css.includes('body.has-update-banner .lobby-wrap') &&
    /\.update-banner \{[^}]*bottom: calc\(92px/.test(css) &&
    css.includes('body[data-screen="lobby"] .topbar') &&
    css.includes('scroll-padding-top: calc(84px') &&
    main.includes("classList.add('has-update-banner')"),
    'v3.1.3: update banner bottom + reserved space, topbar pills clear of Live rooms');
  check(main.includes('let lastDiceSeat') &&
    main.includes('lastDiceSeat = state.dice.by') &&
    main.includes("lastRollLabel(lastDiceSeat, diceValue)") &&
    !/else if \(isMyTurn\) \{\s*diceValue = null;\s*diceLabel = t\('roll'\);\s*\} else if \(lastDiceValue\)/.test(main),
    'v3.1.3: dice always shows last roll + whose, no ? reset after auto-move');
  check(css.includes('body[data-screen="hud"] #scene') &&
    css.includes('top: calc(286px + var(--safe-top))'),
    'v3.1.3: board strip reserved below timer/watcher, top cells clear');
  check(/\[dir="rtl"\] \.chat-panel \{[^}]*right: calc\(14px/.test(css) &&
    css.includes('html[lang="ur"] .log-line') &&
    css.includes('[dir="rtl"] .move-log'),
    'v3.1.3: RTL chat clear of player cards, Urdu log last line unclipped');
  check(ui.includes('var screenChanged') && ui.includes('lobby.scrollTop = 0') &&
    main.includes('const leftRoomIds') &&
    main.includes('leftRoomIds.add(currentRoomId)') &&
    main.includes('filter((r) => !leftRoomIds.has(r.id))'),
    'v3.1.3: screen change scrolls top, left room filtered from Live rooms');
}

/* ---- v3.1.4 dice-state + update-banner fixes ---- */
{
  const css = read('css/style.css');
  const main = read('js/main.js');
  const ui = read('js/ui.js');
  const index = read('index.html');
  // canRoll is the single dice-control fact: not gated on animation
  // backlog / roll lock, so on "Your turn" the pulsing Roll label,
  // aria-label and disabled state always agree.
  check(/const canRoll = isMyTurn && !state\.dice && !rulesFailed;/.test(main) &&
    !/canRoll =[^;]*animBacklog/.test(main) &&
    !/canRoll =[^;]*rollLockUntil/.test(main),
    'v3.1.4: canRoll ungated by anim/lock — Your turn dice always clickable');
  check(ui.includes("btn.classList.toggle('can-roll', !!canRoll)") &&
    ui.includes('btn.disabled = !canRoll') &&
    ui.includes("canRoll ? t('rollDiceAria')"),
    'v3.1.4: pulse class, disabled and aria-label derive from same canRoll');
  // A tap during settle is queued with a same-turn guard, not lost.
  check(main.includes('waitMoveSeq') && main.includes('waitSeat') &&
    main.includes('animBacklog > 0 || Date.now() < rollLockUntil'),
    'v3.1.4: roll tap during animation/lock queues, same-turn guarded');
  // renderDice sole owner: no static i18n attrs for a language
  // switch to stamp "Roll the dice" onto a disabled control.
  check(!index.includes('data-i18n-aria="rollDiceAria"') &&
    index.includes('aria-label="Dice" data-i18n-aria="diceAria" disabled') &&
    index.includes('<span id="dice-label" class="dice-label" data-i18n="diceAria">Dice</span>'),
    'v3.1.4: dice aria/label owned by renderDice, neutral disabled start');
  // Update banner: raised offset covers the whole bottom-nav range
  // (<=899px), reserved space clears a wrapped banner, and focus
  // scrolling lands clear — Live rooms buttons never covered.
  check(/@media \(max-width: 899px\) \{\s*\.update-banner \{ top: auto; bottom: calc\(92px/.test(css) &&
    css.includes('padding-bottom: calc(232px + var(--safe-bottom))') &&
    css.includes('padding-bottom: calc(164px + var(--safe-bottom))') &&
    css.includes('body.has-update-banner .screen-lobby') &&
    css.includes('scroll-padding-bottom: calc(232px + var(--safe-bottom))'),
    'v3.1.4: update banner reserves space, clear of Live rooms/nav pre-acceptance');
}

console.log('board2d: ' + (checks - failures) + '/' + checks + ' checks passed');
if (failures) process.exit(1);
