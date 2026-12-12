/*
 * Ludo Arena 3D — app wiring.
 * Owns state and logic; UI (js/ui.js) renders, Board3D draws the 3D board,
 * Net (js/net.js) owns sessions. Online play is server-authoritative:
 * this client only sends intents (POST /api/*, anonymous-auth token) and
 * renders the read-only room state the server writes — it can never
 * forge dice, moves or scores. Vs-computer stays fully local.
 */
'use strict';
import { Board3D } from './board3d.js';

const UI = window.UI;
const BASE_PIECES = [[-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1], [-1, -1, -1, -1]];
const TURN_MS = 30000;

/* ---------------- persistent identity ---------------- */

function storageGet(key) {
  try { return window.localStorage.getItem(key); } catch (e) { return null; }
}
function storageSet(key, value) {
  try { window.localStorage.setItem(key, value); } catch (e) { /* private mode */ }
}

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

function initBoard() {
  const container = document.getElementById('scene');
  if (!container || !Board3D) return;
  try {
    board = typeof Board3D.init === 'function' ? Board3D : new Board3D();
    board.init(container, {
      onPieceTap: (seat, piece) => { onPieceTap(seat, piece); },
      onDiceTap: () => { doRoll(); },
      onHop: (step) => { sound('hop', step); },
      onCapture: () => { sound('capture'); },
      onDiceLand: (value) => {
        if (value >= 1 && value <= 6) lastDiceValue = value;
      }
    });
    boardReady = true;
    attractBoard();
  } catch (e) {
    console.warn('[ludo] 3D board unavailable, UI continues without it', e);
    boardReady = false;
  }
  window.addEventListener('resize', () => boardCall('resize'));
  window.addEventListener('orientationchange', () => {
    window.setTimeout(() => boardCall('resize'), 250);
  });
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
let currentLegal = [];
let animQueue = Promise.resolve();
let animBacklog = 0;
let animGeneration = 0;
let winnerShownKey = null;
let turnSoundKey = null;
let lastLogKey = '';
let rollLockUntil = 0;
let moveLockUntil = 0;

function resetRoomTracking() {
  lastSeen = { moveSeq: -1, diceSeq: -1 };
  firstSnapshot = true;
  lastDiceValue = null;
  currentLegal = [];
  winnerShownKey = null;
  turnSoundKey = null;
  lastLogKey = '';
  prevStatus = null;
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

// Prefer a human-readable server error; never surface raw error codes.
function friendlyError(session, fallback) {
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
  }
}

function snapToState(room) {
  const state = room && room.state;
  boardCall('clearHighlights');
  if (!state) {
    attractBoard();
    return;
  }
  boardCall('setPieces', state.pieces);
  if (state.dice && state.dice.value) {
    lastDiceValue = state.dice.value;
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
  const moveJump = moveSeq - lastSeen.moveSeq;
  if (!diceIsNew && !moveAdvanced) return;

  lastSeen = {
    moveSeq,
    diceSeq: diceSeq == null ? lastSeen.diceSeq : diceSeq
  };

  const shouldSnap = animBacklog > 2 || moveJump > 1 || document.hidden;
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
    enqueue(async () => {
      if (generation !== animGeneration) return;
      sound('dice');
      await boardAnim('animateRoll', value);
    });
  }

  if (moveAdvanced) {
    const lastMove = state.lastMove;
    const piecesAfter = state.pieces;
    enqueue(async () => {
      if (generation !== animGeneration) {
        if (currentRoom) snapToState(currentRoom);
        return;
      }
      if (lastMove && !lastMove.forfeit && lastMove.piece >= 0 && lastMove.from !== lastMove.to) {
        await boardAnim(
          'animateMove',
          lastMove.seat,
          lastMove.piece,
          lastMove.from,
          lastMove.to,
          lastMove.captured || []
        );
      } else if (lastMove && lastMove.forfeit) {
        UI.toast(
          lastMove.seat === mySeat()
            ? 'Your turn timed out'
            : UI.seatName(lastMove.seat) + ' ran out of time'
        );
      }
      // Settle stacking, unless a newer move is already queued behind us.
      if (generation === animGeneration && lastSeen.moveSeq === moveSeq) {
        boardCall('setPieces', piecesAfter);
      } else if (generation !== animGeneration && currentRoom) {
        snapToState(currentRoom);
      }
    });
  }
}

/* ---------------- turn computation / HUD ---------------- */

function legalMovesNow() {
  const room = currentRoom;
  const seat = mySeat();
  if (!room || room.status !== 'playing' || !room.state || seat == null) return [];
  if (room.state.turn !== seat || !room.state.dice) return [];
  const dice = room.state.dice.value;
  if (window.LudoRules && typeof window.LudoRules.legalMoves === 'function') {
    try {
      return window.LudoRules.legalMoves(room.state.pieces, seat, dice) || [];
    } catch (e) { /* fall through to permissive fallback */ }
  }
  return [0, 1, 2, 3].map((piece) => ({ piece }));
}

function turnDeadlineMs(room) {
  if (!room || room.status !== 'playing' || !room.state) return null;
  let base = (room.state.dice && room.state.dice.ts) ||
    (room.state.lastMove && room.state.lastMove.ts) ||
    room.startedAt || room.createdAt;
  if (!base) return null;
  if (base < 1e11) base *= 1000; // seconds -> ms, just in case
  return base + TURN_MS;
}

function computeTurn() {
  const room = currentRoom;
  const seat = mySeat();
  const state = room && room.state;
  const playing = !!room && room.status === 'playing' && !!state;
  const isMyTurn = playing && seat != null && state.turn === seat;
  const legal = animBacklog === 0 ? legalMovesNow() : [];
  const canRoll = isMyTurn && !state.dice && animBacklog === 0 && Date.now() >= rollLockUntil;
  const canMove = isMyTurn && !!state.dice && legal.length > 0 && animBacklog === 0;

  let banner;
  if (!room || !state) {
    banner = 'Waiting…';
  } else if (room.status === 'finished') {
    banner = state.winner != null ? UI.seatName(state.winner) + ' wins' : 'Game over';
  } else if (isMyTurn) {
    if (!state.dice) banner = 'Your turn — roll the dice';
    else if (legal.length > 0) banner = 'Tap a glowing piece';
    else banner = animBacklog > 0 ? 'Your turn' : 'No moves — turn passes';
  } else if (playing) {
    const seatData = room.seats && room.seats[state.turn];
    const who = seatData && seatData.name ? seatData.name : UI.seatName(state.turn);
    banner = state.dice
      ? who + ' rolled ' + state.dice.value
      : who + ' is playing';
  } else {
    banner = 'Waiting…';
  }

  const diceValue = state && state.dice ? state.dice.value : lastDiceValue;
  let diceLabel = 'Dice';
  if (canRoll) diceLabel = 'Roll';
  else if (canMove) diceLabel = 'Move';
  else if (diceValue) diceLabel = 'Rolled ' + diceValue;

  return {
    myTurn: isMyTurn,
    canRoll,
    canMovePieces: canMove,
    legal,
    bannerText: banner,
    diceValue,
    diceLabel,
    deadlineMs: turnDeadlineMs(room),
    nowMs: Date.now(),
    myUid: activeUid()
  };
}

function renderHudState() {
  if (!currentRoom) return;
  UI.renderHud(currentRoom, currentRole, computeTurn(), {
    onRoll: () => { doRoll(); },
    onLeave: () => { leaveGame(); }
  });
}

/* Highlights, turn glow, turn sound — only once animations have settled. */
function updateTurnUi() {
  const room = currentRoom;
  if (!room || room.status !== 'playing' || !room.state) {
    currentLegal = [];
    boardCall('clearHighlights');
    boardCall('setTurnGlow', null);
    if (room) renderHudState();
    return;
  }
  boardCall('setTurnGlow', room.state.turn);
  if (animBacklog > 0) {
    currentLegal = [];
    boardCall('clearHighlights');
    renderHudState();
    return;
  }
  const turn = computeTurn();
  currentLegal = turn.legal;
  if (turn.canMovePieces && mySeat() != null) {
    boardCall('setHighlights', mySeat(), turn.legal.map((m) => m.piece));
  } else {
    boardCall('clearHighlights');
  }
  if (turn.myTurn && !room.state.dice) {
    const key = room.id + ':' + (room.state.moveSeq || 0) + ':' + room.state.turn;
    if (turnSoundKey !== key) {
      turnSoundKey = key;
      sound('turn');
    }
  }
  renderHudState();
}

/* ---------------- winner ---------------- */

function maybeShowWinner() {
  const room = currentRoom;
  if (!room || room.status !== 'finished' || !room.state || room.state.winner == null) return;
  if (animBacklog > 0) return; // onAnimationsSettled will call us again
  const winner = room.state.winner;
  const key = room.id + ':' + winner + ':' + (room.state.moveSeq || 0);
  if (winnerShownKey === key) return;
  winnerShownKey = key;
  const seatData = room.seats && room.seats[winner];
  const isMe = winner === mySeat();
  const canRematch = activeKind === 'local' || !!currentRole.host;
  const moves = room.state.moveSeq || 0;
  boardCall('clearHighlights');
  boardCall('setTurnGlow', null);
  enqueue(async () => {
    sound(isMe ? 'win' : 'select');
    await boardAnim('celebrate', winner);
    if (!currentRoom || currentRoom.id !== room.id || currentRoom.status !== 'finished') return;
    UI.showWinner(
      {
        seat: winner,
        name: seatData && seatData.name ? seatData.name : UI.seatName(winner),
        isMe,
        moves,
        canRematch
      },
      {
        onRematch: () => { doRematch(canRematch); },
        onLobby: () => { leaveGame(); }
      }
    );
  });
}

async function doRematch(canRematch) {
  if (!activeSession) return;
  if (!canRematch) {
    UI.toast('Waiting for the host to start a rematch');
    return;
  }
  UI.hideWinner();
  winnerShownKey = null;
  try {
    const ok = await activeSession.rematch();
    if (ok === false) {
      UI.toast(friendlyError(activeSession, 'Rematch did not go through — try again'), 'error');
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
    UI.toast('Could not start the rematch', 'error');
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

function roomHandlers() {
  return {
    inviteUrl: currentRoom ? inviteUrl(currentRoom.id) : '',
    onReady: (ready) => {
      roomIntent(() => activeSession.setReady(ready),
        'Could not update ready status');
    },
    onAddBot: (seat) => {
      roomIntent(() => activeSession.addBot(seat),
        'Could not add a bot there');
    },
    onRemoveBot: (seat) => {
      roomIntent(() => activeSession.removeBot(seat),
        'Could not remove that bot');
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
  if (filled < 2) {
    UI.toast('At least 2 players are needed — invite someone or add a bot');
    return;
  }
  try {
    const ok = await activeSession.startGame();
    if (ok === false) {
      UI.toast(friendlyError(activeSession, 'The game could not start yet'), 'error');
    }
  } catch (e) {
    UI.toast('The game could not start', 'error');
  }
}

async function copyInvite() {
  if (!currentRoom) return;
  const url = inviteUrl(currentRoom.id);
  try {
    await navigator.clipboard.writeText(url);
    UI.toast('Invite link copied', 'success');
  } catch (e) {
    const input = document.getElementById('invite-link');
    if (input) {
      input.focus();
      input.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch (err) { copied = false; }
      UI.toast(copied ? 'Invite link copied' : 'Copy the invite link above', copied ? 'success' : undefined);
    } else {
      UI.toast(url);
    }
  }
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
      UI.toast('Room closed');
    }
    return;
  }

  const isNewRoom = room.id !== currentRoomId;
  if (isNewRoom) resetRoomTracking();
  currentRoom = room;
  currentRoomId = room.id;
  currentRole = role ||
    (activeSession && typeof activeSession.role === 'function' ? activeSession.role() : null) ||
    { seat: null, spectator: true, host: false };
  if (kind === 'online') setUrlRoom(room.id);

  const logLines = room.log || [];
  const logKey = logLines.join('\n');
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
  if (prevStatus === 'waiting') sound('start');
  prevStatus = room.status;
  UI.showScreen('hud');
  setAmbient(true);
  processStateSync(room);
  if (animBacklog === 0) updateTurnUi();
  else renderHudState();
  maybeShowWinner();
}

function subscribeRoom(session, kind) {
  return session.onRoom((room, role) => {
    if (activeSession !== session) return;
    handleRoom(room, role, kind);
  });
}

function resetToLobby() {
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
}

async function leaveGame() {
  if (leaving) return;
  leaving = true;
  const session = activeSession;
  const kind = activeKind;
  activeSession = null;
  activeKind = null;
  localStarting = false;
  resetToLobby();
  try {
    if (session) await session.leaveRoom();
  } catch (e) { /* leaving locally regardless */ }
  if (kind === 'local') destroyLocalSession();
  leaving = false;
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

async function doRoll() {
  if (!activeSession || !currentRoom) return;
  unlockAudio();
  if (!computeTurn().canRoll) return;
  rollLockUntil = Date.now() + 900;
  renderHudState();
  try {
    const ok = await activeSession.roll();
    if (ok === false) {
      UI.toast(friendlyError(activeSession, 'That roll did not go through — try again'));
    }
  } catch (e) {
    UI.toast('Roll failed — check your connection', 'error');
  } finally {
    window.setTimeout(renderHudState, 950);
  }
}

async function onPieceTap(seat, piece) {
  if (!activeSession || seat !== mySeat()) return;
  if (Date.now() < moveLockUntil) return;
  const legal = currentLegal.slice();
  if (!legal.some((m) => m.piece === piece)) return;
  unlockAudio();
  sound('select');
  currentLegal = [];
  boardCall('clearHighlights');
  moveLockUntil = Date.now() + 900;
  try {
    const ok = await activeSession.move(piece);
    if (ok === false) {
      UI.toast(friendlyError(activeSession, 'That move is not allowed'));
      updateTurnUi();
    }
  } catch (e) {
    UI.toast('Move failed — check your connection', 'error');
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
    UI.setNameError('Please enter a name of 2–16 characters.');
    return;
  }
  setNameEverywhere(value);
  UI.hideNameModal();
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

const BUSY_BUTTONS = [
  ['btn-quick', 'Finding a game…'],
  ['btn-create', 'Creating…'],
  ['btn-vs-computer', 'Starting…']
];

function setLobbyBusy(busy) {
  BUSY_BUTTONS.forEach(([id, busyLabel]) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    const label = btn.querySelector('span');
    if (busy) {
      if (label && !btn.dataset.label) btn.dataset.label = label.textContent;
      if (label) label.textContent = busyLabel;
      btn.disabled = true;
      btn.setAttribute('aria-busy', 'true');
    } else {
      if (label && btn.dataset.label) label.textContent = btn.dataset.label;
      delete btn.dataset.label;
      btn.removeAttribute('aria-busy');
      // Online buttons stay disabled when online play is unavailable.
      btn.disabled = id !== 'btn-vs-computer' && !onlineAvailable;
    }
  });
}

async function withBusy(fn) {
  if (busyAction) return;
  busyAction = true;
  setLobbyBusy(true);
  try {
    await fn();
  } finally {
    busyAction = false;
    setLobbyBusy(false);
  }
}

function requireOnline() {
  if (onlineAvailable && onlineSession) return true;
  UI.toast('Online play is being set up — vs Computer works now');
  return false;
}

async function enterOnlineRoom(action, failureMessage) {
  if (!requireOnline()) return;
  if (activeSession) {
    UI.toast('Leave your current game first');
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
    } catch (e) {
      console.warn('[ludo] online action failed', e);
      if (!currentRoom) {
        activeSession = null;
        activeKind = null;
        UI.showScreen('lobby');
      }
      UI.toast(friendlyError(onlineSession, failureMessage), 'error');
    }
  });
}

function quickMatch() {
  if (!ensureName(quickMatch)) return;
  enterOnlineRoom((s) => s.quickMatch(), 'Quick Match could not find a game — try again');
}

function createOnlineRoom() {
  if (!ensureName(createOnlineRoom)) return;
  const input = document.getElementById('room-name-input');
  const name = (input && input.value.trim()) || (myName + "'s room");
  enterOnlineRoom((s) => s.createRoom(name), 'Could not create the room — try again');
}

function joinOnlineRoom(roomId, spectate) {
  if (!roomId) return;
  if (!ensureName(() => joinOnlineRoom(roomId, spectate))) return;
  enterOnlineRoom(
    (s) => (spectate ? s.spectateRoom(roomId) : s.joinRoom(roomId)),
    spectate ? 'Could not open that room to watch' : 'Could not join that room — it may be full'
  );
}

async function playVsComputer() {
  if (!ensureName(playVsComputer)) return;
  if (activeSession) {
    UI.toast('Leave your current game first');
    return;
  }
  if (!window.Net || typeof window.Net.memoryTransport !== 'function') {
    UI.toast('Vs Computer is unavailable right now', 'error');
    return;
  }
  await withBusy(async () => {
    destroyLocalSession();
    resetRoomTracking();
    localStarting = true;
    let setupSession = null;
    try {
      const transport = window.Net.memoryTransport();
      localSession = window.Net.createSession(transport, { uid: myUid, name: myName });
      activeSession = localSession;
      activeKind = 'local';
      localRoomUnsub = subscribeRoom(localSession, 'local');

      if (selectedSeat === 0) {
        await localSession.createRoom('Vs Computer');
      } else {
        // createRoom always seats the host at Red (0). To honour the colour
        // picker, a throwaway setup host fills every seat except the chosen
        // one, we join into the chosen seat, then the setup host leaves —
        // host migrates to us and Red becomes a bot like the rest.
        setupSession = window.Net.createSession(transport, {
          uid: myUid + '-setup',
          name: 'Computer'
        });
        const roomId = await setupSession.createRoom('Vs Computer');
        for (let seat = 1; seat < 4; seat++) {
          if (seat !== selectedSeat) await setupSession.addBot(seat);
        }
        await localSession.joinRoom(roomId);
        await setupSession.leaveRoom();
        try { setupSession.leavePresence(); } catch (e) { /* ignore */ }
        setupSession.destroy();
        setupSession = null;
        // Wait for host migration to land in our snapshot before addBot.
        for (let i = 0; i < 40; i++) {
          const roleNow = localSession.role();
          if (roleNow && roleNow.host) break;
          await new Promise((resolve) => window.setTimeout(resolve, 50));
        }
      }

      const role = typeof localSession.role === 'function' ? localSession.role() : null;
      const humanSeat = role && role.seat != null ? role.seat : selectedSeat;
      for (let seat = 0; seat < 4; seat++) {
        if (seat !== humanSeat) await localSession.addBot(seat);
      }
      await localSession.startGame();
      localStarting = false;
      const room = typeof localSession.room === 'function' ? localSession.room() : null;
      if (room) handleRoom(room, localSession.role(), 'local');
      if (humanSeat !== selectedSeat) {
        UI.toast('Playing as ' + UI.seatName(humanSeat));
      }
    } catch (e) {
      console.warn('[ludo] vs-computer setup failed', e);
      if (setupSession) {
        try { setupSession.destroy(); } catch (err) { /* ignore */ }
      }
      localStarting = false;
      activeSession = null;
      activeKind = null;
      destroyLocalSession();
      resetToLobby();
      UI.toast('Could not start the computer game', 'error');
    }
  });
}

/* ---------------- online session boot ---------------- */

function createOnlineSession() {
  const configured = !!window.FIREBASE_CONFIGURED && !!window.FIREBASE_CONFIG;
  if (!configured) {
    onlineAvailable = false;
    UI.setOnlineAvailable(false);
    UI.renderRooms([], lobbyRoomHandlers);
    return;
  }
  if (!window.Net || typeof window.Net.createOnlineSession !== 'function' ||
      typeof window.firebase === 'undefined') {
    // Configured, but the SDK CDN or net layer failed to load.
    onlineAvailable = false;
    UI.setOnlineAvailable(false);
    UI.renderRooms([], lobbyRoomHandlers);
    return;
  }
  try {
    onlineSession = window.Net.createOnlineSession({
      config: window.FIREBASE_CONFIG,
      name: isValidName(myName) ? myName : 'Player',
      rules: window.LudoRules,
      bot: window.LudoBot
    });
    onlineAvailable = true;
    UI.setOnlineAvailable(true);
    subscribeRoom(onlineSession, 'online');
    // Anonymous sign-in + presence. If it fails (offline, /api down),
    // online actions toast a friendly error; vs Computer still works.
    Promise.resolve(onlineSession.joinPresence()).catch(() => {
      UI.toast('Online sign-in failed — check your connection', 'error');
    });
    onlineSession.onOnline((count) => {
      const n = typeof count === 'number' ? count : count && count.count;
      UI.renderOnline(typeof n === 'number' ? n : null);
    });
    if (typeof onlineSession.onConnection === 'function') {
      onlineSession.onConnection((connected) => {
        const pill = document.getElementById('online-pill');
        const label = document.getElementById('online-count');
        if (!pill || !label) return;
        if (!connected) {
          pill.classList.add('is-offline');
          pill.setAttribute('aria-label', 'Connection lost, reconnecting');
          label.textContent = 'Reconnecting…';
        } else {
          pill.removeAttribute('aria-label');
          UI.renderOnline(onlineSession.onlineCount());
        }
      });
    }
    onlineSession.listRooms((rooms) => {
      UI.renderRooms(rooms || [], lobbyRoomHandlers);
    });
  } catch (e) {
    console.warn('[ludo] online session failed to start', e);
    onlineSession = null;
    onlineAvailable = false;
    UI.setOnlineAvailable(false);
    UI.renderRooms([], lobbyRoomHandlers);
  }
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
        UI.toast('Names need 2–16 characters');
        lobbyName.value = myName;
        return;
      }
      setNameEverywhere(value);
      UI.toast('Name saved', 'success');
    });
    lobbyName.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') lobbyName.blur();
    });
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

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && UI.isNameModalVisible()) {
      UI.hideNameModal();
      pendingAfterName = null;
      const nameBtn = document.getElementById('name-btn');
      if (nameBtn) nameBtn.focus();
      return;
    }
    if (event.key === ' ' || event.key === 'Enter') {
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'BUTTON' || tag === 'TEXTAREA') return;
      if (UI.currentScreen() === 'hud' && computeTurn().canRoll) {
        event.preventDefault();
        doRoll();
      }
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

/* Turn timer bar, ticking independently of room updates. */
function startTimerLoop() {
  window.setInterval(() => {
    if (!currentRoom || currentRoom.status !== 'playing') {
      UI.updateTimer(null);
      return;
    }
    const deadline = turnDeadlineMs(currentRoom);
    if (!deadline) {
      UI.updateTimer(null);
      return;
    }
    UI.updateTimer((deadline - Date.now()) / TURN_MS);
  }, 200);
}

/* ---------------- boot ---------------- */

function boot() {
  initBoard();
  UI.renderSoundButton(muted);
  UI.renderNameButton(myName);
  UI.showScreen('lobby');
  UI.renderRooms([], lobbyRoomHandlers);
  bindUi();
  createOnlineSession();
  startTimerLoop();

  const params = new URLSearchParams(window.location.search);
  const inviteRoom = params.get('room');
  if (inviteRoom) {
    if (!onlineAvailable) {
      UI.toast('Online play is being set up — vs Computer works now');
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
