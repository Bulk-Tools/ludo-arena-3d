/*
 * board-geometry.js — pure 15x15 Ludo board geometry (v3.1.0).
 * Shared by the fast 2D SVG renderer and unit tests; the 3D
 * renderer keeps the same constants (a static test asserts the two
 * TRACK tables never drift apart).
 * Seats: 0 Red, 1 Green, 2 Yellow, 3 Blue. START_OFFSETS [0,13,26,39].
 * Piece pos: -1 base, 0..50 main track (relative), 51..55 home
 * column, 56 finished. Grid coords are cell indices; a cell (c,r)
 * centre is (c,r) in this fractional space, matching board3d.js.
 * The board is NEVER mirrored for RTL — interface mirrors, board
 * geometry/logic stay governed by the rules (M6 decision).
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LudoBoardGeometry = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var START_OFFSETS = [0, 13, 26, 39];
  // Main track: absolute square -> [col,row]
  var TRACK = [
    [1,6],[2,6],[3,6],[4,6],[5,6],[6,5],[6,4],[6,3],[6,2],[6,1],[6,0],[7,0],[8,0],
    [8,1],[8,2],[8,3],[8,4],[8,5],[9,6],[10,6],[11,6],[12,6],[13,6],[14,6],[14,7],[14,8],
    [13,8],[12,8],[11,8],[10,8],[9,8],[8,9],[8,10],[8,11],[8,12],[8,13],[8,14],[7,14],[6,14],
    [6,13],[6,12],[6,11],[6,10],[6,9],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8],[0,7],[0,6]
  ];
  var HOME_COLS = [
    [[1,7],[2,7],[3,7],[4,7],[5,7]],
    [[7,1],[7,2],[7,3],[7,4],[7,5]],
    [[13,7],[12,7],[11,7],[10,7],[9,7]],
    [[7,13],[7,12],[7,11],[7,10],[7,9]]
  ];
  var BASE_SLOTS = [
    [[1.6,1.6],[3.9,1.6],[1.6,3.9],[3.9,3.9]],
    [[10.1,1.6],[12.4,1.6],[10.1,3.9],[12.4,3.9]],
    [[10.1,10.1],[12.4,10.1],[10.1,12.4],[12.4,12.4]],
    [[1.6,10.1],[3.9,10.1],[1.6,12.4],[3.9,12.4]]
  ];
  var BASE_CENTERS = [[2.5,2.5],[11.5,2.5],[11.5,11.5],[2.5,11.5]];
  var BASE_ORIGINS = [[0,0],[9,0],[9,9],[0,9]];
  var FINISH_OFFSETS = [[-0.85,0],[0,-0.85],[0.85,0],[0,0.85]];
  // Safe squares (absolute): the 4 starts + 4 star squares.
  var SAFE_ABS = [0, 8, 13, 21, 26, 34, 39, 47];
  var STAR_ABS = [8, 21, 34, 47];
  var SEAT_HEX = ['#d92b1f', '#159947', '#f0a500', '#1f66d1'];
  var SEAT_LIGHT = ['#ff7a5c', '#3ecf74', '#ffc93c', '#5b97f0'];
  var SEAT_DARK = ['#8f130b', '#0a5c28', '#9c6500', '#103f86'];
  var SEAT_SYMBOLS = ['★', '●', '▲', '◆'];

  function clampPos(pos) {
    var v = Math.round(Number(pos));
    if (!isFinite(v)) return -1;
    return Math.max(-1, Math.min(56, v));
  }
  /** Fractional grid coords [col,row] for a piece. */
  function gridPosFor(seat, pos, pieceIdx) {
    pos = clampPos(pos);
    var idx = ((pieceIdx % 4) + 4) % 4;
    if (pos < 0) { var s = BASE_SLOTS[seat][idx]; return [s[0], s[1]]; }
    if (pos <= 50) {
      var c = TRACK[(START_OFFSETS[seat] + pos) % 52];
      return [c[0], c[1]];
    }
    if (pos <= 55) { var h = HOME_COLS[seat][pos - 51]; return [h[0], h[1]]; }
    var jitters = [[-0.18,-0.34],[0.18,-0.34],[-0.18,0.34],[0.18,0.34]];
    var jx = jitters[idx][0], jz = jitters[idx][1];
    for (var i = 0; i < seat; i++) { var t = jx; jx = -jz; jz = t; }
    var o = FINISH_OFFSETS[seat];
    return [7 + o[0] + jx, 7 + o[1] + jz];
  }
  /** Absolute track square for a relative pos 0..50, else -1. */
  function absoluteSquare(seat, pos) {
    pos = clampPos(pos);
    if (pos < 0 || pos > 50) return -1;
    return (START_OFFSETS[seat] + pos) % 52;
  }
  function isSafeAbs(abs) { return SAFE_ABS.indexOf(abs) !== -1; }

  /*
   * Stacking: pieces sharing a cell fan out in a small pattern so
   * every token stays visible/tappable. Returns map "seat:idx" ->
   * [dx,dy] in cell units. Base/finished pieces already have their
   * own slots, so only track/home-column cells stack.
   */
  var STACK_PATTERNS = {
    1: [[0, 0]],
    2: [[-0.19, 0], [0.19, 0]],
    3: [[-0.2, -0.14], [0.2, -0.14], [0, 0.2]],
    4: [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]]
  };
  function stackOffsets(pieces) {
    var cells = {};
    var out = {};
    for (var seat = 0; seat < 4; seat++) {
      var row = (pieces && pieces[seat]) || [];
      for (var idx = 0; idx < row.length; idx++) {
        var pos = clampPos(row[idx]);
        if (pos < 0 || pos === 56) { out[seat + ':' + idx] = [0, 0]; continue; }
        var g = gridPosFor(seat, pos, idx);
        var key = g[0] + ',' + g[1];
        if (!cells[key]) cells[key] = [];
        cells[key].push(seat + ':' + idx);
      }
    }
    Object.keys(cells).forEach(function (key) {
      var group = cells[key];
      var pattern = STACK_PATTERNS[Math.min(4, group.length)] ||
        STACK_PATTERNS[4];
      group.forEach(function (id, i) {
        out[id] = pattern[i % pattern.length].slice();
      });
    });
    return out;
  }
  /** Token scale for a stack size (1 = full cell token). */
  function stackScale(count) {
    if (count <= 1) return 1;
    if (count === 2) return 0.78;
    return 0.66;
  }
  function stackCounts(pieces) {
    var cells = {};
    var out = {};
    for (var seat = 0; seat < 4; seat++) {
      var row = (pieces && pieces[seat]) || [];
      for (var idx = 0; idx < row.length; idx++) {
        var pos = clampPos(row[idx]);
        if (pos < 0 || pos === 56) { out[seat + ':' + idx] = 1; continue; }
        var g = gridPosFor(seat, pos, idx);
        var key = g[0] + ',' + g[1];
        if (!cells[key]) cells[key] = [];
        cells[key].push(seat + ':' + idx);
      }
    }
    Object.keys(cells).forEach(function (key) {
      cells[key].forEach(function (id) { out[id] = cells[key].length; });
    });
    return out;
  }

  /*
   * Hit test in fractional grid coords. Highlighted pieces win ties
   * (they are the tappable ones); radius is generous (0.62 cell) so
   * thumbs on small phones still land. Returns {seat, piece} | null.
   */
  function hitTest(pieces, gx, gy, highlightSet, radius) {
    var offsets = stackOffsets(pieces);
    var best = null;
    var bestScore = Infinity;
    for (var seat = 0; seat < 4; seat++) {
      var row = (pieces && pieces[seat]) || [];
      for (var idx = 0; idx < row.length; idx++) {
        var g = gridPosFor(seat, row[idx], idx);
        var off = offsets[seat + ':' + idx] || [0, 0];
        var dx = gx - (g[0] + off[0]);
        var dy = gy - (g[1] + off[1]);
        var dist = Math.sqrt(dx * dx + dy * dy);
        var highlighted = !!(highlightSet &&
          highlightSet.has && highlightSet.has(seat * 4 + idx));
        var score = dist - (highlighted ? 0.35 : 0);
        if (dist <= (radius || 0.62) && score < bestScore) {
          bestScore = score;
          best = { seat: seat, piece: idx };
        }
      }
    }
    return best;
  }

  /*
   * Tap correction: nearest HIGHLIGHTED (legal) piece within a
   * generous radius, ignoring non-movable pieces in between. A
   * thumb that lands near the right pawn still moves it; a tap far
   * from every legal pawn returns null so the UI can shake/highlight
   * instead of erroring.
   */
  function nearestLegalTap(pieces, gx, gy, highlightSet, radius) {
    var offsets = stackOffsets(pieces);
    var best = null;
    var bestDist = Infinity;
    var limit = radius || 0.9;
    for (var seat = 0; seat < 4; seat++) {
      var row = (pieces && pieces[seat]) || [];
      for (var idx = 0; idx < row.length; idx++) {
        if (!highlightSet || !highlightSet.has ||
            !highlightSet.has(seat * 4 + idx)) continue;
        var g = gridPosFor(seat, row[idx], idx);
        var off = offsets[seat + ':' + idx] || [0, 0];
        var dx = gx - (g[0] + off[0]);
        var dy = gy - (g[1] + off[1]);
        var dist = Math.sqrt(dx * dx + dy * dy);
        if (dist <= limit && dist < bestDist) {
          bestDist = dist;
          best = { seat: seat, piece: idx, distance: dist };
        }
      }
    }
    return best;
  }

  return {
    START_OFFSETS: START_OFFSETS, TRACK: TRACK, HOME_COLS: HOME_COLS,
    BASE_SLOTS: BASE_SLOTS, BASE_CENTERS: BASE_CENTERS,
    BASE_ORIGINS: BASE_ORIGINS, FINISH_OFFSETS: FINISH_OFFSETS,
    SAFE_ABS: SAFE_ABS, STAR_ABS: STAR_ABS,
    SEAT_HEX: SEAT_HEX, SEAT_LIGHT: SEAT_LIGHT, SEAT_DARK: SEAT_DARK,
    SEAT_SYMBOLS: SEAT_SYMBOLS,
    clampPos: clampPos, gridPosFor: gridPosFor,
    absoluteSquare: absoluteSquare, isSafeAbs: isSafeAbs,
    stackOffsets: stackOffsets, stackCounts: stackCounts,
    stackScale: stackScale, hitTest: hitTest,
    nearestLegalTap: nearestLegalTap
  };
});
