'use strict';
/**
 * accessibility.test.js — Milestone 6 gates (plain Node, CI-runnable):
 * structured log-event localisation x9, i18n completeness gate
 * (missing key in any language fails), plural/number formatting,
 * semantic board interface, screen-reader announcements, modal focus
 * trap, RTL/bidi, motion/contrast (computed WCAG ratios), touch
 * targets, settings migration/reset, offline-save integrity
 * (v1->v2 migration, checksum corruption, two-tab guard wiring).
 */
const fs = require('fs');
const path = require('path');
const I18N = require('../js/i18n.js');
const Events = require('../js/core/events.js');
const Settings = require('../js/core/settings.js');
const Offline = require('../js/core/offline.js');

let checks = 0;
let failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) { failures++; console.error('FAIL: ' + label); }
}
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const html = read('index.html');
const css = read('css/style.css');
const mainJs = read('js/main.js');
const communityJs = read('js/community.js');
const uiJs = read('js/ui.js');

// ---- 1. i18n completeness gate: every key in every language ----
{
  const codes = I18N.LANGS.map((l) => l.code);
  check(codes.length === 9, 'nine languages');
  const enKeys = Object.keys(I18N.STRINGS.en).sort();
  codes.forEach((code) => {
    const keys = Object.keys(I18N.STRINGS[code]).sort();
    check(JSON.stringify(keys) === JSON.stringify(enKeys),
      'i18n gate: ' + code + ' has exactly the English key set');
    enKeys.forEach((k) => {
      const v = I18N.STRINGS[code][k];
      check(typeof v === 'string' && v.trim().length > 0,
        'i18n gate: ' + code + '.' + k + ' non-empty');
      const ph = (s) => (String(s).match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
      check(ph(v) === ph(I18N.STRINGS.en[k]),
        'i18n gate: placeholder parity ' + code + '.' + k);
    });
  });
  // Every data-i18n* key referenced in index.html exists.
  const refs = new Set();
  const re = /data-i18n(?:-aria|-placeholder|-title)?="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) refs.add(m[1]);
  refs.forEach((k) => check(k in I18N.STRINGS.en,
    'i18n gate: index.html key exists: ' + k));
  // Fallback never shows a raw key.
  I18N.setLang('ur');
  check(I18N.t('definitelyMissingKeyXYZ') === '',
    'i18n fallback: missing key renders empty, never the raw key');
  // Plural + locale numbers.
  check(I18N.tPlural('roomCount', 1).includes('کمرہ'),
    'plural: Urdu one room');
  check(I18N.tPlural('roomCount', 5).includes('کمرے'),
    'plural: Urdu many rooms');
  I18N.setLang('en');
  check(I18N.tPlural('roomCount', 1).includes('1 room'), 'plural: en one');
  check(I18N.tPlural('roomCount', 2).includes('2'), 'plural: en many');
  check(typeof I18N.formatNumber(1234567) === 'string' &&
    I18N.formatNumber(1234567).length >= 7, 'locale number formatting');
}

// ---- 2. Structured log events localised in every language ----
{
  const samples = [
    { e: 'roomCreated' }, { e: 'gameStarted' }, { e: 'rematch' },
    { e: 'joined', name: 'Ali' }, { e: 'leftBot', name: 'Ali' },
    { e: 'disconnectedBot', name: 'Ali' }, { e: 'reconnected', name: 'Ali' },
    { e: 'rejoined', name: 'Ali' }, { e: 'hostChanged', name: 'Ali' },
    { e: 'botAdded', s: 1 }, { e: 'rolled', s: 0, n: 6 },
    { e: 'moved', s: 2 }, { e: 'captured', s: 0, v: [1, 3] },
    { e: 'reachedHome', s: 3 }, { e: 'enteredTrack', s: 0 },
    { e: 'won', s: 1 }, { e: 'timeoutAuto', s: 2 }, { e: 'timeout', s: 2 },
    { e: 'threeSixes', s: 0 }, { e: 'noMoveRollAgain', s: 1 },
    { e: 'noMove', s: 3 }, { e: 'muted', name: 'Ali' },
    { e: 'unmuted', name: 'Ali' },
    { e: 'teamGameStarted' }, { e: 'seatFinished', s: 2, team: 0 },
    { e: 'teamWon', s: 0, team: 0 },
    { e: 'recoveryRequested', name: 'Ali' },
    { e: 'recoveryApproved', name: 'Ali' },
    { e: 'recoveryDeclined', name: 'Ali' }
  ];
  check(samples.length === Events.TYPES.length,
    'every event type has a localisation sample');
  I18N.LANGS.forEach((l) => {
    I18N.setLang(l.code);
    samples.forEach((ev) => {
      const text = I18N.renderEvent(ev);
      check(typeof text === 'string' && text.trim().length > 0 &&
        !/\{[a-z]+\}/.test(text),
        'event ' + ev.e + ' renders fully in ' + l.code);
    });
  });
  // Urdu is real Urdu (Nastaliq strings), not English fallback.
  I18N.setLang('ur');
  check(/[؀-ۿ]/.test(I18N.renderEvent({ e: 'captured', s: 0, v: [1] })),
    'Urdu capture event is Urdu script');
  check(I18N.renderEvent({ e: 'noMove', s: 1 }).includes('باری'),
    'Urdu no-move uses باری');
  // Legacy English lines still translate (back-compat rooms).
  check(I18N.translateLog('Red captured Green and Blue').includes('سرخ'),
    'legacy capture line translates');
  check(I18N.translateLog('Ali left — bot took over').includes('بوٹ'),
    'legacy left-bot line translates');
  check(I18N.translateLog('Room created') === I18N.t('logRoomCreated'),
    'legacy room-created translates');
  I18N.setLang('en');
  // Event normalisation: whitelist + bounds, legacy passthrough.
  check(Events.normalizeEntry({ e: 'hacked', name: 'x' }) === null,
    'unknown event type rejected');
  check(Events.normalizeEntry('Red moved') === 'Red moved',
    'legacy string entry passes through');
  const big = Events.normalizeEntry({ e: 'joined', name: 'x'.repeat(500) });
  check(big.name.length === 32, 'event name bounded');
  check(Events.normalizeLog([{ e: 'moved', s: 9 }])[0].s === undefined,
    'invalid seat dropped from event');
  check(Events.isTimeout({ e: 'timeoutAuto', s: 0 }) &&
    Events.isTimeout('Red ran out of time'), 'timeout detection both shapes');
  // Server + offline engine emit events, not English strings.
  const svc = read('api/_lib/game-service.js');
  const net = read('js/net.js');
  check(!/pushLog\(room, [^e]/.test(svc.replace('pushLog(room, logEvent)', '')),
    'server pushLog only structured events');
  check(!/appendLog\(id, colorName/.test(net) &&
    !/appendLog\(id, [a-z.]+ \+ "/.test(net),
    'offline engine appendLog only structured events');
}

// ---- 3. Semantic board interface + SR announcements ----
{
  check(html.includes('id="semantic-board"') &&
    html.includes('id="semantic-players"') &&
    html.includes('id="semantic-moves"'),
    'semantic board list + moves container in HUD');
  check(html.includes('data-i18n="boardControls"'),
    'semantic board labelled in viewer language');
  check(mainJs.includes('function renderSemanticBoard()') &&
    mainJs.includes("t('movePieceBtn'") &&
    mainJs.includes('onPieceTap(m.seat, m.piece)'),
    'legal-move buttons execute moves without canvas');
  check(mainJs.includes('pieceDesc') && mainJs.includes("t('pieceBase')"),
    'piece positions described in text');
  check(html.includes('id="board-summary"') &&
    html.includes('role="status"') &&
    mainJs.includes('function boardSummaryText()'),
    'board summary live region (turn/dice/legal pieces)');
  check(mainJs.includes('lastAnnouncedSeq') &&
    mainJs.includes("renderEvent({ e: 'won'") &&
    mainJs.includes("e: 'captured'"),
    'concise aria-live capture/win announcements once per move');
  check(html.includes('class="skip-link"') &&
    html.includes('href="#screen-lobby"'), 'skip link present');
  check(html.includes('id="turn-banner" class="turn-banner" role="status"'),
    'turn banner is a status region');
  check((html.match(/role="log"/g) || []).length >= 2,
    'chat lines are log regions');
  check(html.includes('aria-labelledby="modal-title"'),
    'modal labelled by its title');
  check(communityJs.includes('function trapModalTab') &&
    communityJs.includes('modalReturnFocus'),
    'modal focus trap + return focus');
  check(mainJs.includes("event.key === 'r'") &&
    mainJs.includes("['1', '2', '3', '4']"),
    'keyboard full play: R roll, 1-4 piece');
}

// ---- 4. RTL / bidi ----
{
  I18N.setLang('ur');
  const wrapped = I18N.bidi('Ali123');
  check(wrapped.charCodeAt(0) === 0x2068 &&
    wrapped.charCodeAt(wrapped.length - 1) === 0x2069,
    'bidi isolation marks around names');
  I18N.setLang('en');
  check(css.includes('unicode-bidi: isolate'),
    'CSS bidi isolation for name elements');
  check(html.includes('id="room-code" class="room-code" dir="ltr"'),
    'room code LTR-isolated in RTL UI');
  check(css.includes('[dir="rtl"] .icon-directional'),
    'directional icons mirror in RTL');
  check(!/\[dir="rtl"\][^{]*#scene/.test(css),
    'board geometry never mirrored in RTL');
  const i18nJs = read('js/i18n.js');
  check(i18nJs.includes("RTL_LANGS = ['ur', 'ar']") &&
    i18nJs.includes("document.documentElement.dir"),
    'dir attribute set for ur/ar');
}

// ---- 5. Motion / contrast / targets (computed) ----
{
  function lum(hex) {
    const c = [1, 3, 5].map((i) => parseInt(hex.substr(i, 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92
        : Math.pow((v + 0.055) / 1.055, 2.4)));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function ratio(a, b) {
    const x = lum(a); const y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  // Normal theme text on panel-solid / bg: WCAG AA >= 4.5.
  ['#f3ead8', '#b8a888', '#efc26a', '#d9a441', '#e2604f'].forEach((fg) => {
    check(ratio(fg, '#211a14') >= 4.5, 'AA contrast ' + fg + ' on panel');
    check(ratio(fg, '#171310') >= 4.5, 'AA contrast ' + fg + ' on bg');
  });
  ['#ffffff', '#f0e2c4', '#ffe29a', '#ffd166', '#ff9d8a'].forEach((fg) => {
    check(ratio(fg, '#100c08') >= 4.5, 'AA high-contrast ' + fg);
  });
  check(css.includes('body.high-contrast') &&
    css.includes('--ivory: #ffffff'), 'high-contrast palette defined');
  check(css.includes('body.reduced-motion .online-dot') &&
    css.includes('@media (prefers-reduced-motion: reduce)'),
    'reduced motion honoured (setting + OS)');
  const board = read('js/board3d.js');
  check(board.includes('if (!scene || reducedMotion)'),
    'confetti disabled under reduced motion');
  check(css.includes('html[lang="ur"] body.large-text'),
    'large-text Nastaliq line-height, no clipping');
  check(/@media \(pointer: coarse\) \{[^}]*min-height: 44px/s.test(css),
    'touch targets >=44px on coarse pointers');
  check(css.includes(':focus-visible'), 'visible keyboard focus');
  // Colour-blind symbols: seat symbols exist alongside colour.
  check(mainJs.includes("['★', '●', '▲', '◆']"),
    'seat symbols wherever colour matters (semantic list)');
}

// ---- 6. Settings persistence / migration / reset ----
{
  const v1 = { volume: 0.5, quality: 'high', largeText: true, junk: 1 };
  const migrated = Settings.migrate(v1, false);
  check(migrated.v === 4 && migrated.volume === 0.5 &&
    migrated.quality === 'high' && migrated.largeText === true &&
    !('junk' in migrated), 'settings v1 migrates, unknown keys dropped');
  const corrupt = Settings.migrate(
    { volume: 99, quality: 'ultra', reducedMotion: 'yes' }, true);
  check(corrupt.volume === 1 && corrupt.quality === 'auto' &&
    corrupt.reducedMotion === true,
    'settings corrupt values validated/clamped');
  check(Settings.migrate(null, false).quality === 'auto' &&
    Settings.migrate('garbage', false).v === 4,
    'settings garbage falls back to defaults');
  check(Settings.defaults(false).showFps === false,
    'reset defaults defined');
  check(communityJs.includes('SettingsCore.migrate') &&
    communityJs.includes('function resetSettings') &&
    communityJs.includes("t('resetSettings')"),
    'settings migration + reset wired in UI');
  const roundTrip = Settings.migrate(
    JSON.parse(Settings.serialize(migrated)), false);
  check(JSON.stringify(roundTrip) === JSON.stringify(migrated),
    'settings survive reload round-trip');
}

// ---- 7. Offline save integrity ----
{
  const setup = Offline.normalizeSetup({
    mode: 'computer',
    seats: [
      { type: 'human', name: 'Saud' }, { type: 'bot', name: 'Bot' },
      { type: 'empty', name: '' }, { type: 'empty', name: '' }
    ],
    options: {}
  });
  const room = {
    id: 'TEST1', status: 'playing',
    seats: [{ uid: 'u1', name: 'Saud', bot: false },
      { uid: 'bot-1', name: 'Bot', bot: true }, null, null],
    state: {
      turn: 0, dice: null, moveSeq: 3, winner: null,
      pieces: [[-1, -1, -1, -1], [-1, -1, -1, -1],
        [-1, -1, -1, -1], [-1, -1, -1, -1]]
    }
  };
  const save = Offline.makeSave(setup, room, 123456, 'tab-a');
  check(save && save.version === 2 && save.checksum && save.tabId === 'tab-a',
    'save v2 with checksum + tab stamp');
  check(Offline.parseSave(JSON.stringify(save)).savedAt === 123456,
    'save v2 round-trips (survives app update)');
  const v1Save = JSON.parse(JSON.stringify(save));
  delete v1Save.checksum; delete v1Save.tabId; v1Save.version = 1;
  const migratedSave = Offline.parseSave(JSON.stringify(v1Save));
  check(migratedSave && migratedSave.version === 2 && migratedSave.checksum,
    'save v1 migrates to v2');
  const tampered = JSON.parse(JSON.stringify(save));
  tampered.room.state.moveSeq = 99;
  check(Offline.parseSave(JSON.stringify(tampered)) === null,
    'checksum mismatch rejected');
  check(Offline.parseSaveDetailed('{not json').corrupt === true &&
    Offline.parseSaveDetailed(null).corrupt === false &&
    Offline.parseSaveDetailed(JSON.stringify(save)).corrupt === false,
    'corrupt save distinguished from no save');
  check(mainJs.includes('function writeOfflineSave') &&
    mainJs.includes("addEventListener('storage'") &&
    mainJs.includes("t('saveOtherTab')") &&
    mainJs.includes("t('saveCorrupt')"),
    'two-tab guard + corrupt-save message wired');
}

console.log('accessibility: ' + (checks - failures) + '/' + checks +
  ' checks passed');
if (failures) process.exit(1);
