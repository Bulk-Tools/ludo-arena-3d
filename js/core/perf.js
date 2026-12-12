/*
 * perf.js — pure client performance decisions (ChatGPT review cycle 1,
 * Milestone 3): graphics quality profiles + auto-select, frame-time
 * statistics for the FPS meter, and the on-demand render decision.
 * No DOM, no Three.js: every function is unit-tested in Node and the
 * browser wiring (board3d.js / main.js) only feeds it measurements.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.LudoPerf = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Quality profiles. Balanced is the default and matches the shipped
  // Milestone 3 budget (DPR 1.5 phone / 1.75 desktop, soft shadows).
  // Low drops shadows entirely and renders at CSS resolution — the
  // graceful fallback for weak phones. High raises DPR + shadow map.
  var QUALITY_PROFILES = {
    low: {
      pixelRatioCapPhone: 1, pixelRatioCapDesktop: 1,
      shadows: false, shadowMapSizePhone: 0, shadowMapSizeDesktop: 0
    },
    balanced: {
      pixelRatioCapPhone: 1.5, pixelRatioCapDesktop: 1.75,
      shadows: true, shadowMapSizePhone: 1024, shadowMapSizeDesktop: 2048
    },
    high: {
      pixelRatioCapPhone: 2, pixelRatioCapDesktop: 2,
      shadows: true, shadowMapSizePhone: 2048, shadowMapSizeDesktop: 2048
    }
  };
  var QUALITY_SETTINGS = ['auto', 'low', 'balanced', 'high'];

  function num(v) {
    var n = Number(v);
    return isFinite(n) && n > 0 ? n : null;
  }

  /*
   * Auto-select from device capability signals. Conservative by
   * design: unknown signals mean Balanced (the proven budget), High
   * is only auto-picked on clearly strong desktop-class hardware,
   * and data-saver / very weak hardware goes Low. Measured FPS
   * degradation (board3d) steps the effective profile down further
   * at runtime, so a wrong first guess self-corrects in play.
   */
  function chooseQualityProfile(caps) {
    caps = caps || {};
    if (caps.saveData) return 'low';
    var net = String(caps.effectiveType || '').toLowerCase();
    if (net === 'slow-2g' || net === '2g') return 'low';
    var cores = num(caps.hardwareConcurrency);
    var memory = num(caps.deviceMemory); // GiB, capped by browser
    if ((cores !== null && cores <= 2) ||
        (memory !== null && memory <= 2)) return 'low';
    var width = num(caps.screenWidth) || 0;
    var dpr = num(caps.devicePixelRatio) || 1;
    if (width >= 1024 && cores !== null && cores >= 8 &&
        (memory === null || memory >= 8) && dpr >= 1) return 'high';
    return 'balanced';
  }

  // Setting (auto/low/balanced/high) -> effective profile name.
  // Anything unrecognised (legacy/corrupt storage) falls back to auto.
  function resolveQuality(setting, caps) {
    if (setting === 'low' || setting === 'balanced' ||
        setting === 'high') return setting;
    return chooseQualityProfile(caps);
  }

  // One degradation step for sustained low FPS; Low is the floor.
  function degradeQuality(profile) {
    if (profile === 'high') return 'balanced';
    return 'low';
  }

  function profileFor(name) {
    return QUALITY_PROFILES[name] || QUALITY_PROFILES.balanced;
  }
  function pixelRatioFor(name, devicePixelRatio, viewportWidth) {
    var p = profileFor(name);
    var cap = viewportWidth < 760
      ? p.pixelRatioCapPhone : p.pixelRatioCapDesktop;
    return Math.min(num(devicePixelRatio) || 1, cap);
  }
  function shadowMapSizeFor(name, viewportWidth) {
    var p = profileFor(name);
    return viewportWidth < 700
      ? p.shadowMapSizePhone : p.shadowMapSizeDesktop;
  }

  /*
   * Frame-time statistics over a window of rAF deltas (ms).
   * Measurement-driven smoothness: average FPS alone hides freezes,
   * so the meter also shows median + p95 frame time and the count
   * of long frames (>50ms, i.e. a visible hitch at 60Hz).
   */
  function frameStats(samplesMs) {
    var samples = (samplesMs || []).filter(function (v) {
      return isFinite(v) && v > 0;
    });
    if (!samples.length) {
      return { count: 0, fps: 0, meanMs: 0, medianMs: 0, p95Ms: 0,
        longFrames: 0 };
    }
    var sorted = samples.slice().sort(function (a, b) { return a - b; });
    var sum = 0, longFrames = 0;
    samples.forEach(function (v) {
      sum += v;
      if (v > 50) longFrames++;
    });
    var mean = sum / samples.length;
    function percentile(q) {
      var idx = Math.min(sorted.length - 1,
        Math.max(0, Math.ceil(q * sorted.length) - 1));
      return sorted[idx];
    }
    return {
      count: samples.length,
      fps: Math.round(1000 / mean),
      meanMs: mean,
      medianMs: percentile(0.5),
      p95Ms: percentile(0.95),
      longFrames: longFrames
    };
  }

  /*
   * On-demand rendering decision. Continuous rendering is required
   * while anything moves: tweens/queue, confetti, glow pulses,
   * camera sway/drag/celebration/focus pulse, or the turn-glow
   * pulse (all suppressed by reduced motion). When the scene is
   * provably static — reduced motion on, nothing animating, no
   * pending dirty change — the frame is skipped: identical pixels,
   * zero GPU work. Lobby/covered modes keep their fps caps and the
   * scroll pause on top of this. Any state change marks the scene
   * dirty in board3d, so a skipped frame can never go stale.
   */
  function shouldRenderFrame(s) {
    s = s || {};
    if (s.documentHidden) return false;
    if (s.renderMode === 'lobby' && s.lobbyScrolling) return false;
    var interval = s.intervalMs || 0;
    if (interval > 0 && s.now - (s.lastRenderAt || 0) < interval) {
      return false;
    }
    if (s.animating || s.cameraMoving || s.pulsing) return true;
    if (s.sceneDirty) return true;
    // Static scene: only reduced-motion guarantees nothing on screen
    // is mid-animation (sway/pulse/highlight are time-based), so
    // without it we keep rendering rather than risk a frozen frame.
    return !s.reducedMotion;
  }

  return {
    QUALITY_PROFILES: QUALITY_PROFILES,
    QUALITY_SETTINGS: QUALITY_SETTINGS,
    chooseQualityProfile: chooseQualityProfile,
    resolveQuality: resolveQuality,
    degradeQuality: degradeQuality,
    profileFor: profileFor,
    pixelRatioFor: pixelRatioFor,
    shadowMapSizeFor: shadowMapSizeFor,
    frameStats: frameStats,
    shouldRenderFrame: shouldRenderFrame
  };
});
