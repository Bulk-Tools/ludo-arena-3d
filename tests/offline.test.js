'use strict';
/* Milestone 4 offline completeness + round-5 regression tests. */
const fs = require('fs');
const path = require('path');
const assert = require('assert');

let checks = 0;
function check(cond, label) {
  checks++;
  assert(cond, label);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

const GameConfig = require('../js/core/game-config.js');
const Offline = require('../js/core/offline.js');
const Rules = require('../js/ludo-rules.js');
const Bot = require('../js/bot.js');
global.LudoRules = Rules;
global.LudoBot = Bot;
const LocalTransport = require('../js/transport/local-transport.js');
const Transport = require('../js/transport/transport.js');
const I18N = require('../js/i18n.js');

function seededRandom(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 4294967296;
  };
}
const fastScheduler = {
  setTimeout: (fn) => setTimeout(fn, 0),
  clearTimeout: (id) => clearTimeout(id),
  setInterval: () => 0,
  clearInterval: () => {}
};
const sessionOpts = (seed) => ({
  rules: Rules, bot: Bot, random: seededRandom(seed || 42),
  botDelayMs: 1, heartbeatMs: 100000, scheduler: fastScheduler
});
const vsSetup = (over) => Object.assign({
  mode: 'computer',
  seats: [
    { type: 'bot', name: 'Computer' },
    { type: 'human', name: 'Saud' },
    { type: 'bot', name: 'Computer' },
    { type: 'bot', name: 'Computer' }
  ],
  options: {
    piecesPerPlayer: 3, turnSeconds: 0, captureBonus: false,
    sixBonus: false, exactFinish: false, botDifficulty: 'hard',
    private: true
  }
}, over || {});

(async () => {
  /* ---- options parity: offline = online options + timer off ---- */
  for (const pieces of [2, 3, 4]) {
    for (const difficulty of ['easy', 'normal', 'hard']) {
      const o = GameConfig.cleanOfflineOptions({
        piecesPerPlayer: pieces, turnSeconds: 0, captureBonus: false,
        sixBonus: false, exactFinish: false, botDifficulty: difficulty
      });
      check(o && o.piecesPerPlayer === pieces && o.turnSeconds === 0 &&
        o.captureBonus === false && o.sixBonus === false &&
        o.exactFinish === false && o.botDifficulty === difficulty &&
        o.private === false,
        'offline options parity pieces=' + pieces + ' bot=' + difficulty);
    }
  }
  check(GameConfig.cleanOptions({ turnSeconds: 0 }) === null,
    'online cleanOptions still rejects timer-off (server path unchanged)');
  check(GameConfig.normalizeOptions({ turnSeconds: 0 }).turnSeconds === 0,
    'stored offline room timer-off survives normalisation');
  check(GameConfig.cleanOfflineOptions({ piecesPerPlayer: 5 }) === null &&
    GameConfig.cleanOfflineOptions({ turnSeconds: 45 }) === null &&
    GameConfig.cleanOfflineOptions({ bogus: 1 }) === null,
    'offline options reject invalid values/keys');

  /* ---- setup validation matrix ---- */
  check(!!Offline.normalizeSetup(vsSetup()), 'vs setup valid (human Green)');
  check(Offline.normalizeSetup(vsSetup({ seats: [
    { type: 'human', name: 'A' }, { type: 'human', name: 'B' },
    { type: 'bot', name: 'C' }, { type: 'empty', name: '' }] })) === null,
    'computer mode rejects 2 humans');
  check(Offline.normalizeSetup({ mode: 'pass', seats: [
    { type: 'human', name: 'A' }, { type: 'bot', name: 'C' },
    { type: 'empty', name: '' }, { type: 'empty', name: '' }],
    options: {} }) === null, 'pass-and-play requires 2 humans');
  check(!!Offline.normalizeSetup({ mode: 'pass', seats: [
    { type: 'human', name: 'Amina' }, { type: 'empty', name: '' },
    { type: 'human', name: 'Bilal' }, { type: 'bot', name: 'Computer' }],
    options: { turnSeconds: 15 } }),
    'pass-and-play allows empty seat + bot fill');
  check(Offline.normalizeSetup(null) === null &&
    Offline.normalizeSetup({ mode: 'pass', seats: [] }) === null &&
    Offline.normalizeSetup({ mode: 'x', seats: vsSetup().seats }) === null,
    'malformed setups rejected, never throw');

  /* ---- vs-computer game on transport contract, zero network ---- */
  let fetchCalls = 0;
  const realFetch = global.fetch;
  global.fetch = () => { fetchCalls++; return Promise.reject(new Error('offline')); };
  try {
    const vs = LocalTransport.createOfflineTransport({
      setup: vsSetup(), ownerUid: 'owner-1', ownerSeat: 1,
      sessionOpts: sessionOpts(7)
    });
    check(Transport.assertTransport(vs).ok,
      'offline proxy satisfies the shared transport contract');
    await vs.ready;
    check(vs.room().status === 'waiting' && vs.role().seat === 1 &&
      vs.room().seats[1].name === 'Saud' &&
      vs.room().seats.filter((s) => s && s.bot).length === 3,
      'vs seats: chosen colour human + 3 bots');
    check(vs.room().options.piecesPerPlayer === 3 &&
      vs.room().options.turnSeconds === 0 &&
      vs.room().options.captureBonus === false &&
      vs.room().options.sixBonus === false &&
      vs.room().options.exactFinish === false &&
      vs.room().options.botDifficulty === 'hard',
      'vs room carries full option parity');
    check(await vs.startGame() === true && vs.room().status === 'playing',
      'vs game starts offline');
    check(vs.room().state.pieces.every((row) => row.length === 3),
      'pieces-per-player option applied to state');
    await vs.destroy();

    /* ---- pass-and-play: names, colours, empty seat, bot fill ---- */
    const passSetup = {
      mode: 'pass',
      seats: [
        { type: 'human', name: 'Amina' },
        { type: 'human', name: 'Bilal' },
        { type: 'bot', name: 'Computer' },
        { type: 'empty', name: '' }
      ],
      options: { piecesPerPlayer: 2, turnSeconds: 0, botDifficulty: 'easy' }
    };
    const pass = LocalTransport.createOfflineTransport({
      setup: passSetup, ownerUid: 'owner-2', ownerSeat: 0,
      sessionOpts: sessionOpts(99)
    });
    await pass.ready;
    check(pass.room().seats[0].name === 'Amina' &&
      pass.room().seats[1].name === 'Bilal' &&
      pass.room().seats[2].bot === true && pass.room().seats[3] === null,
      'pass seats keep name+colour, bot fill, empty seat');
    await pass.startGame();
    check(pass.role().seat === 0, 'pass role starts at first human');
    // Play human turns with the shared rules until the bot has driven
    // and turn returns to a human; empty Blue must always be skipped.
    let sawBotTurn = false;
    let sawSecondHuman = false;
    for (let i = 0; i < 300; i++) {
      const room = pass.room();
      if (!room || room.status !== 'playing') break;
      const turn = room.state.turn;
      check(turn !== 3, 'empty seat never receives a turn');
      if (turn === 2) { sawBotTurn = true; await wait(30); continue; }
      if (turn === 1) sawSecondHuman = true;
      check(pass.role().seat === turn,
        'proxy role follows current human seat ' + turn);
      if (!room.state.dice) {
        check(await pass.roll() === true, 'human roll succeeds seat ' + turn);
      } else {
        const legal = Rules.legalMoves(
          room.state.pieces, turn, room.state.dice.value, room.options);
        if (legal.length) {
          check(await pass.move(legal[0].piece) === true,
            'human move succeeds seat ' + turn);
        } else await wait(25); // no-move pass resolution
      }
      if (sawBotTurn && sawSecondHuman && turn === 0) break;
    }
    check(sawSecondHuman, 'second human received turns');
    check(sawBotTurn, 'bot fill seat received and drove its turn');

    /* ---- pause / save / resume after "reload" ---- */
    const before = pass.room();
    const save = pass.pause();
    check(!!save && save.version === 2 && !!save.checksum && save.setup.mode === 'pass',
      'pause produces a versioned save');
    check(Offline.parseSave(JSON.stringify(save)).room.state.moveSeq ===
      before.state.moveSeq, 'save round-trips through JSON');
    check(Offline.parseSave('{"version":99}') === null &&
      Offline.parseSave('not json') === null &&
      Offline.parseSave(null) === null,
      'corrupt/foreign saves rejected safely');
    const prepared = Offline.prepareRestore(save, Date.now() + 86400000);
    check(prepared.room.state.pieces.join() === before.state.pieces.join() &&
      prepared.room.state.turn === before.state.turn,
      'restore preserves pieces + turn exactly');
    if (prepared.room.state.dice) {
      check(prepared.room.state.dice.ts >= Date.now() + 86399000,
        'restore shifts dice timestamp (no instant timeout)');
    }
    const resumed = LocalTransport.createOfflineTransport({
      setup: prepared.setup, restoredRoom: prepared.room,
      ownerUid: 'owner-2', ownerSeat: 0, sessionOpts: sessionOpts(5)
    });
    await resumed.ready;
    check(resumed.room().status === 'playing' &&
      resumed.room().state.moveSeq === before.state.moveSeq,
      'resumed game continues from saved moveSeq');
    await resumed.destroy();

    /* ---- timer off: idle human is never auto-moved ---- */
    const idle = LocalTransport.createOfflineTransport({
      setup: { mode: 'pass', seats: [
        { type: 'human', name: 'Amina' }, { type: 'human', name: 'Bilal' },
        { type: 'empty', name: '' }, { type: 'empty', name: '' }],
        options: { piecesPerPlayer: 2, turnSeconds: 0 } },
      ownerUid: 'owner-3', ownerSeat: 0,
      sessionOpts: Object.assign(sessionOpts(3), { scheduler: undefined })
    });
    await idle.ready;
    await idle.startGame();
    const seq0 = idle.room().state.moveSeq;
    await wait(1300); // > one 1s tick
    check(idle.room().state.moveSeq === seq0 && !idle.room().state.dice,
      'timer-off game never auto-rolls/auto-moves an idle human');
    await idle.destroy();

    /* ---- full offline game to a winner + rematch ---- */
    const full = LocalTransport.createOfflineTransport({
      setup: { mode: 'pass', seats: [
        { type: 'human', name: 'Amina' }, { type: 'human', name: 'Bilal' },
        { type: 'empty', name: '' }, { type: 'empty', name: '' }],
        options: { piecesPerPlayer: 2, turnSeconds: 0 } },
      ownerUid: 'owner-4', ownerSeat: 0, sessionOpts: sessionOpts(1234)
    });
    await full.ready;
    await full.startGame();
    let guard = 0;
    while (full.room().status === 'playing' && guard++ < 6000) {
      const room = full.room();
      const turn = room.state.turn;
      if (!room.state.dice) await full.roll();
      else {
        const legal = Rules.legalMoves(
          room.state.pieces, turn, room.state.dice.value, room.options);
        if (legal.length) {
          const mv = Bot.chooseMove(
            room.state.pieces, turn, room.state.dice.value, legal,
            Math.random, 'normal') || legal[0];
          await full.move(mv.piece);
        } else await wait(25);
      }
    }
    check(full.room().status === 'finished' &&
      full.room().state.winner != null,
      'full offline game completes to a winner (' + guard + ' steps)');
    check(Offline.makeSave(full.setup(), full.room()) === null,
      'finished game is not saved for resume');
    check(await full.rematch() === true &&
      full.room().status === 'playing' &&
      full.room().state.moveSeq === 0 &&
      full.room().state.winner === null,
      'offline rematch starts a fresh game immediately');
    await full.destroy();
  } finally {
    global.fetch = realFetch;
  }
  check(fetchCalls === 0, 'ZERO network/fetch calls in offline mode');

  /* ---- local stats separated from online ranked data ---- */
  const finishedRoom = {
    status: 'finished',
    state: { winner: 1, stats: { captures: [2, 5, 0, 0] } }
  };
  const passSetup2 = Offline.normalizeSetup({
    mode: 'pass',
    seats: [
      { type: 'human', name: 'Amina' }, { type: 'human', name: 'Bilal' },
      { type: 'bot', name: 'Computer' }, { type: 'empty', name: '' }],
    options: {}
  });
  let stats = Offline.recordResult(null, passSetup2, finishedRoom, 0);
  check(stats.played === 1 && stats.won === 0 &&
    stats.byMode.pass.played === 1 && stats.byMode.computer.played === 0 &&
    stats.profiles.Amina.played === 1 && stats.profiles.Bilal.won === 1 &&
    stats.profiles.Bilal.captures === 5 && !stats.profiles.Computer,
    'offline stats: per-mode + per-local-profile, bots excluded');
  stats = Offline.recordResult(stats, passSetup2,
    { status: 'finished', state: { winner: 0, stats: { captures: [1, 0, 0, 0] } } }, 0);
  check(stats.played === 2 && stats.won === 1 && stats.captures === 3,
    'owner wins/captures accumulate locally');
  check(Offline.normalizeStats({ played: 'x', profiles: { A: { played: 2, won: 9 } } })
    .profiles.A.won === 2, 'corrupt stats normalised, wins capped');
  check(Offline.shouldOfferOffline('failed', 'online') === true &&
    Offline.shouldOfferOffline('reconnecting', null) === true &&
    Offline.shouldOfferOffline('connected', null) === false &&
    Offline.shouldOfferOffline('failed', 'local') === false,
    'offline offered on connection loss, never auto-switched');

  /* ---- static: no /api in offline code paths ---- */
  const offlineSrc = (read('js/core/offline.js') +
    read('js/transport/local-transport.js'))
    .replace(/\/\*[\s\S]*?\*\//g, ''); // code only, not comments
  check(!offlineSrc.includes('/api') && !offlineSrc.includes('fetch(') &&
    !offlineSrc.includes('XMLHttpRequest') &&
    !offlineSrc.includes('firebase'),
    'offline modules contain no /api, fetch, XHR or Firebase');
  const mainSrc = read('js/main.js');
  const offlineBlock = mainSrc.slice(
    mainSrc.indexOf('offline: vs computer'),
    mainSrc.indexOf('online session boot'));
  check(!offlineBlock.includes('/api') && !offlineBlock.includes('intent(') &&
    offlineBlock.includes('createOfflineTransport') &&
    offlineBlock.includes('pauseOfflineGame') === false,
    'main offline block uses local transport only');
  check(mainSrc.includes('OFFLINE_SAVE_KEY') &&
    mainSrc.includes('exportSave') && mainSrc.includes('prepareRestore') &&
    mainSrc.includes('connectionLostOffline') &&
    mainSrc.includes('openOfflineSheet'),
    'autosave + resume + graceful offline offer wired in main');

  /* ---- PWA: shell, update prompt, never cache /api ---- */
  const sw = read('sw.js');
  const html = read('index.html');
  check(sw.includes("'./js/core/offline.js'") &&
    sw.includes("url.pathname.includes('/api/')") &&
    sw.includes("event.data.type === 'SKIP_WAITING'") &&
    sw.includes("event.request.mode === 'navigate'") &&
    (sw.match(/self\.skipWaiting/g) || []).length === 1,
    'SW caches offline shell, excludes /api, update only on prompt');
  check(html.includes('id="update-banner"') &&
    html.includes('id="btn-update-refresh"') &&
    mainSrc.includes('updatefound') &&
    mainSrc.includes('controllerchange') &&
    mainSrc.includes("postMessage({ type: 'SKIP_WAITING' })"),
    'SW update prompt/refresh flow wired');
  check(html.indexOf('js/core/offline.js') !== -1 &&
    html.indexOf('js/core/offline.js') <
      html.indexOf('js/transport/local-transport.js'),
    'offline core loads before local transport');

  /* ---- menu + i18n ---- */
  const primary = (html.match(/data-primary-choice/g) || []).length;
  check(primary >= 1 && primary <= 5,
    'Play primary choices still <=5 (' + primary + ')');
  for (const id of ['btn-open-vs', 'vs-sheet', 'btn-mode-vs', 'btn-mode-pass',
    'vs-mode-panel', 'pass-mode-panel', 'btn-vs-computer', 'btn-pass-play',
    'resume-card', 'btn-resume-offline', 'vs-turn', 'pass-turn',
    'pass-type-0', 'pass-name-3', 'btn-pause-hud']) {
    check(html.includes('id="' + id + '"'), 'offline UI id present: ' + id);
  }
  const playPanel = html.slice(html.indexOf('data-menu-panel="play"'),
    html.indexOf('data-menu-panel="social"'));
  check(playPanel.includes('btn-pass-play') &&
    playPanel.includes('btn-resume-offline'),
    'offline choices live in Play menu (<=2 taps)');
  const codes = Object.keys(I18N.STRINGS);
  check(codes.length === 9 &&
    codes.every((c) => Object.keys(I18N.STRINGS[c]).length === 528),
    '528 i18n keys in all 9 languages');
  for (const key of ['offlinePlay', 'passPlay', 'resumeGame', 'timerOff',
    'connectionLostOffline', 'updateAvailable', 'pauseGame']) {
    check(codes.every((c) => typeof I18N.STRINGS[c][key] === 'string' &&
      I18N.STRINGS[c][key].length > 2), 'i18n key in all languages: ' + key);
  }
  check(I18N.STRINGS.ur.passPlay.includes('باری') &&
    I18N.STRINGS.ur.offlinePlay.includes('آف لائن'),
    'Urdu offline strings natural (باری باری / آف لائن)');

  /* ---- round-5 fixes ---- */
  const css = read('css/style.css');
  const ui = read('js/ui.js');
  const board = read('js/board3d.js');
  check(css.includes('.fps-meter') &&
    /bottom: calc\(12px \+ var\(--safe-bottom\)\)/.test(css) &&
    css.includes('pointer-events: none'),
    'R5: FPS meter bottom-left, pointer-events none');
  check(css.includes('bottom: calc(30px + var(--safe-bottom))') &&
    css.includes('.dice-label') && css.includes('padding: 2px 10px 3px') &&
    !css.includes('margin: -12px -16px'),
    'R5: dice button/label clear of viewport bottom + safe area');
  check(ui.includes("'👁 ' + specN") && ui.includes('specBanner.hidden = false'),
    'R5: spectator 👁 n always visible in game for players');
  check(ui.includes("uid.indexOf('bot-') === 0) return 'online'") &&
    ui.includes("if (state === 'empty') return null"),
    'R5: bot seats green dot, empty seats none');
  check((board.match(/emissiveIntensity = active \? 0\.12/g) || []).length === 2 &&
    !board.includes('emissiveIntensity = active ? 0.45'),
    'R5: highlight emissive 0.12 ring-led, pawn colour preserved');

  console.log('offline: ' + checks + '/' + checks + ' checks passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
