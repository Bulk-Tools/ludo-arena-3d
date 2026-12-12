/*
 * bot.js — heuristic Ludo bot for Ludo Arena 3D.
 *
 * No DOM, no Firebase, no dependencies. Runs in Node (require) and in the
 * browser (window.LudoBot, using window.LudoRules).
 *
 * chooseMove(pieces, seat, dice, legalMoves, rng, difficulty, options)
 * -> one of legalMoves. difficulty: 'easy' | 'normal' (default) | 'hard'.
 * options.teamMode (2v2): threats come only from the enemy team, team
 * blockades protect, and moves that protect/help the teammate score
 * higher. `seat` is the moving (effective) seat; when a finished
 * teammate is controlling, options.controllerSeat names the roller.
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
    var row = pieces[seat] || [];
    for (var i = 0; i < row.length; i++) {
      if (row[i] === pos) n++;
    }
    return n;
  }

  /* Pieces of seat's side (own + teammate in 2v2) on absolute square. */
  function sideCountOnAbs(pieces, seat, abs, options) {
    var side = options && options.teamMode && Rules.TEAMS
      ? Rules.TEAMS[Rules.teamOfSeat(seat)] : [seat];
    var n = 0;
    side.forEach(function (s) {
      (pieces[s] || []).forEach(function (pos) {
        if (absSquare(s, pos) === abs) n++;
      });
    });
    return n;
  }

  /*
   * How many opponent pieces on the main track are 1..6 squares behind
   * absolute square `abs` — i.e. could capture a lone piece sitting on
   * `abs` with a single roll. Opponents in base, in their home column,
   * or finished cannot capture and are ignored. (A piece leaving base
   * lands on its own safe start square, so it never captures either.)
   */
  function threatsBehind(pieces, seat, abs, options) {
    var threats = 0;
    var enemies = Rules.enemySeats
      ? Rules.enemySeats(seat, options) : [0, 1, 2, 3];
    for (var e = 0; e < enemies.length; e++) {
      var s = enemies[e];
      if (s === seat) continue;
      var orow = pieces[s] || [];
      for (var i = 0; i < orow.length; i++) {
        var oppAbs = absSquare(s, orow[i]);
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
  function scoreMove(pieces, seat, move, hard, options) {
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
        var landingThreats = threatsBehind(pieces, seat, landingAbs, options);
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
      var stackHere = sideCountOnAbs(pieces, seat, fromAbs, options);
      if (stackHere === 1 && !isSafeAbs(fromAbs) &&
          threatsBehind(pieces, seat, fromAbs, options) > 0) {
        score += 42 + from * 0.4;
      }
      // Avoid breaking your own blockade: moving one piece out of an
      // exact pair leaves the other exposed and opens the road. (With
      // 3+ stacked, a blockade remains behind, so no penalty.)
      if (stackHere === 2) {
        score -= 26;
      }
    }

    if (options && options.teamMode && Rules.teammateSeat) {
      var mate = Rules.teammateSeat(seat);
      // Protect the teammate: capturing an enemy that threatens a lone
      // teammate piece, or landing beside the teammate to form a team
      // blockade, both keep the team alive.
      if (move.captures.length > 0) {
        (pieces[mate] || []).forEach(function (pos) {
          var mateAbs = absSquare(mate, pos);
          if (mateAbs === null || isSafeAbs(mateAbs)) return;
          if (sideCountOnAbs(pieces, mate, mateAbs, options) !== 1) return;
          move.captures.forEach(function (cap) {
            var capAbs = absSquare(cap.seat, pieces[cap.seat][cap.piece]);
            var behind = (mateAbs - capAbs + 52) % 52;
            if (behind >= 1 && behind <= 6) score += 35;
          });
        });
      }
      if (to <= 50 && move.formsBlockade &&
          sideCountOnAbs(pieces, seat, absSquare(seat, to), options) >= 1 &&
          ownCountAt(pieces, seat, to) === 0) {
        score += 18; // joining the teammate: team blockade
      }
      // A finished teammate controlling our pieces: value finishing and
      // captures even more — the team needs BOTH seats home.
      if (options.controllerSeat != null &&
          options.controllerSeat !== seat) {
        if (move.reachesHome) score += 25;
        if (move.captures.length > 0) score += 15;
      }
    }

    if (hard) {
      // Endgame race: pushing home-column pieces and finishing matters
      // more; also get pieces out of base early instead of racing one.
      if (to >= 51) score += 18;
      if (move.leavesBase) {
        var inBase = 0;
        var myRow = pieces[seat] || [];
        for (var b = 0; b < myRow.length; b++) if (myRow[b] === -1) inBase++;
        if (inBase >= 2) score += 16;
      }
      // A capture that also lands safe/blockade is a double win.
      if (move.captures.length > 0 && (move.formsBlockade ||
          (to <= 50 && isSafeAbs(absSquare(seat, to))))) score += 20;
    }

    return score;
  }

  function chooseMove(pieces, seat, dice, legalMoves, rng, difficulty, options) {
    if (!legalMoves || legalMoves.length === 0) return null;
    var random = typeof rng === 'function' ? rng : Math.random;
    if (difficulty === 'easy' && random() < 0.75) {
      // Easy bots play almost at random and often miss captures.
      return legalMoves[Math.floor(random() * legalMoves.length) % legalMoves.length];
    }
    var hard = difficulty === 'hard';

    var best = null;
    var bestScore = -Infinity;
    for (var i = 0; i < legalMoves.length; i++) {
      // Small random jitter so bots are not perfectly predictable. It is
      // far smaller than any tactical bonus, so it only breaks near-ties.
      var score = scoreMove(pieces, seat, legalMoves[i], hard, options) + random() * (hard ? 0.5 : 4);
      if (score > bestScore) {
        bestScore = score;
        best = legalMoves[i];
      }
    }
    return best;
  }

  return { chooseMove: chooseMove };
});
