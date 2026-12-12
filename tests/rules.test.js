/*
 * rules.test.js — plain-Node tests for js/ludo-rules.js. No framework.
 * Run: node tests/rules.test.js   (exit code is non-zero on any failure)
 *
 * Arithmetic reminder used throughout:
 *   absolute = (START_OFFSETS[seat] + pos) % 52
 *   Red offset 0, Green offset 13, Yellow offset 26, Blue offset 39.
 *   So e.g. a Green piece on absolute 0 is at pos (0 - 13 + 52) = 39,
 *   a Yellow piece on absolute 12 is at pos (12 - 26 + 52) = 38, and a
 *   Blue piece on absolute 12 is at pos (12 - 39 + 52) = 25.
 */
'use strict';

const Rules = require('../js/ludo-rules.js');

let checks = 0;
let failures = 0;

function check(cond, msg) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL: ' + msg);
  }
}

function eq(actual, expected, msg) {
  check(JSON.stringify(actual) === JSON.stringify(expected),
    msg + ' — expected ' + JSON.stringify(expected) +
    ', got ' + JSON.stringify(actual));
}

/* Fresh board, all pieces in base, then place the given rows. */
function board(rows) {
  const pieces = [[-1, -1, -1, -1], [-1, -1, -1, -1],
                  [-1, -1, -1, -1], [-1, -1, -1, -1]];
  for (const seat of Object.keys(rows)) pieces[seat] = rows[seat].slice();
  return pieces;
}

function moveFor(moves, piece) {
  return moves.find(m => m.piece === piece);
}

/* ---------- constants, absSquare, isSafeAbs ---------- */

eq(Rules.COLORS, ['Red', 'Green', 'Yellow', 'Blue'], 'COLORS');
eq(Rules.START_OFFSETS, [0, 13, 26, 39], 'START_OFFSETS');
eq(Rules.SAFE_ABS, [0, 8, 13, 21, 26, 34, 39, 47], 'SAFE_ABS');

eq(Rules.absSquare(0, 0), 0, 'Red pos 0 is abs 0');
eq(Rules.absSquare(1, 0), 13, 'Green pos 0 is abs 13');
eq(Rules.absSquare(2, 0), 26, 'Yellow pos 0 is abs 26');
eq(Rules.absSquare(3, 0), 39, 'Blue pos 0 is abs 39');
eq(Rules.absSquare(1, 39), 0, 'Green pos 39 wraps to abs 0');
eq(Rules.absSquare(3, 13), 0, 'Blue pos 13 wraps to abs 0');
eq(Rules.absSquare(0, 50), 50, 'Red pos 50 is abs 50');
eq(Rules.absSquare(0, -1), null, 'base has no absolute square');
eq(Rules.absSquare(0, 51), null, 'home column has no absolute square');
eq(Rules.absSquare(0, 56), null, 'finished has no absolute square');

check(Rules.isSafeAbs(0) && Rules.isSafeAbs(8) && Rules.isSafeAbs(13) &&
      Rules.isSafeAbs(47), 'starts and stars are safe');
check(!Rules.isSafeAbs(1) && !Rules.isSafeAbs(12) && !Rules.isSafeAbs(51),
      'ordinary squares are not safe');

/* ---------- leaving base ---------- */

{
  const pieces = board({});
  eq(Rules.legalMoves(pieces, 0, 5).length, 0,
     'cannot leave base on a 5');
  eq(Rules.legalMoves(pieces, 0, 1).length, 0,
     'cannot leave base on a 1');
  const moves = Rules.legalMoves(pieces, 0, 6);
  eq(moves.length, 4, 'all four pieces may leave base on a 6');
  check(moves.every(m => m.from === -1 && m.to === 0 && m.leavesBase &&
        !m.reachesHome && m.captures.length === 0),
        'leaving base lands at pos 0 with leavesBase set');
  check(Rules.hasLegalMove(pieces, 0, 6), 'hasLegalMove true on a 6');
  check(!Rules.hasLegalMove(pieces, 0, 5), 'hasLegalMove false on a 5');
}

{
  // Opponent blockade on Red's start square (abs 0): Green pos 39 = abs 0.
  const pieces = board({ 1: [39, 39, -1, -1] });
  eq(Rules.legalMoves(pieces, 0, 6).length, 0,
     'opponent blockade on start square bars leaving base');
}

{
  // Single opponent on Red's start square: start squares are safe, so
  // Red leaves base and coexists; no capture.
  const pieces = board({ 1: [39, -1, -1, -1] }); // Green on abs 0
  const moves = Rules.legalMoves(pieces, 0, 6);
  eq(moves.length, 4, 'single opponent on start does not bar leaving base');
  check(moves.every(m => m.captures.length === 0),
        'leaving base onto a safe start captures nothing');
  const after = Rules.applyMove(pieces, 0, moves[0]);
  eq(after[0][0], 0, 'Red piece now on its start square');
  eq(after[1][0], 39, 'Green piece still on abs 0 (coexists, not captured)');
}

{
  // Own pieces already on the start square do not bar leaving base, and
  // joining them forms a blockade.
  const pieces = board({ 0: [0, 0, -1, -1] });
  const moves = Rules.legalMoves(pieces, 0, 6);
  const leave = moveFor(moves, 2);
  check(!!leave, 'may leave base onto own blockade on start');
  check(leave && leave.formsBlockade,
        'leaving base onto an own piece forms a blockade');
}

/* ---------- capture ---------- */

{
  // Red pos 9 + 3 = pos 12 = abs 12 (not safe).
  // Yellow pos 38 = abs (26 + 38) % 52 = 12. Blue pos 25 = abs 12 too.
  const pieces = board({ 0: [9, -1, -1, -1], 2: [38, -1, -1, -1],
                         3: [25, -1, -1, -1] });
  const move = moveFor(Rules.legalMoves(pieces, 0, 3), 0);
  check(!!move, 'capture move is legal');
  eq(move && move.to, 12, 'capture move lands on pos 12');
  eq(move && move.captures, [{ seat: 2, piece: 0 }, { seat: 3, piece: 0 }],
     'captures the single Yellow and the single Blue piece on abs 12');
  const after = Rules.applyMove(pieces, 0, move);
  eq(after[0][0], 12, 'capturing piece lands on pos 12');
  eq(after[2][0], -1, 'captured Yellow piece returns to base');
  eq(after[3][0], -1, 'captured Blue piece returns to base');
  check(Rules.extraTurnEarned(3, move), 'capture earns an extra turn');
}

{
  // No capture on a safe START square: Red pos 10 + 3 = pos 13 = abs 13
  // (Green's start). Green pos 0 = abs 13; Yellow pos 39 = abs 13.
  const pieces = board({ 0: [10, -1, -1, -1], 1: [0, -1, -1, -1],
                         2: [39, -1, -1, -1] });
  const move = moveFor(Rules.legalMoves(pieces, 0, 3), 0);
  check(!!move, 'landing on a safe start square is legal');
  eq(move && move.captures, [], 'no capture on a safe start square');
  const after = Rules.applyMove(pieces, 0, move);
  eq(after[1][0], 0, 'Green piece survives on its start square');
  eq(after[2][0], 39, 'Yellow piece survives on abs 13');
}

{
  // No capture on a safe STAR square: Red pos 5 + 3 = pos 8 = abs 8.
  // Yellow pos 34 = abs (26 + 34) % 52 = 8.
  const pieces = board({ 0: [5, -1, -1, -1], 2: [34, -1, -1, -1] });
  const move = moveFor(Rules.legalMoves(pieces, 0, 3), 0);
  check(!!move, 'landing on a star square is legal');
  eq(move && move.captures, [], 'no capture on a safe star square');
  const after = Rules.applyMove(pieces, 0, move);
  eq(after[2][0], 34, 'Yellow piece survives on the star square');
}

/* ---------- blockades ---------- */

{
  // Blockade cannot be captured: two Yellow pieces on abs 12 (pos 38).
  // Red pos 9 + 3 would land on abs 12 — illegal.
  const pieces = board({ 0: [9, -1, -1, -1], 2: [38, 38, -1, -1] });
  check(!moveFor(Rules.legalMoves(pieces, 0, 3), 0),
        'landing on an opponent blockade is illegal (cannot capture it)');
}

{
  // Blockade cannot be passed: same Yellow blockade on abs 12.
  // Red pos 9 + 2 = 11 stops before it (legal); +4/+5/+6 pass over it.
  const pieces = board({ 0: [9, -1, -1, -1], 2: [38, 38, -1, -1] });
  check(!!moveFor(Rules.legalMoves(pieces, 0, 2), 0),
        'stopping before an opponent blockade is legal');
  check(!moveFor(Rules.legalMoves(pieces, 0, 4), 0),
        'passing over an opponent blockade is illegal');
  check(!moveFor(Rules.legalMoves(pieces, 0, 6), 0),
        'passing over an opponent blockade on a 6 is illegal');
}

{
  // Blockade on a SAFE square still blocks: two Yellow on abs 8 (pos 34).
  // Red pos 5 + 3 lands on abs 8; Red pos 5 + 4 passes over abs 8.
  const pieces = board({ 0: [5, -1, -1, -1], 2: [34, 34, -1, -1] });
  check(!moveFor(Rules.legalMoves(pieces, 0, 3), 0),
        'landing on an opponent blockade on a safe square is illegal');
  check(!moveFor(Rules.legalMoves(pieces, 0, 4), 0),
        'passing an opponent blockade on a safe square is illegal');
}

{
  // Own pieces may pass and land on their own blockade freely.
  // Red blockade at pos 12 (abs 12); Red piece at pos 9.
  const pieces = board({ 0: [9, 12, 12, -1] });
  const pass = moveFor(Rules.legalMoves(pieces, 0, 5), 0);
  check(!!pass && pass.to === 14, 'own piece may pass own blockade');
  const land = moveFor(Rules.legalMoves(pieces, 0, 3), 0);
  check(!!land && land.to === 12, 'own piece may land on own blockade');
  check(land && land.formsBlockade,
        'landing on own pieces forms (extends) a blockade');
  // A blockade piece itself may move away.
  check(!!moveFor(Rules.legalMoves(pieces, 0, 2), 1),
        'a piece may move out of its own blockade');
}

{
  // Blockade check wraps around the board: Blue pos 10 = abs 49.
  // Blue +5 steps through pos 11 (abs 50), 12 (abs 51), 13 (abs 0),
  // 14 (abs 1), 15 (abs 2). Red blockade on abs 1 (Red pos 1, 1).
  const pieces = board({ 3: [10, -1, -1, -1], 0: [1, 1, -1, -1] });
  check(!moveFor(Rules.legalMoves(pieces, 3, 5), 0),
        'passing a blockade across the wrap (abs 51 -> 0 -> 1) is illegal');
  const stop = moveFor(Rules.legalMoves(pieces, 3, 3), 0);
  check(!!stop && stop.to === 13,
        'stopping on abs 0 before the blockade is legal');
  eq(stop && stop.captures, [], 'abs 0 is safe, so no capture there');
}

{
  // formsBlockade is false for a lone landing, true when joining one
  // own piece on a main-track square.
  const pieces = board({ 0: [9, 12, -1, -1] });
  const join = moveFor(Rules.legalMoves(pieces, 0, 3), 0);
  check(join && join.formsBlockade, 'joining one own piece forms a blockade');
  const lone = moveFor(Rules.legalMoves(board({ 0: [9, -1, -1, -1] }), 0, 3), 0);
  check(lone && !lone.formsBlockade, 'lone landing forms no blockade');
}

/* ---------- home column and finishing ---------- */

{
  // Home column entry: Red pos 50 + 1 = 51 (first home-column square).
  const pieces = board({ 0: [50, -1, -1, -1] });
  const move = moveFor(Rules.legalMoves(pieces, 0, 1), 0);
  check(!!move && move.to === 51, 'pos 50 + 1 enters the home column at 51');
  eq(move && move.captures, [], 'home column landing captures nothing');
  check(move && !move.reachesHome && !move.formsBlockade,
        'home column landing is not home and forms no blockade');
}

{
  // Red pos 49 + 3 = 52, deep in the home column.
  const move = moveFor(Rules.legalMoves(board({ 0: [49, -1, -1, -1] }), 0, 3), 0);
  check(!!move && move.to === 52, 'pos 49 + 3 lands at home-column pos 52');
}

{
  // The home column is private: Green pieces in Green's home column
  // (pos 51, 51) never block Red entering Red's home column.
  const pieces = board({ 0: [50, -1, -1, -1], 1: [51, 51, -1, -1] });
  check(!!moveFor(Rules.legalMoves(pieces, 0, 1), 0),
        'opponent home-column pieces do not block home entry');
}

{
  // Passing check applies to main-track squares only. Red pos 48 + 6
  // steps through pos 49 (abs 49), 50 (abs 50), then home column
  // 51..54. A Green blockade on abs 51 (Green pos 38 = abs 51) is NOT
  // stepped on, because Red's pos 51 is the private home column.
  const pieces = board({ 0: [48, -1, -1, -1], 1: [38, 38, -1, -1] });
  const move = moveFor(Rules.legalMoves(pieces, 0, 6), 0);
  check(!!move && move.to === 54,
        'blockade on abs 51 does not block Red entering its home column');
}

{
  // But a blockade on abs 50 (Green pos 37 = abs 50) DOES block Red
  // pos 48 + 3, which steps onto pos 50 (abs 50) on the way home.
  const pieces = board({ 0: [48, -1, -1, -1], 1: [37, 37, -1, -1] });
  check(!moveFor(Rules.legalMoves(pieces, 0, 3), 0),
        'blockade on abs 50 blocks the last main-track square before home');
  check(!!moveFor(Rules.legalMoves(pieces, 0, 1), 0),
        'stopping at pos 49 before that blockade is legal');
}

{
  // Exact roll to finish: overshoot is illegal, exact is legal.
  const pieces = board({ 0: [54, -1, -1, -1] });
  eq(Rules.legalMoves(pieces, 0, 3).length, 0,
     'pos 54 + 3 overshoots 56 and is illegal');
  const exact = moveFor(Rules.legalMoves(pieces, 0, 2), 0);
  check(!!exact && exact.to === 56 && exact.reachesHome,
        'pos 54 + 2 finishes exactly, reachesHome set');

  const almost = board({ 0: [55, -1, -1, -1] });
  check(!moveFor(Rules.legalMoves(almost, 0, 2), 0),
        'pos 55 + 2 overshoots and is illegal');
  check(!!moveFor(Rules.legalMoves(almost, 0, 1), 0),
        'pos 55 + 1 finishes exactly');

  const fromTrack = board({ 0: [50, -1, -1, -1] });
  const six = moveFor(Rules.legalMoves(fromTrack, 0, 6), 0);
  check(!!six && six.to === 56 && six.reachesHome,
        'pos 50 + 6 finishes exactly through the home column');
}

{
  // Finished pieces never move again.
  const pieces = board({ 0: [56, 56, 56, 54] });
  eq(Rules.legalMoves(pieces, 0, 6).length, 0,
     'finished pieces have no moves; pos 54 + 6 overshoots');
  const last = Rules.legalMoves(pieces, 0, 2);
  eq(last.length, 1, 'only the unfinished piece can move');
  eq(last[0] && last[0].piece, 3, 'the movable piece is piece 3');
}

/* ---------- extraTurnEarned ---------- */

{
  const plain = { captures: [], reachesHome: false };
  const capture = { captures: [{ seat: 1, piece: 0 }], reachesHome: false };
  const home = { captures: [], reachesHome: true };
  check(Rules.extraTurnEarned(6, plain), 'rolling a 6 earns an extra turn');
  check(Rules.extraTurnEarned(6, null),
        'a 6 with no legal move still earns an extra turn');
  check(Rules.extraTurnEarned(3, capture), 'capturing earns an extra turn');
  check(Rules.extraTurnEarned(2, home), 'reaching home earns an extra turn');
  check(!Rules.extraTurnEarned(3, plain), 'a plain move earns no extra turn');
  check(!Rules.extraTurnEarned(3, null), 'no move and no 6: no extra turn');
}

/* ---------- isWinner / finishedCount ---------- */

{
  check(Rules.isWinner(board({ 0: [56, 56, 56, 56] }), 0),
        'all four at 56 is a win');
  check(!Rules.isWinner(board({ 0: [56, 56, 56, 55] }), 0),
        'three finished and one at 55 is not a win');
  check(!Rules.isWinner(board({}), 0), 'all in base is not a win');
  eq(Rules.finishedCount(board({ 2: [56, 56, 10, -1] }), 2), 2,
     'finishedCount counts pieces at 56');
  eq(Rules.finishedCount(board({}), 3), 0, 'finishedCount is 0 in base');
}

/* ---------- applyMove purity ---------- */

{
  const pieces = board({ 0: [9, -1, -1, -1], 2: [38, -1, -1, -1] });
  const snapshot = JSON.stringify(pieces);
  const move = moveFor(Rules.legalMoves(pieces, 0, 3), 0);
  const after = Rules.applyMove(pieces, 0, move);
  eq(JSON.stringify(pieces), snapshot, 'applyMove does not mutate its input');
  check(after !== pieces && after[0] !== pieces[0] && after[2] !== pieces[2],
        'applyMove returns fresh arrays');
  eq(after[2][0], -1, 'captured piece is at base in the new board');
  eq(pieces[2][0], 38, 'captured piece is untouched in the input board');
}

/* ---------- pathPositions ---------- */

eq(Rules.pathPositions(-1, 0), [0], 'leaving base steps onto [0]');
eq(Rules.pathPositions(10, 16), [11, 12, 13, 14, 15, 16],
   'path 10 -> 16 steps through every square');
eq(Rules.pathPositions(50, 56), [51, 52, 53, 54, 55, 56],
   'path 50 -> 56 goes through the home column');
eq(Rules.pathPositions(54, 56), [55, 56], 'path 54 -> 56');
eq(Rules.pathPositions(0, 1), [1], 'path 0 -> 1');

console.log((checks - failures) + ' checks passed' +
            (failures ? ' (' + failures + ' FAILED)' : ''));
if (failures > 0) process.exit(1);
