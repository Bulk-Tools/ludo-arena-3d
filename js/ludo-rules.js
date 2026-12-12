/*
 * ludo-rules.js — pure game-logic core for Ludo Arena 3D.
 *
 * No DOM, no Firebase, no dependencies. Runs in Node (require) and in the
 * browser (window.LudoRules).
 *
 * Encoding (fixed):
 *   Seats/colors: 0 Red, 1 Green, 2 Yellow, 3 Blue.
 *   START_OFFSETS = [0, 13, 26, 39].
 *   pieces = [[4 ints] x 4]. Piece position:
 *     -1      = base
 *     0..50   = main track, relative to own start
 *               (absolute square = (START_OFFSETS[seat] + pos) % 52)
 *     51..55  = home column (private to that color)
 *     56      = finished
 *   Safe absolute squares: [0, 8, 13, 21, 26, 34, 39, 47]
 *   (the 4 start squares + 4 star squares). No capture on safe squares.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LudoRules = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var COLORS = ['Red', 'Green', 'Yellow', 'Blue'];
  var START_OFFSETS = [0, 13, 26, 39];
  var SAFE_ABS = [0, 8, 13, 21, 26, 34, 39, 47];

  var SAFE_SET = {};
  SAFE_ABS.forEach(function (abs) { SAFE_SET[abs] = true; });

  /* Absolute main-track square (0..51) for a relative position, or null
   * when the position is not on the main track (base / home / finished). */
  function absSquare(seat, pos) {
    if (pos < 0 || pos > 50) return null;
    return (START_OFFSETS[seat] + pos) % 52;
  }

  function isSafeAbs(abs) {
    return SAFE_SET[abs] === true;
  }

  /*
   * For every opponent color, how many of its pieces sit on absolute
   * square `abs`, and which piece indices they are.
   * Returns an array indexed by seat: { count, pieceIndices }.
   * The mover's own seat entry is left as count 0.
   */
  /*
   * Options (all optional; defaults are the standard game):
   *   exactFinish: true (default) — overshoot cannot move.
   *                false — overshoot bounces back from 56.
   *   captureBonus: true (default) — capture earns another roll.
   *   sixBonus: true (default) — rolling 6 earns another roll.
   * Pieces rows may hold 2, 3 or 4 pieces (quick games).
   */
  function normalizeOptions(options) {
    var o = options || {};
    return {
      exactFinish: o.exactFinish !== false,
      captureBonus: o.captureBonus !== false,
      sixBonus: o.sixBonus !== false
    };
  }

  function rowLength(pieces, seat) {
    return pieces && pieces[seat] ? pieces[seat].length : 0;
  }

  function opponentsOnAbs(pieces, seat, abs) {
    var result = [];
    for (var s = 0; s < 4; s++) {
      result.push({ count: 0, pieceIndices: [] });
      if (s === seat) continue;
      for (var i = 0; i < rowLength(pieces, s); i++) {
        if (absSquare(s, pieces[s][i]) === abs) {
          result[s].count++;
          result[s].pieceIndices.push(i);
        }
      }
    }
    return result;
  }

  /* True if some opponent color has a blockade (2+ pieces) on `abs`. */
  function opponentBlockadeOnAbs(pieces, seat, abs) {
    var onSquare = opponentsOnAbs(pieces, seat, abs);
    for (var s = 0; s < 4; s++) {
      if (onSquare[s].count >= 2) return true;
    }
    return false;
  }

  /* How many of the mover's own pieces (excluding `excludePiece`) are at
   * relative position `pos`. For main-track positions, equal relative
   * positions mean the same absolute square, since they share a seat. */
  function ownCountAt(pieces, seat, pos, excludePiece) {
    var n = 0;
    for (var i = 0; i < rowLength(pieces, seat); i++) {
      if (i === excludePiece) continue;
      if (pieces[seat][i] === pos) n++;
    }
    return n;
  }

  /*
   * All legal moves for `seat` rolling `dice`.
   * Each move: { piece, from, to, captures: [{seat, piece}],
   *              leavesBase, reachesHome, formsBlockade }.
   */
  function legalMoves(pieces, seat, dice, options) {
    var opts = normalizeOptions(options);
    var moves = [];
    if (!Number.isInteger(dice) || dice < 1 || dice > 6) return moves;

    for (var piece = 0; piece < rowLength(pieces, seat); piece++) {
      var from = pieces[seat][piece];
      if (from === 56) continue; // already finished

      if (from === -1) {
        // Leaving base: only on a 6, landing on the start square (pos 0).
        if (dice !== 6) continue;
        var startAbs = START_OFFSETS[seat];
        // An opponent blockade on the start square bars entry. A single
        // opponent piece there is fine: start squares are safe, so the
        // pieces coexist and nothing is captured.
        if (opponentBlockadeOnAbs(pieces, seat, startAbs)) continue;
        moves.push({
          piece: piece,
          from: -1,
          to: 0,
          captures: [],
          leavesBase: true,
          reachesHome: false,
          formsBlockade: ownCountAt(pieces, seat, 0, piece) + 1 >= 2
        });
        continue;
      }

      var to = from + dice;
      var bounced = false;
      if (to > 56) {
        if (opts.exactFinish) continue; // exact roll needed to finish
        // Bounce-back: overshoot reflects off 56 (59 -> 53, etc.).
        to = 112 - to;
        bounced = true;
        if (to < 0) continue;
      }

      // Blockade check: an opponent blockade (2+ pieces of one color on
      // one main-track square) can neither be passed over nor landed on.
      // Only stepped-onto positions that map to absolute squares count;
      // the home column (51..55) and 56 are private, with no blocking.
      // A bounced move steps up to 56 then back down; the return leg is
      // inside the private home column, so only the forward leg is checked.
      var blocked = false;
      var forwardTo = bounced ? 56 : to;
      for (var step = from + 1; step <= forwardTo && step <= 50; step++) {
        if (opponentBlockadeOnAbs(pieces, seat, absSquare(seat, step))) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;

      // Capture check: landing on a non-safe main-track square captures
      // every opponent piece there whose color has exactly 1 piece on
      // the square. (A color with 2+ there is a blockade, and the move
      // was already ruled illegal above, so it can never be captured.)
      // Landing on a safe square captures nothing.
      var captures = [];
      if (to <= 50) {
        var landingAbs = absSquare(seat, to);
        if (!isSafeAbs(landingAbs)) {
          var onSquare = opponentsOnAbs(pieces, seat, landingAbs);
          for (var s = 0; s < 4; s++) {
            if (onSquare[s].count === 1) {
              captures.push({ seat: s, piece: onSquare[s].pieceIndices[0] });
            }
          }
        }
      }

      moves.push({
        piece: piece,
        from: from,
        to: to,
        captures: captures,
        leavesBase: false,
        reachesHome: to === 56,
        formsBlockade: to <= 50 && ownCountAt(pieces, seat, to, piece) + 1 >= 2
      });
    }
    return moves;
  }

  /*
   * Apply a move, returning a NEW pieces array (deep copy). The input is
   * never mutated. Captured pieces are sent back to base (-1).
   */
  function applyMove(pieces, seat, move) {
    var next = pieces.map(function (row) { return row.slice(); });
    next[seat][move.piece] = move.to;
    move.captures.forEach(function (cap) {
      next[cap.seat][cap.piece] = -1;
    });
    return next;
  }

  function hasLegalMove(pieces, seat, dice, options) {
    return legalMoves(pieces, seat, dice, options).length > 0;
  }

  /*
   * Rolling a 6, capturing, or reaching home earns another roll
   * (each can be switched off by room options; reaching home always
   * earns it). `move` may be null (e.g. a 6 with no legal move still
   * earns the extra roll when sixBonus is on).
   */
  function extraTurnEarned(dice, move, options) {
    var opts = normalizeOptions(options);
    if (dice === 6 && opts.sixBonus) return true;
    if (!move) return false;
    if (move.reachesHome) return true;
    return opts.captureBonus && move.captures.length > 0;
  }

  function finishedCount(pieces, seat) {
    var n = 0;
    for (var i = 0; i < rowLength(pieces, seat); i++) {
      if (pieces[seat][i] === 56) n++;
    }
    return n;
  }

  function isWinner(pieces, seat) {
    var total = rowLength(pieces, seat);
    return total > 0 && finishedCount(pieces, seat) === total;
  }

  /*
   * Positions stepped onto while moving from `from` to `to`, for
   * animation. Leaving base (-1 -> 0) gives [0]; 10 -> 16 gives
   * [11, 12, 13, 14, 15, 16].
   */
  function pathPositions(from, to) {
    var path = [];
    for (var p = Math.max(from, -1) + 1; p <= to; p++) {
      path.push(p);
    }
    return path;
  }

  return {
    COLORS: COLORS,
    START_OFFSETS: START_OFFSETS,
    SAFE_ABS: SAFE_ABS,
    absSquare: absSquare,
    isSafeAbs: isSafeAbs,
    legalMoves: legalMoves,
    applyMove: applyMove,
    hasLegalMove: hasLegalMove,
    extraTurnEarned: extraTurnEarned,
    normalizeOptions: normalizeOptions,
    isWinner: isWinner,
    finishedCount: finishedCount,
    pathPositions: pathPositions
  };
});
