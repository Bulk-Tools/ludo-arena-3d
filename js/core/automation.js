/*
 * automation.js — pure easy-gameplay decisions (v3.1.0, Saud
 * 12 Dec 20:12: lots of automation + error correction).
 * No DOM, no timers, no authority: main.js asks this module whether
 * the current legal-move list has only one real choice, then still
 * sends the normal roll/move intent through the session/server.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LudoAutomation = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function moveSignature(move) {
    var captures = (move.captures || []).map(function (c) {
      return c.seat + ':' + c.piece;
    }).sort().join(',');
    return [
      move.seat, move.from, move.to, captures,
      move.leavesBase ? 1 : 0, move.reachesHome ? 1 : 0
    ].join('|');
  }

  /*
   * The move to make automatically, or null when the player has a
   * real choice. One legal move always qualifies. Several legal
   * moves also qualify when every one has the identical outcome —
   * the common case is rolling 6 with only base pieces movable
   * (identical base pieces: auto-pick the first), or stacked pieces
   * on the same square. Different outcomes are never auto-picked.
   */
  function chooseAutoMove(legal) {
    if (!Array.isArray(legal) || legal.length === 0) return null;
    var first = legal[0];
    var signature = moveSignature(first);
    for (var i = 1; i < legal.length; i++) {
      if (moveSignature(legal[i]) !== signature) return null;
    }
    return first;
  }

  /* Auto-roll defaults: ON offline, OFF online (separate toggles,
   * so a player can change either without affecting the other). */
  function shouldAutoRoll(settings, kind) {
    if (!settings) return kind === 'local';
    return kind === 'local'
      ? settings.autoRollOffline !== false
      : settings.autoRollOnline === true;
  }

  function shouldAutoMove(settings) {
    return !settings || settings.autoMove !== false;
  }

  return {
    moveSignature: moveSignature,
    chooseAutoMove: chooseAutoMove,
    shouldAutoRoll: shouldAutoRoll,
    shouldAutoMove: shouldAutoMove
  };
});
