/*
 * Ludo Arena 3D — app wiring.
 * Owns state and logic; UI (js/ui.js) renders, Board2D (SVG) draws
 * the default board (Board3D only if the player opts in),
 * Net (js/net.js) owns sessions. Online play is server-authoritative:
 * this client only sends intents (POST /api/*, anonymous-auth token) and
 * renders the read-only room state the server writes — it can never
 * forge dice, moves or scores. Vs-computer stays fully local.
 */
'use strict';
import { Board2D } from './board2d.js';
// v3.1.0: the flat 2D board is the default renderer. Three.js +
// board3d.js (~1.3 MB) are imported lazily ONLY if the player picks
// Board: 3D in Settings, so phones never download/parse/WebGL-init
// the 3D stack for normal play (Saud: browser interface laggy).

const UI = window.UI;
const I18N = window.I18N || null;
const ErrorManager = window.ErrorManager || null;
if (ErrorManager) {
  ErrorManager.setToastHandler((msg) => UI.toast(msg, 'error'));
  if (ErrorManager.setReportHandler) {
    ErrorManager.setReportHandler((entry) => reportClientError(entry));
  }
  ErrorManager.installGlobalHandlers(window);
}
function t(key, vars) { return I18N ? I18N.t(key, vars) : key; }
let lobbyRooms = [];
const leftRoomIds = new Set(); // rooms I left: never list as PLAYING (v3.1.3)
let localStatsRecordedKey = null;
const BASE_PIECES = [[-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]];
const TURN_MS = 30000;

/* ---------------- persistent identity ---------------- */

function storageGet(key) {
  try { return window.localStorage.getItem(key); } catch (e) { return null; }
}
function storageSet(key, value) {
  try { window.localStorage.setItem(key, value); } catch (e) { /* private mode */ }
}
function storageRemove(key) {
  try { window.localStorage.removeItem(key); } catch (e) { /* private mode */ }
}
const OFFLINE_SAVE_KEY = 'ludoOfflineSaveV1';
const TAB_ID = 'tab-' + Date.now().toString(36) + '-' +
  Math.random().toString(36).slice(2, 8);
let lastSaveStampSeen = 0;
let saveGuardToastShown = false;
/* Two-tab guard (M6): never silently overwrite a newer save written
 * by another tab. Own writes stamp TAB_ID + savedAt. */
function writeOfflineSave(save) {
  if (!save) return false;
  const Offline = window.LudoOffline;
  const existing = Offline
    ? Offline.parseSave(storageGet(OFFLINE_SAVE_KEY)) : null;
  if (existing && existing.tabId && existing.tabId !== TAB_ID &&
      existing.savedAt > lastSaveStampSeen &&
      existing.savedAt >= (save.savedAt || 0)) {
    if (!saveGuardToastShown) {
      saveGuardToastShown = true;
      UI.toast(t('saveOtherTab'), 'error');
    }
    return false;
  }
  save.tabId = TAB_ID;
  storageSet(OFFLINE_SAVE_KEY, JSON.stringify(save));
  lastSaveStampSeen = save.savedAt || Date.now();
  return true;
}
let currentOfflineSetup = null;
let pausingOffline = false;

// Local-mode identity only. Online, identity is the Firebase anonymous
// auth uid (session.uid, resolved async) — see activeUid().
let myUid = storageGet('ludoUid');
if (!myUid) {
  myUid = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  storageSet('ludoUid', myUid);
}
let myName = (storageGet('ludoName') || '').trim();
let muted = storageGet('ludoMuted') === '1';
let selectedSeat = parseInt(storageGet('ludoSeat') || '0', 10);
if (!(selectedSeat >= 0 && selectedSeat <= 3)) selectedSeat = 0;

function isValidName(name) {
  return typeof name === 'string' && name.trim().length >= 2 && name.trim().length <= 16;
}

/* ---------------- sound ---------------- */

let audioReady = false;
function sound(method, arg) {
  try {
    if (window.Sound && typeof window.Sound[method] === 'function') {
      window.Sound[method](arg);
    }
  } catch (e) { /* audio must never break the game */ }
}
function unlockAudio() {
  if (!window.Sound) return;
  if (!audioReady) {
    audioReady = true;
    sound('init');
    sound('setMuted', muted);
  }
  sound('resume');
}
function currentSettings() {
  return lastSettings ||
    (window.Community && window.Community.settings
      ? window.Community.settings() : null);
}
function haptic(pattern) {
  const settings = currentSettings();
  if (settings && settings.haptics === false) return;
  try {
    if (navigator.vibrate) navigator.vibrate(pattern || 18);
  } catch (e) { /* haptics are optional */ }
}
let ambientOn = false;
function setAmbient(on) {
  if (ambientOn === on) return;
  ambientOn = on;
  if (audioReady) sound('ambient', on);
}

/* ---------------- 3D board ---------------- */

let board = null;
let boardReady = false;

function boardCall(method, ...args) {
  if (!boardReady || !board || typeof board[method] !== 'function') return undefined;
  try {
    return board[method](...args);
  } catch (e) {
    console.warn('[ludo] board.' + method + ' failed', e);
    return undefined;
  }
}
async function boardAnim(method, ...args) {
  const result = boardCall(method, ...args);
  if (result && typeof result.then === 'function') await result;
}

function attractBoard() {
  boardCall('clearHighlights');
  boardCall('setTurnGlow', null);
  boardCall('setPieces', BASE_PIECES.map((row) => row.slice()));
  boardCall('setDiceFace', 6);
}

let boardStyle = '2d';
let boardPendingStyle = null;
let boardSwitchSeq = 0;
let lastRenderMode = 'lobby';
let lastSettings = null;

async function loadBoardModule(style) {
  if (style === '3d') {
    const mod = await import('./board3d.js');
    return mod.Board3D || mod.default;
  }
  return Board2D;
}

async function initBoard(style) {
  const container = document.getElementById('scene');
  if (!container) return;
  const wanted = style === '3d' ? '3d' : '2d';
  boardPendingStyle = wanted;
  const seq = ++boardSwitchSeq;
  let BoardImpl;
  try {
    BoardImpl = await loadBoardModule(wanted);
  } catch (e) {
    // 3D chunk failed (offline first visit): fall back to 2D fast
    // board rather than no board at all.
    console.warn('[ludo] board module load failed, using 2D', e);
    BoardImpl = Board2D;
  }
  if (seq !== boardSwitchSeq) return; // a newer switch won
  boardPendingStyle = null;
  if (board && typeof board.dispose === 'function') {
    try { board.dispose(); } catch (e) { /* already gone */ }
  }
  board = null; boardReady = false;
  boardStyle = BoardImpl === Board2D ? '2d' : '3d';
  document.body.classList.toggle('board-2d', boardStyle === '2d');
  document.body.classList.toggle('board-3d', boardStyle === '3d');
  try {
    board = typeof BoardImpl.init === 'function' ? BoardImpl : new BoardImpl();
    board.init(container, {
      onPieceTap: (seat, piece) => { onPieceTap(seat, piece); },
      onBoardTapMiss: () => { haptic(12); },
      onDiceTap: () => { doRoll(); },
      onHop: (step) => { sound('hop', step); },
      onCapture: () => { sound('capture'); },
      onDiceLand: (value) => {
        if (value >= 1 && value <= 6) lastDiceValue = value;
      }
    });
    boardReady = true;
  } catch (e) {
    console.warn('[ludo] board unavailable, UI continues without it', e);
    boardReady = false;
    return;
  }
  lastBoardUiKey = '';
  lastHudRenderKey = '';
  boardCall('setRenderMode', lastRenderMode);
  if (lastSettings) {
    boardCall('setQuality', lastSettings.quality);
    boardCall('setAutoRotate', lastSettings.autoRotate);
    boardCall('setReducedMotion', lastSettings.reducedMotion);
  }
  // Reapply live state so switching mid-game loses nothing.
  if (currentRoom && currentRoom.state) {
    snapToState(currentRoom);
    updateTurnUi();
  } else {
    attractBoard();
  }
}

/* ---------------- session / room state ---------------- */

let onlineSession = null;
let onlineAvailable = false;
let localSession = null;
let localRoomUnsub = null;
let activeSession = null;      // session that owns the current room, if any
let activeKind = null;         // 'online' | 'local' | null
let currentRoom = null;
let currentRole = { seat: null, spectator: true, host: false };
let currentRoomId = null;
let prevStatus = null;
let localStarting = false;
let leaving = false;
let busyAction = false;
let pendingInvite = null;
let pendingAfterName = null;

/* Animation-sync bookkeeping */
let lastSeen = { moveSeq: -1, diceSeq: -1 };
let firstSnapshot = true;
let lastDiceValue = null;
let lastDiceSeat = null; // whose roll lastDiceValue was (v3.1.3)
let currentLegal = [];
let animQueue = Promise.resolve();
let animBacklog = 0;
let animGeneration = 0;
let winnerShownKey = null;
let turnSoundKey = null;
let lastLogKey = '';
let lastAnnouncedSeq = -1;
let lastSemanticKey = '';
let lastToastMoveSeq = -1;
let lastTurnSnapshotKey = null;
let lastTickSecond = null;
let rollLockUntil = 0;
let moveLockUntil = 0;
let rollInFlight = false;
let previewRollKey = null;
let lastBoardUiKey = '';
let lastHudRenderKey = '';
let autoTimer = 0;
let autoScheduledKey = null;
let autoDoneKey = null;
let leaveConfirmResolve = null;
let pendingUpdateWorker = null;
let updateRefreshArmed = false;

/* Local-first (v3.2.0): IndexedDB snapshot + intent queue.
 * UI animates from local prediction instantly; intents sync in
 * the background; server snapshot always wins on reconcile. */
let localStore = null;
let syncInFlight = false;
let syncTimer = 0;
let predictedMove = null; // {roomId,moveSeq,seat,piece,from,to,piecesAfter,key}
let lastBoardPieces = null;
let lastSnapshotSaveKey = '';
const animQueueCore = window.LudoAnimCore
  ? window.LudoAnimCore.createAnimQueue() : null;

function resetRoomTracking() {
  lastSeen = { moveSeq: -1, diceSeq: -1 };
  firstSnapshot = true;
  lastDiceValue = null;
  lastDiceSeat = null;
  currentLegal = [];
  winnerShownKey = null;
  turnSoundKey = null;
  lastLogKey = '';
  lastAnnouncedSeq = -1;
  lastSemanticKey = '';
  lastToastMoveSeq = -1;
  lastTurnSnapshotKey = null;
  lastTickSecond = null;
  lastBoardUiKey = '';
  lastHudRenderKey = '';
  cancelAutomation();
  prevStatus = null;
  predictedMove = null;
  lastBoardPieces = null;
  animGeneration++;
}

function mySeat() {
  return currentRole && currentRole.seat != null ? currentRole.seat : null;
}

// The uid that identifies "me" in the active room: the anonymous-auth
// uid online (null until auth resolves — callers must cope), the local
// uid vs computer.
function activeUid() {
  if (activeKind === 'online') {
    return onlineSession && onlineSession.uid ? onlineSession.uid : null;
  }
  return myUid;
}

/* Public presence heartbeats (display-only connection dots).
 * Local vs-computer has no presence map: null means "all online". */
function presenceMapNow() {
  return activeKind === 'online' && onlineSession &&
    typeof onlineSession.presenceMap === 'function'
    ? onlineSession.presenceMap() : null;
}
let lastConnectionSignature = '';
function refreshConnectionIndicators() {
  if (!currentRoom || !UI.seatConnectionState) return;
  const presence = presenceMapNow();
  const signature = (currentRoom.seats || []).map((seat) =>
    UI.seatConnectionState(seat, presence, Date.now(), activeUid())
  ).join(',') + '|' + (currentRoom.spectatorCount || 0);
  if (signature === lastConnectionSignature) return;
  lastConnectionSignature = signature;
  if (currentRoom.status === 'waiting') {
    UI.renderRoom(currentRoom, currentRole, activeUid(), roomHandlers());
  } else {
    renderHudState();
  }
}

// Prefer a human-readable server error; never surface raw error codes.
const ERROR_MESSAGE_KEYS = {
  network_error: 'errNetwork', unauthorized: 'errUnauthorized',
  rate_limited: 'errRateLimited', reclaim_rate_limited: 'errRateLimited',
  room_not_found: 'errRoomNotFound', not_your_turn: 'errNotYourTurn',
  illegal_move: 'errIllegalMove', stale_move: 'errStaleMove',
  dice_already_rolled: 'errDiceRolled', roll_first: 'errRollFirst',
  game_not_playing: 'errGameNotPlaying', game_finished: 'errGameFinished',
  host_only: 'errHostOnly', seat_taken: 'errSeatTaken',
  invalid_rejoin_code: 'errRejoinCode', recovery_not_found: 'errRecoveryNotFound',
  recovery_unavailable: 'errRecoveryUnavailable', recovery_pending: 'errRecoveryPending',
  recovery_declined: 'errRecoveryDeclined', server_error: 'errServer',
  need_four_players: 'needFourPlayers', need_two_players: 'needTwoPlayers',
  chat_muted: 'errChatMuted', blocked_room: 'errBlockedRoom',
  friend_list_full: 'errFriendListFull',
  block_list_full: 'errBlockListFull', invite_limit: 'errInviteLimit',
  invite_expired: 'inviteExpired', slow_mode: 'errSlowMode',
  replay_not_found: 'errReplayNotFound',
  replay_expired: 'errReplayExpired'
};
function friendlyError(session, fallback) {
  const code = session && session.lastErrorCode;
  if (code && ERROR_MESSAGE_KEYS[code]) return t(ERROR_MESSAGE_KEYS[code]);
  const err = session && session.lastError;
  if (typeof err === 'string' && err.indexOf(' ') !== -1 && err.indexOf('_') === -1) {
    return err;
  }
  return fallback;
}

function inviteUrl(roomId) {
  const url = new URL(window.location.href);
  url.search = '?room=' + encodeURIComponent(roomId);
  url.hash = '';
  return url.toString();
}
function setUrlRoom(roomId) {
  try {
    const url = new URL(window.location.href);
    if (roomId) url.searchParams.set('room', roomId);
    else url.searchParams.delete('room');
    window.history.replaceState(null, '', url.toString());
  } catch (e) { /* file:// etc. */ }
}

/* ---------------- local-first store + sync (v3.2.0) ---------------- */

function initLocalStore() {
  if (localStore || !window.LudoLocalStore) return;
  try {
    const adapter = window.LudoLocalStore.indexedDbAdapter('ludo-arena-local');
    localStore = window.LudoLocalStore.createLocalStore(adapter);
  } catch (e) {
    localStore = window.LudoLocalStore.createLocalStore(
      window.LudoLocalStore.memoryAdapter());
  }
  // Queued intents from before a reload sync as soon as the
  // online session exists; server re-validates every one.
  localStore.queue.load().then(() => scheduleSync(300));
  window.addEventListener('online', () => scheduleSync(0));
}
function scheduleSync(delayMs) {
  window.clearTimeout(syncTimer);
  syncTimer = window.setTimeout(syncLocalQueue, delayMs || 0);
}
async function queueIntent(action, body) {
  initLocalStore();
  if (!localStore) return null;
  const record = await localStore.queue.enqueue(action, body);
  if (record) {
    localStore.recordEvent({ type: 'intent-queued', action });
    scheduleSync(0);
  }
  return record;
}
async function syncLocalQueue() {
  if (syncInFlight || !localStore || !onlineSession) return;
  syncInFlight = true;
  try {
    for (;;) {
      const due = await localStore.queue.due();
      if (!due.length) break;
      const rec = due[0];
      const body = { roomId: rec.roomId, idempotencyKey: rec.idempotencyKey };
      if (rec.action === 'move') {
        body.piece = rec.piece; body.moveSeq = rec.moveSeq;
      }
      if (rec.action === 'move') {
    // No live prediction: snapshot already reconciled this move
    // (response lost, retry met stale_move). Stay silent.
    return;
  }
  if (rec.action === 'chat') {
        if (rec.text) body.text = rec.text;
        if (rec.emote) body.emote = rec.emote;
      }
      const res = await onlineSession.intent(rec.action, body);
      if (res) {
        await localStore.queue.ack(rec.idempotencyKey);
        localStore.recordEvent({ type: 'intent-acked', action: rec.action });
        continue;
      }
      const status = onlineSession.lastErrorStatus;
      const permanent = status >= 400 && status < 500 && status !== 429;
      const failed = await localStore.queue.fail(
        rec.idempotencyKey, permanent);
      if (permanent || (failed && failed.status === 'failed')) {
        onIntentRejected(rec);
      }
      break; // backoff / next due handled by timer below
    }
  } catch (e) {
    console.warn('[ludo] local sync failed', e);
  } finally {
    syncInFlight = false;
    if (localStore) {
      const pending = await localStore.queue.pending();
      if (pending.length) {
        const nextAt = Math.min(...pending.map((r) => r.nextAt || 0));
        scheduleSync(Math.max(250, nextAt - Date.now()));
      }
    }
  }
}
function onIntentRejected(rec) {
  localStore.recordEvent({ type: 'intent-rejected', action: rec.action });
  if (rec.action === 'roll') {
    // Snapshot already shows a dice: the roll landed, only the
    // response was lost. Nothing to correct or complain about.
    if (currentRoom && currentRoom.state && currentRoom.state.dice) return;
    previewRollKey = null;
    boardCall('setDiceFace', lastDiceValue || 6);
    UI.toast(friendlyError(onlineSession, t('rollTryAgain')));
    lastHudRenderKey = '';
    renderHudState();
    return;
  }
  if (rec.action === 'move' && predictedMove &&
      predictedMove.key === rec.idempotencyKey) {
    const pred = predictedMove;
    predictedMove = null;
    // Animate back — never teleport — then resync from authority.
    enqueue(async () => {
      await boardAnim('animateRollback',
        pred.seat, pred.piece, pred.to, pred.from);
      if (currentRoom && currentRoom.state) snapToState(currentRoom);
    });
    UI.toast(friendlyError(onlineSession, t('moveNotAllowed')));
    if (onlineSession && typeof onlineSession.resync === 'function') {
      Promise.resolve(onlineSession.resync()).catch(() => {});
    }
    return;
  }
  if (rec.action === 'move') {
    // No live prediction: snapshot already reconciled this move
    // (response lost, retry met stale_move). Stay silent.
    return;
  }
  if (rec.action === 'chat') {
    UI.toast(friendlyError(onlineSession, t('messageFailed')), 'error');
  }
}

/* ---------------- animation queue ---------------- */

function enqueue(task) {
  animBacklog++;
  animQueue = animQueue.then(async () => {
    try {
      await task();
    } catch (e) {
      console.warn('[ludo] animation task failed', e);
    } finally {
      animBacklog = Math.max(0, animBacklog - 1);
      if (animBacklog === 0) onAnimationsSettled();
    }
  });
  return animQueue;
}

function onAnimationsSettled() {
  if (!currentRoom) return;
  if (currentRoom.status === 'playing' || currentRoom.status === 'finished') {
    updateTurnUi();
    maybeShowWinner();
    maybeShowPendingUpdate();
  }
}

function snapToState(room) {
  const state = room && room.state;
  boardCall('clearHighlights');
  if (!state) {
    attractBoard();
    return;
  }
  lastBoardPieces = state.pieces.map((row) => row.slice());
  boardCall('setPieces', state.pieces);
  if (state.dice && state.dice.value) {
    lastDiceValue = state.dice.value;
    lastDiceSeat = state.dice.by != null ? state.dice.by : state.turn;
    boardCall('setDiceFace', state.dice.value);
  } else if (lastDiceValue) {
    boardCall('setDiceFace', lastDiceValue);
  }
  boardCall('setTurnGlow', room.status === 'playing' ? state.turn : null);
}

/*
 * Reconcile a fresh room snapshot with what is on screen.
 * Dice rolls and moves are animated in order through the queue; if we fall
 * behind (spectator catching up, hidden tab, missed moves) we snap instead.
 */
function processStateSync(room) {
  const state = room.state;
  if (!state) {
    attractBoard();
    lastSeen = { moveSeq: -1, diceSeq: -1 };
    return;
  }
  const moveSeq = state.moveSeq || 0;
  const diceSeq = state.dice ? state.dice.seq : null;

  // Rematch reset straight into a new game.
  if (moveSeq < lastSeen.moveSeq) {
    firstSnapshot = true;
    winnerShownKey = null;
    UI.hideWinner();
  }

  if (firstSnapshot) {
    firstSnapshot = false;
    lastSeen = { moveSeq, diceSeq: diceSeq == null ? -1 : diceSeq };
    snapToState(room);
    return;
  }

  const diceIsNew = !!state.dice && state.dice.seq !== lastSeen.diceSeq;
  const moveAdvanced = moveSeq > lastSeen.moveSeq;
  // A new turn begins: yesterday's toast (time-up etc.) dies now.
  if (moveAdvanced && UI.clearToasts) UI.clearToasts();
  const moveJump = moveSeq - lastSeen.moveSeq;
  if (!diceIsNew && !moveAdvanced) return;

  lastSeen = {
    moveSeq,
    diceSeq: diceSeq == null ? lastSeen.diceSeq : diceSeq
  };

  // Timeout / forfeit toasts fire once per moveSeq, immediately (not
  // behind the animation queue, and never skipped by a snap). The two
  // are distinct server markers: forfeit = three 6s, auto = turn timer.
  if (moveAdvanced && state.lastMove && moveSeq !== lastToastMoveSeq &&
      (state.lastMove.forfeit || state.lastMove.auto)) {
    lastToastMoveSeq = moveSeq;
    const seat = state.lastMove.seat;
    if (state.lastMove.forfeit) {
      UI.toast(seat === mySeat()
        ? t('threeSixesYou')
        : t('threeSixes', { color: UI.seatName(seat) }), undefined, 2200);
    } else {
      UI.toast(seat === mySeat()
        ? t('timeUpAutoYou')
        : t('ranOutAuto', { color: UI.seatName(seat) }), undefined, 2200);
    }
  }

  // v3.2.0: opponent moves queue and animate in order, speeding
  // up when behind — never teleport. Snap only when the tab was
  // hidden (animations could not have been seen anyway).
  const shouldSnap = document.hidden;
  if (shouldSnap) {
    animGeneration++; // queued tasks become no-ops
    snapToState(room);
    updateTurnUi();
    return;
  }

  const generation = animGeneration;

  if (diceIsNew) {
    const value = state.dice.value;
    lastDiceValue = value;
    lastDiceSeat = state.dice.by != null ? state.dice.by : state.turn;
    const ownPreview = previewRollKey === currentRoomId + ':' + moveSeq ||
      boardCall('isDiceTumbling');
    if (ownPreview) {
      // Settle the already-tumbling dice NOW on the server face —
      // never queue it behind move animations (that was the lag).
      previewRollKey = null;
      boardAnim('animateRoll', value);
    } else {
      enqueue(async () => {
        if (generation !== animGeneration) return;
        sound('dice');
        await boardAnim('animateRoll', value);
      });
    }
  }

  if (moveAdvanced) {
    const lastMove = state.lastMove;
    const piecesAfter = state.pieces;
    enqueue(async () => {
      if (generation !== animGeneration) {
        if (currentRoom) snapToState(currentRoom);
        return;
      }
      if (lastMove && lastMove.captured && lastMove.captured.length) {
        boardCall('focusPulse');
      }
      if (lastMove && lastMove.to === 56) {
        boardCall('focusPulse');
        sound('home');
      }
      const pred = predictedMove;
      const predMatched = pred && lastMove &&
        pred.roomId === room.id && pred.seat === lastMove.seat &&
        pred.piece === lastMove.piece && pred.to === lastMove.to;
      if (predMatched) {
        // Optimistic animation already showed this exact move;
        // server confirmed it. Reconcile = no correction.
        predictedMove = null;
        if (localStore) {
          localStore.recordEvent({ type: 'prediction-confirmed' });
        }
      } else if (lastMove && lastMove.piece >= 0 &&
          lastMove.from !== lastMove.to && moveJump === 1) {
        const speed = animQueueCore ? animQueueCore.timeScale() : 1;
        await boardAnim(
          'animateMove',
          lastMove.seat,
          lastMove.piece,
          lastMove.from,
          lastMove.to,
          lastMove.captured || [],
          speed
        );
      } else if (lastBoardPieces) {
        // Missed several moves (reconnect/catch-up): animate the
        // piece diffs smoothly instead of teleporting. Server
        // pieces win; prediction (if any) is corrected here.
        const rec = window.LudoLocalStore
          ? window.LudoLocalStore.reconcile(state, lastBoardPieces)
          : { diffs: [] };
        predictedMove = null;
        for (const diff of rec.diffs) {
          if (generation !== animGeneration) break;
          await boardAnim('animateMove', diff.seat, diff.piece,
            diff.from, diff.to, [], 1.6);
        }
      }
      // Forfeit/pass/auto resolutions need no piece animation; their
      // toast already fired in processStateSync.
      // Settle stacking, unless a newer move is already queued behind us.
      if (generation === animGeneration && lastSeen.moveSeq === moveSeq) {
        lastBoardPieces = piecesAfter.map((row) => row.slice());
        boardCall('setPieces', piecesAfter);
      } else if (generation !== animGeneration && currentRoom) {
        snapToState(currentRoom);
      }
    });
  }
}

/* ---------------- turn computation / HUD ---------------- */

/*
 * Fail closed (Milestone 1): if the shared rules engine is missing or
 * throws, NO piece is selectable and the dice stays disabled. The old
 * permissive fallback (all pieces selectable) could send illegal moves
 * and confuse the player; the server would reject them anyway. Instead
 * we log, toast a recoverable error, and request fresh authoritative
 * state via the session resync path.
 */
let rulesFailed = false;
let rulesFailureKey = null;
function reportRulesFailure(err) {
  rulesFailed = true;
  const room = currentRoom;
  const key = (currentRoomId || '') + ':' +
    (room && room.state ? room.state.moveSeq : '') + ':' +
    (room && room.state && room.state.dice ? room.state.dice.value : '');
  if (rulesFailureKey === key) return;
  rulesFailureKey = key;
  if (ErrorManager) {
    ErrorManager.report(err, 'legal-moves', {
      toast: t('movesCalcError')
    });
  } else {
    console.error('[ludo] legal-move calculation failed; failing closed', err);
    UI.toast(t('movesCalcError'), 'error');
  }
  boardCall('clearHighlights');
  currentLegal = [];
  if (activeSession && typeof activeSession.resync === 'function') {
    Promise.resolve(activeSession.resync())
      .catch(() => { /* banner/timer paths still recover */ })
      .then(() => { updateTurnUi(); });
  }
}
function isTeamRoom(room) {
  return !!(room && room.options && room.options.teamMode);
}
/* Whose pieces move on the current turn slot (2v2: a finished seat
 * controls its teammate's pieces). Display/input only — the server
 * re-derives this from stored pieces for every intent. */
function effectiveSeatNow() {
  const room = currentRoom;
  if (!room || !room.state) return null;
  if (!isTeamRoom(room) || !window.LudoRules ||
      typeof window.LudoRules.effectiveSeat !== 'function') {
    return room.state.turn;
  }
  return window.LudoRules.effectiveSeat(
    room.state.pieces, room.state.turn, room.options);
}
function legalMovesNow() {
  const room = currentRoom;
  const seat = mySeat();
  if (!room || room.status !== 'playing' || !room.state || seat == null) return [];
  if (room.state.turn !== seat || !room.state.dice) return [];
  const dice = room.state.dice.value;
  if (!window.LudoRules || typeof window.LudoRules.legalMovesForTurn !== 'function') {
    reportRulesFailure(new Error('LudoRules engine unavailable'));
    return [];
  }
  try {
    const legal = window.LudoRules.legalMovesForTurn(
      room.state.pieces, seat, dice, room.options) || [];
    rulesFailed = false;
    rulesFailureKey = null;
    return legal;
  } catch (e) {
    reportRulesFailure(e);
    return [];
  }
}

function turnMsForRoom(room) {
  const secs = room && room.options && room.options.turnSeconds;
  if (secs === 0) return 0; // offline timer off
  return [15, 30, 60].indexOf(secs) !== -1 ? secs * 1000 : TURN_MS;
}

function turnDeadlineMs(room) {
  if (!room || room.status !== 'playing' || !room.state) return null;
  if (!turnMsForRoom(room)) return null; // timer off: no deadline
  let base = (room.state.dice && room.state.dice.ts) ||
    (room.state.lastMove && room.state.lastMove.ts) ||
    room.startedAt || room.createdAt;
  if (!base) return null;
  if (base < 1e11) base *= 1000; // seconds -> ms, just in case
  return base + turnMsForRoom(room);
}

function computeTurn() {
  const room = currentRoom;
  const seat = mySeat();
  const state = room && room.state;
  const playing = !!room && room.status === 'playing' && !!state;
  const isMyTurn = playing && seat != null && state.turn === seat;
  // Snapshot-derived only (round-3 defects 4-6): legal moves, banner
  // and highlight must agree with the latest server snapshot the
  // instant it arrives — never gated on dice/move animation backlog.
  const legal = legalMovesNow();
  // v3.1.4: canRoll is THE dice-control state — visible label/pulse,
  // aria-label and disabled all derive from it (UI.renderDice), so
  // it must be true exactly when the banner says "Your turn — roll".
  // Animation backlog / roll lock no longer disable the control
  // under a "Roll" label; doRoll queues the tap until they settle.
  const canRoll = isMyTurn && !state.dice && !rulesFailed;
  const canMove = isMyTurn && !!state.dice && !rulesFailed &&
    legal.length > 0;

  let banner;
  if (!room || !state) {
    banner = t('waiting') + '…';
  } else if (room.status === 'finished') {
    banner = state.winningTeam != null
      ? t('teamWins', { team: I18N ? I18N.teamName(state.winningTeam) : '' })
      : state.winner != null
        ? t('wins', { name: UI.seatName(state.winner) }) : t('gameOver');
  } else if (isMyTurn) {
    // Pass-and-play: several humans share this device, so "your turn"
    // is ambiguous — name the current human in every banner state.
    const passMode = activeKind === 'local' && currentOfflineSetup &&
      currentOfflineSetup.mode === 'pass';
    const myNameNow = room.seats && room.seats[seat] && room.seats[seat].name
      ? (I18N ? I18N.bidi(room.seats[seat].name) : room.seats[seat].name) : UI.seatName(seat);
    const effSeat = effectiveSeatNow();
    const controlling = isTeamRoom(room) && effSeat !== seat
      ? ' — ' + t('teamControlling', { name: myNameNow }) : '';
    if (rulesFailed) banner = t('resyncing');
    else if (!state.dice) {
      banner = passMode ? t('passYourTurn', { name: myNameNow }) : t('yourTurn');
    } else if (legal.length > 0) {
      const autoMove = window.LudoAutomation &&
        window.LudoAutomation.shouldAutoMove(currentSettings()) &&
        window.LudoAutomation.chooseAutoMove(legal);
      banner = autoMove
        ? t('youRolled', { n: state.dice.value }) + ' — ' +
          t('autoMovedBanner')
        : passMode
          ? t('passRolledTap', { name: myNameNow, n: state.dice.value })
          : t('youRolled', { n: state.dice.value }) + ' — ' + t('tapPiece');
    } else {
      // No legal move: say so atomically from this snapshot; never
      // tell the player to tap a piece when the turn has passed.
      banner = passMode
        ? t('passRolledNoMoves', { name: myNameNow, n: state.dice.value })
        : t('youRolled', { n: state.dice.value }) + ' — ' + t('noMoves');
    }
    if (controlling && !rulesFailed) banner += controlling;
  } else if (playing) {
    const seatData = room.seats && room.seats[state.turn];
    const who = seatData && seatData.name
      ? (I18N ? I18N.bidi(seatData.name) : seatData.name) : UI.seatName(state.turn);
    if (isTeamRoom(room) && !state.dice) {
      banner = t('teamTurnBanner', {
        team: I18N ? I18N.teamName(state.turn % 2) : '', name: who
      });
    } else {
      banner = state.dice
        ? t('nameRolled', { name: who, n: state.dice.value })
        : t('isPlaying', { name: who });
    }
    const effOther = effectiveSeatNow();
    if (isTeamRoom(room) && effOther !== state.turn) {
      banner += ' — ' + t('teamControlling', { name: who });
    }
  } else {
    banner = t('waiting') + '…';
  }

  /*
   * Dice button state is derived from the same snapshot as the banner,
   * so the two can never disagree (v3.1.3): the face ALWAYS shows the
   * last rolled value and whose roll it was, until the next roll —
   * never reset to "?" after an auto-move, and never a stale value
   * presented as the current bot's roll. "?" only before any roll.
   * When it is my turn to roll again the button stays enabled and the
   * label adds the Roll action after the last-roll fact.
   */
  const rollerName = (seatIdx) => {
    const sd = room && room.seats && room.seats[seatIdx];
    return sd && sd.name
      ? (I18N ? I18N.bidi(sd.name) : sd.name) : UI.seatName(seatIdx);
  };
  const lastRollLabel = (seatIdx, value) => seatIdx != null && seatIdx === seat
    ? t('youRolled', { n: value })
    : t('nameRolled', { name: rollerName(seatIdx), n: value });
  let diceValue = null;
  let diceLabel = t('roll');
  let diceStale = false;
  if (state && state.dice) {
    diceValue = state.dice.value;
    const by = state.dice.by != null ? state.dice.by : state.turn;
    diceLabel = canMove ? t('move') : lastRollLabel(by, diceValue);
  } else if (lastDiceValue) {
    diceValue = lastDiceValue;
    diceStale = true;
    diceLabel = lastRollLabel(lastDiceSeat, diceValue) +
      (isMyTurn ? ' \u00b7 ' + t('roll') : '');
  } else if (isMyTurn) {
    diceValue = null;
    diceLabel = t('roll');
  }
  return {
    myTurn: isMyTurn,
    canRoll,
    canMovePieces: canMove,
    legal,
    bannerText: banner,
    diceValue,
    diceLabel,
    diceStale,
    deadlineMs: turnDeadlineMs(room),
    turnMs: turnMsForRoom(room),
    nowMs: Date.now(),
    presence: presenceMapNow(),
    myUid: activeUid(),
    mySeat: seat,
    effectiveSeat: effectiveSeatNow(),
    canPause: activeKind === 'local' && playing,
    localBotSeats: localBotSeats()
  };
}

function renderHudState() {
  renderAutoRollChip();
  if (!currentRoom) return;
  const turn = computeTurn();
  // Diff state updates: chat/heartbeat snapshots with identical HUD
  // facts never rebuild player cards or dice pips. Timer bar is
  // updated separately by the timer loop.
  const presence = presenceMapNow();
  const connKey = UI.seatConnectionState
    ? (currentRoom.seats || []).map((seat) =>
        UI.seatConnectionState(seat, presence, Date.now(), activeUid())
      ).join(',')
    : '';
  const key = JSON.stringify([
    currentRoom.id, currentRoom.status, currentRoom.seats,
    currentRoom.spectatorCount, currentRoom.options,
    currentRoom.state && currentRoom.state.turn,
    currentRoom.state && currentRoom.state.dice,
    currentRoom.state && currentRoom.state.pieces,
    currentRoom.state && currentRoom.state.winner,
    currentRole, turn.myTurn, turn.canRoll, turn.canMovePieces,
    turn.legal.map((m) => m.seat + ':' + m.piece), turn.bannerText,
    turn.diceValue, turn.diceLabel, turn.diceStale, turn.mySeat,
    turn.effectiveSeat, turn.canPause, connKey,
    I18N && I18N.lang(), activeKind
  ]);
  if (key === lastHudRenderKey) return;
  lastHudRenderKey = key;
  UI.renderHud(currentRoom, currentRole, turn, {
    onRoll: () => { doRoll(); },
    onLeave: () => { leaveGame(); },
    onPause: () => { pauseOfflineGame(); }
  });
}

/* ---------------- automation (Saud 12 Dec 20:12) ----------------
 * Easy gameplay: auto-roll (offline on / online off by default),
 * auto-move when only one real choice exists (identical base pieces
 * on a 6 count as one choice), instant no-move pass. Automation
 * only sends the same intents a tap would — server/local authority
 * and legality are unchanged, and any manual tap cancels it. */
/* In-game auto-roll chip (v3.1.2): auto-roll offline defaults ON
   (Saud's automation order), so the off switch must be one tap
   from the dice, not buried in Settings. The chip flips the
   setting for the CURRENT kind (local -> autoRollOffline,
   online -> autoRollOnline) through the same save+apply path as
   Settings; applySettings re-runs automation scheduling, so
   turning it off cancels a pending auto-roll and turning it on
   mid-turn schedules one. Spectators never see it. */
function autoRollSettingKey() {
  return activeKind === 'online' ? 'autoRollOnline' : 'autoRollOffline';
}
function renderAutoRollChip() {
  const chip = document.getElementById('btn-auto-roll-chip');
  if (!chip) return;
  const show = !!currentRoom && currentRoom.status === 'playing' &&
    mySeat() != null;
  chip.hidden = !show;
  if (!show) return;
  const key = autoRollSettingKey();
  const settings = currentSettings();
  const on = window.LudoAutomation
    ? window.LudoAutomation.shouldAutoRoll(settings, activeKind)
    : key === 'autoRollOnline'
      ? !!(settings && settings.autoRollOnline === true)
      : !(settings && settings.autoRollOffline === false);
  chip.setAttribute('aria-pressed', on ? 'true' : 'false');
  chip.classList.toggle('is-on', on);
  const label = document.getElementById('auto-roll-chip-label');
  if (label) {
    label.removeAttribute('data-i18n');
    label.textContent = (on ? '\u2713 ' : '') + t(key);
  }
}
function toggleAutoRollChip() {
  if (!currentRoom || currentRoom.status !== 'playing' ||
      mySeat() == null) return;
  const key = autoRollSettingKey();
  const settings = currentSettings();
  const on = window.LudoAutomation
    ? window.LudoAutomation.shouldAutoRoll(settings, activeKind)
    : key === 'autoRollOnline'
      ? !!(settings && settings.autoRollOnline === true)
      : !(settings && settings.autoRollOffline === false);
  unlockAudio();
  haptic(14);
  if (window.Community && window.Community.setSetting) {
    window.Community.setSetting(key, !on); // save + applySettings
  } else if (settings) {
    settings[key] = !on;
    applySettings(settings);
  }
  renderAutoRollChip();
}
function cancelAutomation() {
  if (autoTimer) window.clearTimeout(autoTimer);
  autoTimer = 0;
  autoScheduledKey = null;
}
function scheduleAutomation(turn) {
  const room = currentRoom;
  if (!room || room.status !== 'playing' || !room.state || !turn ||
      !turn.myTurn || rulesFailed || leaving) {
    cancelAutomation();
    return;
  }
  const settings = currentSettings();
  const Automation = window.LudoAutomation;
  const state = room.state;
  const baseKey = [room.id, state.moveSeq || 0, state.turn,
    state.dice ? state.dice.seq : '-'].join('|');

  // No legal move / three 6s: banner already says so instantly;
  // online, ask the server to resolve the pass now instead of
  // waiting for the next need-based tick. Local resolves itself.
  const forfeit = state.dice && state.dice.value === 6 &&
    state.sixStreak >= 2 &&
    (!room.options || room.options.sixBonus !== false);
  if (state.dice && (forfeit || turn.legal.length === 0)) {
    const key = baseKey + '|pass';
    if (activeKind === 'online' && autoDoneKey !== key &&
        autoScheduledKey !== key) {
      cancelAutomation();
      autoScheduledKey = key;
      autoTimer = window.setTimeout(() => {
        autoTimer = 0;
        autoScheduledKey = null;
        autoDoneKey = key;
        if (onlineSession && currentRoom && currentRoom.id === room.id) {
          onlineSession.intent('tick', { roomId: room.id })
            .catch(() => { /* need-based tick still resolves */ });
        }
      }, 250);
    }
    return;
  }

  if (!state.dice) {
    if (!Automation || !Automation.shouldAutoRoll(settings, activeKind)) {
      cancelAutomation();
      return;
    }
    const key = baseKey + '|roll';
    if (autoDoneKey === key || autoScheduledKey === key) return;
    cancelAutomation();
    autoScheduledKey = key;
    autoTimer = window.setTimeout(() => {
      autoTimer = 0;
      autoScheduledKey = null;
      if (!currentRoom || currentRoom.id !== room.id ||
          !currentRoom.state || currentRoom.state.dice) return;
      if (!computeTurn().canRoll) {
        // Dice/move animation still settling: retry shortly rather
        // than dropping the auto-roll.
        scheduleAutomation(computeTurn());
        return;
      }
      autoDoneKey = key;
      doRoll(true);
    }, 450);
    return;
  }

  if (!Automation || !Automation.shouldAutoMove(settings)) {
    cancelAutomation();
    return;
  }
  const choice = Automation.chooseAutoMove(turn.legal);
  if (!choice) { cancelAutomation(); return; }
  const key = baseKey + '|move|' + choice.seat + ':' + choice.piece;
  if (autoDoneKey === key || autoScheduledKey === key) return;
  cancelAutomation();
  autoScheduledKey = key;
  // Short clear delay: the player sees the dice and the banner.
  autoTimer = window.setTimeout(() => {
    autoTimer = 0;
    autoScheduledKey = null;
    if (!currentRoom || currentRoom.id !== room.id ||
        !currentRoom.state || !currentRoom.state.dice ||
        (currentRoom.state.moveSeq || 0) !== (state.moveSeq || 0)) return;
    autoDoneKey = key;
    onPieceTap(choice.seat, choice.piece, true);
  }, 650);
}

/*
 * Highlights, turn glow, turn sound — derived from the latest server
 * snapshot immediately, even while dice/move animations are still
 * playing. The highlight must be ON in the same moment the banner
 * says "tap a glowing piece" (round-3 defect 4).
 */
function updateTurnUi() {
  const room = currentRoom;
  if (!room || room.status !== 'playing' || !room.state) {
    currentLegal = [];
    cancelAutomation();
    if (lastBoardUiKey !== 'none') {
      lastBoardUiKey = 'none';
      boardCall('clearHighlights');
      boardCall('setTurnGlow', null);
    }
    if (room) renderHudState();
    return;
  }
  const turn = computeTurn();
  currentLegal = turn.legal;
  // Diff: chat/presence snapshots must not re-apply board highlights
  // or turn glow when turn/dice/legal facts are unchanged.
  const boardKey = JSON.stringify([
    room.id, room.state.turn,
    room.state.dice ? room.state.dice.seq : '-',
    turn.canMovePieces,
    turn.legal.map((m) => m.seat + ':' + m.piece),
    boardStyle
  ]);
  if (boardKey !== lastBoardUiKey) {
    lastBoardUiKey = boardKey;
    boardCall('setTurnGlow', room.state.turn);
    if (turn.canMovePieces && mySeat() != null) {
      // Highlight the EFFECTIVE seat's pieces (teammate's in 2v2 when
      // the finished turn seat is controlling them).
      boardCall('setHighlights',
        turn.legal.length ? turn.legal[0].seat : mySeat(),
        turn.legal.map((m) => m.piece));
    } else {
      boardCall('clearHighlights');
    }
  }
  if (turn.myTurn && !room.state.dice) {
    const key = room.id + ':' + (room.state.moveSeq || 0) + ':' + room.state.turn;
    if (turnSoundKey !== key) {
      turnSoundKey = key;
      sound('turn');
    }
  }
  renderHudState();
  scheduleAutomation(turn);
}

/* ---------------- winner ---------------- */

function recordLocalStats(room, winner) {
  // Offline only: device-local stats, never online profile/leaderboard.
  if (activeKind !== 'local' || !currentOfflineSetup) return;
  const key = room.id + ':' + winner + ':' + (room.state.moveSeq || 0);
  if (localStatsRecordedKey === key) return;
  localStatsRecordedKey = key;
  const Offline = window.LudoOffline;
  let raw = null;
  try { raw = JSON.parse(storageGet('ludoLocalStats') || 'null'); } catch (e) { /* fresh */ }
  const ownerSeat = localSession && typeof localSession.ownerSeat === 'number'
    ? localSession.ownerSeat : mySeat();
  const stats = Offline
    ? Offline.recordResult(raw, currentOfflineSetup, room, ownerSeat)
    : raw;
  if (stats) storageSet('ludoLocalStats', JSON.stringify(stats));
  recordLocalHistory(room, winner);
  storageRemove(OFFLINE_SAVE_KEY);
  renderLocalStats();
  renderResumeCard();
}
function renderLocalStats() {
  const host = document.getElementById('local-stats');
  if (!host) return;
  const Offline = window.LudoOffline;
  let raw = null;
  try { raw = JSON.parse(storageGet('ludoLocalStats') || 'null'); } catch (e) { /* none */ }
  const stats = Offline ? Offline.normalizeStats(raw) : raw;
  if (!stats || !stats.played) {
    host.textContent = t('noStatsYet');
    return;
  }
  const lines = [
    t('offlineStatsLine', {
      played: stats.played, won: stats.won,
      passPlayed: stats.byMode.pass.played
    }) + ' · ' + stats.captures + ' ' + t('captures'),
    t('localOnlyStats')
  ];
  const profiles = Object.keys(stats.profiles || {});
  if (profiles.length) {
    lines.push(t('localProfiles') + ': ' + profiles.map((name) => {
      const pr = stats.profiles[name];
      return name + ' ' + pr.won + '/' + pr.played;
    }).join(' · '));
  }
  host.textContent = lines.join(' — ');
}

function maybeShowWinner() {
  const room = currentRoom;
  if (!room || room.status !== 'finished' || !room.state || room.state.winner == null) return;
  if (animBacklog > 0) return; // onAnimationsSettled will call us again
  const winner = room.state.winner;
  const key = room.id + ':' + winner + ':' + (room.state.moveSeq || 0);
  if (winnerShownKey === key) return;
  winnerShownKey = key;
  const seatData = room.seats && room.seats[winner];
  const winTeam = room.state.winningTeam;
  const isTeamWin = winTeam === 0 || winTeam === 1;
  const isMe = isTeamWin
    ? (mySeat() != null && mySeat() % 2 === winTeam)
    : winner === mySeat();
  const teamNames = isTeamWin
    ? [winTeam, winTeam + 2].map((s2) =>
        room.seats && room.seats[s2] && room.seats[s2].name
          ? room.seats[s2].name : UI.seatName(s2))
    : null;
  const canRematch = activeKind === 'local' || !!currentRole.host;
  const moves = room.state.moveSeq || 0;
  boardCall('clearHighlights');
  boardCall('setTurnGlow', null);
  enqueue(async () => {
    sound(isMe ? 'win' : 'select');
    await boardAnim('celebrate', winner);
    if (!currentRoom || currentRoom.id !== room.id || currentRoom.status !== 'finished') return;
    const stats = room.state.stats || {};
    const summary = room.resultSummary && room.resultSummary[String(winner)];
    const mySummary = mySeat() != null && room.resultSummary
      ? room.resultSummary[String(mySeat())] : null;
    const durationSec = room.startedAt && room.state.lastMove
      ? Math.max(0, Math.round((room.state.lastMove.ts - room.startedAt) / 1000))
      : null;
    recordLocalStats(room, winner);
    if (window.Community) window.Community.refreshProfile();
    UI.showWinner(
      {
        seat: winner,
        team: isTeamWin ? winTeam : null,
        teamNames,
        name: seatData && seatData.name ? seatData.name : UI.seatName(winner),
        isMe,
        moves,
        canRematch,
        durationSec,
        captures: stats.captures
          ? stats.captures[isTeamWin && mySeat() != null ? mySeat() : winner]
          : null,
        sixes: stats.sixes
          ? stats.sixes[isTeamWin && mySeat() != null ? mySeat() : winner]
          : null,
        xpGain: mySummary ? mySummary.xpGain : null,
        ratingDelta: mySummary ? mySummary.ratingDelta : null,
        achievements: mySummary ? mySummary.achievements : null
      },
      {
        onWatchReplay: () => {
          UI.hideWinner();
          if (activeKind === 'local' && lastLocalReplayId) {
            openReplayById(lastLocalReplayId);
          } else if (currentRoom && currentRoom.replayId) {
            openReplayById(currentRoom.replayId);
          } else {
            // Server builds the replay just after the finish; retry once.
            window.setTimeout(() => {
              if (currentRoom && currentRoom.replayId) {
                openReplayById(currentRoom.replayId);
              } else {
                UI.toast(t('errReplayNotFound'), 'error');
              }
            }, 1800);
          }
        },
        onCopyReplay: activeKind === 'local' ? null : () => {
          if (currentRoom && currentRoom.replayId) {
            copyReplayLink(currentRoom.replayId);
          } else {
            window.setTimeout(() => {
              copyReplayLink(currentRoom && currentRoom.replayId);
            }, 1800);
          }
        },
        onRematch: () => { doRematch(canRematch); },
        onLobby: () => { leaveGame(); },
        onShare: () => {
          const text = t('shareWinText', {
            name: seatData && seatData.name ? seatData.name : UI.seatName(winner),
            n: moves,
            url: window.location.origin + window.location.pathname
          });
          if (navigator.share) {
            navigator.share({ title: 'Ludo Arena 3D', text }).catch(() => {});
          } else {
            window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank');
          }
        }
      }
    );
  });
}

async function doRematch(canRematch) {
  if (!activeSession) return;
  if (!canRematch) {
    UI.toast(t('waitingRematchHost'));
    return;
  }
  UI.hideWinner();
  winnerShownKey = null;
  try {
    const ok = await activeSession.rematch();
    if (ok === false) {
      UI.toast(friendlyError(activeSession, t('rematchTryAgain')), 'error');
      return;
    }
    // Vs-computer rematches go straight back into a game.
    if (activeKind === 'local' && activeSession) {
      const room = typeof activeSession.room === 'function' ? activeSession.room() : null;
      if (room && room.status === 'waiting') {
        await activeSession.startGame();
      }
    }
  } catch (e) {
    UI.toast(t('rematchFailed'), 'error');
  }
}

/* ---------------- room updates ---------------- */

// One room-control intent at a time: buttons disable while pending, a
// false result or rejection becomes a friendly toast (never silent).
let roomIntentPending = false;
async function roomIntent(action, failureMessage) {
  if (!activeSession || roomIntentPending) return;
  roomIntentPending = true;
  const buttons = document.querySelectorAll(
    '#seat-rows button, #btn-ready, #btn-start');
  buttons.forEach((btn) => { btn.disabled = true; });
  try {
    const ok = await action();
    if (ok === false) {
      UI.toast(friendlyError(activeSession, failureMessage), 'error');
    }
  } catch (e) {
    UI.toast(friendlyError(activeSession, failureMessage), 'error');
  } finally {
    roomIntentPending = false;
    if (currentRoom && currentRoom.status === 'waiting') {
      UI.renderRoom(currentRoom, currentRole, activeUid(), roomHandlers());
    }
  }
}

// Offline setup seats that are bots: HUD/room label them Computer
// even if a snapshot seat has not landed yet (never "— empty").
function localBotSeats() {
  if (activeKind !== 'local' || !currentOfflineSetup) return null;
  return currentOfflineSetup.seats.map((seat) => seat.type === 'bot');
}
function roomHandlers() {
  return {
    localBotSeats: localBotSeats(),
    presence: presenceMapNow(),
    nowMs: Date.now(),
    inviteUrl: currentRoom ? inviteUrl(currentRoom.id) : '',
    onReady: (ready) => {
      roomIntent(() => activeSession.setReady(ready),
        t('readyFailed'));
    },
    onAddBot: (seat) => {
      roomIntent(() => activeSession.addBot(seat),
        t('addBotFailed'));
    },
    onRemoveBot: (seat) => {
      roomIntent(() => activeSession.removeBot(seat),
        t('removeBotFailed'));
    },
    onStart: () => { startOnlineGame(); },
    onLeave: () => { leaveGame(); },
    onCopyInvite: () => { copyInvite(); }
  };
}

async function startOnlineGame() {
  if (!activeSession || !currentRoom) return;
  const startBtn = document.getElementById('btn-start');
  if (startBtn && startBtn.disabled) return; // double-click guard
  if (startBtn) {
    startBtn.disabled = true;
    startBtn.setAttribute('aria-busy', 'true');
  }
  try {
    await startOnlineGameInner();
  } finally {
    if (startBtn) {
      startBtn.removeAttribute('aria-busy');
      // Re-render decides the real disabled state (host / filled seats).
      if (currentRoom && currentRoom.status === 'waiting') {
        UI.renderRoom(currentRoom, currentRole, activeUid(), roomHandlers());
      }
    }
  }
}

async function startOnlineGameInner() {
  const filled = (currentRoom.seats || []).filter(Boolean).length;
  if (isTeamRoom(currentRoom) && filled < 4) {
    UI.toast(t('needFourPlayers'));
    return;
  }
  if (filled < 2) {
    UI.toast(t('needTwoInvite'));
    return;
  }
  try {
    const ok = await activeSession.startGame();
    if (ok === false) {
      UI.toast(friendlyError(activeSession, t('gameStartTryAgain')), 'error');
    }
  } catch (e) {
    UI.toast(t('gameStartFailed'), 'error');
  }
}

async function copyInvite() {
  if (!currentRoom) return;
  const url = inviteUrl(currentRoom.id);
  try {
    await navigator.clipboard.writeText(url);
    UI.toast(t('inviteCopied'), 'success');
  } catch (e) {
    const input = document.getElementById('invite-link');
    if (input) {
      input.focus();
      input.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch (err) { copied = false; }
      UI.toast(copied ? t('inviteCopied') : t('copyInviteAbove'), copied ? 'success' : undefined);
    } else {
      UI.toast(url);
    }
  }
}

/* Screen-reader board summary (M6): whose turn, dice, legal pieces —
 * the 3D canvas is aria-hidden, so this text is the board for SR users. */
function boardSummaryText() {
  const room = currentRoom;
  if (!room || !room.state || room.status === 'waiting') {
    return t('summaryWaiting');
  }
  const state = room.state;
  const seatData = room.seats && room.seats[state.turn];
  const who = seatData && seatData.name
    ? (I18N ? I18N.bidi(seatData.name) : seatData.name)
    : UI.seatName(state.turn);
  const parts = [isTeamRoom(room)
    ? t('teamTurnBanner', {
        team: I18N ? I18N.teamName(state.turn % 2) : '', name: who })
    : t('summaryTurn', { name: who })];
  const effSummary = effectiveSeatNow();
  if (isTeamRoom(room) && effSummary !== state.turn) {
    parts.push(t('teamControlling', { name: who }));
  }
  if (state.dice) parts.push(t('summaryDice', { n: state.dice.value }));
  const legal = legalMovesNow();
  if (legal.length) {
    parts.push(t('summaryLegal', {
      pieces: legal.map((m) => m.piece + 1).join(', ')
    }));
  }
  return parts.join('. ');
}
function pieceDesc(pos) {
  if (pos === -1) return t('pieceBase');
  if (pos === 56) return t('pieceFinished');
  if (pos >= 51) return t('pieceHomeCol');
  return t('pieceTrack', { n: pos + 1 });
}
function renderSemanticBoard() {
  const list = document.getElementById('semantic-players');
  const movesEl = document.getElementById('semantic-moves');
  if (!list || !movesEl) return;
  const room = currentRoom;
  const legal = legalMovesNow();
  const key = JSON.stringify([
    room && room.id, room && room.status,
    room && room.state && room.state.turn,
    room && room.state && room.state.dice && room.state.dice.value,
    room && room.state && room.state.pieces,
    legal.map((m) => m.piece), mySeat(), I18N && I18N.lang()
  ]);
  if (key === lastSemanticKey) return; // preserve focus while unchanged
  lastSemanticKey = key;
  list.textContent = '';
  movesEl.textContent = '';
  if (!room || !room.state) return;
  const symbols = ['★', '●', '▲', '◆'];
  room.seats.forEach((seat, i) => {
    if (!seat) return;
    const li = document.createElement('li');
    const seatLabel = seat.name ||
      (seat.bot ? t('computerName') : UI.seatName(i));
    const name = I18N ? I18N.bidi(seatLabel) : seatLabel;
    const pieces = (room.state.pieces[i] || [])
      .map((pos, pi) => (pi + 1) + ': ' + pieceDesc(pos)).join('; ');
    li.textContent = symbols[i] + ' ' + UI.seatName(i) +
      (isTeamRoom(room) && I18N ? ' (' + I18N.teamName(i % 2) + ')' : '') +
      ' ' + name + ' — ' + pieces;
    list.appendChild(li);
  });
  const seat = mySeat();
  if (seat != null && room.state.turn === seat) {
    legal.forEach((m) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-ghost btn-small';
      btn.textContent = t('movePieceBtn', { piece: m.piece + 1 });
      btn.addEventListener('click', () => onPieceTap(m.seat, m.piece));
      movesEl.appendChild(btn);
    });
  }
}
function updateBoardSummary() {
  const el = document.getElementById('board-summary');
  if (el) el.textContent = boardSummaryText();
  renderSemanticBoard();
}

function handleRoom(room, role, kind) {
  if (!room) {
    // Room closed under us (not our own Leave — that clears activeSession first).
    if (currentRoom || UI.currentScreen() !== 'lobby') {
      const wasLocal = activeKind === 'local';
      activeSession = null;
      activeKind = null;
      currentRoom = null;
      currentRoomId = null;
      if (wasLocal) destroyLocalSession();
      resetToLobby();
      UI.toast(t('roomClosed'));
    }
    return;
  }

  const isNewRoom = room.id !== currentRoomId;
  if (isNewRoom) {
    resetRoomTracking();
    if (window.Community && window.Community.resetChat) {
      window.Community.resetChat();
    }
  }
  currentRoom = room;
  currentRoomId = room.id;
  if (kind === 'online') {
    initLocalStore();
    const saveKey = room.id + '|' + room.status + '|' +
      (room.state ? room.state.moveSeq : '') + '|' +
      (room.state && room.state.dice ? room.state.dice.seq : '');
    if (localStore && saveKey !== lastSnapshotSaveKey) {
      lastSnapshotSaveKey = saveKey;
      localStore.saveSnapshot(room.id, room);
    }
  }
  currentRole = role ||
    (activeSession && typeof activeSession.role === 'function' ? activeSession.role() : null) ||
    { seat: null, spectator: true, host: false };
  if (kind === 'online') setUrlRoom(room.id);
  if (kind === 'local' && localSession &&
      typeof localSession.exportSave === 'function' &&
      room.status !== 'finished') {
    const save = localSession.exportSave();
    if (save) writeOfflineSave(save);
  }

  if (window.Community) {
    window.Community.renderRoomChat(room, currentRole);
    window.Community.updateRejoinPanel(room);
  }
  const waShare = document.getElementById('btn-share-whatsapp');
  if (waShare) {
    waShare.href = 'https://wa.me/?text=' + encodeURIComponent(
      t('inviteShareText', { url: inviteUrl(room.id) }));
  }
  const announcer = document.getElementById('sr-announcer');
  if (announcer) {
    // Concise live announcements: banner (turn/dice) plus capture,
    // win and timeout events exactly once per moveSeq.
    let text = room.status === 'playing' && room.state
      ? computeTurn().bannerText : '';
    const st2 = room.state;
    if (st2 && st2.moveSeq !== lastAnnouncedSeq) {
      lastAnnouncedSeq = st2.moveSeq;
      const lm = st2.lastMove;
      if (st2.winner != null && I18N) {
        text = st2.winningTeam != null
          ? I18N.renderEvent({ e: 'teamWon', s: st2.winner, team: st2.winningTeam })
          : I18N.renderEvent({ e: 'won', s: st2.winner });
      } else if (lm && lm.captured && lm.captured.length && I18N) {
        text = I18N.renderEvent({
          e: 'captured', s: lm.seat,
          v: lm.captured.map((c) => c.seat)
        }) + '. ' + text;
      } else if (lm && lm.auto && lm.piece >= 0 && I18N) {
        text = I18N.renderEvent({ e: 'timeoutAuto', s: lm.seat }) +
          '. ' + text;
      }
    }
    announcer.textContent = text;
  }
  updateBoardSummary();
  const logLines = room.log || [];
  const logKey = JSON.stringify(logLines);
  if (logKey !== lastLogKey) {
    lastLogKey = logKey;
    UI.renderLog(logLines);
  }

  if (room.status === 'waiting') {
    UI.hideWinner();
    winnerShownKey = null;
    lastSeen = { moveSeq: -1, diceSeq: -1 };
    firstSnapshot = true;
    currentLegal = [];
    lastDiceValue = null;
    lastDiceSeat = null;
    boardCall('clearHighlights');
    boardCall('setTurnGlow', null);
    boardCall('setPieces', BASE_PIECES.map((row) => row.slice()));
    boardCall('setDiceFace', 6);
    if (!localStarting) {
      UI.showScreen('room');
      UI.renderRoom(room, currentRole, activeUid(), roomHandlers());
      setAmbient(true);
    }
    prevStatus = room.status;
    return;
  }

  // playing | finished
  if (prevStatus === 'waiting') {
    sound('start');
    // Game start: chat collapsed so dice/Roll are never covered.
    if (window.Community && window.Community.resetChat) {
      window.Community.resetChat();
    }
  }
  prevStatus = room.status;
  UI.showScreen('hud');
  setAmbient(true);
  // Any moveSeq / turn / dice change invalidates yesterday's toast
  // and highlight unconditionally (late click, auto-move, pass):
  // clear first, then derive everything from this snapshot only.
  // processStateSync may then fire this snapshot's own toast.
  const st = room.state || {};
  const snapshotKey = [room.id, room.status, st.moveSeq || 0,
    st.turn == null ? '' : st.turn,
    st.dice ? st.dice.seq + ':' + st.dice.value : '-',
    st.winner == null ? '' : st.winner].join('|');
  if (snapshotKey !== lastTurnSnapshotKey) {
    lastTurnSnapshotKey = snapshotKey;
    currentLegal = [];
    boardCall('clearHighlights');
    if (UI.clearToasts) UI.clearToasts();
  }
  processStateSync(room);
  updateTurnUi();
  maybeShowWinner();
}

function subscribeRoom(session, kind) {
  // Coalesce snapshot bursts (RTDB can fire several in one frame):
  // keep only the latest and render once per animation frame, so
  // the main thread never re-renders HUD/chat/board back-to-back.
  // processStateSync already snaps safely over skipped moveSeqs.
  let pending = null;
  let scheduled = false;
  return session.onRoom((room, role) => {
    if (activeSession !== session) return;
    pending = { room, role };
    if (scheduled) return;
    scheduled = true;
    const flush = () => {
      scheduled = false;
      const item = pending;
      pending = null;
      if (item && activeSession === session) {
        handleRoom(item.room, item.role, kind);
      }
    };
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(flush);
    } else {
      window.setTimeout(flush, 16);
    }
  });
}

function isUpdateSafePoint() {
  // PWA updates apply only in the lobby — never during gameplay,
  // a waiting room, or the winner/replay flow.
  return !currentRoom && UI.currentScreen() === 'lobby';
}
let updateHideTimer = 0;
function maybeShowPendingUpdate() {
  if (!pendingUpdateWorker || !isUpdateSafePoint()) return;
  const banner = document.getElementById('update-banner');
  if (!banner) return;
  banner.hidden = false;
  document.body.classList.add('has-update-banner');
  // Dismissible + auto-hides; pendingUpdateWorker is retained, so
  // the offer returns next time the player reaches the lobby.
  window.clearTimeout(updateHideTimer);
  updateHideTimer = window.setTimeout(() => {
    banner.hidden = true;
    document.body.classList.remove('has-update-banner');
  }, 20000);
}
function resetToLobby() {
  cancelAutomation();
  if (window.Community) window.Community.renderRoomChat(null, null);
  currentRoom = null;
  currentRoomId = null;
  currentRole = { seat: null, spectator: true, host: false };
  resetRoomTracking();
  UI.hideWinner();
  UI.renderLog([]);
  UI.showScreen('lobby');
  setAmbient(false);
  attractBoard();
  setUrlRoom(null);
  maybeShowPendingUpdate();
}

function confirmLeave() {
  const modal = document.getElementById('leave-confirm');
  const stay = document.getElementById('btn-leave-stay');
  const confirm = document.getElementById('btn-leave-confirm');
  if (!modal || !stay || !confirm) return Promise.resolve(true);
  if (leaveConfirmResolve) return Promise.resolve(false);
  modal.hidden = false;
  stay.focus();
  return new Promise((resolve) => {
    leaveConfirmResolve = resolve;
    const done = (value) => {
      modal.hidden = true;
      leaveConfirmResolve = null;
      resolve(value);
    };
    stay.onclick = () => done(false);
    confirm.onclick = () => done(true);
  });
}
async function leaveGame() {
  if (leaving) return;
  // Accidental-Leave guard for live/waiting games (finished games
  // leave freely). Offline Leave still pause-and-saves after yes.
  if (currentRoom && currentRoom.status !== 'finished' &&
      !(await confirmLeave())) {
    return;
  }
  cancelAutomation();
  leaving = true;
  // Filter my left room out of Live rooms at once (the game may
  // continue with a bot in my seat, but it is no longer mine to
  // see listed as PLAYING) and refresh the list immediately.
  if (currentRoomId) leftRoomIds.add(currentRoomId);
  lobbyRooms = lobbyRooms.filter((r) => !leftRoomIds.has(r.id));
  UI.renderRooms(lobbyRooms, lobbyRoomHandlers);
  const session = activeSession;
  const kind = activeKind;
  if (kind === 'local') {
    // Round 6: Leave in an offline game is pause-and-exit — the save
    // is KEPT so Play → Offline offers Resume. Only an explicit
    // Discard (or a finished game) clears it.
    const roomNow = currentRoom;
    if (roomNow && roomNow.status === 'finished') {
      storageRemove(OFFLINE_SAVE_KEY);
    } else if (localSession &&
        typeof localSession.exportSave === 'function') {
      const save = localSession.exportSave();
      if (save) writeOfflineSave(save);
    }
    currentOfflineSetup = null;
  }
  activeSession = null;
  activeKind = null;
  localStarting = false;
  resetToLobby();
  try {
    if (session) await session.leaveRoom();
  } catch (e) { /* leaving locally regardless */ }
  if (kind === 'local') destroyLocalSession();
  leaving = false;
  renderResumeCard();
}

function pauseOfflineGame() {
  if (activeKind !== 'local' || !localSession ||
      typeof localSession.pause !== 'function') return;
  const save = localSession.pause();
  if (save) writeOfflineSave(save);
  pausingOffline = true;
  const session = activeSession;
  activeSession = null;
  activeKind = null;
  localStarting = false;
  destroyLocalSession();
  resetToLobby();
  pausingOffline = false;
  renderResumeCard();
  UI.toast(t('pausedSaved'), 'success');
  void session;
}

function destroyLocalSession() {
  if (localRoomUnsub) {
    try { localRoomUnsub(); } catch (e) { /* ignore */ }
    localRoomUnsub = null;
  }
  if (localSession) {
    try { localSession.destroy(); } catch (e) { /* ignore */ }
    localSession = null;
  }
}

/* ---------------- input: roll & move ---------------- */

async function doRoll(fromAutomation) {
  if (!activeSession || !currentRoom || rollInFlight) return;
  unlockAudio();
  if (!computeTurn().canRoll) return;
  if (!fromAutomation) cancelAutomation(); // manual tap wins
  rollInFlight = true;
  // v3.1.4: the dice is enabled/pulsing/aria "Roll the dice" for
  // the whole of my roll turn, including while the previous move
  // animation or the 900 ms roll lock is still settling. A tap in
  // that window is queued, never swallowed: wait for settle, then
  // roll only if it is still the same turn (room + moveSeq + seat).
  if (animBacklog > 0 || Date.now() < rollLockUntil) {
    const waitRoomId = currentRoom.id;
    const waitMoveSeq = currentRoom.state
      ? currentRoom.state.moveSeq || 0 : 0;
    const waitSeat = mySeat();
    const deadline = Date.now() + 8000;
    while (animBacklog > 0 || Date.now() < rollLockUntil) {
      if (Date.now() > deadline || !activeSession || !currentRoom ||
          currentRoom.id !== waitRoomId || mySeat() !== waitSeat ||
          !currentRoom.state ||
          (currentRoom.state.moveSeq || 0) !== waitMoveSeq ||
          currentRoom.state.dice ||
          currentRoom.state.turn !== waitSeat) {
        rollInFlight = false;
        lastHudRenderKey = '';
        renderHudState();
        return;
      }
      await new Promise((resolve) => window.setTimeout(resolve, 90));
    }
    if (!computeTurn().canRoll) {
      rollInFlight = false;
      lastHudRenderKey = '';
      renderHudState();
      return;
    }
  }
  rollLockUntil = Date.now() + 900;
  // Instant feedback (<100 ms): press state, haptic, clatter and
  // board-dice tumble start now; the face settles on the
  // authoritative snapshot value when it arrives. Double-taps are
  // swallowed by rollInFlight + rollLock + server idempotency.
  const diceBtn = document.getElementById('dice-btn');
  if (diceBtn) {
    diceBtn.classList.add('is-pressing');
    window.setTimeout(() => diceBtn.classList.remove('is-pressing'), 180);
  }
  haptic(18);
  sound('dice');
  previewRollKey = currentRoom.id + ':' +
    (currentRoom.state ? currentRoom.state.moveSeq || 0 : 0);
  boardCall('startRollPreview');
  lastHudRenderKey = '';
  renderHudState();
  try {
    // Local-first online: intent lands in IndexedDB first and
    // syncs in the background while the dice tumbles; the face
    // settles only on the server snapshot value.
    const ok = activeKind === 'online'
      ? !!(await queueIntent('roll', { roomId: currentRoom.id }))
      : await activeSession.roll();
    if (ok === false) {
      previewRollKey = null;
      boardCall('setDiceFace', lastDiceValue || 6);
      UI.toast(friendlyError(activeSession, t('rollTryAgain')));
    }
  } catch (e) {
    previewRollKey = null;
    boardCall('setDiceFace', lastDiceValue || 6);
    UI.toast(t('rollFailed'), 'error');
  } finally {
    rollInFlight = false;
    window.setTimeout(() => {
      lastHudRenderKey = '';
      renderHudState();
      if (currentRoom && currentRoom.status === 'playing') {
        scheduleAutomation(computeTurn());
      }
    }, 950);
  }
}

async function onPieceTap(seat, piece, fromAutomation) {
  // Board taps name the piece-owning seat; in 2v2 that can be the
  // teammate's seat while my turn slot controls them. The session
  // intent itself carries only the piece index — server/local engine
  // re-derives the effective seat, so a forged tap gains nothing.
  const effTap = currentLegal.length ? currentLegal[0].seat : mySeat();
  const legal = currentLegal.slice();
  if (!activeSession || seat !== effTap ||
      !legal.some((m) => m.piece === piece)) {
    // Error correction, not an error: shake the tapped pawn and
    // pulse the correct glowing pieces. No toast, no state change.
    if (currentRoom && currentRoom.status === 'playing' &&
        currentLegal.length) {
      boardCall('nudgeWrongTap', seat, piece);
      haptic(12);
    }
    return;
  }
  if (Date.now() < moveLockUntil) return;
  if (!fromAutomation) cancelAutomation(); // manual choice wins
  unlockAudio();
  sound('select');
  haptic(14);
  currentLegal = [];
  lastBoardUiKey = '';
  boardCall('clearHighlights');
  moveLockUntil = Date.now() + 900;
  // Optimistic move (online): hop immediately along the predicted
  // legal path from shared rules; intent queues locally and syncs
  // behind. Server confirms via snapshot (no correction) or
  // rejects (animate back + message). Client never decides the
  // result — prediction is presentation only.
  if (activeKind === 'online' && currentRoom && currentRoom.state) {
    const move = legal.find((m) => m.piece === piece);
    if (move && window.LudoRules) {
      const piecesAfter = window.LudoRules.applyMove(
        currentRoom.state.pieces, move.seat, move);
      const record = await queueIntent('move', {
        roomId: currentRoom.id, piece,
        moveSeq: currentRoom.state.moveSeq || 0
      });
      if (record) {
        predictedMove = {
          roomId: currentRoom.id,
          moveSeq: currentRoom.state.moveSeq || 0,
          seat: move.seat, piece, from: move.from, to: move.to,
          piecesAfter, key: record.idempotencyKey
        };
        if (move.captures && move.captures.length) {
          boardCall('focusPulse');
        }
        if (move.to === 56) { boardCall('focusPulse'); sound('home'); }
        enqueue(async () => {
          await boardAnim('animateMove', move.seat, piece,
            move.from, move.to, move.captures || []);
          lastBoardPieces = piecesAfter.map((row) => row.slice());
        });
        return;
      }
    }
  }
  try {
    const ok = await activeSession.move(piece);
    if (ok === false) {
      // State mismatch: resync from authority instead of trusting
      // the stale local view.
      if (typeof activeSession.resync === 'function') {
        Promise.resolve(activeSession.resync()).catch(() => {});
      }
      UI.toast(friendlyError(activeSession, t('moveNotAllowed')));
      updateTurnUi();
    }
  } catch (e) {
    if (typeof activeSession.resync === 'function') {
      Promise.resolve(activeSession.resync()).catch(() => {});
    }
    UI.toast(t('moveFailed'), 'error');
    updateTurnUi();
  }
}

/* ---------------- name flow ---------------- */

function setNameEverywhere(name) {
  myName = name.trim();
  storageSet('ludoName', myName);
  UI.renderNameButton(myName);
  [onlineSession, localSession].forEach((session) => {
    if (session && typeof session.setName === 'function') {
      try { session.setName(myName); } catch (e) { /* ignore */ }
    }
  });
}

function ensureName(after) {
  if (isValidName(myName)) return true;
  pendingAfterName = after || null;
  UI.showNameModal(myName || '');
  return false;
}

function onNameSubmit(value) {
  if (!isValidName(value)) {
    UI.setNameError(t('nameLength'));
    return;
  }
  setNameEverywhere(value);
  UI.hideNameModal();
  if (window.Community) window.Community.ensureProfile(myName);
  const after = pendingAfterName;
  pendingAfterName = null;
  if (pendingInvite) {
    const roomId = pendingInvite;
    pendingInvite = null;
    joinOnlineRoom(roomId, false);
  } else if (after) {
    after();
  }
}

/* ---------------- lobby actions ---------------- */

const lobbyRoomHandlers = {
  onJoin: (roomId) => { joinOnlineRoom(roomId, false); },
  onWatch: (roomId) => { joinOnlineRoom(roomId, true); }
};

// Busy labels are looked up at click time (current language) and
// ONLY the clicked button shows its busy label (v3.1.1: creating a
// room used to show Creating… and Finding a game… at the same time
// because every button was relabelled). Others just disable.
const BUSY_BUTTONS = [
  ['btn-quick', 'findingGame'],
  ['btn-create', 'creating'],
  ['btn-vs-computer', 'starting'],
  ['btn-pass-play', 'starting'],
  ['btn-resume-offline', 'starting']
];

function setLobbyBusy(busy, activeId) {
  BUSY_BUTTONS.forEach(([id, busyKey]) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    const label = btn.querySelector('span');
    if (busy) {
      if (id === activeId) {
        if (label && !btn.dataset.label) btn.dataset.label = label.textContent;
        if (label) label.textContent = t(busyKey);
        btn.setAttribute('aria-busy', 'true');
      }
      btn.disabled = true;
    } else {
      if (label && btn.dataset.label) label.textContent = btn.dataset.label;
      delete btn.dataset.label;
      btn.removeAttribute('aria-busy');
      // Online buttons stay disabled when online play is unavailable.
      btn.disabled = ['btn-vs-computer', 'btn-pass-play', 'btn-resume-offline'].indexOf(id) === -1 && !onlineAvailable;
    }
  });
}

async function withBusy(fn, activeId) {
  if (busyAction) return;
  busyAction = true;
  setLobbyBusy(true, activeId);
  try {
    await fn();
  } finally {
    busyAction = false;
    setLobbyBusy(false);
  }
}

function openOfflineSheet() {
  if (UI.setMenu) UI.setMenu('play');
  const sheet = document.getElementById('vs-sheet');
  const createSheet = document.getElementById('create-sheet');
  if (createSheet) createSheet.hidden = true;
  if (sheet) sheet.hidden = false;
  const btn = document.getElementById('btn-open-vs');
  if (btn) btn.setAttribute('aria-expanded', 'true');
  renderResumeCard();
}
function requireOnline() {
  if (onlineAvailable && onlineSession) return true;
  UI.toast(t('connectionLostOffline'));
  openOfflineSheet();
  return false;
}

function clearStaleActiveSession() {
  // v3.1.5: a failed/hung online action used to leave activeSession
  // set with no room, so every later attempt said "Leave your
  // current game first" with no game to leave. No room = no session.
  if (activeSession && !currentRoom && !localStarting) {
    activeSession = null;
    activeKind = null;
    return true;
  }
  return false;
}

async function enterOnlineRoom(action, failureMessage, activeId) {
  if (!requireOnline()) return;
  clearStaleActiveSession();
  if (activeSession) {
    UI.toast(t('leaveCurrentFirst'));
    return;
  }
  await withBusy(async () => {
    activeSession = onlineSession;
    activeKind = 'online';
    resetRoomTracking();
    try {
      await action(onlineSession);
      // If the subscription has not delivered yet, pull the snapshot.
      if (!currentRoom && typeof onlineSession.room === 'function') {
        const room = onlineSession.room();
        if (room) handleRoom(room, onlineSession.role(), 'online');
      }
      if (!currentRoom) {
        // Action reported success but no room loaded: never fail
        // silently — clear the stale flag and show the real error.
        activeSession = null;
        activeKind = null;
        UI.showScreen('lobby');
        UI.toast(friendlyError(onlineSession, failureMessage), 'error');
      }
    } catch (e) {
      console.warn('[ludo] online action failed', e);
      if (!currentRoom) {
        activeSession = null;
        activeKind = null;
        UI.showScreen('lobby');
      }
      UI.toast(friendlyError(onlineSession, failureMessage), 'error');
    }
  }, activeId);
}

function quickMatch() {
  if (!ensureName(quickMatch)) return;
  const teamNode = document.getElementById('quick-team');
  const wantTeam = !!(teamNode && teamNode.checked);
  enterOnlineRoom((s) => s.quickMatch(wantTeam), t('quickMatchFailed'), 'btn-quick');
}

function readRoomOptions() {
  const val = (id) => {
    const node = document.getElementById(id);
    return node ? node.value : null;
  };
  const checked = (id) => {
    const node = document.getElementById(id);
    return node ? !!node.checked : true;
  };
  return {
    piecesPerPlayer: parseInt(val('opt-pieces') || '4', 10),
    turnSeconds: parseInt(val('opt-turn') || '30', 10),
    botDifficulty: val('opt-bot') || 'normal',
    captureBonus: checked('opt-capture'),
    sixBonus: checked('opt-six'),
    exactFinish: checked('opt-exact'),
    private: checked('opt-private'),
    teamMode: checked('opt-team')
  };
}

function createOnlineRoom() {
  if (!ensureName(createOnlineRoom)) return;
  const input = document.getElementById('room-name-input');
  // Genuinely optional: empty sends '' and the server defaults the name
  // to "<player>'s room" itself. (Building that default here would send
  // an apostrophe the server's name validation rejects.)
  const name = input ? input.value.trim() : '';
  const options = readRoomOptions();
  enterOnlineRoom((s) => s.createRoom(name, options), t('createRoomFailed'), 'btn-create');
}

function reclaimOnlineRoom(roomId, secret) {
  if (!ensureName(() => reclaimOnlineRoom(roomId, secret))) return;
  enterOnlineRoom(
    (s) => s.reclaimSeat(roomId, secret),
    t('rejoinMismatch')
  );
}

function joinOnlineRoom(roomId, spectate) {
  if (!roomId) return;
  if (!ensureName(() => joinOnlineRoom(roomId, spectate))) return;
  enterOnlineRoom(
    (s) => (spectate ? s.spectateRoom(roomId) : s.joinRoom(roomId)),
    spectate ? t('watchRoomFailed') : t('joinRoomFailed')
  );
}

/* ---------------- offline: vs computer + pass-and-play ---------------- */

function readOfflineOptions(prefix) {
  const val = (id) => {
    const node = document.getElementById(prefix + id);
    return node ? node.value : null;
  };
  const checked = (id) => {
    const node = document.getElementById(prefix + id);
    return node ? !!node.checked : true;
  };
  return {
    piecesPerPlayer: parseInt(val('-pieces') || '4', 10),
    turnSeconds: parseInt(val('-turn') || '0', 10),
    botDifficulty: val('-bot-level') || 'normal',
    captureBonus: checked('-capture'),
    sixBonus: checked('-six'),
    exactFinish: checked('-exact'),
    private: false,
    teamMode: (() => {
      const node = document.getElementById(prefix + '-team');
      return !!(node && node.checked);
    })()
  };
}

function buildVsSetup() {
  const seats = [0, 1, 2, 3].map((seat) => seat === selectedSeat
    ? { type: 'human', name: myName }
    : { type: 'bot', name: t('computerName') });
  return { mode: 'computer', seats, options: readOfflineOptions('vs') };
}

function buildPassSetup() {
  const seats = [0, 1, 2, 3].map((seat) => {
    const typeNode = document.getElementById('pass-type-' + seat);
    const nameNode = document.getElementById('pass-name-' + seat);
    const type = typeNode ? typeNode.value : 'empty';
    let name = nameNode ? nameNode.value.trim() : '';
    if (!name && type === 'human') {
      name = seat === 0 && isValidName(myName)
        ? myName : UI.seatName(seat) + ' ' + t('player');
    }
    if (!name && type === 'bot') name = t('computerName');
    return { type, name };
  });
  const options = readOfflineOptions('pass');
  if (options.teamMode) {
    // 2v2 needs four filled seats: bots fill the empty ones.
    seats.forEach((seat) => {
      if (seat.type === 'empty') {
        seat.type = 'bot';
        seat.name = t('computerName');
      }
    });
  }
  return { mode: 'pass', seats, options };
}

function renderResumeCard() {
  const card = document.getElementById('resume-card');
  if (!card) return;
  const Offline = window.LudoOffline;
  const detailed = Offline && Offline.parseSaveDetailed
    ? Offline.parseSaveDetailed(storageGet(OFFLINE_SAVE_KEY))
    : { save: null, corrupt: false };
  const save = detailed.save;
  card.hidden = !save;
  if (detailed.corrupt) {
    // Corrupted save fails safely: discard + tell the player, no crash.
    storageRemove(OFFLINE_SAVE_KEY);
    UI.toast(t('saveCorrupt'), 'error');
  }
}

async function startOfflineGame(setup, restoredRoom, ownerSeat, activeId) {
  clearStaleActiveSession();
  if (activeSession) {
    UI.toast(t('leaveCurrentFirst'));
    return;
  }
  if (!window.LocalTransport ||
      typeof window.LocalTransport.createOfflineTransport !== 'function' ||
      !window.LudoOffline) {
    UI.toast(t('vsUnavailable'), 'error');
    return;
  }
  const cleanSetup = window.LudoOffline.normalizeSetup(setup);
  if (!cleanSetup) {
    UI.toast(setup && setup.options && setup.options.teamMode
      ? t('needFourPlayers')
      : setup && setup.mode === 'pass'
        ? t('needTwoHumans') : t('offlineStartFailed'), 'error');
    return;
  }
  await withBusy(async () => {
    destroyLocalSession();
    resetRoomTracking();
    localStarting = true;
    try {
      currentOfflineSetup = cleanSetup;
      localSession = window.LocalTransport.createOfflineTransport({
        setup: cleanSetup,
        restoredRoom: restoredRoom || null,
        ownerUid: myUid,
        ownerSeat: typeof ownerSeat === 'number'
          ? ownerSeat : window.LudoOffline.firstHumanSeat(cleanSetup)
      });
      activeSession = localSession;
      activeKind = 'local';
      localRoomUnsub = subscribeRoom(localSession, 'local');
      await localSession.ready;
      const roomBefore = localSession.room();
      if (!roomBefore || roomBefore.status === 'waiting') {
        await localSession.startGame();
      }
      localStarting = false;
      const room = localSession.room();
      if (room) handleRoom(room, localSession.role(), 'local');
    } catch (e) {
      if (ErrorManager) ErrorManager.report(e, 'offline-setup');
      else console.warn('[ludo] offline setup failed', e);
      localStarting = false;
      activeSession = null;
      activeKind = null;
      currentOfflineSetup = null;
      destroyLocalSession();
      resetToLobby();
      UI.toast(t('offlineStartFailed'), 'error');
    }
  }, activeId);
}

async function playVsComputer() {
  if (!ensureName(playVsComputer)) return;
  await startOfflineGame(buildVsSetup(), null, selectedSeat, 'btn-vs-computer');
}

async function playPassAndPlay() {
  const setup = buildPassSetup();
  const humans = setup.seats.filter((seat) => seat.type === 'human').length;
  if (humans < 2) {
    UI.toast(t('needTwoHumans'), 'error');
    return;
  }
  const ownerSeat = setup.seats.findIndex((seat) => seat.type === 'human');
  await startOfflineGame(setup, null, ownerSeat, 'btn-pass-play');
}

async function resumeOfflineGame() {
  const Offline = window.LudoOffline;
  const save = Offline ? Offline.parseSave(storageGet(OFFLINE_SAVE_KEY)) : null;
  if (!save) {
    renderResumeCard();
    return;
  }
  const prepared = Offline.prepareRestore(save, Date.now());
  if (!prepared) {
    storageRemove(OFFLINE_SAVE_KEY);
    renderResumeCard();
    return;
  }
  const ownerSeat = prepared.setup.mode === 'computer'
    ? prepared.setup.seats.findIndex((seat) => seat.type === 'human')
    : Offline.firstHumanSeat(prepared.setup);
  await startOfflineGame(prepared.setup, prepared.room, ownerSeat, 'btn-resume-offline');
}

/* ---------------- online session boot ---------------- */

/* Connection status (v3.1.1): first connect says Connecting… —
   Reconnecting… only after an actual drop (net.js emits
   'reconnecting' only when wasConnected). The banner stays hidden
   during the initial connect (the online note already says
   Connecting); it appears for reconnecting/recovering/failed.
   Stored so a language switch re-renders it in the new language. */
let lastConnectionState = null;
function renderConnectionState(state) {
  lastConnectionState = state;
  const stateText = {
    connecting: t('connectingNote'),
    reconnecting: t('reconnectingNote'),
    recovering: t('backOnlineResync'),
    failed: t('connectionLostOffline')
  };
  UI.setOnlineState(state === 'connected' ? 'available' : state);
  const pill = document.getElementById('online-pill');
  const label = document.getElementById('online-count');
  const banner = document.getElementById('reconnect-banner');
  if (banner) {
    banner.hidden = state === 'connected' || state === 'connecting' ||
      activeKind === 'local';
    const bannerText = document.getElementById('reconnect-banner-text');
    if (bannerText && stateText[state]) {
      bannerText.removeAttribute('data-i18n');
      bannerText.textContent = stateText[state];
    }
    const offlineBtn = document.getElementById('btn-banner-offline');
    if (offlineBtn) {
      offlineBtn.hidden = !(window.LudoOffline &&
        window.LudoOffline.shouldOfferOffline(state, activeKind));
    }
    const retryBtn = document.getElementById('btn-banner-retry');
    if (retryBtn) retryBtn.hidden = state !== 'failed';
  }
  if (!pill || !label) return;
  if (state === 'connected') {
    pill.classList.remove('is-offline');
    pill.removeAttribute('aria-label');
    if (onlineSession) UI.renderOnline(onlineSession.onlineCount());
  } else {
    pill.classList.add('is-offline');
    pill.setAttribute('aria-label', stateText[state] || t('connectingShort'));
    label.textContent = state === 'reconnecting'
      ? t('connecting') : t('connectingShort') + '…';
  }
}

function createOnlineSession() {
  const configured = !!window.FIREBASE_CONFIGURED && !!window.FIREBASE_CONFIG;
  if (!configured) {
    onlineAvailable = false;
    UI.setOnlineAvailable(false);
    UI.renderRooms([], lobbyRoomHandlers);
    return;
  }
  if (!window.OnlineTransport ||
      typeof window.OnlineTransport.createOnlineTransport !== 'function' ||
      typeof window.firebase === 'undefined') {
    // Configured, but the SDK CDN or net layer failed to load.
    onlineAvailable = false;
    UI.setOnlineAvailable(false);
    UI.renderRooms([], lobbyRoomHandlers);
    return;
  }
  try {
    onlineSession = window.OnlineTransport.createOnlineTransport({
      config: window.FIREBASE_CONFIG,
      name: isValidName(myName) ? myName : t('player'),
      rules: window.LudoRules,
      bot: window.LudoBot
    });
    onlineSession.onMatchWaiting = () => UI.toast(t('matchSearching'));
    onlineSession.onMatchQuality = (quality) => {
      if (quality === 'wide') UI.toast(t('matchWide'));
      else if (quality === 'new-room') UI.toast(t('matchNewRoom'));
    };
    onlineAvailable = true;
    scheduleSync(500); // flush any queued intents from last visit
    // Connecting, not unavailable: buttons stay enabled and the
    // note says connecting until auth/presence settles.
    UI.setOnlineState('connecting');
    subscribeRoom(onlineSession, 'online');
    // Anonymous sign-in + presence. If it fails (offline, /api down),
    // online actions toast a friendly error; vs Computer still works.
    Promise.resolve(onlineSession.joinPresence()).catch(() => {
      UI.toast(t('onlineSignInFailed'), 'error');
    });
    onlineSession.onOnline((count) => {
      const n = typeof count === 'number' ? count : count && count.count;
      UI.renderOnline(typeof n === 'number' ? n : null);
      refreshConnectionIndicators();
    });
    if (typeof onlineSession.onConnectionState === 'function') {
      onlineSession.onConnectionState(renderConnectionState);
    }
    onlineSession.listRooms((rooms) => {
      lobbyRooms = (rooms || []).filter((r) => !leftRoomIds.has(r.id));
      UI.renderRooms(lobbyRooms, lobbyRoomHandlers);
      if (window.Community) window.Community.renderFeatured(lobbyRooms);
    });
  } catch (e) {
    console.warn('[ludo] online session failed to start', e);
    onlineSession = null;
    onlineAvailable = false;
    UI.setOnlineAvailable(false);
    UI.renderRooms([], lobbyRoomHandlers);
  }
}

/* ---------------- match history + replay viewer (v3.0.0) ---------------- */

const LOCAL_HISTORY_KEY = 'ludoLocalHistory';
let lastLocalReplayId = null;
let historyCache = null; // merged entries, newest first
let replayState = null;  // {replay, index, timer, shareId}

function replayCore() { return window.LudoReplay || null; }

function loadLocalHistory() {
  const Replay = replayCore();
  let raw = null;
  try { raw = JSON.parse(storageGet(LOCAL_HISTORY_KEY) || 'null'); }
  catch (e) { raw = null; }
  if (!Replay || !raw || typeof raw !== 'object') {
    return { entries: [], replays: {} };
  }
  const entries = Replay.normalizeHistory(
    raw.entries, Replay.MAX_LOCAL_HISTORY, Date.now());
  const replays = {};
  entries.forEach((entry) => {
    const replay = raw.replays
      ? Replay.normalizeReplay(raw.replays[entry.id]) : null;
    if (replay) replays[entry.id] = replay;
  });
  return {
    entries: entries.filter((e) => replays[e.id]),
    replays
  };
}

/* Offline finished game -> device-local replay + history entry.
 * Never uploaded; online history is server-recorded instead. */
function recordLocalHistory(room, winner) {
  const Replay = replayCore();
  if (!Replay || !room || !room.history || !room.history.length) return;
  const ownerSeat = localSession &&
    typeof localSession.ownerSeat === 'number'
    ? localSession.ownerSeat : mySeat();
  const id = 'local-' + Date.now().toString(36) + '-' +
    Math.random().toString(36).slice(2, 8);
  const replay = Replay.normalizeReplay({
    v: Replay.SCHEMA,
    id,
    createdAt: Date.now(),
    startedAt: room.startedAt || Date.now(),
    finishedAt: room.state && room.state.lastMove
      ? room.state.lastMove.ts : Date.now(),
    roomId: room.id,
    mode: 'offline',
    options: room.options,
    seats: (room.seats || []).map((seat) => seat
      ? { name: seat.name, bot: !!seat.bot } : null),
    winner,
    winningTeam: room.state ? room.state.winningTeam : null,
    stats: room.state ? room.state.stats : null,
    events: room.history
  });
  if (!replay) return;
  lastLocalReplayId = id;
  const store = loadLocalHistory();
  store.replays[id] = replay;
  store.entries = Replay.appendHistory(
    store.entries, Replay.historyEntry(replay, ownerSeat),
    Replay.MAX_LOCAL_HISTORY, Date.now());
  const keep = {};
  store.entries.forEach((e) => { keep[e.id] = store.replays[e.id]; });
  storageSet(LOCAL_HISTORY_KEY,
    JSON.stringify({ entries: store.entries, replays: keep }));
  historyCache = null;
  renderMatchHistory();
}

function historyRow(entry) {
  const row = document.createElement('div');
  row.className = 'history-row';
  const main = document.createElement('div');
  main.className = 'history-main';
  const names = document.createElement('div');
  names.className = 'history-names';
  names.textContent = (entry.names || []).filter(Boolean).join(' · ') ||
    t('matchHistory');
  const meta = document.createElement('div');
  meta.className = 'history-meta';
  const bits = [];
  if (entry.ts) {
    bits.push(new Date(entry.ts).toLocaleDateString(
      I18N ? I18N.lang() : undefined));
  }
  if (entry.mode === 'offline') bits.push(t('historyOffline'));
  if (entry.teamMode) bits.push(t('historyTeam'));
  if (entry.moves) bits.push(t('finishedInMoves', { n: entry.moves }));
  meta.textContent = bits.join(' · ');
  main.appendChild(names);
  main.appendChild(meta);
  row.appendChild(main);
  if (entry.won !== null) {
    const result = document.createElement('span');
    result.className = 'history-result' + (entry.won ? ' is-won' : '');
    result.textContent = entry.won ? t('historyWon') : t('historyLost');
    row.appendChild(result);
  }
  const watch = document.createElement('button');
  watch.type = 'button';
  watch.className = 'btn btn-ghost btn-small';
  watch.textContent = t('watchReplay');
  watch.addEventListener('click', () => openReplayById(entry.id));
  row.appendChild(watch);
  return row;
}

async function renderMatchHistory() {
  const host = document.getElementById('match-history');
  if (!host) return;
  const Replay = replayCore();
  const local = loadLocalHistory().entries;
  let online = [];
  if (window.Community && window.Community.matchHistory &&
      window.Community.hasProfile && window.Community.hasProfile()) {
    try {
      online = (await window.Community.matchHistory()) || [];
    } catch (e) { online = []; }
  }
  const merged = Replay
    ? Replay.normalizeHistory(
        online.concat(local), Replay.MAX_HISTORY, Date.now())
    : local;
  historyCache = merged;
  host.textContent = '';
  if (!merged.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = t('noHistory');
    host.appendChild(empty);
    return;
  }
  merged.forEach((entry) => host.appendChild(historyRow(entry)));
}

function replayUrl(replayId) {
  const url = new URL(window.location.href);
  url.search = '?replay=' + encodeURIComponent(replayId);
  url.hash = '';
  return url.toString();
}

async function copyReplayLink(replayId) {
  if (!replayId) {
    UI.toast(t('errReplayNotFound'), 'error');
    return;
  }
  const url = replayUrl(replayId);
  try {
    await navigator.clipboard.writeText(url);
    UI.toast(t('replayLinkCopied'), 'success');
  } catch (e) {
    window.prompt(t('copyReplayLink'), url);
  }
}

function replaySeatName(replay, seat) {
  const data = replay && replay.seats && replay.seats[seat];
  return data && data.name ? data.name : UI.seatName(seat);
}

function describeReplayEvent(replay, state) {
  if (!state.event) return t('replayStart');
  const ev = state.event;
  const name = replaySeatName(replay, ev.m);
  let text;
  if (ev.p < 0) text = t('replayNoMove', { name, n: ev.d });
  else if (ev.c && ev.c.length) {
    text = t('replayCaptured', { name, n: ev.d });
  } else {
    text = t('nameRolled', { name, n: ev.d });
  }
  if (ev.w !== null && ev.w !== undefined) {
    text += ' · ' + t('wins', { name: replaySeatName(replay, ev.w) });
  }
  return text;
}

function renderReplayStep() {
  if (!replayState) return;
  const Replay = replayCore();
  const { replay, index } = replayState;
  const state = Replay.stateAt(replay, index);
  boardCall('clearHighlights');
  boardCall('setPieces', state.pieces);
  boardCall('setDiceFace', state.dice || 6);
  boardCall('setTurnGlow', state.winner === null ? state.turn : null);
  const eventEl = document.getElementById('replay-event');
  if (eventEl) eventEl.textContent = describeReplayEvent(replay, state);
  const progress = document.getElementById('replay-progress');
  if (progress) {
    progress.textContent = t('replayMoveOf', {
      n: Math.max(0, index + 1), total: replay.events.length
    });
  }
  const seek = document.getElementById('replay-seek');
  if (seek) seek.value = String(index);
  const playLabel = document.getElementById('replay-play-label');
  if (playLabel) {
    playLabel.textContent = replayState.timer
      ? t('replayPause') : t('replayPlay');
  }
}

function stopReplayTimer() {
  if (replayState && replayState.timer) {
    window.clearInterval(replayState.timer);
    replayState.timer = null;
  }
}

function openReplay(replay, shareId) {
  const Replay = replayCore();
  const clean = Replay ? Replay.normalizeReplay(replay) : null;
  if (!clean) {
    UI.toast(t('errReplayNotFound'), 'error');
    return false;
  }
  stopReplayTimer();
  replayState = { replay: clean, index: -1, timer: null, shareId: shareId || null };
  const overlay = document.getElementById('replay-overlay');
  if (overlay) overlay.hidden = false;
  const meta = document.getElementById('replay-meta');
  if (meta) {
    const bits = [clean.seats.filter(Boolean)
      .map((s) => s.name).filter(Boolean).join(' · ')];
    if (clean.finishedAt) {
      bits.push(new Date(clean.finishedAt).toLocaleDateString(
        I18N ? I18N.lang() : undefined));
    }
    if (clean.mode === 'offline') bits.push(t('historyOffline'));
    if (clean.options && clean.options.teamMode) bits.push(t('historyTeam'));
    meta.textContent = bits.filter(Boolean).join(' · ');
  }
  const seek = document.getElementById('replay-seek');
  if (seek) seek.max = String(clean.events.length - 1);
  const copyBtn = document.getElementById('btn-replay-copy');
  if (copyBtn) copyBtn.hidden = !shareId;
  boardCall('setRenderMode', 'full');
  renderReplayStep();
  const closeBtn = document.getElementById('btn-replay-close');
  if (closeBtn) closeBtn.focus();
  return true;
}

async function openReplayById(replayId) {
  if (!replayId) {
    UI.toast(t('errReplayNotFound'), 'error');
    return false;
  }
  const local = loadLocalHistory().replays[replayId];
  if (local) return openReplay(local, null);
  if (window.Community && window.Community.replayGet) {
    try {
      const replay = await window.Community.replayGet(replayId);
      if (replay) return openReplay(replay, replayId);
    } catch (e) { /* toast below */ }
  }
  UI.toast(t('errReplayNotFound'), 'error');
  return false;
}

function closeReplay() {
  stopReplayTimer();
  replayState = null;
  const overlay = document.getElementById('replay-overlay');
  if (overlay) overlay.hidden = true;
  const params = new URLSearchParams(window.location.search);
  if (params.has('replay')) {
    window.history.replaceState(null, '', window.location.pathname);
  }
  if (currentRoom && currentRoom.state &&
      (currentRoom.status === 'playing' ||
       currentRoom.status === 'finished')) {
    snapToState(currentRoom);
  } else {
    attractBoard();
  }
}

function bindReplayViewer() {
  const on = (id, fn) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', fn);
  };
  on('btn-replay-close', closeReplay);
  on('btn-replay-restart', () => {
    if (!replayState) return;
    stopReplayTimer();
    replayState.index = -1;
    renderReplayStep();
  });
  on('btn-replay-back', () => {
    if (!replayState) return;
    stopReplayTimer();
    replayState.index = Math.max(-1, replayState.index - 1);
    renderReplayStep();
  });
  on('btn-replay-forward', () => {
    if (!replayState) return;
    stopReplayTimer();
    replayState.index = Math.min(
      replayState.replay.events.length - 1, replayState.index + 1);
    renderReplayStep();
  });
  on('btn-replay-play', () => {
    if (!replayState) return;
    if (replayState.timer) {
      stopReplayTimer();
      renderReplayStep();
      return;
    }
    if (replayState.index >= replayState.replay.events.length - 1) {
      replayState.index = -1;
    }
    const speedEl = document.getElementById('replay-speed');
    const delay = speedEl ? parseInt(speedEl.value, 10) || 800 : 800;
    replayState.timer = window.setInterval(() => {
      if (!replayState) return;
      if (replayState.index >= replayState.replay.events.length - 1) {
        stopReplayTimer();
        renderReplayStep();
        return;
      }
      replayState.index += 1;
      renderReplayStep();
    }, delay);
    renderReplayStep();
  });
  on('btn-replay-copy', () => {
    if (replayState && replayState.shareId) {
      copyReplayLink(replayState.shareId);
    }
  });
  const seek = document.getElementById('replay-seek');
  if (seek) {
    seek.addEventListener('input', () => {
      if (!replayState) return;
      stopReplayTimer();
      replayState.index = parseInt(seek.value, 10);
      renderReplayStep();
    });
  }
  const diceBtn = document.getElementById('dice-btn');
  if (diceBtn) {
    diceBtn.addEventListener('pointerdown', () => {
      if (computeTurn().canRoll) doRoll();
    });
  }
  document.addEventListener('keydown', (event) => {
    if (!replayState) return;
    if (event.key === 'Escape') closeReplay();
    else if (event.key === 'ArrowRight') {
      replayState.index = Math.min(
        replayState.replay.events.length - 1, replayState.index + 1);
      renderReplayStep();
    } else if (event.key === 'ArrowLeft') {
      replayState.index = Math.max(-1, replayState.index - 1);
      renderReplayStep();
    }
  });
}

/* Lightweight client error reporting (v3.0.0): kind + short message
 * only, throttled, and NEVER from offline mode (zero-network rule). */
let clientErrorsSent = 0;
const clientErrorSeen = {};
function reportClientError(entry) {
  if (!onlineAvailable || activeKind === 'local' || !onlineSession ||
      typeof onlineSession.intent !== 'function') return;
  if (clientErrorsSent >= 5) return;
  const kind = entry && entry.context ? String(entry.context) : 'other';
  const message = entry && entry.message ? String(entry.message) : '';
  const key = kind + '|' + message;
  if (clientErrorSeen[key]) return;
  clientErrorSeen[key] = true;
  clientErrorsSent += 1;
  onlineSession.intent('client-error', {
    kind,
    message: message.slice(0, 200),
    version: window.LudoVersion || '',
    lang: I18N ? I18N.lang() : ''
  }).catch(() => {});
}

/* ---------------- wiring ---------------- */

function bindUi() {
  document.addEventListener('pointerdown', unlockAudio);

  const soundBtn = document.getElementById('sound-btn');
  if (soundBtn) {
    soundBtn.addEventListener('click', () => {
      muted = !muted;
      storageSet('ludoMuted', muted ? '1' : '0');
      UI.renderSoundButton(muted);
      unlockAudio();
      sound('setMuted', muted);
      if (!muted) sound('select');
    });
  }

  const autoRollChip = document.getElementById('btn-auto-roll-chip');
  if (autoRollChip) {
    autoRollChip.addEventListener('click', toggleAutoRollChip);
  }

  const nameBtn = document.getElementById('name-btn');
  if (nameBtn) {
    nameBtn.addEventListener('click', () => UI.showNameModal(myName || ''));
  }

  UI.bindNameModal({ onSubmit: onNameSubmit });
  UI.bindColorPicker((seat) => {
    selectedSeat = seat;
    storageSet('ludoSeat', String(seat));
    sound('select');
  });
  UI.setColorPicker(selectedSeat);

  const lobbyName = document.getElementById('lobby-name-input');
  if (lobbyName) {
    lobbyName.addEventListener('change', () => {
      const value = lobbyName.value.trim();
      if (!value) {
        lobbyName.value = myName;
        return;
      }
      if (!isValidName(value)) {
        UI.toast(t('nameLength'));
        lobbyName.value = myName;
        return;
      }
      setNameEverywhere(value);
      UI.toast(t('nameSaved'), 'success');
    });
    lobbyName.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') lobbyName.blur();
    });
  }

  const fsBtn = document.getElementById('btn-fullscreen');
  if (fsBtn) {
    fsBtn.addEventListener('click', () => {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else if (document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {
          UI.toast(t('fullscreenUnavailable'));
        });
      }
    });
  }
  const langSelect = document.getElementById('lang-select');
  if (langSelect && I18N) {
    I18N.LANGS.forEach((l) => {
      const opt = document.createElement('option');
      opt.value = l.code;
      opt.textContent = l.label;
      if (I18N.lang() === l.code) opt.selected = true;
      langSelect.appendChild(opt);
    });
    langSelect.addEventListener('change', () => setLanguage(langSelect.value));
  }

  const quickBtn = document.getElementById('btn-quick');
  if (quickBtn) quickBtn.addEventListener('click', quickMatch);
  const createBtn = document.getElementById('btn-create');
  if (createBtn) createBtn.addEventListener('click', createOnlineRoom);
  const roomNameInput = document.getElementById('room-name-input');
  if (roomNameInput) {
    roomNameInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') createOnlineRoom();
    });
  }
  const vsBtn = document.getElementById('btn-vs-computer');
  if (vsBtn) vsBtn.addEventListener('click', playVsComputer);
  const passBtn = document.getElementById('btn-pass-play');
  if (passBtn) passBtn.addEventListener('click', playPassAndPlay);
  const resumeBtn = document.getElementById('btn-resume-offline');
  if (resumeBtn) resumeBtn.addEventListener('click', resumeOfflineGame);
  const discardBtn = document.getElementById('btn-discard-save');
  if (discardBtn) discardBtn.addEventListener('click', () => {
    storageRemove(OFFLINE_SAVE_KEY);
    renderResumeCard();
  });
  const bannerOfflineBtn = document.getElementById('btn-banner-offline');
  if (bannerOfflineBtn) {
    bannerOfflineBtn.addEventListener('click', openOfflineSheet);
  }
  const bannerRetryBtn = document.getElementById('btn-banner-retry');
  if (bannerRetryBtn) {
    bannerRetryBtn.addEventListener('click', async () => {
      bannerRetryBtn.disabled = true;
      try {
        const ok = onlineSession &&
          typeof onlineSession.retryConnection === 'function'
          ? await onlineSession.retryConnection() : false;
        if (!ok) UI.toast(t('connectionLostOffline'), 'error');
      } finally {
        bannerRetryBtn.disabled = false;
      }
    });
  }
  // Offline mode tabs: vs Computer / Pass and Play (choice in <=2 taps).
  const modeVs = document.getElementById('btn-mode-vs');
  const modePass = document.getElementById('btn-mode-pass');
  const setOfflineMode = (pass) => {
    const vsPanel = document.getElementById('vs-mode-panel');
    const passPanel = document.getElementById('pass-mode-panel');
    if (vsPanel) vsPanel.hidden = pass;
    if (passPanel) passPanel.hidden = !pass;
    if (modeVs) {
      modeVs.classList.toggle('is-active', !pass);
      modeVs.setAttribute('aria-selected', pass ? 'false' : 'true');
    }
    if (modePass) {
      modePass.classList.toggle('is-active', pass);
      modePass.setAttribute('aria-selected', pass ? 'true' : 'false');
    }
  };
  if (modeVs) modeVs.addEventListener('click', () => setOfflineMode(false));
  if (modePass) modePass.addEventListener('click', () => setOfflineMode(true));
  // Pass-and-play seat rows: name input only for human/bot seats.
  [0, 1, 2, 3].forEach((seat) => {
    const typeNode = document.getElementById('pass-type-' + seat);
    const nameNode = document.getElementById('pass-name-' + seat);
    if (!typeNode || !nameNode) return;
    const sync = () => { nameNode.disabled = typeNode.value === 'empty'; };
    typeNode.addEventListener('change', sync);
    sync();
  });
  const passName0 = document.getElementById('pass-name-0');
  if (passName0 && isValidName(myName) && !passName0.value) {
    passName0.value = myName;
  }
  renderResumeCard();

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && UI.isNameModalVisible()) {
      UI.hideNameModal();
      pendingAfterName = null;
      const nameBtn = document.getElementById('name-btn');
      if (nameBtn) nameBtn.focus();
      return;
    }
    const tag = document.activeElement && document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (UI.currentScreen() !== 'hud') return;
    if (event.key === 'r' || event.key === 'R' || event.key === ' ' || event.key === 'Enter') {
      if (tag === 'BUTTON' && event.key !== 'r' && event.key !== 'R') return;
      if (computeTurn().canRoll) {
        event.preventDefault();
        doRoll();
      }
    } else if (['1', '2', '3', '4'].includes(event.key)) {
      const piece = parseInt(event.key, 10) - 1;
      if (mySeat() != null) {
        onPieceTap(currentLegal.length ? currentLegal[0].seat : mySeat(), piece);
      }
    }
  });

  window.addEventListener('storage', (event) => {
    if (event.key !== OFFLINE_SAVE_KEY) return;
    const Offline = window.LudoOffline;
    const incoming = Offline ? Offline.parseSave(event.newValue) : null;
    if (incoming && incoming.tabId && incoming.tabId !== TAB_ID) {
      lastSaveStampSeen = Math.max(lastSaveStampSeen, incoming.savedAt || 0);
      if (activeKind !== 'local') renderResumeCard();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && currentRoom &&
        (currentRoom.status === 'playing' || currentRoom.status === 'finished') &&
        animBacklog > 0) {
      // Animations stalled while hidden: snap to the live state.
      animGeneration++;
      snapToState(currentRoom);
      updateTurnUi();
      maybeShowWinner();
    }
  });

  window.addEventListener('beforeunload', () => {
    try {
      // Presence only. Leaving a room needs an authenticated POST, and
      // sendBeacon cannot set the Authorization header — the server's
      // tick/takeover handles a vanished player instead.
      if (onlineSession) onlineSession.leavePresence();
    } catch (e) { /* onDisconnect covers crashes */ }
  });
}

/* Turn timer bar + seconds, ticking independently of room updates. */
let lastTimerPaintKey = '';
function startTimerLoop() {
  window.setInterval(() => {
    if (document.hidden) return; // no timer paint while hidden
    if (!currentRoom || currentRoom.status !== 'playing') {
      if (lastTimerPaintKey !== 'off') {
        lastTimerPaintKey = 'off';
        UI.updateTimer(null);
      }
      lastTickSecond = null;
      return;
    }
    const deadline = turnDeadlineMs(currentRoom);
    if (!deadline) {
      if (lastTimerPaintKey !== 'off') {
        lastTimerPaintKey = 'off';
        UI.updateTimer(null);
      }
      lastTickSecond = null;
      return;
    }
    const msLeft = deadline - Date.now();
    const secondsLeft = Math.ceil(msLeft / 1000);
    // Paint at most when the displayed second / 2% bar bucket changes;
    // no full turn/legal recomputation on the timer cadence.
    const fraction = msLeft / turnMsForRoom(currentRoom);
    const paintKey = secondsLeft + '|' + Math.round(fraction * 50);
    if (paintKey !== lastTimerPaintKey) {
      lastTimerPaintKey = paintKey;
      UI.updateTimer(fraction, secondsLeft);
    }
    const myTurn = currentRoom.state &&
      currentRoom.state.turn === mySeat();
    if (myTurn && secondsLeft >= 1 && secondsLeft <= 5 &&
        secondsLeft !== lastTickSecond) {
      lastTickSecond = secondsLeft;
      sound('tick');
    } else if (!myTurn || secondsLeft > 5) {
      lastTickSecond = null;
    }
  }, 200);
}

/* ---------------- settings / language / community ---------------- */

/* FPS meter (Settings toggle): frame-time detail, updated twice a
 * second — FPS + median + p95 frame time + long-frame (>50ms) count
 * over the last ~4s, so smoothness on the player's own phone is
 * measured, not guessed (average FPS alone hides freezes). */
let fpsMeterRaf = 0;
function setFpsMeter(on) {
  const node = document.getElementById('fps-meter');
  if (!node) return;
  node.hidden = !on;
  if (!on) {
    if (fpsMeterRaf) window.cancelAnimationFrame(fpsMeterRaf);
    fpsMeterRaf = 0;
    return;
  }
  if (fpsMeterRaf) return;
  const samples = []; // rAF deltas, ring of the last 240 frames
  let last = performance.now();
  let since = last;
  const tick = (now) => {
    const delta = now - last;
    last = now;
    if (delta > 0 && delta < 1000) {
      samples.push(delta);
      if (samples.length > 240) samples.shift();
    }
    if (now - since >= 500 && window.LudoPerf) {
      const stats = window.LudoPerf.frameStats(samples);
      node.textContent = t('fpsDetail', {
        n: stats.fps,
        median: stats.medianMs.toFixed(1),
        p95: stats.p95Ms.toFixed(1),
        long: stats.longFrames
      });
      since = now;
    }
    fpsMeterRaf = window.requestAnimationFrame(tick);
  };
  fpsMeterRaf = window.requestAnimationFrame(tick);
}
function applySettings(settings) {
  if (!settings) return;
  lastSettings = settings;
  const wantedStyle = settings.boardStyle === '3d' ? '3d' : '2d';
  if (wantedStyle !== (boardPendingStyle || boardStyle)) {
    initBoard(wantedStyle);
  }
  setFpsMeter(!!settings.showFps);
  sound('setVolume', settings.volume);
  boardCall('setQuality', settings.quality);
  boardCall('setAutoRotate', settings.autoRotate);
  boardCall('setReducedMotion', settings.reducedMotion);
  document.body.classList.toggle('large-text', !!settings.largeText);
  document.body.classList.toggle('high-contrast', !!settings.highContrast);
  document.body.classList.toggle('reduced-motion', !!settings.reducedMotion);
  renderAutoRollChip();
  if (currentRoom && currentRoom.status === 'playing') {
    lastHudRenderKey = '';
    updateTurnUi(); // automation toggles take effect at once
  }
}
function renderVersion() {
  const node = document.getElementById('app-version');
  if (node && window.LudoVersion) {
    node.textContent = t('versionLabel', { version: window.LudoVersion });
  }
}
/* Shared 2v2 preference (play-test round 9): ONE state drives the
   Quick Match, Create Room, vs-computer and pass-and-play team
   checkboxes, so ticking it anywhere pre-ticks it everywhere. */
let teamPreference = false;
function syncTeamPreference(source) {
  if (source) teamPreference = !!source.checked;
  document.querySelectorAll('[data-team-pref]').forEach((box) => {
    box.checked = teamPreference;
  });
  const hint = document.getElementById('vs-hint');
  if (hint) {
    hint.removeAttribute('data-i18n');
    hint.textContent = t(teamPreference ? 'vsHintTeam' : 'vsHint');
  }
}
function bindTeamPreference() {
  document.querySelectorAll('[data-team-pref]').forEach((box) => {
    box.addEventListener('change', () => syncTeamPreference(box));
  });
  syncTeamPreference(null);
}
function setLanguage(code) {
  if (!I18N) return;
  I18N.setLang(code);
  I18N.applyStatic(document);
  syncTeamPreference(null); // vs-hint copy is team-aware
  renderVersion();
  const langSelect = document.getElementById('lang-select');
  if (langSelect) langSelect.value = I18N.lang();
  // Re-render every dynamic surface so no stale-language labels remain
  // (play-test B: leaderboard add/report, rooms, featured, profile).
  UI.renderRooms(lobbyRooms, lobbyRoomHandlers);
  renderLocalStats();
  renderMatchHistory();
  renderResumeCard();
  UI.renderOnline(undefined); // keeps last count, new language word
  if (UI.refreshOnlineLanguage) UI.refreshOnlineLanguage();
  if (lastConnectionState) renderConnectionState(lastConnectionState);
  lastSemanticKey = '';
  updateBoardSummary(); // board summary + semantic board, new language
  const announcer = document.getElementById('sr-announcer');
  if (announcer) announcer.textContent = '';
  UI.renderNameButton(myName);
  UI.renderSoundButton(muted);
  UI.setColorPicker(selectedSeat);
  renderAutoRollChip();
  if (window.Community && window.Community.refreshLanguage) {
    window.Community.refreshLanguage(lobbyRooms);
  }
  if (currentRoom) {
    UI.renderLog(currentRoom.log || []);
    if (currentRoom.status === 'waiting') {
      UI.renderRoom(currentRoom, currentRole, activeUid(), roomHandlers());
    }
    renderHudState();
    if (window.Community) {
      window.Community.renderRoomChat(currentRoom, currentRole);
      window.Community.updateRejoinPanel(currentRoom);
    }
  }
}
function wireCommunity() {
  if (!window.Community) return;
  const hooks = window.Community.hooks;
  hooks.getSession = () => onlineSession;
  hooks.getName = () => (isValidName(myName) ? myName : t('player'));
  hooks.toast = (msg, type) => UI.toast(msg, type);
  hooks.onJoinRoom = (roomId) => joinOnlineRoom(roomId, false);
  hooks.onWatchRoom = (roomId) => joinOnlineRoom(roomId, true);
  hooks.onReclaim = (roomId, secret) => reclaimOnlineRoom(roomId, secret);
  hooks.onRecovery = (roomId, requestId) => {
    enterOnlineRoom(
      (s) => s.claimRecovery(roomId, requestId),
      t('errRecoveryDeclined')
    ).then(() => {
      if (currentRoom) UI.toast(t('recoveryApprovedToast'), 'success');
    });
  };
  hooks.applySettings = applySettings;
  hooks.setLanguage = setLanguage;
  hooks.getRoom = () => currentRoom;
  hooks.getRole = () => currentRole;
  hooks.getRooms = () => lobbyRooms;
  hooks.sendChat = async (payload) => {
    if (!activeSession || !currentRoom) return false;
    if (activeKind === 'online') {
      // Chat queues locally first too; syncs in background with
      // retry, appears from the authoritative snapshot.
      const body = Object.assign({ roomId: currentRoom.id }, payload);
      const record = await queueIntent('chat', body);
      if (!record) {
        UI.toast(friendlyError(onlineSession, t('messageFailed')), 'error');
      }
      return !!record;
    }
    return activeSession.chat(payload);
  };
}
function loadingProgress(pct, text) {
  const bar = document.getElementById('loading-bar');
  const label = document.getElementById('loading-text');
  if (bar) bar.style.width = pct + '%';
  if (label && text) label.textContent = text;
}
function hideLoading() {
  loadingProgress(100, t('readyLoading'));
  const screen = document.getElementById('loading-screen');
  if (screen) {
    window.setTimeout(() => {
      screen.classList.add('is-done');
      window.setTimeout(() => { screen.hidden = true; }, 500);
    }, 250);
  }
}

/* ---------------- boot ---------------- */

function boot() {
  initLocalStore();
  loadingProgress(25, t('buildingArena'));
  if (I18N) {
    I18N.setLang(I18N.detect());
    I18N.applyStatic(document);
    renderVersion();
  }
  wireCommunity();
  bindTeamPreference();
  initBoard(window.Community && window.Community.settings
    ? window.Community.settings().boardStyle : '2d');
  window.addEventListener('resize', () => boardCall('resize'));
  window.addEventListener('orientationchange', () => {
    window.setTimeout(() => boardCall('resize'), 250);
  });
  UI.initMenu();
  // Smoothness budget: board throttles behind menus, full rate in game.
  document.addEventListener('ludo:screen', (event) => {
    const detail = event.detail || {};
    const mode = detail.screen !== 'lobby' ? 'full'
      : (detail.menu === 'play' ? 'lobby' : 'covered');
    lastRenderMode = mode;
    boardCall('setRenderMode', mode);
  });
  const lobbyEl = document.getElementById('screen-lobby');
  if (lobbyEl) {
    let scrollIdleTimer = 0;
    lobbyEl.addEventListener('scroll', () => {
      boardCall('setLobbyScrolling', true);
      window.clearTimeout(scrollIdleTimer);
      scrollIdleTimer = window.setTimeout(
        () => boardCall('setLobbyScrolling', false), 160);
    }, { passive: true });
  }
  loadingProgress(55, t('connectingShort') + '…');
  UI.renderSoundButton(muted);
  UI.renderNameButton(myName);
  UI.showScreen('lobby');
  UI.renderRooms([], lobbyRoomHandlers);
  renderLocalStats();
  renderMatchHistory();
  renderResumeCard();
  bindReplayViewer();
  bindUi();
  if (window.Community) applySettings(window.Community.settings());
  createOnlineSession();
  if (window.Community) window.Community.start();
  startTimerLoop();
  loadingProgress(85, t('almostThere'));
  if ('serviceWorker' in navigator &&
      (window.location.protocol === 'https:' ||
       window.location.hostname === 'localhost')) {
    let swRefreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      // Never force-refresh during gameplay: reload only when the
      // player armed the update at a safe point (lobby).
      if (swRefreshing || !updateRefreshArmed || !isUpdateSafePoint()) return;
      swRefreshing = true;
      window.location.reload();
    });
    navigator.serviceWorker.register('sw.js').then((registration) => {
      const showUpdate = (worker) => {
        if (!worker || !navigator.serviceWorker.controller) return;
        pendingUpdateWorker = worker;
        const banner = document.getElementById('update-banner');
        const refresh = document.getElementById('btn-update-refresh');
        const dismiss = document.getElementById('btn-update-dismiss');
        if (!banner || !refresh) return;
        // Safe point only: mid-game the banner stays hidden and
        // reappears in the lobby (resetToLobby/maybeShowPendingUpdate).
        if (isUpdateSafePoint()) maybeShowPendingUpdate();
        else { banner.hidden = true; document.body.classList.remove('has-update-banner'); }
        const hide = () => { banner.hidden = true; document.body.classList.remove('has-update-banner'); };
        if (dismiss) dismiss.onclick = hide;
        refresh.onclick = () => {
          if (!isUpdateSafePoint()) {
            hide();
            UI.toast(t('updateAfterGame'));
            return;
          }
          hide();
          updateRefreshArmed = true;
          worker.postMessage({ type: 'SKIP_WAITING' });
        };
      };
      if (registration.waiting) showUpdate(registration.waiting);
      registration.addEventListener('updatefound', () => {
        const worker = registration.installing;
        if (!worker) return;
        worker.addEventListener('statechange', () => {
          if (worker.state === 'installed') showUpdate(worker);
        });
      });
    }).catch(() => { /* optional: game still runs without the SW */ });
  }
  hideLoading();

  const params = new URLSearchParams(window.location.search);
  const replayParam = params.get('replay');
  const inviteRoom = params.get('room');
  const rejoinMatch = window.location.hash.match(/rejoin=([A-Za-z0-9_-]+)/);
  if (replayParam) {
    // Shareable replay link: watchable without a name or sign-in.
    window.setTimeout(() => openReplayById(replayParam), 600);
  } else if (inviteRoom && rejoinMatch) {
    // Personal rejoin link: reclaim the seat (fragment never hits logs).
    window.history.replaceState(null, '', window.location.pathname +
      '?room=' + encodeURIComponent(inviteRoom));
    if (!onlineAvailable) {
      UI.toast(t('onlineSetupNote'));
    } else if (isValidName(myName)) {
      reclaimOnlineRoom(inviteRoom, { token: rejoinMatch[1] });
    } else {
      pendingInvite = inviteRoom;
      pendingAfterName = () => reclaimOnlineRoom(inviteRoom, { token: rejoinMatch[1] });
      UI.showNameModal('');
    }
  } else if (inviteRoom) {
    if (!onlineAvailable) {
      UI.toast(t('onlineSetupNote'));
      setUrlRoom(null);
    } else if (isValidName(myName)) {
      joinOnlineRoom(inviteRoom, false);
    } else {
      pendingInvite = inviteRoom;
      UI.showNameModal('');
    }
  } else if (!isValidName(myName)) {
    UI.showNameModal('');
  }
}

boot();
