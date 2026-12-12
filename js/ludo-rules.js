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
 *
 * 2v2 team mode (options.teamMode, v2.7.0): opposite seats are teammates
 * (Red+Yellow = team 0, Green+Blue = team 1). Teammates can never capture
 * each other and never block each other: two or more pieces of one TEAM on
 * a square form a blockade against the opposing team (cannot be passed,
 * landed on, or captured), while teammates may pass and land freely.
 * A team wins only when BOTH teammates have finished every piece. Once a
 * seat has finished all its pieces, that seat's turns roll for and move
 * the teammate's pieces (see effectiveSeat) until the team wins.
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
   *   teamMode: false (default) — 2v2 teams (see header).
   * Pieces rows may hold 2, 3 or 4 pieces (quick games).
   */
  function normalizeOptions(options) {
    var o = options || {};
    return {
      exactFinish: o.exactFinish !== false,
      captureBonus: o.captureBonus !== false,
      sixBonus: o.sixBonus !== false,
      teamMode: o.teamMode === true
    };
  }

  var TEAMS = [[0, 2], [1, 3]];
  function teamOfSeat(seat) { return seat % 2; }
  function teammateSeat(seat) { return (seat + 2) % 4; }
  function isTeamMode(options) { return normalizeOptions(options).teamMode; }
  /* Enemy seats for `seat`: in team mode the opposing team only (the
   * teammate is never an opponent); otherwise every other seat. */
  function enemySeats(seat, options) {
    if (isTeamMode(options)) return TEAMS[1 - teamOfSeat(seat)].slice();
    return [0, 1, 2, 3].filter(function (x) { return x !== seat; });
  }
  function isTeammate(a, b, options) {
    return isTeamMode(options) && a !== b && teamOfSeat(a) === teamOfSeat(b);
  }

  function rowLength(pieces, seat) {
    return pieces && pieces[seat] ? pieces[seat].length : 0;
  }

  function opponentsOnAbs(pieces, seat, abs, options) {
    var enemies = enemySeats(seat, options);
    var result = [];
    for (var s = 0; s < 4; s++) {
      result.push({ count: 0, pieceIndices: [] });
      if (enemies.indexOf(s) === -1) continue;
      for (var i = 0; i < rowLength(pieces, s); i++) {
        if (absSquare(s, pieces[s][i]) === abs) {
          result[s].count++;
          result[s].pieceIndices.push(i);
        }
      }
    }
    return result;
  }

  /*
   * True if a blockade bars `seat` from `abs`. Solo: 2+ pieces of one
   * opponent color. Team mode: 2+ pieces of the opposing TEAM in total
   * (one from each enemy colour already blockades); the teammate's
   * pieces never block.
   */
  function opponentBlockadeOnAbs(pieces, seat, abs, options) {
    var onSquare = opponentsOnAbs(pieces, seat, abs, options);
    if (isTeamMode(options)) {
      var total = 0;
      enemySeats(seat, options).forEach(function (s) {
        total += onSquare[s].count;
      });
      return total >= 2;
    }
    for (var s = 0; s < 4; s++) {
      if (onSquare[s].count >= 2) return true;
    }
    return false;
  }

  /* Pieces of `seat`'s side (own + teammate in team mode) on `abs`,
   * excluding one piece of `seat` itself. */
  function sideCountOnAbs(pieces, seat, abs, options, excludePiece) {
    var n = 0;
    var side = isTeamMode(options) ? TEAMS[teamOfSeat(seat)] : [seat];
    side.forEach(function (s) {
      for (var i = 0; i < rowLength(pieces, s); i++) {
        if (s === seat && i === excludePiece) continue;
        if (absSquare(s, pieces[s][i]) === abs) n++;
      }
    });
    return n;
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
        if (opponentBlockadeOnAbs(pieces, seat, startAbs, opts)) continue;
        moves.push({
          seat: seat,
          piece: piece,
          from: -1,
          to: 0,
          captures: [],
          leavesBase: true,
          reachesHome: false,
          formsBlockade: sideCountOnAbs(pieces, seat, startAbs, opts, piece) + 1 >= 2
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
        if (opponentBlockadeOnAbs(pieces, seat, absSquare(seat, step), opts)) {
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
          var onSquare = opponentsOnAbs(pieces, seat, landingAbs, opts);
          if (opts.teamMode) {
            // Enemy team total >= 2 is a blockade (already illegal), so
            // a capture is possible only against a lone enemy piece.
            // The teammate is never in onSquare (enemySeats excludes it).
            var enemyTotal = 0;
            enemySeats(seat, opts).forEach(function (s) {
              enemyTotal += onSquare[s].count;
            });
            if (enemyTotal === 1) {
              enemySeats(seat, opts).forEach(function (s) {
                if (onSquare[s].count === 1) {
                  captures.push({ seat: s, piece: onSquare[s].pieceIndices[0] });
                }
              });
            }
          } else {
            for (var s = 0; s < 4; s++) {
              if (onSquare[s].count === 1) {
                captures.push({ seat: s, piece: onSquare[s].pieceIndices[0] });
              }
            }
          }
        }
      }

      moves.push({
        seat: seat,
        piece: piece,
        from: from,
        to: to,
        captures: captures,
        leavesBase: false,
        reachesHome: to === 56,
        formsBlockade: to <= 50 &&
          sideCountOnAbs(pieces, seat, absSquare(seat, to), opts, piece) + 1 >= 2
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
  /* A seat that has brought every piece home (team mode: the team
   * still needs the teammate home too). */
  function seatFinished(pieces, seat) { return isWinner(pieces, seat); }
  function teamFinished(pieces, team) {
    return TEAMS[team].every(function (s) { return isWinner(pieces, s); });
  }
  /* Winning team 0|1 in team mode, else null. Solo games: null. */
  function winningTeam(pieces, options) {
    if (!isTeamMode(options)) return null;
    if (teamFinished(pieces, 0)) return 0;
    if (teamFinished(pieces, 1)) return 1;
    return null;
  }
  /*
   * Whose pieces move on `turnSeat`'s turn. Solo: the turn seat.
   * Team mode: once the turn seat has finished every piece, its turns
   * roll for and move the teammate's pieces (the controller is still
   * the turn seat's player/bot). If the teammate has also finished the
   * team has already won, so this never has to choose further.
   */
  function effectiveSeat(pieces, turnSeat, options) {
    if (!isTeamMode(options)) return turnSeat;
    if (seatFinished(pieces, turnSeat) &&
        !seatFinished(pieces, teammateSeat(turnSeat))) {
      return teammateSeat(turnSeat);
    }
    return turnSeat;
  }
  /* Legal moves for a turn slot, honouring finished-seat control. */
  function legalMovesForTurn(pieces, turnSeat, dice, options) {
    return legalMoves(pieces, effectiveSeat(pieces, turnSeat, options),
      dice, options);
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
    TEAMS: TEAMS,
    teamOfSeat: teamOfSeat,
    teammateSeat: teammateSeat,
    isTeamMode: isTeamMode,
    enemySeats: enemySeats,
    isTeammate: isTeammate,
    seatFinished: seatFinished,
    teamFinished: teamFinished,
    winningTeam: winningTeam,
    effectiveSeat: effectiveSeat,
    legalMovesForTurn: legalMovesForTurn,
    pathPositions: pathPositions
  };
});
