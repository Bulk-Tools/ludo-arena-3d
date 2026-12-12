/*
 * anim-core.js — pure animation timing/pose maths (v3.2.0, Saud
 * 12 Dec 22:50: dice roll unrealistic, piece movement lagging
 * and not animated; copy big online Ludo animation/dice).
 *
 * No DOM, no timers, no authority: board2d.js/main.js feed
 * elapsed time in and apply transform/opacity out. The dice
 * NEVER settles on a locally invented value — faceAt() only
 * picks tumble faces, and shouldSettle() requires the server
 * value; the final face is always the authoritative one.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LudoAnimCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DICE_MIN_MS = 780;    // big-Ludo tumble length
  var DICE_SETTLE_MS = 260; // final bounce onto the server face
  var clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };

  /*
   * Tumble face schedule: faces flip fast at first (~55 ms) and
   * decelerate to ~170 ms, like a real dice losing energy. Pure
   * function of elapsed + seed so it is testable and identical
   * across frames; consecutive faces never repeat (a real dice
   * cannot land the same face twice while tumbling visibly).
   */
  function faceIntervalAt(elapsedMs) {
    var k = clamp(elapsedMs / DICE_MIN_MS, 0, 1);
    return 55 + 115 * k * k;
  }
  function faceAt(elapsedMs, seed) {
    var t = Math.max(0, elapsedMs);
    var flips = 0;
    var cursor = 0;
    while (cursor < t && flips < 200) {
      cursor += faceIntervalAt(cursor);
      flips++;
    }
    var s = (seed | 0) || 1;
    // Deterministic walk: step by 1..5 (never 0, never same face).
    var face = ((s % 6) + 6) % 6;
    for (var i = 0; i < flips; i++) {
      face = (face + 1 + ((s + i * 7) % 5)) % 6;
    }
    return face + 1;
  }
  /*
   * Settle rule: only when (a) the server value exists and
   * (b) the tumble has run its minimum. A slow server simply
   * keeps the dice tumbling — it never freezes mid-air and
   * never lands on a guessed face.
   */
  function shouldSettle(elapsedMs, serverValue) {
    return Number.isInteger(serverValue) && serverValue >= 1 &&
      serverValue <= 6 && elapsedMs >= DICE_MIN_MS;
  }
  function settleRemainingMs(elapsedMs, serverValue) {
    if (!Number.isInteger(serverValue)) return Infinity;
    return Math.max(0, DICE_MIN_MS - elapsedMs) + DICE_SETTLE_MS;
  }

  /*
   * Dice pose while tumbling: thrown up, bouncing with decaying
   * height, rotating, shadow shrinking as it rises. Transform/
   * opacity only. phase: 'tumble' | 'settle' (k = settle 0..1).
   */
  function dicePose(elapsedMs, phase, settleK) {
    if (phase === 'settle') {
      var k = clamp(settleK || 0, 0, 1);
      // One last small bounce, rotation eases to flat.
      var bounce = Math.sin(k * Math.PI) * 10 * (1 - k);
      return {
        x: 0, y: -bounce,
        rotate: (1 - k) * (1 - k) * 14,
        rotateX: (1 - k) * 38,
        rotateY: (1 - k) * -30,
        scale: 1 + Math.sin(k * Math.PI) * 0.05,
        shadowScale: 1 - bounce / 90,
        shadowOpacity: 0.42 - bounce / 160
      };
    }
    var t = Math.max(0, elapsedMs) / 1000;
    var decay = Math.exp(-t * 1.15);
    var bounceH = Math.abs(Math.sin(t * 9.5)) * 34 * decay + 4;
    return {
      x: Math.sin(t * 5.2) * 7 * decay,
      y: -bounceH,
      rotate: Math.sin(t * 11) * 26 * decay,
      rotateX: Math.sin(t * 13.7) * 52 * decay,
      rotateY: Math.cos(t * 12.3) * 52 * decay,
      scale: 1 + bounceH / 260,
      shadowScale: 1 - bounceH / 110,
      shadowOpacity: 0.45 - bounceH / 150
    };
  }

  /* Piece hop timing: ~210 ms for one square, easing down per
   * extra square so a 6 still feels snappy (~1 s total). */
  function stepMs(distance) {
    var d = Math.max(1, Math.abs(distance | 0));
    return Math.round(clamp(218 - (d - 1) * 11, 158, 218));
  }
  function moveDurationMs(distance) {
    var d = Math.max(1, Math.abs(distance | 0));
    return d * stepMs(d);
  }
  /*
   * Hop pose for one square (k 0..1): arc lift, stretch on the
   * way up, squash on landing (last 18%), tiny forward lean.
   */
  function hopPose(k) {
    k = clamp(k, 0, 1);
    var lift = Math.sin(Math.PI * k) * 0.52;
    var squash = 0;
    if (k > 0.82) squash = Math.sin((k - 0.82) / 0.18 * Math.PI) * 0.22;
    var stretch = Math.sin(Math.PI * clamp(k / 0.7, 0, 1)) * 0.10;
    return {
      lift: lift,
      scaleX: 1 + squash - stretch * 0.5,
      scaleY: 1 - squash + stretch,
      rotate: Math.sin(Math.PI * k) * 7,
      shadowScale: 1 - lift * 0.55,
      shadowOpacity: 0.35 - lift * 0.32
    };
  }
  /* Captured piece flight home: high arc + spin, ~560 ms. */
  var CAPTURE_MS = 560;
  function capturePose(k) {
    k = clamp(k, 0, 1);
    return {
      lift: Math.sin(Math.PI * k) * 1.25,
      scaleX: 1, scaleY: 1,
      rotate: k * 540,
      shadowScale: 1 - Math.sin(Math.PI * k) * 0.6,
      shadowOpacity: 0.35 - Math.sin(Math.PI * k) * 0.25
    };
  }
  /* Leaving base / entering track pop. */
  function popPose(k) {
    k = clamp(k, 0, 1);
    var s = 1 + Math.sin(k * Math.PI) * 0.28;
    return {
      lift: Math.sin(Math.PI * k) * 0.42,
      scaleX: s, scaleY: s,
      rotate: Math.sin(k * Math.PI * 2) * 8 * (1 - k),
      shadowScale: 1 - Math.sin(Math.PI * k) * 0.4,
      shadowOpacity: 0.35 - Math.sin(Math.PI * k) * 0.2
    };
  }

  /*
   * Animation queue state machine: opponent events queue in
   * order and NEVER teleport. When behind, playback speeds up
   * (timeScale) instead of skipping; only a hidden tab / new
   * game may snap (caller's decision, not the queue's).
   */
  function createAnimQueue() {
    var items = [];
    var running = false;
    return {
      enqueue: function (item) { items.push(item); return items.length; },
      shift: function () { return items.shift() || null; },
      peek: function () { return items[0] || null; },
      size: function () { return items.length; },
      clear: function () { items = []; running = false; },
      setRunning: function (v) { running = !!v; },
      isRunning: function () { return running; },
      timeScale: function () {
        var n = items.length + (running ? 1 : 0);
        if (n <= 1) return 1;
        if (n === 2) return 1.35;
        if (n === 3) return 1.7;
        return 2.2;
      }
    };
  }

  /* Positions stepped onto moving from->to (bounce-back aware:
   * overshoot reflects at 56, mirroring ludo-rules). */
  function pathPositions(from, to, diceValue) {
    var path = [];
    if (from === -1) return to === 0 ? [0] : [to];
    if (to >= from) {
      for (var p = from + 1; p <= to; p++) path.push(p);
      return path.length ? path : [to];
    }
    // Bounce-back finish: up to 56 then back down to `to`.
    var up;
    for (up = from + 1; up <= 56; up++) path.push(up);
    for (var d = 55; d >= to; d--) path.push(d);
    void diceValue;
    return path;
  }

  return {
    DICE_MIN_MS: DICE_MIN_MS,
    DICE_SETTLE_MS: DICE_SETTLE_MS,
    CAPTURE_MS: CAPTURE_MS,
    faceIntervalAt: faceIntervalAt,
    faceAt: faceAt,
    shouldSettle: shouldSettle,
    settleRemainingMs: settleRemainingMs,
    dicePose: dicePose,
    stepMs: stepMs,
    moveDurationMs: moveDurationMs,
    hopPose: hopPose,
    capturePose: capturePose,
    popPose: popPose,
    createAnimQueue: createAnimQueue,
    pathPositions: pathPositions
  };
});
