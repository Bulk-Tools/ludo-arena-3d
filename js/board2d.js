/*
 * board2d.js — fast flat 2D board (v3.1.0, Saud 12 Dec 20:08 +
 * ChatGPT architecture fold-in 20:12).
 *
 * Hybrid SVG board + DOM UI: the static 15x15 board is built ONCE
 * as SVG nodes; tokens/dice/highlights are individually updatable
 * nodes, so a state change touches only the nodes that changed
 * (diff updates — a chat snapshot never repaints pawns). Crisp at
 * every DPR with no canvas backing store, no WebGL context, and
 * Three.js is not imported here at all (3D is an opt-in Settings
 * choice lazy-loaded by main.js; switching away disposes it).
 *
 * No continuous requestAnimationFrame when idle: the loop exists
 * only while a token/dice/confetti animation is actually running.
 * Highlight/turn-glow pulses are CSS transform/opacity animations.
 * Same public API as board3d.js. Board geometry is never mirrored
 * for RTL. Ludo Star-style presentation, our own art/assets.
 */
'use strict';

const G = (typeof window !== 'undefined' && window.LudoBoardGeometry) || null;
const AC = (typeof window !== 'undefined' && window.LudoAnimCore) || null;
const TRACK = G.TRACK, HOME_COLS = G.HOME_COLS, BASE_SLOTS = G.BASE_SLOTS;
const BASE_CENTERS = G.BASE_CENTERS, BASE_ORIGINS = G.BASE_ORIGINS;
const SEAT_HEX = G.SEAT_HEX, SEAT_LIGHT = G.SEAT_LIGHT, SEAT_DARK = G.SEAT_DARK;
const NS = 'http://www.w3.org/2000/svg';
const CELL = 100;              // board-local units per cell
const BOARD = 15 * CELL;       // 1500
const FRAME = 35;              // frame margin around the grid
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);

let container = null, svg = null, boardGroup = null, gridGroup = null;
let tokenLayer = null;
let turnGlowRect = null, focusRect = null, confettiLayer = null;
let tokenNodes = [];           // [seat][idx] -> {outer, cacheKey}
let opts = {};
let piecesState = [[-1,-1,-1,-1],[-1,-1,-1,-1],[-1,-1,-1,-1],[-1,-1,-1,-1]];
let pieceCounts = [4, 4, 4, 4];
let highlightSet = new Set();
let turnGlowSeat = null;
let diceValue = 6;
let diceShown = null;
let reducedMotion = false;
let renderMode = 'full'; // full | lobby | covered
let lobbyScrolling = false;
let qualityMode = 'auto';
let view = { w: 0, h: 0, vbW: 1000, vbH: 1000, bx: 0, by: 0, size: 0, scale: 1 };
let rafId = 0;
let tweens = [];
let confetti = [];
let confettiPool = [];
let generation = 0;
let resizeObserver = null;
let diceAnim = null; // {value|null(preview), start, dur, lastFaceAt}
let diceAnimDone = null;
let focusPulseUntil = 0;
const animPos = new Map(); // seat*4+idx -> [gx, gy, lift]

function el(name, attrs, parent) {
  const node = document.createElementNS(NS, name);
  if (attrs) {
    for (const key of Object.keys(attrs)) node.setAttribute(key, attrs[key]);
  }
  if (parent) parent.appendChild(node);
  return node;
}
function starPoints(cx, cy, rO, rI) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? rO : rI;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push((cx + Math.cos(a) * r).toFixed(1) + ',' +
      (cy + Math.sin(a) * r).toFixed(1));
  }
  return pts.join(' ');
}
function symbolNode(seat, r, fill, parent) {
  if (seat === 0) {
    return el('polygon', { points: starPoints(0, 0, r, r * 0.45), fill }, parent);
  }
  if (seat === 1) return el('circle', { r: r * 0.8, fill }, parent);
  if (seat === 2) {
    return el('polygon', {
      points: `0,${-r} ${r * 0.9},${r * 0.75} ${-r * 0.9},${r * 0.75}`, fill
    }, parent);
  }
  return el('polygon', {
    points: `0,${-r} ${r * 0.75},0 0,${r} ${-r * 0.75},0`, fill
  }, parent);
}
function gradient(defs, id, stops, x2, y2) {
  const grad = el('linearGradient', {
    id, x1: '0%', y1: '0%', x2: (x2 == null ? 100 : x2) + '%',
    y2: (y2 == null ? 100 : y2) + '%'
  }, defs);
  stops.forEach(([offset, color]) => {
    el('stop', { offset: offset + '%', 'stop-color': color }, grad);
  });
  return grad;
}

/* ---------------- static board (built once) ---------------- */

function buildStaticBoard() {
  const defs = el('defs', null, svg);
  for (let seat = 0; seat < 4; seat++) {
    gradient(defs, 'seat-grad-' + seat, [
      [0, SEAT_LIGHT[seat]], [55, SEAT_HEX[seat]], [100, SEAT_DARK[seat]]
    ]);
    const radial = el('radialGradient', {
      id: 'token-grad-' + seat, cx: '35%', cy: '30%', r: '80%'
    }, defs);
    [[0, SEAT_LIGHT[seat]], [55, SEAT_HEX[seat]], [100, SEAT_DARK[seat]]]
      .forEach(([offset, color]) => {
        el('stop', { offset: offset + '%', 'stop-color': color }, radial);
      });
  }
  const felt = el('radialGradient', { id: 'felt-grad', cx: '50%', cy: '50%', r: '72%' }, defs);
  [[0, '#3b2a6e'], [100, '#241847']].forEach(([o, c]) =>
    el('stop', { offset: o + '%', 'stop-color': c }, felt));
  const ivory = el('radialGradient', { id: 'ivory-grad', cx: '50%', cy: '50%', r: '72%' }, defs);
  [[0, '#fffdf4'], [100, '#f3e7c8']].forEach(([o, c]) =>
    el('stop', { offset: o + '%', 'stop-color': c }, ivory));
  const gold = el('radialGradient', { id: 'gold-grad', cx: '50%', cy: '50%', r: '60%' }, defs);
  [[0, '#fff6d8'], [100, '#c9a227']].forEach(([o, c]) =>
    el('stop', { offset: o + '%', 'stop-color': c }, gold));

  boardGroup = el('g', { class: 'board2d-board' }, svg);
  el('rect', {
    x: 0, y: 0, width: BOARD + FRAME * 2, height: BOARD + FRAME * 2,
    rx: 70, fill: 'url(#felt-grad)', stroke: '#c9a227', 'stroke-width': 6
  }, boardGroup);
  gridGroup = el('g', { transform: `translate(${FRAME} ${FRAME})` }, boardGroup);
  el('rect', {
    x: -14, y: -14, width: BOARD + 28, height: BOARD + 28, rx: 48,
    fill: 'url(#ivory-grad)', stroke: '#c9a227', 'stroke-width': 5
  }, gridGroup);

  // Corner bases with sockets.
  for (let seat = 0; seat < 4; seat++) {
    const [oc, orr] = BASE_ORIGINS[seat];
    const x = oc * CELL, y = orr * CELL, w = 6 * CELL;
    el('rect', {
      x: x + 6, y: y + 6, width: w - 12, height: w - 12, rx: 50,
      fill: 'url(#seat-grad-' + seat + ')'
    }, gridGroup);
    el('rect', {
      x: x + 85, y: y + 85, width: w - 170, height: w - 170, rx: 55,
      fill: '#fffdf6', stroke: 'rgba(90,60,20,0.35)', 'stroke-width': 4
    }, gridGroup);
    for (const [sc, sr] of BASE_SLOTS[seat]) {
      const cx = (sc + 0.5) * CELL, cy = (sr + 0.5) * CELL;
      el('circle', {
        cx, cy, r: 62, fill: '#fdf6e3',
        stroke: SEAT_HEX[seat], 'stroke-width': 12
      }, gridGroup);
      const sym = el('g', { transform: `translate(${cx} ${cy})` }, gridGroup);
      symbolNode(seat, 21, 'rgba(90,60,20,0.30)', sym);
    }
  }
  // Track + coloured starts.
  for (let abs = 0; abs < 52; abs++) {
    const [col, row] = TRACK[abs];
    const startSeat = G.START_OFFSETS.indexOf(abs);
    el('rect', {
      x: col * CELL, y: row * CELL, width: CELL, height: CELL,
      fill: startSeat >= 0 ? 'url(#seat-grad-' + startSeat + ')' : '#fffaf0',
      stroke: startSeat >= 0 ? 'rgba(70,45,15,0.55)' : '#cdbb96',
      'stroke-width': 3
    }, gridGroup);
    if (startSeat >= 0) {
      el('circle', {
        cx: (col + 0.5) * CELL, cy: (row + 0.5) * CELL, r: 17,
        fill: 'rgba(255,255,255,0.92)'
      }, gridGroup);
    }
  }
  // Star safe squares.
  for (const abs of G.STAR_ABS) {
    const [col, row] = TRACK[abs];
    const cx = (col + 0.5) * CELL, cy = (row + 0.5) * CELL;
    el('circle', {
      cx, cy, r: 35, fill: '#f6e7bd', stroke: '#b98a1e', 'stroke-width': 4
    }, gridGroup);
    el('polygon', { points: starPoints(cx, cy, 28, 12), fill: '#8a6410' }, gridGroup);
  }
  // Home columns with chevron on the last cell.
  for (let seat = 0; seat < 4; seat++) {
    HOME_COLS[seat].forEach(([col, row], i) => {
      el('rect', {
        x: col * CELL, y: row * CELL, width: CELL, height: CELL,
        fill: 'url(#seat-grad-' + seat + ')',
        stroke: 'rgba(70,45,15,0.5)', 'stroke-width': 3
      }, gridGroup);
      el('rect', {
        x: col * CELL + 4, y: row * CELL + 4, width: CELL - 8, height: 28,
        fill: 'rgba(255,255,255,0.16)'
      }, gridGroup);
      if (i === 4) {
        const dx = Math.sign(7 - col), dy = Math.sign(7 - row);
        const cx = (col + 0.5) * CELL, cy = (row + 0.5) * CELL;
        const L = 26, W = 18;
        el('polygon', {
          points: `${cx + dx * L},${cy + dy * L} ` +
            `${cx - dx * L - dy * W},${cy - dy * L + dx * W} ` +
            `${cx - dx * L + dy * W},${cy - dy * L - dx * W}`,
          fill: 'rgba(255,255,255,0.9)'
        }, gridGroup);
      }
    });
  }
  // Centre triangles + gold ring.
  const x0 = 6 * CELL, y0 = 6 * CELL, x1 = 9 * CELL, y1 = 9 * CELL;
  const mx = 7.5 * CELL, my = 7.5 * CELL;
  const tris = [[0, x0, y0, x0, y1], [1, x0, y0, x1, y0],
    [2, x1, y0, x1, y1], [3, x0, y1, x1, y1]];
  for (const [seat, ax, ay, bx, by] of tris) {
    el('polygon', {
      points: `${ax},${ay} ${bx},${by} ${mx},${my}`,
      fill: 'url(#seat-grad-' + seat + ')',
      stroke: 'rgba(255,240,200,0.8)', 'stroke-width': 4
    }, gridGroup);
  }
  el('circle', {
    cx: mx, cy: my, r: 52, fill: 'url(#gold-grad)',
    stroke: '#8a6410', 'stroke-width': 5
  }, gridGroup);
  el('polygon', { points: starPoints(mx, my, 34, 14.5), fill: '#8a6410' }, gridGroup);

  turnGlowRect = el('rect', {
    class: 'board2d-turn-glow', width: 6 * CELL - 8, height: 6 * CELL - 8,
    rx: 52, fill: 'none', 'stroke-width': 16, visibility: 'hidden'
  }, gridGroup);
  focusRect = el('rect', {
    class: 'board2d-focus', x: 8, y: 8,
    width: BOARD + FRAME * 2 - 16, height: BOARD + FRAME * 2 - 16,
    rx: 62, fill: 'none', stroke: '#efc26a', 'stroke-width': 6,
    opacity: 0, visibility: 'hidden'
  }, boardGroup);

  tokenLayer = el('g', { class: 'board2d-tokens' }, gridGroup);
  tokenNodes = [0, 1, 2, 3].map((seat) => [0, 1, 2, 3].map((idx) => {
    const outer = el('g', {
      class: 'board2d-token', 'data-seat': seat, 'data-piece': idx
    }, tokenLayer);
    const shake = el('g', { class: 'board2d-token-shake' }, outer);
    const bob = el('g', { class: 'board2d-token-bob' }, shake);
    el('ellipse', {
      class: 'board2d-token-shadow', cx: 0, cy: 35, rx: 33, ry: 13,
      fill: 'rgba(30,16,60,0.35)'
    }, bob);
    el('circle', { class: 'board2d-ring-outer', r: 56, fill: 'none' }, bob);
    el('circle', { class: 'board2d-ring-inner', r: 48, fill: 'none' }, bob);
    el('circle', {
      r: 42, fill: 'url(#token-grad-' + seat + ')',
      stroke: 'rgba(255,255,255,0.92)', 'stroke-width': 6
    }, bob);
    el('ellipse', {
      class: 'board2d-token-gloss', cx: -14, cy: -20, rx: 18, ry: 10,
      fill: 'rgba(255,255,255,0.5)', transform: 'rotate(-32)'
    }, bob);
    el('circle', { r: 22, fill: '#fffdf6' }, bob);
    symbolNode(seat, 14, SEAT_DARK[seat], bob);
    return { outer, bob, shadow: bob.querySelector('.board2d-token-shadow'), cacheKey: '' };
  }));

  // ONE dice only (v3.1.1 play-test fix): the DOM dice button is the
  // single dice visual + tap target. The old SVG board dice sat in
  // the same bottom-right corner and overlapped it (and showed as a
  // clipped decorative dice behind the lobby). Roll timing/callbacks
  // stay here; the tumble animates the DOM face via .is-rolling.
  confettiLayer = el('g', { class: 'board2d-confetti' }, svg);
}

/* ---------------- diff updates (only changed nodes) ---------------- */

const DICE_PIPS = {
  1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8]
};
function showDiceFace(value) {
  // v3.2.0: tumble faces are REAL pips on the DOM dice, updated
  // per flip (decelerating schedule from anim-core). Previously
  // only a CSS wiggle ran and pips never changed — the
  // "unrealistic" roll Saud reported. UI.renderDice repaints the
  // settled face/label from authority afterwards.
  diceShown = value;
  if (typeof document === 'undefined') return;
  const pips = document.getElementById('dice-pips');
  const btn = document.getElementById('dice-btn');
  if (!pips || !btn) return;
  if (pips.children.length !== 9) {
    pips.textContent = '';
    for (let i = 0; i < 9; i++) {
      const span = document.createElement('span');
      span.className = 'dice-pip';
      pips.appendChild(span);
    }
  }
  const on = DICE_PIPS[value] || [];
  for (let i = 0; i < 9; i++) {
    pips.children[i].className = 'dice-pip' +
      (on.includes(i) ? ' is-on' : '') +
      (value === 1 && i === 4 ? ' is-center-red' : '');
  }
  btn.classList.remove('is-idle');
}
function applyDicePose(pose) {
  if (typeof document === 'undefined' || !pose) return;
  const face = document.getElementById('dice-face');
  const shadow = document.getElementById('dice-shadow');
  if (face) {
    face.style.transform =
      `translate(${pose.x.toFixed(1)}px, ${pose.y.toFixed(1)}px) ` +
      `rotateX(${pose.rotateX.toFixed(1)}deg) ` +
      `rotateY(${pose.rotateY.toFixed(1)}deg) ` +
      `rotate(${pose.rotate.toFixed(1)}deg) scale(${pose.scale.toFixed(3)})`;
  }
  if (shadow) {
    shadow.style.transform = `scaleX(${pose.shadowScale.toFixed(3)})`;
    shadow.style.opacity = clamp(pose.shadowOpacity, 0.08, 0.5).toFixed(2);
  }
}
function clearDicePose() {
  if (typeof document === 'undefined') return;
  const face = document.getElementById('dice-face');
  const shadow = document.getElementById('dice-shadow');
  if (face) face.style.transform = '';
  if (shadow) { shadow.style.transform = ''; shadow.style.opacity = ''; }
}
function setDiceRolling(on) {
  if (typeof document === 'undefined') return;
  const btn = document.getElementById('dice-btn');
  if (btn) btn.classList.toggle('is-rolling', !!on);
  if (!on) clearDicePose();
}
function syncTokens() {
  if (!tokenLayer) return;
  const offsets = G.stackOffsets(piecesState);
  const counts = G.stackCounts(piecesState);
  for (let seat = 0; seat < 4; seat++) {
    for (let idx = 0; idx < 4; idx++) {
      const node = tokenNodes[seat][idx];
      const visible = idx < pieceCounts[seat];
      const anim = animPos.get(seat * 4 + idx);
      let gx, gy, lift = 0, pose = null;
      if (anim) { gx = anim[0]; gy = anim[1]; lift = anim[2] || 0; pose = anim[3] || null; }
      else {
        const g = G.gridPosFor(seat, piecesState[seat][idx], idx);
        const off = offsets[seat + ':' + idx] || [0, 0];
        gx = g[0] + off[0]; gy = g[1] + off[1];
      }
      const scale = G.stackScale(counts[seat + ':' + idx] || 1);
      const highlighted = highlightSet.has(seat * 4 + idx);
      const x = (gx + 0.5) * CELL;
      const y = (gy + 0.5) * CELL - lift * CELL;
      const poseKey = pose ? [pose.scaleX.toFixed(3), pose.scaleY.toFixed(3),
        pose.rotate.toFixed(1)].join(',') : '';
      const key = [visible, x.toFixed(1), y.toFixed(1), scale, highlighted, poseKey].join('|');
      if (key === node.cacheKey) continue; // unchanged pawn: no DOM write
      node.cacheKey = key;
      const sx = scale * (pose ? pose.scaleX : 1);
      const sy = scale * (pose ? pose.scaleY : 1);
      const rot = pose ? pose.rotate : 0;
      node.outer.setAttribute('transform',
        `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot.toFixed(1)}) scale(${sx.toFixed(3)} ${sy.toFixed(3)})`);
      if (node.shadow) {
        const ss = pose ? pose.shadowScale : 1;
        node.shadow.setAttribute('transform',
          `translate(0 ${(35 + lift * CELL * 0.82).toFixed(1)}) scale(${ss.toFixed(3)} 1) translate(0 -35)`);
        node.shadow.setAttribute('opacity',
          pose ? Math.max(0.05, pose.shadowOpacity / 0.35).toFixed(2) : '1');
      }
      node.outer.setAttribute('visibility', visible ? 'visible' : 'hidden');
      node.outer.classList.toggle('is-highlighted', highlighted);
      // Highlighted tokens render on top.
      if (highlighted) tokenLayer.appendChild(node.outer);
    }
  }
}
function syncTurnGlow() {
  if (!turnGlowRect) return;
  if (turnGlowSeat === null || turnGlowSeat === undefined) {
    turnGlowRect.setAttribute('visibility', 'hidden');
    return;
  }
  const [oc, orr] = BASE_ORIGINS[turnGlowSeat];
  turnGlowRect.setAttribute('x', oc * CELL + 4);
  turnGlowRect.setAttribute('y', orr * CELL + 4);
  turnGlowRect.setAttribute('stroke', SEAT_HEX[turnGlowSeat]);
  turnGlowRect.setAttribute('visibility', 'visible');
}

/* ---------------- animation loop (only when needed) ---------------- */

function needsLoop(now) {
  if (typeof document !== 'undefined' && document.hidden) return false;
  return tweens.length > 0 || !!diceAnim || confetti.length > 0 ||
    now < focusPulseUntil;
}
function scheduleLoop() {
  if (rafId || !svg) return;
  if (!needsLoop(performance.now())) return;
  rafId = requestAnimationFrame(frame);
}
function frame(now) {
  rafId = 0;
  if (lobbyScrolling && renderMode !== 'full') return;
  const dt = Math.min(50, now - (frame.last || now));
  frame.last = now;

  const active = [];
  for (const tw of tweens) {
    const k = clamp((now - tw.start) / tw.dur, 0, 1);
    tw.fn(easeInOut(k), k);
    if (k >= 1) { if (tw.done) tw.done(); }
    else active.push(tw);
  }
  tweens = active;
  if (tweens.length || animPos.size) syncTokens();

  if (diceAnim && AC) {
    // v3.2.0 realistic tumble: decelerating face flips + physics
    // pose every frame (transform/opacity only). Settles ONLY on
    // the server value after the minimum tumble; a slow server
    // keeps it tumbling naturally, never frozen, never guessed.
    const elapsed = now - diceAnim.start;
    if (!diceAnim.settling &&
        AC.shouldSettle(elapsed, diceAnim.value)) {
      diceAnim.settling = true;
      diceAnim.settleStart = now;
      showDiceFace(diceAnim.value);
    }
    if (diceAnim.settling) {
      const k = clamp((now - diceAnim.settleStart) / AC.DICE_SETTLE_MS, 0, 1);
      applyDicePose(AC.dicePose(elapsed, 'settle', k));
      if (k >= 1) {
        const v = diceAnim.value;
        diceAnim = null;
        diceValue = v;
        showDiceFace(v);
        setDiceRolling(false);
        if (opts.onDiceLand) opts.onDiceLand(v);
        if (diceAnimDone) { const d = diceAnimDone; diceAnimDone = null; d(); }
      }
    } else {
      const face = AC.faceAt(elapsed, diceAnim.seed);
      if (face !== diceShown) showDiceFace(face);
      applyDicePose(AC.dicePose(elapsed, 'tumble', 0));
    }
  }

  if (confetti.length) {
    confetti = confetti.filter((p) => {
      p.life -= dt / 1600;
      p.vy += 900 * (dt / 1000);
      p.x += p.vx * (dt / 1000);
      p.y += p.vy * (dt / 1000);
      p.rot += p.vr * (dt / 1000);
      const alive = p.life > 0 && p.y < view.vbH + 30;
      p.node.setAttribute('transform',
        `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) rotate(${p.rot.toFixed(1)})`);
      p.node.setAttribute('opacity', clamp(p.life, 0, 1).toFixed(2));
      if (!alive) {
        p.node.setAttribute('visibility', 'hidden');
        confettiPool.push(p.node);
      }
      return alive;
    });
  }

  if (focusRect) {
    if (now < focusPulseUntil) {
      const k = 1 - (focusPulseUntil - now) / 900;
      focusRect.setAttribute('visibility', 'visible');
      focusRect.setAttribute('opacity', ((1 - k) * 0.55).toFixed(2));
    } else if (focusRect.getAttribute('visibility') !== 'hidden') {
      focusRect.setAttribute('visibility', 'hidden');
    }
  }
  if (needsLoop(now)) rafId = requestAnimationFrame(frame);
}
function tween(dur, fn) {
  return new Promise((resolve) => {
    if (reducedMotion || dur <= 0) { fn(1, 1); syncTokens(); resolve(); return; }
    tweens.push({ start: performance.now(), dur, fn, done: resolve });
    scheduleLoop();
  });
}
function spawnConfetti(cx, cy, seat, n) {
  if (reducedMotion || !confettiLayer) return;
  const colors = [SEAT_HEX[seat], SEAT_LIGHT[seat], '#efc26a', '#ffffff'];
  for (let i = 0; i < n && confetti.length < 220; i++) {
    let node = confettiPool.pop();
    if (!node) {
      node = el('rect', { x: -6, y: -3, width: 12, height: 6 }, confettiLayer);
    }
    node.setAttribute('fill', colors[i % colors.length]);
    node.setAttribute('visibility', 'visible');
    const a = Math.random() * Math.PI * 2;
    const sp = 90 + Math.random() * 300;
    confetti.push({
      node, x: cx, y: cy,
      vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 260,
      rot: Math.random() * 360, vr: (Math.random() - 0.5) * 720, life: 1
    });
  }
  scheduleLoop();
}
function boardCentreView() {
  return [view.bx + view.size / 2, view.by + view.size / 2];
}

/* ---------------- layout / input ---------------- */

function layout() {
  if (!container || !svg) return;
  const w = container.clientWidth || window.innerWidth;
  const h = container.clientHeight || window.innerHeight;
  const aspect = clamp(w / Math.max(1, h), 0.42, 2.4);
  const vbH = 1000;
  const vbW = Math.round(vbH * aspect);
  const size = Math.floor(Math.min(vbW, vbH) * 0.94);
  view = {
    w, h, vbW, vbH, size,
    bx: Math.round((vbW - size) / 2),
    by: Math.round((vbH - size) / 2),
    scale: size / (BOARD + FRAME * 2)
  };
  svg.setAttribute('viewBox', `0 0 ${vbW} ${vbH}`);
  boardGroup.setAttribute('transform',
    `translate(${view.bx} ${view.by}) scale(${view.scale})`);
}
function pointerView(ev) {
  const rect = svg.getBoundingClientRect();
  return [
    ((ev.clientX - rect.left) / Math.max(1, rect.width)) * view.vbW,
    ((ev.clientY - rect.top) / Math.max(1, rect.height)) * view.vbH
  ];
}
function onPointerDown(ev) {
  if (!svg) return;
  const [px, py] = pointerView(ev);
  const gx = ((px - view.bx) / view.scale - FRAME) / CELL - 0.5;
  const gy = ((py - view.by) / view.scale - FRAME) / CELL - 0.5;
  // Tap correction first: nearest legal pawn within a generous
  // radius wins even if a non-movable pawn is under the thumb.
  const legalHit = G.nearestLegalTap(piecesState, gx, gy, highlightSet, 0.95);
  if (legalHit && opts.onPieceTap) {
    opts.onPieceTap(legalHit.seat, legalHit.piece);
    return;
  }
  const hit = G.hitTest(piecesState, gx, gy, highlightSet);
  if (hit && opts.onPieceTap) { opts.onPieceTap(hit.seat, hit.piece); return; }
  if (highlightSet.size && gx >= -0.6 && gx <= 14.6 && gy >= -0.6 && gy <= 14.6) {
    pulseHighlights();
    if (opts.onBoardTapMiss) opts.onBoardTapMiss();
  }
}
function pulseHighlights() {
  if (!svg) return;
  svg.classList.remove('board2d-nudge');
  // Restart the CSS pulse without forcing a full-board repaint.
  void svg.getBoundingClientRect();
  svg.classList.add('board2d-nudge');
  window.setTimeout(() => {
    if (svg) svg.classList.remove('board2d-nudge');
  }, 480);
}

/* ---------------- public API (mirrors board3d.js) ---------------- */

function init(containerEl, options) {
  if (svg) dispose();
  container = containerEl;
  opts = options || {};
  svg = el('svg', {
    class: 'board2d-svg', 'aria-hidden': 'true', focusable: 'false',
    preserveAspectRatio: 'xMidYMid meet'
  });
  container.appendChild(svg);
  buildStaticBoard();
  showDiceFace(diceValue);
  syncTokens();
  syncTurnGlow();
  svg.addEventListener('pointerdown', onPointerDown);
  layout();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => layout());
    resizeObserver.observe(container);
  }
  window.addEventListener('resize', layout);
}
function cancelDiceAnim() {
  diceAnim = null;
  setDiceRolling(false);
  if (diceAnimDone) { const d = diceAnimDone; diceAnimDone = null; d(); }
}
function setPieces(pieces) {
  if (Array.isArray(pieces)) {
    piecesState = [0, 1, 2, 3].map((s) => [0, 1, 2, 3].map((i) => {
      const v = pieces[s] && pieces[s][i];
      return Number.isFinite(v) ? G.clampPos(v) : -1;
    }));
    pieceCounts = [0, 1, 2, 3].map((s) =>
      Array.isArray(pieces[s]) ? clamp(pieces[s].length, 0, 4) : 4);
  }
  generation++;
  tweens = [];
  animPos.clear();
  cancelDiceAnim();
  syncTokens();
}
/* Instant tap feedback (<100 ms): start tumbling before the network
 * answers; animateRoll(value) settles on the authoritative face,
 * setDiceFace() cancels back if the roll intent fails. */
function startRollPreview() {
  if (reducedMotion || !svg) return;
  // Instant local tumble on tap (local-first): starts before any
  // network round-trip; animateRoll(serverValue) settles it.
  diceAnim = {
    value: null, start: performance.now(), settling: false,
    seed: 1 + Math.floor(Math.random() * 997)
  };
  setDiceRolling(true);
  scheduleLoop();
}
function animateRoll(value) {
  const v = clamp(Math.round(value) || 1, 1, 6);
  if (reducedMotion || !AC) {
    cancelDiceAnim();
    diceValue = v;
    showDiceFace(v);
    if (opts.onDiceLand) opts.onDiceLand(v);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    if (diceAnim && !diceAnim.settling) {
      // Own tap already tumbling: keep its start time so the
      // whole throw is one continuous ~780 ms + settle bounce,
      // landing exactly on the server face.
      diceAnim.value = v;
    } else {
      diceAnim = {
        value: v, start: performance.now(), settling: false,
        seed: 1 + Math.floor(Math.random() * 997)
      };
    }
    diceAnimDone = resolve;
    setDiceRolling(true);
    scheduleLoop();
  });
}
function isDiceTumbling() { return !!diceAnim; }
function setDiceFace(value) {
  diceValue = clamp(Math.round(value) || 1, 1, 6);
  cancelDiceAnim();
  showDiceFace(diceValue);
}
async function animateMove(seat, piece, from, to, captured, speed) {
  const gen = generation;
  captured = Array.isArray(captured) ? captured : [];
  const scale = speed && speed > 0 ? speed : 1;
  const path = AC ? AC.pathPositions(from, to) : [to];
  const distance = Math.max(1, path.length);
  const hopMs = (AC ? AC.stepMs(distance) : 190) / scale;
  let cur = G.gridPosFor(seat, from, piece);
  // Leaving base: pop out of the socket onto the start square.
  if (from === -1 && to === 0 && AC && !reducedMotion) {
    const target = G.gridPosFor(seat, 0, piece);
    await tween(300 / scale, (e, k) => {
      const pose = AC.popPose(k);
      animPos.set(seat * 4 + piece, [
        lerp(cur[0], target[0], k), lerp(cur[1], target[1], k),
        pose.lift, pose
      ]);
    });
    cur = target;
    if (opts.onHop) opts.onHop(0);
  } else {
    for (let i = 0; i < path.length; i++) {
      if (gen !== generation) return;
      const target = G.gridPosFor(seat, path[i], piece);
      const sx = cur[0], sy = cur[1];
      const homeGlow = path[i] >= 51 && path[i] <= 55;
      await tween(hopMs, (e, k) => {
        const pose = AC ? AC.hopPose(k) : null;
        animPos.set(seat * 4 + piece, [
          lerp(sx, target[0], k), lerp(sy, target[1], k),
          pose ? pose.lift : Math.sin(Math.PI * k) * 0.45, pose
        ]);
      });
      cur = target;
      if (homeGlow && tokenNodes[seat] && tokenNodes[seat][piece]) {
        const node = tokenNodes[seat][piece].outer;
        node.classList.add('is-home-glow');
        window.setTimeout(() => node.classList.remove('is-home-glow'), 700);
      }
      if (opts.onHop) opts.onHop(i);
    }
  }
  if (gen !== generation) return;
  animPos.delete(seat * 4 + piece);
  piecesState[seat][piece] = to;
  syncTokens();
  if (captured.length) {
    if (opts.onCapture) opts.onCapture();
    await Promise.all(captured.map(async ({ seat: cs, piece: cp }) => {
      const startPos = G.gridPosFor(cs, piecesState[cs][cp], cp);
      const target = G.gridPosFor(cs, -1, cp);
      piecesState[cs][cp] = -1;
      await tween((AC ? AC.CAPTURE_MS : 460) / scale, (e, k) => {
        const pose = AC ? AC.capturePose(k) : null;
        animPos.set(cs * 4 + cp, [
          lerp(startPos[0], target[0], e),
          lerp(startPos[1], target[1], e),
          pose ? pose.lift : Math.sin(Math.PI * k) * 1.1, pose
        ]);
      });
      animPos.delete(cs * 4 + cp);
    }));
    syncTokens();
  }
  if (to === 56) {
    const [cx, cy] = boardCentreView();
    spawnConfetti(cx, cy, seat, 90);
  }
}
/* Optimistic rollback: server rejected the predicted move —
 * hop the piece back along the path (never teleport) so the
 * player sees the correction. */
async function animateRollback(seat, piece, fromPredicted, toOriginal) {
  const gen = generation;
  const startPos = G.gridPosFor(seat, fromPredicted, piece);
  const target = G.gridPosFor(seat, toOriginal, piece);
  await tween(420, (e, k) => {
    if (gen !== generation) return;
    const pose = AC ? AC.capturePose(k) : null;
    animPos.set(seat * 4 + piece, [
      lerp(startPos[0], target[0], e),
      lerp(startPos[1], target[1], e),
      pose ? pose.lift * 0.7 : 0.5, pose
    ]);
  });
  animPos.delete(seat * 4 + piece);
  piecesState[seat][piece] = toOriginal;
  syncTokens();
}
function setHighlights(seat, pieceIndices) {
  highlightSet = new Set((pieceIndices || []).map((i) => seat * 4 + i));
  syncTokens();
}
function clearHighlights() {
  if (highlightSet.size) { highlightSet = new Set(); syncTokens(); }
}
function setTurnGlow(seatOrNull) {
  turnGlowSeat = seatOrNull === undefined ? null : seatOrNull;
  syncTurnGlow();
}
async function celebrate(seat) {
  if (reducedMotion) return;
  const [cx, cy] = boardCentreView();
  spawnConfetti(cx, cy, seat, 200);
  const [bc, br] = BASE_CENTERS[seat];
  const bx = view.bx + (FRAME + (bc + 0.5) * CELL) * view.scale;
  const by = view.by + (FRAME + (br + 0.5) * CELL) * view.scale;
  await tween(500, () => {});
  spawnConfetti(bx, by, seat, 120);
  await tween(900, () => {});
}
function nudgeWrongTap(seat, piece) {
  pulseHighlights();
  const node = tokenNodes[seat] && tokenNodes[seat][piece];
  if (!node || reducedMotion) return;
  node.outer.classList.remove('is-wrong');
  void node.outer.getBoundingClientRect();
  node.outer.classList.add('is-wrong');
  window.setTimeout(() => node.outer.classList.remove('is-wrong'), 480);
}
function setQuality(mode) {
  qualityMode = ['auto', 'low', 'balanced', 'high'].includes(mode) ? mode : 'auto';
  if (svg) svg.classList.toggle('board2d-low', qualityMode === 'low');
}
function qualityState() { return { setting: qualityMode, effective: '2d-svg' }; }
function setReducedMotion(on) {
  reducedMotion = !!on;
  if (svg) svg.classList.toggle('board2d-reduced', reducedMotion);
  if (reducedMotion) cancelDiceAnim();
}
function setAutoRotate() { /* 2D board never rotates */ }
function focusPulse() {
  focusPulseUntil = performance.now() + 900;
  scheduleLoop();
}
function syncPausedClass() {
  if (!svg) return;
  svg.classList.toggle('board2d-paused',
    renderMode === 'covered' || (lobbyScrolling && renderMode !== 'full'));
}
function setRenderMode(mode) {
  renderMode = ['full', 'lobby', 'covered'].includes(mode) ? mode : 'full';
  syncPausedClass();
}
function setLobbyScrolling(on) {
  lobbyScrolling = !!on;
  syncPausedClass();
  if (!on) scheduleLoop();
}
function resetCamera() { layout(); }
function dispose() {
  generation++;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  tweens = [];
  confetti = [];
  confettiPool = [];
  animPos.clear();
  cancelDiceAnim();
  if (resizeObserver) { resizeObserver.disconnect(); resizeObserver = null; }
  window.removeEventListener('resize', layout);
  if (svg) {
    svg.removeEventListener('pointerdown', onPointerDown);
    if (svg.parentNode) svg.parentNode.removeChild(svg);
  }
  container = null; svg = null; boardGroup = null; gridGroup = null;
  tokenLayer = null; setDiceRolling(false);
  turnGlowRect = null; focusRect = null; confettiLayer = null;
  tokenNodes = []; diceShown = null;
}

export const Board2D = {
  init, setPieces, animateRoll, startRollPreview, setDiceFace, animateMove,
  animateRollback, isDiceTumbling,
  setHighlights, clearHighlights, setTurnGlow, celebrate, nudgeWrongTap,
  setQuality, qualityState, setReducedMotion, setAutoRotate, focusPulse,
  setRenderMode, setLobbyScrolling,
  resetCamera, resize: layout, dispose,
  // Test hooks (pure state, no DOM).
  _state: () => ({
    renderer: 'svg',
    pieces: piecesState, diceValue, highlightCount: highlightSet.size,
    loopRunning: !!rafId, tokenNodes: tokenNodes.flat().length
  })
};
if (typeof window !== 'undefined') window.Board2D = Board2D;
export default Board2D;
