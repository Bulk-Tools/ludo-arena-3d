/*
 * dice-random.js — offline dice randomness (v3.1.0).
 * Online dice are server-side crypto.randomInt(1, 7). Offline dice
 * use crypto.getRandomValues with rejection sampling: bytes
 * 252..255 are discarded, so byte % 6 has exactly 42 preimages per
 * face and there is no modulo bias or predictable pattern.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LudoDiceRandom = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var LIMIT = 252; // largest multiple of 6 that fits in a byte

  function cryptoByte() {
    var c = typeof crypto !== 'undefined' ? crypto : null;
    if (!c || typeof c.getRandomValues !== 'function') {
      throw new Error('crypto.getRandomValues unavailable');
    }
    var bytes = new Uint8Array(1);
    c.getRandomValues(bytes); // fresh entropy for every draw
    return bytes[0];
  }

  /* nextByte is injectable only so tests can prove rejection. */
  function rollDie(nextByte) {
    var draw = typeof nextByte === 'function' ? nextByte : cryptoByte;
    for (;;) {
      var b = draw();
      if (!Number.isInteger(b) || b < 0 || b > 255) {
        throw new Error('dice byte source returned a non-byte');
      }
      if (b < LIMIT) return (b % 6) + 1;
      // 252..255: reject and draw fresh entropy (no modulo bias).
    }
  }

  return { LIMIT: LIMIT, rollDie: rollDie };
});
