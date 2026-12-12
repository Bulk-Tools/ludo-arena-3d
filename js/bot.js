/*
 * bot.js — Ludo bot for Ludo Arena 3D (Milestone 8 advanced AI).
 *
 * Difficulty is decision quality, measured by tests/ai-benchmark:
 *   easy   — greedy with frequent mistakes (random / noisy picks)
 *   normal — the tactical heuristic below
 *   hard   — heuristic + 1-ply expectimax lookahead: position
 *            evaluation after the move, expected best enemy reply
 *            over all dice outcomes, extra-turn value, endgame
 *            exact-finish planning. No dice knowledge: future rolls
 *            are averaged uniformly, never peeked.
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
    // Hard re-weights the heuristic (tuned by seeded self-play
    // benchmark, tests/ai-benchmark.test.js): develop pieces early,
    // escape danger urgently, value safe squares/blockades, and do
    // not chase raw progress.
    function sw(key, dflt) {
      if (!hard) return dflt;
      var HW = { sProg: 0, sBase: 110, sDanger: 10, sEscape: 80,
        sBlock: 60, sSafe: 50 };
      return HW[key] != null ? HW[key] : dflt;
    }
    var score = 0;
    var from = move.from;
    var to = move.to;

    // General progress: prefer advancing pieces that are further along,
    // but only weakly, so tactical bonuses dominate.
    score += to * sw('sProg', 0.6);

    // Capture is the best move; capturing a piece that has travelled
    // further is worth more (it loses more progress).
    if (move.captures.length > 0) {
      score += sw('sCap', 100);
      move.captures.forEach(function (cap) {
        score += pieces[cap.seat][cap.piece] * sw('sCapScale', 1.5);
      });
    }

    if (move.reachesHome) score += sw('sHome', 90);
    if (move.leavesBase) score += sw('sBase', 65);

    // Landing square quality.
    if (to >= 51 && to <= 55) {
      score += sw('sHomeCol', 22); // home column: private and safe
    } else if (to <= 50) {
      var landingAbs = absSquare(seat, to);
      var landingSafe = isSafeAbs(landingAbs);
      if (landingSafe) score += sw('sSafe', 25);
      if (move.formsBlockade) score += sw('sBlock', 30);
      // Avoid landing where an opponent can capture next roll, unless
      // the square is safe or the move forms a blockade (both immune).
      if (!landingSafe && !move.formsBlockade) {
        var landingThreats = threatsBehind(pieces, seat, landingAbs, options);
        if (landingThreats > 0) {
          score -= sw('sDanger', 30) + Math.min(landingThreats - 1, 3) * 8 + to * sw('sDangerScale', 0.25);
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
        score += sw('sEscape', 42) + from * sw('sEscapeScale', 0.4);
      }
      // Avoid breaking your own blockade: moving one piece out of an
      // exact pair leaves the other exposed and opens the road. (With
      // 3+ stacked, a blockade remains behind, so no penalty.)
      if (stackHere === 2) {
        score -= sw('sBreak', 26);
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

  /* ------------------------------------------------ hard lookahead */
  function clonePieces(pieces) {
    return pieces.map(function (row) { return (row || []).slice(); });
  }
  function applyMove(pieces, seat, move) {
    var next = clonePieces(pieces);
    next[seat][move.piece] = move.to;
    (move.captures || []).forEach(function (cap) {
      next[cap.seat][cap.piece] = -1;
    });
    return next;
  }
  function pieceValue(pos) {
    if (pos < 0) return -8; // still in base: not developed
    if (pos >= 56) return 150;
    if (pos >= 51) return 80 + (pos - 51) * 11; // home column, near finish
    return 16 + pos * 1.1; // entering the track itself is valuable
  }
  /* Static evaluation from `seat`'s side: progress, safety, threats,
   * blockades, base development, endgame race. Enemy progress counts
   * against (team mode: both enemy seats; teammate counts for). */
  function evaluate(pieces, seat, options) {
    var team = options && options.teamMode && Rules.TEAMS;
    var mine = team ? Rules.TEAMS[Rules.teamOfSeat(seat)] : [seat];
    var enemies = Rules.enemySeats
      ? Rules.enemySeats(seat, options) : [0, 1, 2, 3];
    var total = 0;
    function sideScore(s, sign) {
      var row = pieces[s] || [];
      var inBase = 0;
      var finished = 0;
      for (var i = 0; i < row.length; i++) {
        var pos = row[i];
        total += sign * pieceValue(pos);
        if (pos === -1) inBase++;
        if (pos >= 56) finished++;
        if (pos >= 0 && pos <= 50) {
          var abs = absSquare(s, pos);
          var stack = sideCountOnAbs(pieces, s, abs, options);
          if (isSafeAbs(abs)) total += sign * 7;
          if (stack >= 2) total += sign * 9; // blockade member
          if (stack === 1 && !isSafeAbs(abs)) {
            // Expected capture loss: each threatening enemy piece
            // captures with probability ~1/6 on its next roll.
            var foes = sign > 0 ? enemies : mine;
            var threats = 0;
            foes.forEach(function (e) {
              (pieces[e] || []).forEach(function (ep) {
                var ea = absSquare(e, ep);
                if (ea === null) return;
                var behind = (abs - ea + 52) % 52;
                if (behind >= 1 && behind <= 6) threats++;
              });
            });
            if (threats > 0) {
              total -= sign * Math.min(threats, 3) * (6 + pos * 0.35);
            }
          }
        }
      }
      // Development: pieces still in base late are a liability;
      // finished pieces compound (extra control in 2v2).
      total -= sign * inBase * 4;
      total += sign * finished * finished * 6;
    }
    mine.forEach(function (s) { sideScore(s, 1); });
    enemies.forEach(function (s) {
      if (mine.indexOf(s) === -1) sideScore(s, -0.92);
    });
    return total;
  }
  /* Expected position swing of the best move `mover` can make on a
   * fresh roll, from `seat`'s perspective (uniform over dice 1..6 —
   * no knowledge of the actual next roll). True 1-ply expectimax:
   * for each dice outcome the mover picks the move maximising their
   * own evaluation; we average the resulting swing. */
  function expectedSwing(pieces, seat, mover, options) {
    var before = evaluate(pieces, seat, options);
    var sum = 0;
    for (var d = 1; d <= 6; d++) {
      var legal = Rules.legalMovesForTurn
        ? Rules.legalMovesForTurn(pieces, mover, d, options)
        : Rules.legalMoves(pieces, mover, d, options);
      if (!legal || !legal.length) continue;
      var bestForMover = -Infinity;
      var swing = 0;
      legal.forEach(function (m) {
        var effSeat = m.seat != null ? m.seat : mover;
        var after = applyMove(pieces, effSeat, m);
        var moverGain = evaluate(after, mover, options) -
          evaluate(pieces, mover, options);
        if (moverGain > bestForMover) {
          bestForMover = moverGain;
          swing = evaluate(after, seat, options) - before;
        }
      });
      sum += swing;
    }
    return sum / 6;
  }
  function hardScore(pieces, seat, dice, move, options) {
    var base = scoreMove(pieces, seat, move, true, options);
    var after = applyMove(pieces, seat, move);
    var gain = evaluate(after, seat, options) -
      evaluate(pieces, seat, options);
    // Endgame exact-finish planning: pieces in exact-finish range
    // next turn are precious; keep several in range.
    var finishChances = 0;
    (after[seat] || []).forEach(function (pos) {
      if (pos >= 50 && pos <= 55) finishChances++;
    });
    // Hard-only tactical features the normal heuristic ignores.
    var feat = 0;
    if (move.to >= 0 && move.to <= 50) {
      var landAbs = absSquare(seat, move.to);
      // Chase: landing 1..6 behind a lone enemy threatens a capture
      // next roll.
      var foes = Rules.enemySeats ? Rules.enemySeats(seat, options) : [];
      foes.forEach(function (e) {
        (pieces[e] || []).forEach(function (ep) {
          var ea = absSquare(e, ep);
          if (ea === null || isSafeAbs(ea)) return;
          var ahead = (ea - landAbs + 52) % 52;
          if (ahead >= 1 && ahead <= 6) feat += 15;
        });
      });
      if (!isSafeAbs(landAbs) && !move.formsBlockade &&
          threatsBehind(pieces, seat, landAbs, options) > 0) {
        feat -= 30;
      }
    }
    if (move.from >= 0 && move.from <= 50 &&
        isSafeAbs(absSquare(seat, move.from)) && !move.captures.length) {
      feat -= 20; // leaving a safe square
    }
    if (move.to >= 40 && move.to <= 55) {
      feat += 25 * (move.to - 40) / 15;
    }
    
    if (move.from >= 0 && move.from <= 50 &&
        sideCountOnAbs(pieces, seat, absSquare(seat, move.from),
          options) === 2) {
      feat -= 0; // breaking a blockade
    }
    if (move.to >= 51 && move.to <= 55) {
      feat += 25;
    }
    (move.captures || []).forEach(function (cap) {
      feat += pieces[cap.seat][cap.piece] * 1.2;
    });
    var score = base +
      gain * 0.5 + finishChances * 3 + feat;
    var bonus = dice === 6 || (move.captures && move.captures.length > 0) ||
      move.reachesHome;
    if (bonus && !(options && options.noBonuses)) {
      // Extra turn: value the follow-up move we will get.
      score += expectedSwing(after, seat, seat, options) *
        0.5;
    } else {
      // Enemy reply: expected swing of their best response.
      var enemies = Rules.enemySeats
        ? Rules.enemySeats(seat, options) : [];
      var total = 0;
      var active = 0;
      enemies.forEach(function (e) {
        var row = after[e] || [];
        if (!row.length || row.every(function (pos) { return pos >= 56; })) {
          return;
        }
        total += expectedSwing(after, seat, e, options);
        active++;
      });
      if (active) {
        score += (total / active) * 0.5;
      }
    }
    return score;
  }

  function chooseMove(pieces, seat, dice, legalMoves, rng, difficulty, options) {
    if (!legalMoves || legalMoves.length === 0) return null;
    var random = typeof rng === 'function' ? rng : Math.random;
    if (difficulty === 'easy' && random() < 0.55) {
      // Easy bots often play at random and miss captures/safety.
      return legalMoves[Math.floor(random() * legalMoves.length) % legalMoves.length];
    }
    var hard = difficulty === 'hard';
    var easy = difficulty === 'easy';

    var best = null;
    var bestScore = -Infinity;
    for (var i = 0; i < legalMoves.length; i++) {
      // Jitter: hard near-deterministic, normal casual, easy noisy
      // enough to pick greedy-but-wrong moves regularly.
      var score = (hard
        ? hardScore(pieces, seat, dice, legalMoves[i], options)
        : scoreMove(pieces, seat, legalMoves[i], false, options)) +
        random() * (hard ? 0.5 : easy ? 30 : 14);
      if (score > bestScore) {
        bestScore = score;
        best = legalMoves[i];
      }
    }
    return best;
  }

  return { chooseMove: chooseMove };
});
