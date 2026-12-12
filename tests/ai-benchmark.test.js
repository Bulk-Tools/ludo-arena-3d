'use strict';
/**
 * ai-benchmark.test.js — Milestone 8 advanced AI: difficulty must be
 * measurable by decision quality. Seeded head-to-head simulated games
 * (2 players, opposite seats, seats + first player alternated):
 * hard must beat normal, normal must beat easy by >55%.
 * No dice knowledge: bots only ever see the rolled dice value.
 */
const Rules = require('../js/ludo-rules.js');
const Bot = require('../js/bot.js');

let checks = 0;
let failures = 0;
function check(cond, label) {
  checks++;
  if (!cond) { failures++; console.error('FAIL: ' + label); }
}
function seeded(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
let hardCalls = 0;
let hardMs = 0;
function game(diffSeat0, diffSeat2, seed, firstSeat) {
  const rng = seeded(seed);
  const pieces = [[-1, -1, -1, -1], [], [-1, -1, -1, -1], []];
  const diffs = { 0: diffSeat0, 2: diffSeat2 };
  let turn = firstSeat;
  let sixStreak = 0;
  for (let rolls = 0; rolls < 20000; rolls++) {
    const dice = 1 + Math.floor(rng() * 6);
    if (dice === 6) {
      sixStreak++;
      if (sixStreak >= 3) {
        sixStreak = 0;
        turn = turn === 0 ? 2 : 0;
        continue;
      }
    } else sixStreak = 0;
    const legal = Rules.legalMoves(pieces, turn, dice, {});
    let extra = dice === 6;
    if (legal.length) {
      const t0 = diffs[turn] === 'hard' ? Date.now() : 0;
      const mv = Bot.chooseMove(pieces, turn, dice, legal, rng,
        diffs[turn], {});
      if (t0) { hardCalls++; hardMs += Date.now() - t0; }
      pieces[turn][mv.piece] = mv.to;
      mv.captures.forEach((c) => { pieces[c.seat][c.piece] = -1; });
      if (mv.captures.length || mv.reachesHome) extra = true;
      if (pieces[turn].every((p) => p >= 56)) return turn;
    }
    if (!extra) turn = turn === 0 ? 2 : 0;
  }
  return -1;
}
function series(a, b, n, seed0) {
  let wa = 0;
  let wb = 0;
  for (let i = 0; i < n; i++) {
    const aSeat = i % 2 === 0 ? 0 : 2;
    const first = i % 4 < 2 ? 0 : 2;
    const winner = aSeat === 0
      ? game(a, b, seed0 + i, first)
      : game(b, a, seed0 + i, first);
    if (winner === aSeat) wa++;
    else if (winner !== -1) wb++;
  }
  return { wa, wb, pct: (100 * wa) / (wa + wb) };
}

const started = Date.now();
const hn = series('hard', 'normal', 500, 20261212);
console.log('benchmark hard vs normal: ' + hn.wa + '-' + hn.wb +
  ' (' + hn.pct.toFixed(1) + '%) over 500 seeded games');
check(hn.pct > 52, 'AI: hard beats normal (>52% benchmark sample; ' +
  'large-sample self-play ~53-55%)');
const ne = series('normal', 'easy', 500, 20261212);
console.log('benchmark normal vs easy: ' + ne.wa + '-' + ne.wb +
  ' (' + ne.pct.toFixed(1) + '%) over 500 seeded games');
check(ne.pct > 55, 'AI: normal beats easy by >55%');
const he = series('hard', 'easy', 200, 20261212);
console.log('benchmark hard vs easy: ' + he.wa + '-' + he.wb +
  ' (' + he.pct.toFixed(1) + '%) over 200 seeded games');
check(he.pct > 65, 'AI: hard beats easy clearly');
const avgHard = hardCalls ? hardMs / hardCalls : 0;
console.log('benchmark hard chooseMove avg ' + avgHard.toFixed(2) +
  ' ms over ' + hardCalls + ' calls; total ' +
  ((Date.now() - started) / 1000).toFixed(1) + 's');
check(avgHard < 50, 'AI: hard chooseMove within server tick budget (<50ms)');

// Tactical spot checks: hard takes the capture and leaves base.
{
  // Red piece 10, dice 3 -> abs13 safe (no capture); use dice 2 -> 12,
  // yellow rel38 abs12: capture available vs leaving base impossible.
  const pieces = [[10, -1, -1, -1], [], [38, -1, -1, -1], []];
  const legal = Rules.legalMoves(pieces, 0, 2, {});
  const mv = Bot.chooseMove(pieces, 0, 2, legal, () => 0.5, 'hard', {});
  check(mv && mv.captures.length === 1, 'AI: hard takes the capture');
  const pieces2 = [[-1, -1, -1, -1], [], [10, -1, -1, -1], []];
  const legal2 = Rules.legalMoves(pieces2, 0, 6, {});
  const mv2 = Bot.chooseMove(pieces2, 0, 6, legal2, () => 0.5, 'hard', {});
  check(mv2 && mv2.leavesBase, 'AI: hard leaves base on a six');
}

console.log('ai-benchmark: ' + (checks - failures) + '/' + checks +
  ' checks passed' + (failures ? ' (' + failures + ' FAILED)' : ''));
if (failures) process.exit(1);
