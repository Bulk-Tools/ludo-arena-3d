/*
 * progression.js — rating / season / matchmaking / anti-farming maths
 * (Milestone 8, v2.8.0). Pure, no DOM/Firebase. Shared by the server
 * (authoritative recording + matchmaking) and the client (season
 * leaderboard display), so both sides agree on season boundaries.
 *
 * Design:
 * - Career rating: Elo-style, K=32, bounded [100, 4000]. A game moves
 *   `gain` points from losers to winners in total (solo: winner +gain,
 *   losers share -gain; 2v2: each teammate +gain, each opponent -gain),
 *   so the transfer is zero-sum before the [100,4000] clamp.
 * - Ranked rating only counts profile-vs-profile games: bot-only and
 *   guest-only opposition earns XP/stats but NO rating (anti-farming).
 * - Repeat-opponent diminishing returns: meeting the same opponent set
 *   again within 24 h scales the transfer 1 -> 1/2 -> 1/4 -> 1/10.
 * - Seasons are calendar months (UTC). At rollover the career rating
 *   soft-resets halfway toward 1000 per elapsed season (capped), and a
 *   fresh season record starts from the reset rating.
 * - Ranked matchmaking band widens with wait time.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LudoProgression = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var RATING_MIN = 100;
  var RATING_MAX = 4000;
  var RATING_START = 1000;
  var K_FACTOR = 32;
  var REPEAT_WINDOW_MS = 24 * 3600 * 1000;
  var MIN_RANKED_OPPONENTS = 3; // distinct opponents for rating board
  var MIN_RANKED_GAMES = 3;

  function clampRating(r) {
    r = Math.round(Number(r) || RATING_START);
    return Math.min(RATING_MAX, Math.max(RATING_MIN, r));
  }

  /** Elo expected score of `rating` against `opponentRating`. */
  function expectedScore(rating, opponentRating) {
    return 1 / (1 + Math.pow(10, (opponentRating - rating) / 400));
  }

  /** Points the winning side gains (before anti-farming factor). */
  function ratingGain(winnerRating, loserRating) {
    return Math.round(K_FACTOR * (1 - expectedScore(winnerRating, loserRating)));
  }

  /**
   * Diminishing-returns factor for the nth meeting (1-based count of
   * meetings INCLUDING this one) with the same opponent set in 24 h.
   */
  function repeatFactor(meetingCount) {
    if (meetingCount <= 1) return 1;
    if (meetingCount === 2) return 0.5;
    if (meetingCount === 3) return 0.25;
    return 0.1;
  }

  /** Season key for a timestamp: 'YYYY-MM' in UTC (calendar month). */
  function seasonKey(t) {
    var d = new Date(t);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
  }

  /** Whole seasons between two season keys (>= 0; invalid -> 0). */
  function seasonsBetween(fromKey, toKey) {
    var a = /^(\d{4})-(\d{2})$/.exec(fromKey || '');
    var b = /^(\d{4})-(\d{2})$/.exec(toKey || '');
    if (!a || !b) return 0;
    var diff = (Number(b[1]) - Number(a[1])) * 12 +
      (Number(b[2]) - Number(a[2]));
    return Math.max(0, diff);
  }

  /**
   * Soft reset: halfway toward 1000 per elapsed season, capped at
   * 3 seasons of decay so a returning player keeps some standing.
   */
  function softResetRating(rating, elapsedSeasons) {
    var steps = Math.min(Math.max(0, elapsedSeasons | 0), 3);
    var r = clampRating(rating);
    for (var i = 0; i < steps; i++) {
      r = RATING_START + Math.round((r - RATING_START) / 2);
    }
    return clampRating(r);
  }

  /**
   * Ranked matchmaking band (rating points) for a wait so far:
   * starts tight (+/-100), widens 100 per 5 s, caps at +/-1000.
   */
  function matchBand(waitMs) {
    var wait = Math.max(0, Math.min(Number(waitMs) || 0, 120000));
    return Math.min(1000, 100 + Math.floor(wait / 5000) * 100);
  }
  /** Beyond this wait, quick match stops holding out for a close band. */
  var MATCH_WAIT_MAX_MS = 15000;

  /**
   * Suspicious-pattern check over recent ranked meetings (server-only
   * data; never shown publicly). meetings: [{ts, won, oppKey}] where
   * oppKey identifies the opponent set. Flags only extreme patterns:
   *  - 8+ wins against the same opponent set within 24 h, or
   *  - >=90% win rate over >=20 ranked games in 7 days against
   *    <=2 distinct opponent sets.
   * Returns an array of flag ids (possibly empty).
   */
  function integrityFlags(meetings, t) {
    var flags = [];
    var list = (meetings || []).filter(function (m) {
      return m && Number.isFinite(m.ts) && m.ts <= t;
    });
    var byOpp = {};
    list.forEach(function (m) {
      if (t - m.ts < REPEAT_WINDOW_MS && m.won) {
        byOpp[m.oppKey] = (byOpp[m.oppKey] || 0) + 1;
      }
    });
    Object.keys(byOpp).forEach(function (k) {
      if (byOpp[k] >= 8) flags.push('repeat-opponent-wins');
    });
    var week = list.filter(function (m) { return t - m.ts < 7 * REPEAT_WINDOW_MS; });
    if (week.length >= 20) {
      var wins = week.filter(function (m) { return m.won; }).length;
      var distinct = {};
      week.forEach(function (m) { distinct[m.oppKey] = true; });
      if (wins / week.length >= 0.9 && Object.keys(distinct).length <= 2) {
        flags.push('extreme-win-rate');
      }
    }
    return flags;
  }

  return {
    RATING_MIN: RATING_MIN,
    RATING_MAX: RATING_MAX,
    RATING_START: RATING_START,
    K_FACTOR: K_FACTOR,
    REPEAT_WINDOW_MS: REPEAT_WINDOW_MS,
    MIN_RANKED_OPPONENTS: MIN_RANKED_OPPONENTS,
    MIN_RANKED_GAMES: MIN_RANKED_GAMES,
    MATCH_WAIT_MAX_MS: MATCH_WAIT_MAX_MS,
    clampRating: clampRating,
    expectedScore: expectedScore,
    ratingGain: ratingGain,
    repeatFactor: repeatFactor,
    seasonKey: seasonKey,
    seasonsBetween: seasonsBetween,
    softResetRating: softResetRating,
    matchBand: matchBand,
    integrityFlags: integrityFlags
  };
});
