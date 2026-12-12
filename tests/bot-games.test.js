/*
 * bot-games.test.js — full bot-vs-bot games using only js/ludo-rules.js
 * and js/bot.js. Plain Node, no framework.
 * Run: node tests/bot-games.test.js (exit code is non-zero on failure)
 *
 * Turn flow implemented here (the same flow the game UI will use):
 *   - roll the dice; three consecutive 6s forfeit the turn (no move);
 *   - otherwise pick a legal move with the bot and apply it;
 *   - an extra roll is earned by rolling a 6 (even with no legal move),
 *     capturing, or reaching home;
 *   - the game ends as soon as a seat has all four pieces finished.
 * Dice and bot jitter share one seeded RNG per game, so runs are
 * perfectly reproducible.
 */
'use strict';

const Rules = require('../js/ludo-rules.js');
const Bot = require('../js/bot.js');

const MAX_ROLLS_PER_GAME = 10000;

let checks = 0;
let failures = 0;

function check(cond, msg) {
  checks++;
  if (!cond) {
    failures++;
    console.error('FAIL: ' + msg);
  }
}

/* mulberry32: small deterministic PRNG returning [0, 1). */
function seededRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/*
 * Invariants that must hold after every move:
 *   - every position is in [-1..56];
 *   - no two different colors share a non-safe main-track square
 *     (captures and blockade rules make that impossible).
 */
function checkInvariants(pieces, context) {
  const seatsOnAbs = new Map(); // abs -> Set of seats
  for (let seat = 0; seat < 4; seat++) {
    for (let i = 0; i < 4; i++) {
      const pos = pieces[seat][i];
      check(Number.isInteger(pos) && pos >= -1 && pos <= 56,
            context + ': position in [-1..56] (seat ' + seat +
            ' piece ' + i + ' = ' + pos + ')');
      const abs = Rules.absSquare(seat, pos);
      if (abs !== null) {
        if (!seatsOnAbs.has(abs)) seatsOnAbs.set(abs, new Set());
        seatsOnAbs.get(abs).add(seat);
      }
    }
  }
  for (const [abs, seats] of seatsOnAbs) {
    if (!Rules.isSafeAbs(abs)) {
      check(seats.size === 1,
            context + ': non-safe abs ' + abs + ' shared by seats ' +
            [...seats].join(','));
    }
  }
}

/*
 * Play one full game between the given active seats.
 * Returns { winner, rolls, captures } (winner is a seat, or -1 if the
 * roll cap was hit).
 */
function playGame(activeSeats, seed) {
  const rng = seededRng(seed);
  let pieces = [[-1, -1, -1, -1], [-1, -1, -1, -1],
                [-1, -1, -1, -1], [-1, -1, -1, -1]];
  let turnIndex = 0;   // index into activeSeats
  let sixStreak = 0;   // consecutive 6s by the current player
  let rolls = 0;
  let captures = 0;

  while (rolls < MAX_ROLLS_PER_GAME) {
    const seat = activeSeats[turnIndex];
    const dice = 1 + Math.floor(rng() * 6);
    rolls++;
    sixStreak = dice === 6 ? sixStreak + 1 : 0;

    if (sixStreak >= 3) {
      // Three consecutive 6s: the turn is forfeited, no move is made.
      sixStreak = 0;
      turnIndex = (turnIndex + 1) % activeSeats.length;
      continue;
    }

    const legal = Rules.legalMoves(pieces, seat, dice);
    let move = null;
    if (legal.length > 0) {
      move = Bot.chooseMove(pieces, seat, dice, legal, rng);
      check(move !== null && legal.includes(move),
            'bot returns one of the legal moves (seed ' + seed + ')');
      captures += move.captures.length;
      pieces = Rules.applyMove(pieces, seat, move);
      checkInvariants(pieces, 'seed ' + seed + ' roll ' + rolls);
      if (Rules.isWinner(pieces, seat)) {
        return { winner: seat, rolls, captures };
      }
    } else {
      check(Bot.chooseMove(pieces, seat, dice, legal, rng) === null,
            'bot returns null when there is no legal move (seed ' +
            seed + ')');
    }

    // Extra roll on a 6 (even with no legal move), a capture, or
    // reaching home; otherwise the turn passes and the streak resets.
    if (!Rules.extraTurnEarned(dice, move)) {
      sixStreak = 0;
      turnIndex = (turnIndex + 1) % activeSeats.length;
    }
  }
  return { winner: -1, rolls, captures };
}

function runBatch(label, activeSeats, gameCount, seedBase) {
  const wins = [0, 0, 0, 0];
  let totalRolls = 0;
  let totalCaptures = 0;
  for (let g = 0; g < gameCount; g++) {
    const seed = seedBase + g * 7919;
    const result = playGame(activeSeats, seed);
    check(result.winner !== -1,
          label + ' game ' + g + ' (seed ' + seed + ') ends with a ' +
          'winner before the ' + MAX_ROLLS_PER_GAME + '-roll cap');
    if (result.winner !== -1) wins[result.winner]++;
    totalRolls += result.rolls;
    totalCaptures += result.captures;
  }
  console.log(
    label + ': ' + gameCount + ' games, avg ' +
    (totalRolls / gameCount).toFixed(1) + ' rolls/game, avg ' +
    (totalCaptures / gameCount).toFixed(1) + ' captures/game, wins ' +
    activeSeats.map(s => Rules.COLORS[s] + ' ' + wins[s]).join(', '));
  return { games: gameCount, rolls: totalRolls,
           captures: totalCaptures, wins };
}

// 2-player games use opposite seats (Red vs Yellow), as on a real board.
const batches = [
  runBatch('4-bot', [0, 1, 2, 3], 24, 100000),
  runBatch('2-bot', [0, 2], 6, 200000),
  runBatch('3-bot', [0, 1, 2], 6, 300000)
];

const totalGames = batches.reduce((n, b) => n + b.games, 0);
const totalRolls = batches.reduce((n, b) => n + b.rolls, 0);
const totalCaptures = batches.reduce((n, b) => n + b.captures, 0);
const totalWins = [0, 1, 2, 3].map(
  s => batches.reduce((n, b) => n + b.wins[s], 0));

console.log('Total: ' + totalGames + ' games, avg ' +
            (totalRolls / totalGames).toFixed(1) + ' rolls/game, avg ' +
            (totalCaptures / totalGames).toFixed(1) + ' captures/game');
console.log('Win distribution by seat: ' +
            totalWins.map((w, s) => s + ' ' + Rules.COLORS[s] + ': ' + w)
                     .join(', '));
console.log((checks - failures) + ' checks passed' +
            (failures ? ' (' + failures + ' FAILED)' : ''));
if (failures > 0) process.exit(1);
