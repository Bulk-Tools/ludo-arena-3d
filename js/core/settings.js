/*
 * settings.js — versioned settings schema (Milestone 6).
 * Pure + shared: load/migrate/validate/reset. Stored under ludoSettings.
 * v1 (pre-2.6.0) was an unversioned object; v3 adds boardStyle
 * ('2d' fast default, '3d' opt-in); v4 adds automation toggles
 * (auto-move on, auto-roll on offline / off online, haptics on).
 * Migration validates every field, drops unknown keys, and stamps
 * the current version so a
 * corrupt or future-version blob can never break the UI. Settings
 * survive reloads and app updates because unknown/newer fields are
 * ignored rather than fatal, and missing fields take defaults.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SettingsCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var VERSION = 4;
  var QUALITIES = ['auto', 'low', 'balanced', 'high'];
  // v3.1.0: flat 2D board is the fast default (Saud: 3D lagged on
  // phones); 3D stays an opt-in that lazy-loads Three.js.
  var BOARD_STYLES = ['2d', '3d'];
  function defaults(prefersReducedMotion) {
    return {
      v: VERSION, volume: 0.9, quality: 'auto', boardStyle: '2d',
      autoRotate: true,
      autoMove: true, autoRollOffline: true, autoRollOnline: false,
      haptics: true,
      largeText: false, reducedMotion: !!prefersReducedMotion,
      highContrast: false, showFps: false
    };
  }
  function bool(x, fallback) { return typeof x === 'boolean' ? x : fallback; }
  /** raw: parsed JSON (any version/shape) -> canonical settings. */
  function migrate(raw, prefersReducedMotion) {
    var d = defaults(prefersReducedMotion);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return d;
    var out = defaults(prefersReducedMotion);
    if (typeof raw.volume === 'number' && isFinite(raw.volume)) {
      out.volume = Math.min(1, Math.max(0, raw.volume));
    }
    if (QUALITIES.indexOf(raw.quality) !== -1) out.quality = raw.quality;
    if (BOARD_STYLES.indexOf(raw.boardStyle) !== -1) {
      out.boardStyle = raw.boardStyle;
    }
    out.autoRotate = bool(raw.autoRotate, d.autoRotate);
    out.autoMove = bool(raw.autoMove, d.autoMove);
    out.autoRollOffline = bool(raw.autoRollOffline, d.autoRollOffline);
    out.autoRollOnline = bool(raw.autoRollOnline, d.autoRollOnline);
    out.haptics = bool(raw.haptics, d.haptics);
    out.largeText = bool(raw.largeText, d.largeText);
    out.reducedMotion = bool(raw.reducedMotion, d.reducedMotion);
    out.highContrast = bool(raw.highContrast, d.highContrast);
    out.showFps = bool(raw.showFps, d.showFps);
    return out;
  }
  function serialize(settings) {
    return JSON.stringify(migrate(settings, false));
  }
  return {
    VERSION: VERSION, QUALITIES: QUALITIES, BOARD_STYLES: BOARD_STYLES,
    defaults: defaults,
    migrate: migrate, serialize: serialize
  };
});
