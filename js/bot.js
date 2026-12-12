/*
 * bot.js — heuristic Ludo bot for Ludo Arena 3D.
 *
 * No DOM, no Firebase, no dependencies. Runs in Node (require) and in the
 * browser (window.LudoBot, using window.LudoRules).
 *
 * chooseMove(pieces, seat, dice, legalMoves, rng) -> one of legalMoves,
 * or null if legalMoves is empty. `rng` is an optional function returning
 * [0, 1); Math.random is used when it is not supplied.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ludo-rules.js'));
  } else {
    root.LudoBot = factory(root.LudoRules);
  }
})(typeof self !== 'undefined' ? self : this, function (Rules) {
  'use strict';

  var absSquare = Rules.absSquare;
  var isSafeAbs = Rules.isSafeAbs;

  /* How many of `seat`'s own pieces sit at relative position `pos`. */
  function ownCountAt(pieces, seat, pos) {
    var n = 0;
    for (var i = 0; i < 4; i++) {
      if (pieces[seat][i] === pos) n++;
    }
    return n;
  }

  /*
   * How many opponent pieces on the main track are 1..6 squares behind
   * absolute square `abs` — i.e. could capture a lone piece sitting on
   * `abs` with a single roll. Opponents in base, in their home column,
   * or finished cannot capture and are ignored. (A piece leaving base
   * lands on its own safe start square, so it never captures either.)
   */
  function threatsBehind(pieces, seat, abs) {
    var threats = 0;
    for (var s = 0; s < 4; s++) {
      if (s === seat) continue;
      for (var i = 0; i < 4; i++) {
        var oppAbs = absSquare(s, pieces[s][i]);
        if (oppAbs === null) continue;
        var behind = (abs - oppAbs + 52) % 52;
        if (behind >= 1 && behind <= 6) threats++;
      }
    }
    return threats;
  }

  /*
   * Score one legal move. Rough priority order:
   *   capture (scaled by the victim's progress)
   *   > reach home
   *   > leave base
   *   > escape danger / form a blockade / land safe / enter home column
   *   > plain progress,
   * with penalties for landing in danger and for breaking a blockade.
   */
  function scoreMove(pieces, seat, move) {
    var score = 0;
    var from = move.from;
    var to = move.to;

    // General progress: prefer advancing pieces that are further along,
    // but only weakly, so tactical bonuses dominate.
    score += to * 0.6;

    // Capture is the best move; capturing a piece that has travelled
    // further is worth more (it loses more progress).
    if (move.captures.length > 0) {
      score += 100;
      move.captures.forEach(function (cap) {
        score += pieces[cap.seat][cap.piece] * 1.5;
      });
    }

    if (move.reachesHome) score += 90;
    if (move.leavesBase) score += 65;

    // Landing square quality.
    if (to >= 51 && to <= 55) {
      score += 22; // home column: private and safe
    } else if (to <= 50) {
      var landingAbs = absSquare(seat, to);
      var landingSafe = isSafeAbs(landingAbs);
      if (landingSafe) score += 25;
      if (move.formsBlockade) score += 30;
      // Avoid landing where an opponent can capture next roll, unless
      // the square is safe or the move forms a blockade (both immune).
      if (!landingSafe && !move.formsBlockade) {
        var landingThreats = threatsBehind(pieces, seat, landingAbs);
        if (landingThreats > 0) {
          score -= 30 + Math.min(landingThreats - 1, 3) * 8 + to * 0.25;
        }
      }
    }

    // Escaping danger: a lone piece on a non-safe square with an
    // opponent 1..6 squares behind is about to be captured. Moving it
    // (anywhere legal) is urgent, more so the further it has travelled.
    // A piece in a blockade of 2+ cannot be captured, so it is not in
    // danger; instead, breaking that blockade is penalised below.
    if (from >= 0 && from <= 50) {
      var fromAbs = absSquare(seat, from);
      var stackHere = ownCountAt(pieces, seat, from);
      if (stackHere === 1 && !isSafeAbs(fromAbs) &&
          threatsBehind(pieces, seat, fromAbs) > 0) {
        score += 42 + from * 0.4;
      }
      // Avoid breaking your own blockade: moving one piece out of an
      // exact pair leaves the other exposed and opens the road. (With
      // 3+ stacked, a blockade remains behind, so no penalty.)
      if (stackHere === 2) {
        score -= 26;
      }
    }

    return score;
  }

  function chooseMove(pieces, seat, dice, legalMoves, rng) {
    if (!legalMoves || legalMoves.length === 0) return null;
    var random = typeof rng === 'function' ? rng : Math.random;

    var best = null;
    var bestScore = -Infinity;
    for (var i = 0; i < legalMoves.length; i++) {
      // Small random jitter so bots are not perfectly predictable. It is
      // far smaller than any tactical bonus, so it only breaks near-ties.
      var score = scoreMove(pieces, seat, legalMoves[i]) + random() * 4;
      if (score > bestScore) {
        bestScore = score;
        best = legalMoves[i];
      }
    }
    return best;
  }

  return { chooseMove: chooseMove };
});
