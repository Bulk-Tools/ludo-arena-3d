// Ludo Arena 3D — board scene (Three.js r160, ES module).
// Seats: 0 Red, 1 Green, 2 Yellow, 3 Blue. START_OFFSETS [0,13,26,39].
// Piece pos: -1 base, 0..50 main track, 51..55 home column, 56 finished.
// Grid: cell (col,row) -> world x = col-7, z = row-7, board top at y = 0.
import * as THREE from 'three';

const START_OFFSETS = (window.LudoRules && window.LudoRules.START_OFFSETS) ||
  [0, 13, 26, 39];
const SEAT_HEX = ['#d92b1f', '#159947', '#f0a500', '#1f66d1'];
const SEAT_LIGHT = ['#ff7a5c', '#3ecf74', '#ffc93c', '#5b97f0'];
const SEAT_DARK = ['#8f130b', '#0a5c28', '#9c6500', '#103f86'];
const SEAT_COLORS = SEAT_HEX.map((h) => new THREE.Color(h));

// Main track: absolute square -> [col,row]
const TRACK = [
  [1,6],[2,6],[3,6],[4,6],[5,6],[6,5],[6,4],[6,3],[6,2],[6,1],[6,0],[7,0],[8,0],
  [8,1],[8,2],[8,3],[8,4],[8,5],[9,6],[10,6],[11,6],[12,6],[13,6],[14,6],[14,7],[14,8],
  [13,8],[12,8],[11,8],[10,8],[9,8],[8,9],[8,10],[8,11],[8,12],[8,13],[8,14],[7,14],[6,14],
  [6,13],[6,12],[6,11],[6,10],[6,9],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8],[0,7],[0,6],
];
// Home columns pos 51..55 per seat -> [col,row]
const HOME_COLS = [
  [[1,7],[2,7],[3,7],[4,7],[5,7]],
  [[7,1],[7,2],[7,3],[7,4],[7,5]],
  [[13,7],[12,7],[11,7],[10,7],[9,7]],
  [[7,13],[7,12],[7,11],[7,10],[7,9]],
];
// Base slots in fractional grid coords (cell (c,r) center is (c,r)).
const BASE_SLOTS = [
  [[1.6,1.6],[3.9,1.6],[1.6,3.9],[3.9,3.9]],
  [[10.1,1.6],[12.4,1.6],[10.1,3.9],[12.4,3.9]],
  [[10.1,10.1],[12.4,10.1],[10.1,12.4],[12.4,12.4]],
  [[1.6,10.1],[3.9,10.1],[1.6,12.4],[3.9,12.4]],
];
const BASE_CENTERS = [[2.5,2.5],[11.5,2.5],[11.5,11.5],[2.5,11.5]]; // grid coords
const FINISH_OFFSETS = [[-0.85,0],[0,-0.85],[0.85,0],[0,0.85]]; // around (7,7)
const SAFE_STARS = [8, 21, 34, 47]; // non-start safe squares (starts are colored)
const TABLE_Y = -0.72;
const DICE_SIZE = 0.95;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const easeInOut = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
const easeOutCubic = (k) => 1 - Math.pow(1 - k, 3);
// Deterministic pseudo-random for texture speckle (stable across loads).
function seededRand(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

// Grid coords (fractional allowed) for a piece position.
function gridPosFor(seat, pos, pieceIdx) {
  if (pos < 0) { const s = BASE_SLOTS[seat][pieceIdx]; return [s[0], s[1]]; }
  if (pos <= 50) { const c = TRACK[(START_OFFSETS[seat] + pos) % 52]; return [c[0], c[1]]; }
  if (pos <= 55) { const c = HOME_COLS[seat][pos - 51]; return [c[0], c[1]]; }
  // Finished: gather in center, offset toward own triangle, small 2x2 jitter.
  const jitters = [[-0.18,-0.34],[0.18,-0.34],[-0.18,0.34],[0.18,0.34]];
  let [jx, jz] = jitters[pieceIdx % 4];
  for (let i = 0; i < seat; i++) { const t = jx; jx = -jz; jz = t; } // rotate 90deg per seat
  const o = FINISH_OFFSETS[seat];
  return [7 + o[0] + jx, 7 + o[1] + jz];
}
const gridToWorld = (col, row) => [col - 7, row - 7];

// ---------------------------------------------------------------- textures
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return [c, c.getContext('2d')];
}
function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
function starPath(ctx, cx, cy, rOuter, rInner, points = 5, rot = -Math.PI / 2) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = rot + (i * Math.PI) / points;
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// Colour-blind friendly seat symbols: star / circle / triangle / diamond.
function drawSeatSymbol(ctx, seat, cx, cy, r, fill) {
  ctx.save();
  ctx.fillStyle = fill;
  ctx.beginPath();
  if (seat === 0) {
    starPath(ctx, cx, cy, r, r * 0.45, 5);
  } else if (seat === 1) {
    ctx.arc(cx, cy, r * 0.8, 0, Math.PI * 2);
  } else if (seat === 2) {
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r * 0.9, cy + r * 0.75);
    ctx.lineTo(cx - r * 0.9, cy + r * 0.75);
    ctx.closePath();
  } else {
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx + r * 0.75, cy);
    ctx.lineTo(cx, cy + r);
    ctx.lineTo(cx - r * 0.75, cy);
    ctx.closePath();
  }
  ctx.fill();
  ctx.restore();
}

function makeBoardTexture() {
  const S = 2048;
  // Board top is 15.6 world units wide but the grid is 15 cells of size 1,
  // so the painted grid is inset by 0.3 units per side: painted cell
  // centers then align exactly with piece world positions (x = col-7).
  const margin = (0.3 / 15.6) * S;
  const cell = (S - margin * 2) / 15;
  const gridSize = cell * 15;
  const [canvas, ctx] = makeCanvas(S, S);
  const rand = seededRand(20261212);
  // Canvas coords: cell (c,r) center = ((c+0.5)*cell, (r+0.5)*cell).
  const CX = (col) => (col + 0.5) * cell;
  const CY = (row) => (row + 0.5) * cell;

  // Ivory field with soft radial warmth + noise.
  const bg = ctx.createRadialGradient(S/2, S/2, S*0.1, S/2, S/2, S*0.75);
  bg.addColorStop(0, '#f7efdb'); bg.addColorStop(0.7, '#f1e5c9'); bg.addColorStop(1, '#e6d5ae');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 9000; i++) {
    ctx.fillStyle = rand() > 0.5 ? 'rgba(120,90,40,0.05)' : 'rgba(255,255,255,0.06)';
    ctx.fillRect(rand() * S, rand() * S, 2, 2);
  }
  // Dark walnut frame in the 0.3-unit margin around the grid.
  ctx.fillStyle = '#38220f';
  ctx.fillRect(0, 0, S, margin); ctx.fillRect(0, S - margin, S, margin);
  ctx.fillRect(0, 0, margin, S); ctx.fillRect(S - margin, 0, margin, S);
  ctx.strokeStyle = 'rgba(201,162,39,0.9)'; ctx.lineWidth = 4;
  ctx.strokeRect(margin - 2, margin - 2, gridSize + 4, gridSize + 4);
  ctx.save();
  ctx.translate(margin, margin);

  const cellRect = (col, row, fill, stroke) => {
    ctx.fillStyle = fill;
    ctx.fillRect(col * cell, row * cell, cell, cell);
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2.5; ctx.strokeRect(col * cell + 1, row * cell + 1, cell - 2, cell - 2); }
  };

  // Base quadrants (6x6 corners).
  const baseOrigin = [[0,0],[9,0],[9,9],[0,9]];
  for (let seat = 0; seat < 4; seat++) {
    const [oc, orr] = baseOrigin[seat];
    const x = oc * cell, y = orr * cell, w = 6 * cell;
    const grad = ctx.createLinearGradient(x, y, x + w, y + w);
    grad.addColorStop(0, SEAT_LIGHT[seat]); grad.addColorStop(0.45, SEAT_HEX[seat]); grad.addColorStop(1, SEAT_DARK[seat]);
    ctx.fillStyle = grad; ctx.fillRect(x, y, w, w);
    // subtle diagonal sheen
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.beginPath(); ctx.moveTo(x, y + w); ctx.lineTo(x + w * 0.55, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w * 0.45, y + w); ctx.closePath(); ctx.fill();
    // inner white rounded panel
    const inset = 0.55 * cell;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
    roundRectPath(ctx, x + inset, y + inset, w - inset * 2, w - inset * 2, 0.45 * cell);
    const panel = ctx.createLinearGradient(x, y, x, y + w);
    panel.addColorStop(0, '#fffdf6'); panel.addColorStop(1, '#f3ead2');
    ctx.fillStyle = panel; ctx.fill();
    ctx.restore();
    roundRectPath(ctx, x + inset, y + inset, w - inset * 2, w - inset * 2, 0.45 * cell);
    ctx.strokeStyle = 'rgba(90,60,20,0.35)'; ctx.lineWidth = 3; ctx.stroke();
    // slot circles at exact slot coords
    for (const [sc, sr] of BASE_SLOTS[seat]) {
      const cx = CX(sc), cy = CY(sr), r = 0.62 * cell;
      // Indented slot: radial shading reads as a socket, not a piece.
      const indent = ctx.createRadialGradient(cx, cy - r * 0.25, r * 0.1, cx, cy, r);
      indent.addColorStop(0, '#e8dcc0');
      indent.addColorStop(0.75, '#f7efdb');
      indent.addColorStop(1, '#fdf6e3');
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = indent; ctx.fill();
      ctx.lineWidth = 0.13 * cell; ctx.strokeStyle = SEAT_HEX[seat]; ctx.stroke();
      ctx.beginPath(); ctx.arc(cx, cy, r * 0.8, 0, Math.PI * 2);
      ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(90,60,20,0.35)'; ctx.stroke();
      drawSeatSymbol(ctx, seat, cx, cy, r * 0.34, 'rgba(90,60,20,0.30)');
    }
  }

  // Main track cells.
  for (let abs = 0; abs < 52; abs++) {
    const [c, r] = TRACK[abs];
    const startSeat = START_OFFSETS.indexOf(abs);
    if (startSeat >= 0) {
      const grad = ctx.createLinearGradient(c * cell, r * cell, (c + 1) * cell, (r + 1) * cell);
      grad.addColorStop(0, SEAT_LIGHT[startSeat]); grad.addColorStop(1, SEAT_HEX[startSeat]);
      cellRect(c, r, grad, 'rgba(70,45,15,0.55)');
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'; ctx.lineWidth = 4;
      ctx.strokeRect(c * cell + 7, r * cell + 7, cell - 14, cell - 14);
      ctx.beginPath(); ctx.arc(CX(c), CY(r), 0.16 * cell, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.92)'; ctx.fill();
    } else {
      cellRect(c, r, '#fffaf0', '#cdbb96');
    }
  }
  // Stars on safe (non-start) squares.
  for (const abs of SAFE_STARS) {
    const [c, r] = TRACK[abs];
    ctx.beginPath(); ctx.arc(CX(c), CY(r), 0.34 * cell, 0, Math.PI * 2);
    ctx.fillStyle = '#f6e7bd'; ctx.fill();
    ctx.strokeStyle = '#b98a1e'; ctx.lineWidth = 3; ctx.stroke();
    starPath(ctx, CX(c), CY(r), 0.27 * cell, 0.115 * cell);
    ctx.fillStyle = '#8a6410'; ctx.fill();
    ctx.strokeStyle = '#6d4e08'; ctx.lineWidth = 2; ctx.stroke();
  }
  // Direction arrows on the cell just after each start.
  const arrowCells = [ // [abs, dx, dy] direction of travel
    [1, 1, 0], [14, 0, 1], [27, -1, 0], [40, 0, -1],
  ];
  arrowCells.forEach(([abs, dx, dy], seat) => {
    const [c, r] = TRACK[abs];
    const cx = CX(c), cy = CY(r), L = 0.30 * cell, W = 0.17 * cell;
    ctx.beginPath();
    ctx.moveTo(cx + dx * L, cy + dy * L);
    ctx.lineTo(cx - dx * L * 0.7 - dy * W, cy - dy * L * 0.7 + dx * W);
    ctx.lineTo(cx - dx * L * 0.25, cy - dy * L * 0.25);
    ctx.lineTo(cx - dx * L * 0.7 + dy * W, cy - dy * L * 0.7 - dx * W);
    ctx.closePath();
    ctx.fillStyle = SEAT_DARK[seat]; ctx.globalAlpha = 0.75; ctx.fill(); ctx.globalAlpha = 1;
  });

  // Home columns with glossy gradient + arrow toward center on last cell.
  for (let seat = 0; seat < 4; seat++) {
    HOME_COLS[seat].forEach(([c, r], i) => {
      const grad = ctx.createLinearGradient(c * cell, r * cell, c * cell, (r + 1) * cell);
      grad.addColorStop(0, SEAT_LIGHT[seat]); grad.addColorStop(0.5, SEAT_HEX[seat]); grad.addColorStop(1, SEAT_DARK[seat]);
      cellRect(c, r, grad, 'rgba(70,45,15,0.5)');
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(c * cell + 4, r * cell + 4, cell - 8, cell * 0.32);
      if (i === 4) { // chevron pointing to center
        const dx = Math.sign(7 - c), dy = Math.sign(7 - r);
        const cx = CX(c), cy = CY(r), L = 0.26 * cell, W = 0.18 * cell;
        ctx.beginPath();
        ctx.moveTo(cx + dx * L, cy + dy * L);
        ctx.lineTo(cx - dx * L - dy * W, cy - dy * L + dx * W);
        ctx.lineTo(cx - dx * L + dy * W, cy - dy * L - dx * W);
        ctx.closePath(); ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.fill();
      }
    });
  }

  // Center 3x3: four triangles meeting at center.
  const x0 = 6 * cell, y0 = 6 * cell, x1 = 9 * cell, y1 = 9 * cell, mx = 7.5 * cell, my = 7.5 * cell;
  const tris = [
    [0, x0, y0, x0, y1], // Red left
    [1, x0, y0, x1, y0], // Green top
    [2, x1, y0, x1, y1], // Yellow right
    [3, x0, y1, x1, y1], // Blue bottom
  ];
  for (const [seat, ax, ay, bx, by] of tris) {
    const grad = ctx.createLinearGradient(ax, ay, mx, my);
    grad.addColorStop(0, SEAT_HEX[seat]); grad.addColorStop(1, SEAT_DARK[seat]);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(mx, my); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();
    ctx.strokeStyle = 'rgba(255,240,200,0.8)'; ctx.lineWidth = 3; ctx.stroke();
  }
  ctx.strokeStyle = '#8a6410'; ctx.lineWidth = 5; ctx.strokeRect(x0 + 2, y0 + 2, 3 * cell - 4, 3 * cell - 4);
  // Gold ring + star mark at center.
  ctx.beginPath(); ctx.arc(mx, my, 0.52 * cell, 0, Math.PI * 2);
  const ringGrad = ctx.createRadialGradient(mx, my, 0.1 * cell, mx, my, 0.52 * cell);
  ringGrad.addColorStop(0, '#fff6d8'); ringGrad.addColorStop(0.8, '#f3d97e'); ringGrad.addColorStop(1, '#c9a227');
  ctx.fillStyle = ringGrad; ctx.fill();
  ctx.strokeStyle = '#8a6410'; ctx.lineWidth = 4; ctx.stroke();
  starPath(ctx, mx, my, 0.34 * cell, 0.145 * cell);
  ctx.fillStyle = '#8a6410'; ctx.fill();

  // Fine inner border lines.
  ctx.strokeStyle = 'rgba(138,100,16,0.85)'; ctx.lineWidth = 5;
  ctx.strokeRect(0.10 * cell, 0.10 * cell, gridSize - 0.20 * cell, gridSize - 0.20 * cell);
  ctx.strokeStyle = 'rgba(90,60,20,0.5)'; ctx.lineWidth = 2;
  ctx.strokeRect(0.20 * cell, 0.20 * cell, gridSize - 0.40 * cell, gridSize - 0.40 * cell);
  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeWoodTexture(dark) {
  const S = 1024;
  const [canvas, ctx] = makeCanvas(S, S);
  const rand = seededRand(dark ? 777 : 4242);
  const planks = 6, ph = S / planks;
  for (let p = 0; p < planks; p++) {
    const base = dark ? 52 + rand() * 14 : 96 + rand() * 26;
    ctx.fillStyle = `rgb(${base + 34},${base * 0.72},${base * 0.42})`;
    ctx.fillRect(0, p * ph, S, ph);
    // grain strokes
    for (let i = 0; i < 46; i++) {
      const gy = p * ph + rand() * ph;
      const amp = 1.5 + rand() * 4, per = 140 + rand() * 260, phz = rand() * 9;
      ctx.beginPath();
      for (let x = 0; x <= S; x += 16) {
        const y = gy + Math.sin((x / per) * Math.PI * 2 + phz) * amp;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = rand() > 0.45 ? 'rgba(40,22,8,0.20)' : 'rgba(255,214,150,0.10)';
      ctx.lineWidth = 0.8 + rand() * 1.8;
      ctx.stroke();
    }
    // occasional knot
    if (rand() > 0.45) {
      const kx = rand() * S, ky = p * ph + ph * (0.3 + rand() * 0.4);
      for (let r = 12; r > 2; r -= 3) {
        ctx.beginPath(); ctx.ellipse(kx, ky, r * 1.7, r, 0, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(45,25,10,0.35)'; ctx.lineWidth = 2; ctx.stroke();
      }
    }
    ctx.fillStyle = 'rgba(20,10,4,0.75)'; ctx.fillRect(0, p * ph - 2, S, 4);
    ctx.fillStyle = 'rgba(255,220,170,0.10)'; ctx.fillRect(0, p * ph + 2, S, 2);
    // plank end seam
    const sx = rand() * S;
    ctx.fillStyle = 'rgba(20,10,4,0.6)'; ctx.fillRect(sx, p * ph, 3, ph);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function makeGlowTexture() {
  const [canvas, ctx] = makeCanvas(256, 256);
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, 'rgba(255,190,110,0.55)');
  g.addColorStop(0.45, 'rgba(255,150,70,0.20)');
  g.addColorStop(1, 'rgba(255,130,50,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(canvas);
}
function makeSpriteTexture() {
  const [canvas, ctx] = makeCanvas(64, 64);
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.9)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

const PIP_LAYOUT = {
  1: [[0,0]],
  2: [[-1,-1],[1,1]],
  3: [[-1,-1],[0,0],[1,1]],
  4: [[-1,-1],[1,-1],[-1,1],[1,1]],
  5: [[-1,-1],[1,-1],[0,0],[-1,1],[1,1]],
  6: [[-1,-1],[1,-1],[-1,0],[1,0],[-1,1],[1,1]],
};
function makeDiceFaceTexture(value) {
  const S = 256;
  const [canvas, ctx] = makeCanvas(S, S);
  const g = ctx.createLinearGradient(0, 0, S, S);
  g.addColorStop(0, '#fffdf4'); g.addColorStop(0.55, '#f6efdc'); g.addColorStop(1, '#e9dcbc');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  // gold rim
  roundRectPath(ctx, 7, 7, S - 14, S - 14, 30);
  ctx.strokeStyle = 'rgba(178,138,42,0.9)'; ctx.lineWidth = 5; ctx.stroke();
  roundRectPath(ctx, 15, 15, S - 30, S - 30, 24);
  ctx.strokeStyle = 'rgba(178,138,42,0.35)'; ctx.lineWidth = 2; ctx.stroke();
  const off = S * 0.27, r = value === 1 ? S * 0.115 : S * 0.088;
  for (const [px, py] of PIP_LAYOUT[value]) {
    const cx = S / 2 + px * off, cy = S / 2 + py * off;
    const pg = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
    if (value === 1) { pg.addColorStop(0, '#e0452f'); pg.addColorStop(1, '#8f130b'); }
    else { pg.addColorStop(0, '#4a4238'); pg.addColorStop(1, '#171310'); }
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = pg; ctx.fill();
    ctx.beginPath(); ctx.arc(cx - r * 0.32, cy - r * 0.38, r * 0.22, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// Rounded box: displace a segmented BoxGeometry toward a rounded cube.
// Keeps per-face UVs/material groups so dice face textures still work.
function roundedBoxGeometry(size, radius, segments = 7) {
  const geo = new THREE.BoxGeometry(size, size, size, segments, segments, segments);
  const pos = geo.attributes.position;
  const half = size / 2, inner = half - radius;
  const v = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    c.set(clamp(v.x, -inner, inner), clamp(v.y, -inner, inner), clamp(v.z, -inner, inner));
    const d = v.clone().sub(c);
    if (d.lengthSq() > 1e-9) {
      d.normalize().multiplyScalar(radius);
      v.copy(c).add(d);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

// ------------------------------------------------------------------- state
let container = null, renderer = null, scene = null, camera = null, canvasEl = null;
let opts = {};
let piecesState = [[-1,-1,-1,-1],[-1,-1,-1,-1],[-1,-1,-1,-1],[-1,-1,-1,-1]];
let pieceObjs = []; // [seat][idx] {group, body, ring, targetScale}
let hitMeshes = [];
let dice = null, diceValue = 6, dicePreviewUntil = 0;
const diceHome = new THREE.Vector3(10.3, TABLE_Y + DICE_SIZE / 2, 3.2);
let highlightSet = new Set();
let turnGlowGroup = null, turnGlowLight = null, turnGlowSeat = null, turnGlowMats = [];
let confettiBursts = [], glowPulses = [];
let reducedMotion = false;
let autoRotate = true;
let qualityMode = 'auto'; // auto | low | balanced | high (Settings)
let effectiveQuality = 'balanced'; // profile actually applied
let keyLight = null;
let sceneDirty = true; // on-demand rendering: render once after change
function markSceneDirty() { sceneDirty = true; }
function qualityCaps() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const conn = nav.connection || {};
  return {
    hardwareConcurrency: nav.hardwareConcurrency,
    deviceMemory: nav.deviceMemory,
    devicePixelRatio: window.devicePixelRatio || 1,
    screenWidth: window.innerWidth || 0,
    saveData: !!conn.saveData,
    effectiveType: conn.effectiveType || ''
  };
}
let focusPulseUntil = 0;
let spriteTex = null;

let tweens = [], jobQueue = [], processing = false, generation = 0;
let rafId = 0, lastFrameTime = 0, elapsed = 0;
let resizeObserver = null;
let fpsFrames = 0, fpsTime = 0, fpsLowSeconds = 0, pixelRatioStep = 0;
// Render budget (Milestone 3 smoothness): the board is decoration
// behind the lobby, so it must never compete with scrolling.
//  full    — room/game: every frame (gameplay + animations).
//  lobby   — Play menu: cap ~30fps; paused while the lobby scrolls.
//  covered — Social/Compete/Me or a modal: cap ~15fps (mostly hidden).
let renderMode = 'lobby';
let lobbyScrolling = false;
let lastRenderAt = 0;
const RENDER_INTERVAL_MS = { full: 0, lobby: 33, covered: 66 };
function setRenderMode(mode) {
  if (Object.prototype.hasOwnProperty.call(RENDER_INTERVAL_MS, mode)) {
    renderMode = mode;
    markSceneDirty();
  }
}
function setLobbyScrolling(on) { lobbyScrolling = !!on; }

const cam = {
  az: 0, polar: THREE.MathUtils.degToRad(42), zoom: 1,
  baseDist: 26, target: new THREE.Vector3(0.55, 0, 0.15),
  lastInteract: 0, celebrateAz: 0, dragging: false,
};
const pointers = new Map();
let pinchDist = 0, downInfo = null;
const raycaster = new THREE.Raycaster();
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q1 = new THREE.Quaternion();

// ------------------------------------------------------------- tween engine
function tween(durationMs, onUpdate, ease = easeInOut) {
  return new Promise((resolve) => {
    tweens.push({ start: performance.now(), dur: Math.max(1, durationMs), onUpdate, ease, resolve });
  });
}
function updateTweens(now) {
  for (let i = tweens.length - 1; i >= 0; i--) {
    const t = tweens[i];
    const k = clamp((now - t.start) / t.dur, 0, 1);
    try { t.onUpdate(t.ease(k), k); } catch (e) { /* keep loop alive */ }
    if (k >= 1) { tweens.splice(i, 1); t.resolve(); }
  }
}
function cancelAnimations() {
  generation++;
  const pending = tweens; tweens = [];
  pending.forEach((t) => t.resolve());
  const queued = jobQueue; jobQueue = [];
  queued.forEach((j) => j.resolve());
  cam.celebrateAz = 0;
}
function runExclusive(fn) {
  return new Promise((resolve) => {
    jobQueue.push({ fn, resolve });
    processQueue();
  });
}
async function processQueue() {
  if (processing) return;
  processing = true;
  while (jobQueue.length) {
    const job = jobQueue.shift();
    const gen = generation;
    try { await job.fn(gen); } catch (e) { console.error('[Board3D]', e); }
    job.resolve();
  }
  processing = false;
}
const stale = (gen) => gen !== generation;

// ------------------------------------------------------------------ layout
function computeLayout() {
  // Returns [seat][idx] {x, z, scale} with stacking offsets on shared squares.
  const out = piecesState.map((row) => row.map(() => null));
  const groups = new Map();
  for (let seat = 0; seat < 4; seat++) {
    for (let idx = 0; idx < 4; idx++) {
      const pos = piecesState[seat][idx];
      if (pos >= 0 && pos <= 55) {
        const key = pos <= 50 ? 'a' + ((START_OFFSETS[seat] + pos) % 52) : `h${seat}-${pos}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push([seat, idx]);
      } else {
        const [c, r] = gridPosFor(seat, pos, idx);
        const [x, z] = gridToWorld(c, r);
        out[seat][idx] = {
          x: clamp(x, -7.3, 7.3), z: clamp(z, -7.3, 7.3),
          scale: pos === 56 ? 0.8 : 1, y: 0,
        };
      }
    }
  }
  const patterns = {
    2: { offs: [[-0.23, 0], [0.23, 0]], scale: 0.8 },
    3: { offs: [[0, -0.24], [-0.23, 0.18], [0.23, 0.18]], scale: 0.72 },
    4: { offs: [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]], scale: 0.68 },
  };
  for (const members of groups.values()) {
    members.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const [s0, i0] = members[0];
    const [c, r] = gridPosFor(s0, piecesState[s0][i0], i0);
    const [cx, cz] = gridToWorld(c, r);
    if (members.length === 1) {
      out[s0][i0] = { x: clamp(cx, -7.3, 7.3), z: clamp(cz, -7.3, 7.3), scale: 1, y: 0 };
    } else if (members.length <= 4) {
      const p = patterns[members.length];
      members.forEach(([seat, idx], n) => {
        out[seat][idx] = {
          x: clamp(cx + p.offs[n][0], -7.3, 7.3),
          z: clamp(cz + p.offs[n][1], -7.3, 7.3),
          scale: p.scale, y: n * 0.035,
        };
      });
    } else {
      // 5+ on one square: 3x3 mini-grid so every piece stays visible.
      members.forEach(([seat, idx], n) => {
        const gx = (n % 3) - 1, gz = Math.floor(n / 3) - 1;
        out[seat][idx] = {
          x: clamp(cx + gx * 0.26, -7.3, 7.3),
          z: clamp(cz + gz * 0.26, -7.3, 7.3),
          scale: 0.58, y: n * 0.03,
        };
      });
    }
  }
  return out;
}
function applyLayoutInstant() {
  if (!pieceObjs.length) return;
  const layout = computeLayout();
  for (let seat = 0; seat < 4; seat++) for (let idx = 0; idx < 4; idx++) {
    const o = pieceObjs[seat][idx], L = layout[seat][idx];
    o.group.position.set(L.x, L.y || 0, L.z);
    o.group.scale.setScalar(L.scale);
    o.targetScale = L.scale;
    o.body.scale.set(1, 1, 1);
    o.body.rotation.y = 0;
    o.body.position.y = 0;
  }
}
async function applyLayoutTween(gen, durationMs = 200) {
  if (!pieceObjs.length) return;
  const layout = computeLayout();
  const starts = [];
  for (let seat = 0; seat < 4; seat++) for (let idx = 0; idx < 4; idx++) {
    const o = pieceObjs[seat][idx];
    starts.push({ o, x: o.group.position.x, z: o.group.position.z, s: o.group.scale.x, L: layout[seat][idx] });
    o.targetScale = layout[seat][idx].scale;
  }
  await tween(durationMs, (e) => {
    for (const st of starts) {
      st.o.group.position.x = lerp(st.x, st.L.x, e);
      st.o.group.position.z = lerp(st.z, st.L.z, e);
      st.o.group.scale.setScalar(lerp(st.s, st.L.scale, e));
    }
  });
  if (!stale(gen)) applyLayoutInstant();
}

// --------------------------------------------------------------- confetti
function spawnConfetti(origin, seat, count = 160, spread = 3.2) {
  if (!scene) return;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const velocities = new Float32Array(count * 3);
  const palette = [SEAT_COLORS[seat], new THREE.Color('#ffd34d'), new THREE.Color('#fff3d6'),
    new THREE.Color(SEAT_LIGHT[seat])];
  for (let i = 0; i < count; i++) {
    positions[i * 3] = origin.x; positions[i * 3 + 1] = origin.y; positions[i * 3 + 2] = origin.z;
    const col = palette[i % palette.length];
    colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
    const a = Math.random() * Math.PI * 2, sp = (0.25 + Math.random() * 0.75) * spread;
    velocities[i * 3] = Math.cos(a) * sp;
    velocities[i * 3 + 1] = 3.4 + Math.random() * 3.4;
    velocities[i * 3 + 2] = Math.sin(a) * sp;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.PointsMaterial({
    size: 0.16, map: spriteTex, vertexColors: true, transparent: true,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  scene.add(points);
  confettiBursts.push({ points, velocities, age: 0, life: 2.4 });
}
function updateConfetti(dt) {
  for (let i = confettiBursts.length - 1; i >= 0; i--) {
    const b = confettiBursts[i];
    b.age += dt;
    const pos = b.points.geometry.attributes.position;
    const drag = Math.max(0, 1 - dt * 0.9);
    for (let n = 0; n < pos.count; n++) {
      b.velocities[n * 3 + 1] -= 4.6 * dt;
      b.velocities[n * 3] *= drag; b.velocities[n * 3 + 2] *= drag;
      pos.array[n * 3] += b.velocities[n * 3] * dt;
      pos.array[n * 3 + 1] += b.velocities[n * 3 + 1] * dt;
      pos.array[n * 3 + 2] += b.velocities[n * 3 + 2] * dt;
      if (pos.array[n * 3 + 1] < 0.04) pos.array[n * 3 + 1] = 0.04;
    }
    pos.needsUpdate = true;
    b.points.material.opacity = clamp(1 - Math.max(0, b.age - b.life * 0.55) / (b.life * 0.45), 0, 1);
    if (b.age >= b.life) {
      scene.remove(b.points);
      b.points.geometry.dispose(); b.points.material.dispose();
      confettiBursts.splice(i, 1);
    }
  }
}
function spawnGlowPulse(x, z, seat) {
  if (!scene) return;
  const geo = new THREE.RingGeometry(0.42, 0.55, 48);
  const mat = new THREE.MeshBasicMaterial({
    color: SEAT_COLORS[seat], transparent: true, opacity: 0.9,
    side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, 0.05, z);
  scene.add(mesh);
  glowPulses.push({ mesh, age: 0, life: 0.9 });
}
function updateGlowPulses(dt) {
  for (let i = glowPulses.length - 1; i >= 0; i--) {
    const p = glowPulses[i];
    p.age += dt;
    const k = clamp(p.age / p.life, 0, 1);
    p.mesh.scale.setScalar(1 + k * 3.2);
    p.mesh.material.opacity = 0.9 * (1 - k);
    if (k >= 1) {
      scene.remove(p.mesh);
      p.mesh.geometry.dispose(); p.mesh.material.dispose();
      glowPulses.splice(i, 1);
    }
  }
}

// ------------------------------------------------------------------- build
function buildScene() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x171310);
  scene.fog = new THREE.Fog(0x171310, 55, 130);
  spriteTex = makeSpriteTexture();
  // Procedural environment for glossy pawn/dice reflections (no downloads).
  try {
    const [envCanvas, ectx] = makeCanvas(256, 128);
    const grad = ectx.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, '#f5e6c8');
    grad.addColorStop(0.45, '#8a6a4a');
    grad.addColorStop(0.55, '#3a2a1c');
    grad.addColorStop(1, '#171310');
    ectx.fillStyle = grad;
    ectx.fillRect(0, 0, 256, 128);
    ectx.fillStyle = 'rgba(255,240,210,0.9)';
    ectx.beginPath(); ectx.arc(70, 34, 16, 0, Math.PI * 2); ectx.fill();
    ectx.fillStyle = 'rgba(160,190,255,0.55)';
    ectx.beginPath(); ectx.arc(190, 40, 12, 0, Math.PI * 2); ectx.fill();
    const envTex = new THREE.CanvasTexture(envCanvas);
    envTex.mapping = THREE.EquirectangularReflectionMapping;
    envTex.colorSpace = THREE.SRGBColorSpace;
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromEquirectangular(envTex).texture;
    envTex.dispose();
    pmrem.dispose();
  } catch (e) { /* reflections are polish, never fatal */ }

  // Lights
  scene.add(new THREE.HemisphereLight(0xd7def5, 0x4a3421, 0.5));
  const key = new THREE.DirectionalLight(0xffe2b0, 2.4);
  keyLight = key;
  key.position.set(9, 15, 7);
  key.castShadow = true;
  const shadowSize = window.LudoPerf
    ? window.LudoPerf.shadowMapSizeFor(effectiveQuality, container.clientWidth)
    : (container.clientWidth < 700 ? 1024 : 2048);
  key.shadow.mapSize.set(shadowSize || 1024, shadowSize || 1024);
  key.shadow.camera.left = -11.5; key.shadow.camera.right = 11.5;
  key.shadow.camera.top = 11.5; key.shadow.camera.bottom = -11.5;
  key.shadow.camera.near = 2; key.shadow.camera.far = 45;
  key.shadow.bias = -0.0005;
  key.shadow.normalBias = 0.02;
  key.shadow.radius = 4;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x7fa0ff, 0.55);
  rim.position.set(-11, 7, -9);
  scene.add(rim);
  const warm = new THREE.PointLight(0xffc98a, 0.5, 30, 1.6);
  warm.position.set(0, 6.5, 0);
  scene.add(warm);

  // Table
  const tableTex = makeWoodTexture(false);
  tableTex.repeat.set(5, 5);
  const table = new THREE.Mesh(
    new THREE.CircleGeometry(34, 64),
    new THREE.MeshStandardMaterial({ map: tableTex, roughness: 0.85, metalness: 0 })
  );
  table.rotation.x = -Math.PI / 2;
  table.position.y = TABLE_Y;
  table.receiveShadow = true;
  scene.add(table);

  // Soft radial glow on the table behind/around the board.
  const glow = new THREE.Mesh(
    new THREE.CircleGeometry(21, 48),
    new THREE.MeshBasicMaterial({
      map: makeGlowTexture(), transparent: true, opacity: 0.5,
      depthWrite: false, blending: THREE.AdditiveBlending,
    })
  );
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = TABLE_Y + 0.015;
  scene.add(glow);

  // Plinth + board + gold trim.
  const darkWoodTex = makeWoodTexture(true);
  const darkWood = new THREE.MeshStandardMaterial({ map: darkWoodTex, roughness: 0.55, metalness: 0.05 });
  const plinth = new THREE.Mesh(new THREE.BoxGeometry(16.5, 0.36, 16.5), darkWood);
  plinth.position.y = -0.54;
  plinth.castShadow = true; plinth.receiveShadow = true;
  scene.add(plinth);

  const boardTex = makeBoardTexture();
  boardTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const boardTop = new THREE.MeshPhysicalMaterial({
    map: boardTex, roughness: 0.38, clearcoat: 0.55, clearcoatRoughness: 0.35,
  });
  const board = new THREE.Mesh(
    new THREE.BoxGeometry(15.6, 0.36, 15.6),
    [darkWood, darkWood, boardTop, darkWood, darkWood, darkWood]
  );
  board.position.y = -0.18; // top face at y = 0
  board.castShadow = true; board.receiveShadow = true;
  scene.add(board);

  const goldMat = new THREE.MeshStandardMaterial({ color: 0xc9a227, metalness: 0.9, roughness: 0.3 });
  const trimLen = 15.72, trimW = 0.1;
  [[0, -7.81, trimLen, trimW], [0, 7.81, trimLen, trimW],
   [-7.81, 0, trimW, trimLen], [7.81, 0, trimW, trimLen]].forEach(([x, z, w, d]) => {
    const trim = new THREE.Mesh(new THREE.BoxGeometry(w, 0.05, d), goldMat);
    trim.position.set(x, 0.012, z);
    scene.add(trim);
  });

  buildPieces();
  buildDice();
  buildTurnGlow();
}

function pawnGeometry() {
  const pts = [];
  const add = (r, y) => pts.push(new THREE.Vector2(r, y));
  add(0.0, 0.0); add(0.27, 0.0); add(0.305, 0.025); add(0.305, 0.07);
  add(0.27, 0.11); add(0.185, 0.15); add(0.135, 0.22); add(0.12, 0.31);
  add(0.165, 0.355); add(0.175, 0.40); add(0.16, 0.435); add(0.11, 0.455);
  // Head: sphere-ish arc, center y 0.545, radius 0.15 -> top ~0.695.
  for (let i = 1; i <= 7; i++) {
    const a = -Math.PI / 2 + (i / 8) * Math.PI;
    add(Math.max(0.001, Math.cos(a) * 0.15), 0.545 + Math.sin(a) * 0.15);
  }
  add(0.0, 0.695);
  return new THREE.LatheGeometry(pts, 48);
}

function makeCapTexture(seat) {
  const [canvas, ctx] = makeCanvas(128, 128);
  ctx.fillStyle = '#fffaf0';
  ctx.fillRect(0, 0, 128, 128);
  drawSeatSymbol(ctx, seat, 64, 64, 34, SEAT_HEX[seat]);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildPieces() {
  pieceObjs = []; hitMeshes = [];
  const geo = pawnGeometry();
  const capGeo = new THREE.CylinderGeometry(0.1, 0.115, 0.045, 32);
  // Larger than the painted base socket (r=0.62 + seat-colour stroke):
  // the white/cyan double ring must read OUTSIDE the red socket ring.
  const ringGeo = new THREE.RingGeometry(0.68, 0.86, 64);
  const proxyGeo = new THREE.CylinderGeometry(0.78, 0.78, 1.35, 10);
  const proxyMat = new THREE.MeshBasicMaterial({ visible: false });
  for (let seat = 0; seat < 4; seat++) {
    const capMat = new THREE.MeshPhysicalMaterial({
      map: makeCapTexture(seat), roughness: 0.25,
      clearcoat: 1, clearcoatRoughness: 0.15,
    });
    pieceObjs.push([]);
    for (let idx = 0; idx < 4; idx++) {
      // Per-piece material so movable pieces can glow emissively.
      const mat = new THREE.MeshPhysicalMaterial({
        color: SEAT_COLORS[seat], roughness: 0.3,
        clearcoat: 1, clearcoatRoughness: 0.18,
        emissive: 0x63e6ff, emissiveIntensity: 0, // white-cyan: no seat colour
      });
      const group = new THREE.Group();
      const body = new THREE.Group();
      const pawn = new THREE.Mesh(geo, mat);
      pawn.castShadow = true; pawn.receiveShadow = false;
      pawn.userData = { seat, piece: idx };
      const cap = new THREE.Mesh(capGeo, capMat);
      cap.position.y = 0.675;
      cap.castShadow = true;
      cap.userData = { seat, piece: idx };
      // Invisible fat proxy: tapping anywhere on/near the pawn works,
      // including the far side and stacked pieces.
      const proxy = new THREE.Mesh(proxyGeo, proxyMat);
      proxy.position.y = 0.55;
      proxy.userData = { seat, piece: idx };
      body.add(pawn, cap, proxy);
      group.add(body);
      scene.add(group);
      hitMeshes.push(proxy, pawn, cap);

      const ring = new THREE.Group();
      const ringOuter = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({
        color: 0x63e6ff, transparent: true, opacity: 1,
        side: THREE.DoubleSide, depthWrite: false, depthTest: false,
      }));
      const ringInner = new THREE.Mesh(
        new THREE.RingGeometry(0.54, 0.68, 64),
        new THREE.MeshBasicMaterial({
          color: 0xffffff, transparent: true, opacity: 1,
          side: THREE.DoubleSide, depthWrite: false, depthTest: false,
        }));
      ringOuter.renderOrder = 998;
      ringInner.renderOrder = 999;
      ring.add(ringOuter, ringInner);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.2; // above board/socket, depth-test off
      ring.visible = false;
      scene.add(ring);
      pieceObjs[seat].push({ group, body, ring, mat, seat, idx, targetScale: 1 });
    }
  }
}

// Face values/orientation: shared tested module js/core/dice-orientation.js
const DICE_FACE_VALUES = window.DiceOrientation.DICE_FACE_VALUES;
function diceQuaternion(value, yaw = 0) {
  const q = window.DiceOrientation.quaternionFor(value, yaw);
  return new THREE.Quaternion(q.x, q.y, q.z, q.w);
}
function buildDice() {
  const materials = DICE_FACE_VALUES.map((v) => new THREE.MeshPhysicalMaterial({
    map: makeDiceFaceTexture(v), roughness: 0.28, clearcoat: 0.7, clearcoatRoughness: 0.25,
  }));
  dice = new THREE.Mesh(roundedBoxGeometry(DICE_SIZE, 0.13, 7), materials);
  dice.castShadow = true; dice.receiveShadow = true;
  dice.position.copy(diceHome);
  dice.quaternion.copy(diceQuaternion(diceValue, 0.35));
  scene.add(dice);
}

function buildTurnGlow() {
  turnGlowGroup = new THREE.Group();
  turnGlowMats = [];
  const mat = new THREE.MeshBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.5,
    depthWrite: false, blending: THREE.AdditiveBlending,
  });
  turnGlowMats.push(mat);
  const len = 6.25, w = 0.14;
  [[0, -3.06, len, w], [0, 3.06, len, w], [-3.06, 0, w, len], [3.06, 0, w, len]].forEach(([x, z, bw, bd]) => {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(bw, 0.04, bd), mat);
    bar.position.set(x, 0.03, z);
    turnGlowGroup.add(bar);
  });
  turnGlowGroup.visible = false;
  scene.add(turnGlowGroup);
  turnGlowLight = new THREE.PointLight(0xffffff, 0, 10, 1.8);
  scene.add(turnGlowLight);
}

// ------------------------------------------------------------------ camera
function fitDistance(aspect) {
  // Smallest distance (azimuth 0, current polar) framing board + dice.
  const tanV = Math.tan(THREE.MathUtils.degToRad(19));
  const tanH = tanV * aspect;
  const sp = Math.sin(cam.polar), cp = Math.cos(cam.polar);
  // Camera offset dir u=(0,cp,sp); right=(1,0,0); camUp=(0,sp,-cp).
  const xMax = Math.max(8.45, diceHome.x + 0.75);
  const zMax = Math.max(8.45, diceHome.z + 0.75);
  const corners = [];
  for (const x of [-8.45, xMax]) for (const z of [-8.45, zMax]) corners.push([x, z]);
  corners.push([diceHome.x, diceHome.z]);
  for (let d = 14; d <= 72; d += 0.25) {
    let ok = true;
    for (const [x, z] of corners) {
      const rx = x - cam.target.x, rz = z - cam.target.z;
      const depth = d - rz * sp;
      if (depth <= 1) { ok = false; break; }
      const ndcX = Math.abs(rx) / (depth * tanH);
      const ndcY = Math.abs(-rz * cp) / (depth * tanV);
      if (ndcX > 0.93 || ndcY > 0.93) { ok = false; break; }
    }
    if (ok) return d;
  }
  return 72;
}
function updateCamera(now) {
  if (!camera) return;
  let sway = 0;
  const idleMs = now - cam.lastInteract;
  if (autoRotate && !reducedMotion && idleMs > 4000 && !cam.dragging) {
    const blend = clamp((idleMs - 4000) / 2500, 0, 1);
    sway = Math.sin(elapsed * 0.35) * THREE.MathUtils.degToRad(1.5) * blend;
  }
  const az = cam.az + sway + cam.celebrateAz;
  const pulseZoom = now < focusPulseUntil && !reducedMotion
    ? 1 - 0.06 * Math.sin(Math.PI * (1 - (focusPulseUntil - now) / 900))
    : 1;
  const d = cam.baseDist * cam.zoom * pulseZoom;
  const sp = Math.sin(cam.polar);
  camera.position.set(
    cam.target.x + d * sp * Math.sin(az),
    cam.target.y + d * Math.cos(cam.polar),
    cam.target.z + d * sp * Math.cos(az)
  );
  camera.lookAt(cam.target);
}
function markInteract() { cam.lastInteract = performance.now(); markSceneDirty(); }

function onResize() {
  markSceneDirty();
  if (!renderer || !container) return;
  const w = container.clientWidth || window.innerWidth;
  const h = container.clientHeight || window.innerHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const portrait = camera.aspect < 1;
  if (portrait) {
    diceHome.set(0, TABLE_Y + DICE_SIZE / 2, 10.6);
    cam.target.set(0, 0, 0.9);
  } else {
    diceHome.set(10.3, TABLE_Y + DICE_SIZE / 2, 3.2);
    cam.target.set(0.55, 0, 0.15);
  }
  if (dice && !processing) dice.position.copy(diceHome);
  cam.baseDist = fitDistance(camera.aspect);
  updateCamera(performance.now());
}

// ------------------------------------------------------------------- input
function pointerNDC(e) {
  const rect = canvasEl.getBoundingClientRect();
  return {
    x: ((e.clientX - rect.left) / rect.width) * 2 - 1,
    y: -((e.clientY - rect.top) / rect.height) * 2 + 1,
  };
}
function handleTap(e) {
  if (!camera) return;
  const ndc = pointerNDC(e);
  raycaster.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), camera);
  if (scene) scene.updateMatrixWorld(true);
  const pieceHits = raycaster.intersectObjects(hitMeshes, false);
  const glowingHit = pieceHits.find((h) =>
    highlightSet.has(h.object.userData.seat * 4 + h.object.userData.piece));
  if (glowingHit) {
    const { seat, piece } = glowingHit.object.userData;
    if (opts.onPieceTap) opts.onPieceTap(seat, piece);
    return;
  }
  // NOTE: a non-movable piece's fat proxy intercepting the ray must
  // NOT swallow the tap (round-2 item 8: exact-centre click on a
  // glowing piece behind/inside another proxy did nothing). Fall
  // through to the nearest-highlighted fallback below; only report
  // the plain hit when nothing is highlighted.
  // Forgiving tap: nearest highlighted piece within a screen-space
  // radius counts, so stacked/track pieces are individually tappable
  // even when the ray slips between proxies (play-test F).
  if (highlightSet.size && pieceObjs.length) {
    let best = null;
    let bestDist = 0.16; // NDC radius (~8% of screen width each way)
    const v = new THREE.Vector3();
    for (const key of highlightSet) {
      const seat = Math.floor(key / 4);
      const idx = key % 4;
      const o = pieceObjs[seat] && pieceObjs[seat][idx];
      if (!o) continue;
      v.copy(o.group.position);
      v.y += 0.4;
      v.project(camera);
      const d = Math.hypot(v.x - ndc.x, (v.y - ndc.y) * 0.75);
      if (d < bestDist) { bestDist = d; best = { seat, piece: idx }; }
    }
    if (best && opts.onPieceTap) {
      opts.onPieceTap(best.seat, best.piece);
      return;
    }
  }
  if (pieceHits.length && !highlightSet.size) {
    const { seat, piece } = pieceHits[0].object.userData;
    if (opts.onPieceTap) opts.onPieceTap(seat, piece);
    return;
  }
  if (dice && raycaster.intersectObject(dice, false).length) {
    if (opts.onDiceTap) opts.onDiceTap();
  }
}
function onPointerDown(e) {
  markInteract();
  canvasEl.setPointerCapture && e.pointerId !== undefined && canvasEl.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pointers.size === 1) {
    downInfo = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
    cam.dragging = true;
    canvasEl.style.cursor = 'grabbing';
  } else if (pointers.size === 2) {
    const pts = [...pointers.values()];
    pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    downInfo = null;
  }
}
function onPointerMove(e) {
  if (!pointers.has(e.pointerId)) return;
  const prev = pointers.get(e.pointerId);
  const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  markInteract();
  if (pointers.size === 2) {
    const pts = [...pointers.values()];
    const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    if (pinchDist > 0 && d > 0) cam.zoom = clamp(cam.zoom * (pinchDist / d), 0.75, 1.35);
    pinchDist = d;
    return;
  }
  if (downInfo && Math.hypot(e.clientX - downInfo.x, e.clientY - downInfo.y) >= 12) downInfo.moved = true;
  if (downInfo && downInfo.moved) {
    cam.az = clamp(cam.az - dx * 0.005, -THREE.MathUtils.degToRad(55), THREE.MathUtils.degToRad(55));
    cam.polar = clamp(cam.polar - dy * 0.004, THREE.MathUtils.degToRad(32), THREE.MathUtils.degToRad(68));
  }
}
function onPointerUp(e) {
  const wasTap = downInfo && !downInfo.moved && performance.now() - downInfo.t < 800 && pointers.size === 1;
  pointers.delete(e.pointerId);
  if (pointers.size === 0) { cam.dragging = false; canvasEl.style.cursor = 'grab'; }
  if (wasTap) handleTap(e);
  downInfo = null;
  markInteract();
}
function onWheel(e) {
  e.preventDefault();
  markInteract();
  cam.zoom = clamp(cam.zoom * Math.exp(e.deltaY * 0.0011), 0.75, 1.35);
}
function bindInput() {
  canvasEl.style.touchAction = 'none';
  canvasEl.style.cursor = 'grab';
  canvasEl.style.display = 'block';
  canvasEl.style.width = '100%';
  canvasEl.style.height = '100%';
  canvasEl.addEventListener('pointerdown', onPointerDown);
  canvasEl.addEventListener('pointermove', onPointerMove);
  canvasEl.addEventListener('pointerup', onPointerUp);
  canvasEl.addEventListener('pointercancel', (e) => {
    pointers.delete(e.pointerId);
    downInfo = null;
    if (pointers.size === 0) { cam.dragging = false; canvasEl.style.cursor = 'grab'; }
  });
  canvasEl.addEventListener('wheel', onWheel, { passive: false });
  canvasEl.addEventListener('contextmenu', (e) => e.preventDefault());
}

// -------------------------------------------------------------------- loop
function frame(now) {
  rafId = requestAnimationFrame(frame);
  // Render decision (pure, js/core/perf.js): lobby/covered fps caps,
  // scroll pause, hidden tab, and on-demand skipping of provably
  // static reduced-motion scenes. Anything moving (tweens, queue,
  // confetti, glow pulses, camera sway/drag, turn-glow pulse) or
  // any dirty change renders immediately — no frozen-frame risk.
  const idleMs = now - cam.lastInteract;
  const cameraMoving = cam.dragging || cam.celebrateAz !== 0 ||
    now < focusPulseUntil ||
    (autoRotate && !reducedMotion && idleMs > 4000);
  const animating = tweens.length > 0 || processing ||
    now < dicePreviewUntil ||
    jobQueue.length > 0 || confettiBursts.length > 0 ||
    glowPulses.length > 0;
  const pulsing = !reducedMotion && turnGlowGroup &&
    turnGlowGroup.visible;
  const render = !window.LudoPerf || window.LudoPerf.shouldRenderFrame({
    documentHidden: document.hidden,
    renderMode, lobbyScrolling,
    intervalMs: RENDER_INTERVAL_MS[renderMode],
    now, lastRenderAt,
    animating, cameraMoving, pulsing,
    sceneDirty, reducedMotion
  });
  if (!render) { lastFrameTime = now; return; }
  sceneDirty = false;
  lastRenderAt = now;
  const dt = clamp((now - lastFrameTime) / 1000, 0, 0.05) || 0.016;
  lastFrameTime = now;
  elapsed += dt;

  // FPS monitor: sustained below 45fps in game steps the effective
  // quality profile down (high -> balanced -> low), whatever the
  // Settings choice was — playability first, graceful fallback.
  // Re-applying Settings quality resets to the chosen profile.
  if (renderMode === 'full') { fpsFrames++; fpsTime += dt; }
  if (fpsTime >= 1) {
    const fps = fpsFrames / fpsTime;
    fpsFrames = 0; fpsTime = 0;
    if (fps < 45) {
      fpsLowSeconds++;
      if (fpsLowSeconds >= 3 && effectiveQuality !== 'low') {
        fpsLowSeconds = 0;
        applyQualityProfile(window.LudoPerf
          ? window.LudoPerf.degradeQuality(effectiveQuality) : 'low');
      } else if (fpsLowSeconds >= 3 && pixelRatioStep < 2) {
        pixelRatioStep++;
        fpsLowSeconds = 0;
        renderer.setPixelRatio(1);
        onResize();
      }
    } else fpsLowSeconds = 0;
  }

  updateTweens(now);
  if (dice && now < dicePreviewUntil && !processing) {
    // Instant tap feedback while the authoritative roll is in flight.
    dice.position.y = diceHome.y + Math.abs(Math.sin(elapsed * 9)) * 0.9;
    dice.rotation.x += dt * 11;
    dice.rotation.z += dt * 8;
  }
  updateConfetti(dt);
  updateGlowPulses(dt);

  // Highlight rings + bob. CONSTANT white/cyan double ring, no pulse,
  // no off phase, screenshot-proof in base and on track. Emissive is a
  // faint 0.12 floor (round-5: 0.45 still bleached red to pale pink);
  // the ring, not the glow, carries visibility.
  if (pieceObjs.length) {
    for (let seat = 0; seat < 4; seat++) for (let idx = 0; idx < 4; idx++) {
      const o = pieceObjs[seat][idx];
      const active = highlightSet.has(seat * 4 + idx);
      o.ring.visible = active;
      if (o.mat) o.mat.emissiveIntensity = active ? 0.12 : 0;
      if (active) {
        o.ring.position.x = o.group.position.x;
        o.ring.position.y = 0.2;
        o.ring.position.z = o.group.position.z;
        o.ring.scale.setScalar(Math.max(1, o.group.scale.x));
        if (!processing) o.body.position.y = 0.14;
      } else if (!processing && o.body.position.y !== 0) {
        o.body.position.y = 0;
      }
    }
  }
  // Turn glow pulse.
  if (turnGlowGroup && turnGlowGroup.visible) {
    // Elegant edge glow, not a colour flood over the whole quadrant.
    const k = reducedMotion ? 0.5 : 0.5 + Math.sin(elapsed * 3.2) * 0.5;
    turnGlowMats[0].opacity = 0.14 + k * 0.16;
    turnGlowLight.intensity = 0.8 + k * 0.8;
  }

  updateCamera(now);
  renderer.render(scene, camera);
}

// -------------------------------------------------------------- animations
async function doRoll(value, gen) {
  if (!dice) return;
  diceValue = value;
  const startQ = dice.quaternion.clone();
  const targetQ = diceQuaternion(value, (Math.random() - 0.5) * 0.8);
  const spinAxis = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.6, Math.random() - 0.5).normalize();
  const driftA = Math.random() * Math.PI * 2;
  const driftX = Math.cos(driftA) * 0.4, driftZ = Math.sin(driftA) * 0.4;
  const home = diceHome.clone();
  const restY = home.y;
  await tween(900, (e, k) => {
    let h;
    if (k < 0.82) h = Math.sin(Math.PI * (k / 0.82)) * 2.15;
    else h = Math.sin(Math.PI * ((k - 0.82) / 0.18)) * 0.3; // bounce
    dice.position.set(
      home.x + Math.sin(Math.PI * k) * driftX,
      restY + h,
      home.z + Math.sin(Math.PI * k) * driftZ
    );
    _q1.setFromAxisAngle(spinAxis, Math.pow(1 - k, 2) * Math.PI * 4);
    dice.quaternion.copy(startQ).slerp(targetQ, easeOutCubic(k)).premultiply(_q1);
    const squash = (k > 0.82 && k < 0.94) ? 1 - Math.sin(Math.PI * ((k - 0.82) / 0.12)) * 0.1 : 1;
    dice.scale.set(1 / Math.sqrt(squash), squash, 1 / Math.sqrt(squash));
  }, (k) => k);
  if (stale(gen)) return;
  dice.position.copy(diceHome);
  dice.quaternion.copy(targetQ);
  dice.scale.set(1, 1, 1);
  if (opts.onDiceLand) opts.onDiceLand();
}

async function doMove(seat, piece, from, to, captured, gen) {
  if (!pieceObjs.length) return;
  const obj = pieceObjs[seat][piece];
  captured = Array.isArray(captured) ? captured : [];

  // Path of grid positions to hop through.
  const path = [];
  if (to > from) {
    for (let p = Math.max(0, from + 1); p <= to; p++) path.push(p);
  } else if (to !== from) {
    path.push(to);
  }
  const hopMs = path.length > 8 ? 120 : 165;
  for (let i = 0; i < path.length; i++) {
    if (stale(gen)) return;
    const [c, r] = gridPosFor(seat, path[i], piece);
    const [tx, tz] = gridToWorld(c, r);
    const sx = obj.group.position.x, sz = obj.group.position.z, ss = obj.group.scale.x;
    const arcH = from === -1 && i === 0 ? 0.6 : 0.35;
    await tween(hopMs, (e, k) => {
      obj.group.position.x = lerp(sx, tx, e);
      obj.group.position.z = lerp(sz, tz, e);
      obj.group.position.y = Math.sin(Math.PI * k) * arcH;
      obj.group.scale.setScalar(lerp(ss, 1, e));
      if (k > 0.8) { // landing squash
        const s = Math.sin(Math.PI * ((k - 0.8) / 0.2));
        obj.body.scale.set(1 + s * 0.12, 1 - s * 0.2, 1 + s * 0.12);
      } else {
        const s = Math.sin(Math.PI * k);
        obj.body.scale.set(1 - s * 0.05, 1 + s * 0.07, 1 - s * 0.05);
      }
    });
    obj.group.position.y = 0;
    obj.body.scale.set(1, 1, 1);
    if (stale(gen)) return;
    if (opts.onHop) opts.onHop(i);
  }
  piecesState[seat][piece] = to;

  // Captured pieces fly back to base.
  if (captured.length) {
    if (opts.onCapture) opts.onCapture();
    const flights = captured.map(({ seat: cs, piece: cp }) => {
      const co = pieceObjs[cs][cp];
      const [c, r] = gridPosFor(cs, -1, cp);
      const [tx, tz] = gridToWorld(c, r);
      const sx = co.group.position.x, sz = co.group.position.z, ss = co.group.scale.x;
      piecesState[cs][cp] = -1;
      return tween(550, (e, k) => {
        co.group.position.x = lerp(sx, tx, e);
        co.group.position.z = lerp(sz, tz, e);
        co.group.position.y = Math.sin(Math.PI * k) * 1.7;
        co.group.scale.setScalar(lerp(ss, 1, e));
        co.body.rotation.y = k * Math.PI * 4;
      });
    });
    await Promise.all(flights);
    captured.forEach(({ seat: cs, piece: cp }) => {
      const co = pieceObjs[cs][cp];
      co.group.position.y = 0;
      co.body.rotation.y = 0;
    });
    if (stale(gen)) return;
  }

  if (to === 56) {
    spawnConfetti(new THREE.Vector3(0, 0.7, 0), seat, 110, 2.4);
    const [c, r] = gridPosFor(seat, 56, piece);
    const [x, z] = gridToWorld(c, r);
    spawnGlowPulse(x, z, seat);
  }
  await applyLayoutTween(gen, 200);
}

// --------------------------------------------------------------------- API
function init(containerEl, options) {
  if (renderer) dispose();
  container = containerEl;
  opts = options || {};
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  effectiveQuality = window.LudoPerf
    ? window.LudoPerf.resolveQuality(qualityMode, qualityCaps())
    : 'balanced';
  renderer.setPixelRatio(window.LudoPerf
    ? window.LudoPerf.pixelRatioFor(effectiveQuality,
        window.devicePixelRatio || 1, window.innerWidth)
    : autoPixelRatio());
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  canvasEl = renderer.domElement;
  container.appendChild(canvasEl);
  camera = new THREE.PerspectiveCamera(38, 1, 0.1, 220);
  buildScene();
  bindInput();
  applyLayoutInstant();
  if (turnGlowSeat !== null) setTurnGlow(turnGlowSeat);
  cam.lastInteract = performance.now();
  onResize();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => onResize());
    resizeObserver.observe(container);
  }
  window.addEventListener('resize', onResize);
  lastFrameTime = performance.now();
  rafId = requestAnimationFrame(frame);
}

function setPieces(pieces) {
  if (Array.isArray(pieces)) {
    piecesState = [0, 1, 2, 3].map((s) =>
      [0, 1, 2, 3].map((i) => {
        const v = pieces[s] && pieces[s][i];
        return Number.isFinite(v) ? clamp(Math.round(v), -1, 56) : -1;
      }));
    // Quick games use 2-3 pieces: hide the unused pawns completely.
    if (pieceObjs.length) {
      for (let seat = 0; seat < 4; seat++) {
        const rowLen = Array.isArray(pieces[seat]) ? pieces[seat].length : 4;
        for (let idx = 0; idx < 4; idx++) {
          pieceObjs[seat][idx].group.visible = idx < rowLen;
          pieceObjs[seat][idx].ring.visible =
            highlightSet.has(seat * 4 + idx);
        }
      }
    }
  }
  cancelAnimations();
  if (dice) { dice.position.copy(diceHome); dice.scale.set(1, 1, 1); }
  applyLayoutInstant();
  syncHighlightVisuals();
  markSceneDirty();
}

function startRollPreview() {
  if (!dice || reducedMotion) return;
  dicePreviewUntil = performance.now() + 4000;
  markSceneDirty();
}
function animateRoll(value) {
  dicePreviewUntil = 0;
  const v = clamp(Math.round(value) || 1, 1, 6);
  if (!dice) { diceValue = v; return Promise.resolve(); }
  return runExclusive((gen) => doRoll(v, gen));
}
function setDiceFace(value) {
  dicePreviewUntil = 0;
  diceValue = clamp(Math.round(value) || 1, 1, 6);
  if (dice) {
    dice.position.copy(diceHome);
    dice.quaternion.copy(diceQuaternion(diceValue, 0.35));
    dice.scale.set(1, 1, 1);
  }
  markSceneDirty();
}
function animateMove(seat, piece, from, to, captured) {
  if (!pieceObjs.length) return Promise.resolve();
  return runExclusive((gen) => doMove(seat, piece, from, to, captured, gen));
}
// v3.2.0 API parity with Board2D (optimistic rollback / tumble state).
function animateRollback(seat, piece, fromPredicted, toOriginal) {
  return animateMove(seat, piece, fromPredicted, toOriginal, []);
}
function isDiceTumbling() { return dicePreviewUntil > performance.now(); }
// Apply highlight visuals synchronously (no fade-in, no waiting for
// the next frame): ring visible + emissive floor the instant the
// banner says to tap a piece, base sockets included.
function syncHighlightVisuals() {
  if (!pieceObjs.length) return;
  for (const row of pieceObjs) for (const o of row) {
    const active = highlightSet.has(o.seat * 4 + o.idx);
    o.ring.visible = active;
    if (o.mat) o.mat.emissiveIntensity = active ? 0.12 : 0;
    if (active) {
      o.ring.position.set(o.group.position.x, 0.2, o.group.position.z);
      o.ring.scale.setScalar(Math.max(1, o.group.scale.x));
      o.body.position.y = 0.14;
    } else if (o.body.position.y !== 0) {
      o.body.position.y = 0;
    }
  }
}
function setHighlights(seat, pieceIndices) {
  highlightSet = new Set((pieceIndices || []).map((i) => seat * 4 + i));
  syncHighlightVisuals();
  markSceneDirty();
}
function clearHighlights() {
  highlightSet = new Set();
  syncHighlightVisuals();
  markSceneDirty();
}
function setTurnGlow(seatOrNull) {
  turnGlowSeat = seatOrNull;
  markSceneDirty();
  if (!turnGlowGroup) return;
  if (seatOrNull === null || seatOrNull === undefined) {
    turnGlowGroup.visible = false;
    turnGlowLight.intensity = 0;
    return;
  }
  const [c, r] = BASE_CENTERS[seatOrNull];
  const [x, z] = gridToWorld(c, r);
  turnGlowGroup.position.set(x, 0, z);
  turnGlowGroup.visible = true;
  turnGlowMats[0].color.copy(SEAT_COLORS[seatOrNull]);
  turnGlowLight.color.copy(SEAT_COLORS[seatOrNull]);
  turnGlowLight.position.set(x, 2.4, z);
  turnGlowLight.intensity = 1.2;
}
function nudgeWrongTap(seat, piece) {
  const o = pieceObjs[seat] && pieceObjs[seat][piece];
  if (!o || reducedMotion) { markSceneDirty(); return; }
  const x0 = o.body.position.x;
  tween(420, (e, k) => {
    o.body.position.x = x0 + Math.sin(k * Math.PI * 4) * 0.09 * (1 - k);
  }).then(() => { o.body.position.x = x0; markSceneDirty(); });
  markSceneDirty();
}
function celebrate(seat) {
  if (!scene || reducedMotion) return Promise.resolve();
  return runExclusive(async (gen) => {
    const [bc, br] = BASE_CENTERS[seat];
    const [bx, bz] = gridToWorld(bc, br);
    spawnConfetti(new THREE.Vector3(0, 0.8, 0), seat, 240, 3.6);
    spawnGlowPulse(0, 0, seat);
    const sweep = tween(2500, (e, k) => {
      cam.celebrateAz = Math.sin(k * Math.PI) * 0.38;
    }, (k) => k);
    await tween(650, () => {});
    if (!stale(gen)) spawnConfetti(new THREE.Vector3(bx, 0.8, bz), seat, 150, 2.6);
    await tween(650, () => {});
    if (!stale(gen)) spawnConfetti(new THREE.Vector3(-bx * 0.6, 0.8, -bz * 0.6), seat, 150, 2.6);
    await sweep;
    cam.celebrateAz = 0;
  });
}
function resetCamera() {
  cam.az = 0;
  cam.polar = THREE.MathUtils.degToRad(42);
  cam.zoom = 1;
  markInteract();
  onResize();
}
function dispose() {
  cancelAnimations();
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
  if (resizeObserver) { resizeObserver.disconnect(); resizeObserver = null; }
  if (typeof window !== 'undefined') window.removeEventListener('resize', onResize);
  if (scene) {
    scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
      mats.forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
    });
  }
  if (renderer) {
    renderer.dispose();
    // Release the WebGL context itself when switching to 2D — no
    // hidden canvas/context may keep GPU memory or a rAF loop alive.
    if (typeof renderer.forceContextLoss === 'function') {
      try { renderer.forceContextLoss(); } catch (e) { /* already lost */ }
    }
  }
  if (canvasEl && canvasEl.parentNode) canvasEl.parentNode.removeChild(canvasEl);
  container = null; renderer = null; scene = null; camera = null; canvasEl = null;
  pieceObjs = []; hitMeshes = []; dice = null;
  confettiBursts = []; glowPulses = [];
  turnGlowGroup = null; turnGlowLight = null; turnGlowMats = [];
  pointers.clear(); downInfo = null;
}

function autoPixelRatio() {
  // Cap DPR harder on phone-sized screens (Milestone 3: 1.5 phone /
  // 1.75 desktop in auto; the FPS monitor drops further if needed.
  // Quality 'high' still allows 2, 'low' forces 1 + no shadows.)
  const cap = window.innerWidth < 760 ? 1.5 : 1.75;
  return Math.min(window.devicePixelRatio || 1, cap);
}
function applyQualityProfile(profile) {
  effectiveQuality = window.LudoPerf &&
    window.LudoPerf.QUALITY_PROFILES[profile] ? profile : 'balanced';
  if (!renderer) return;
  const spec = window.LudoPerf
    ? window.LudoPerf.profileFor(effectiveQuality)
    : { shadows: true };
  renderer.setPixelRatio(window.LudoPerf
    ? window.LudoPerf.pixelRatioFor(effectiveQuality,
        window.devicePixelRatio || 1, window.innerWidth)
    : autoPixelRatio());
  renderer.shadowMap.enabled = !!spec.shadows;
  if (keyLight && spec.shadows) {
    const size = window.LudoPerf.shadowMapSizeFor(
      effectiveQuality, window.innerWidth) || 1024;
    if (keyLight.shadow.mapSize.x !== size) {
      keyLight.shadow.mapSize.set(size, size);
      if (keyLight.shadow.map) {
        keyLight.shadow.map.dispose();
        keyLight.shadow.map = null; // realloc at the new size
      }
    }
  }
  if (scene) scene.traverse((obj) => {
    if (obj.material) obj.material.needsUpdate = true;
  });
  markSceneDirty();
  onResize();
}
function setQuality(mode) {
  qualityMode = ['auto', 'low', 'balanced', 'high'].includes(mode)
    ? mode : 'auto';
  pixelRatioStep = 0;
  fpsLowSeconds = 0;
  applyQualityProfile(window.LudoPerf
    ? window.LudoPerf.resolveQuality(qualityMode, qualityCaps())
    : (qualityMode === 'low' ? 'low' : 'balanced'));
}
function qualityState() {
  return { setting: qualityMode, effective: effectiveQuality };
}
function setReducedMotion(on) { reducedMotion = !!on; markSceneDirty(); }
function setAutoRotate(on) { autoRotate = !!on; markSceneDirty(); }
function focusPulse() { focusPulseUntil = performance.now() + 900; }

export const Board3D = {
  init, setPieces, animateRoll, startRollPreview, setDiceFace, animateMove,
  animateRollback, isDiceTumbling,
  setHighlights, clearHighlights, setTurnGlow, celebrate, nudgeWrongTap,
  setQuality, qualityState, setReducedMotion, setAutoRotate, focusPulse,
  setRenderMode, setLobbyScrolling,
  resetCamera, resize: () => { if (renderer) onResize(); }, dispose,
};
if (typeof window !== 'undefined') window.Board3D = Board3D;
export default Board3D;
