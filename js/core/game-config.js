/*
 * game-config.js — shared game configuration (Milestone 2).
 *
 * Single source of truth for room options, presets, and the small
 * vocabularies (emotes, avatars, report reasons) used by the client,
 * the server (api/_lib/game-service.js), and offline modes. Pure: no
 * DOM, no Firebase, no dependencies. Runs in Node (require) and in the
 * browser (window.GameConfig). Load before js/net.js in index.html.
 *
 * Options contract (see docs/CONTRACTS.md):
 *   piecesPerPlayer: 2 | 3 | 4        (default 4)
 *   turnSeconds:     15 | 30 | 60     (default 30; offline also 0=off)
 *   captureBonus:    boolean          (default true)
 *   sixBonus:        boolean          (default true; three-sixes
 *                                      forfeit applies only when on)
 *   exactFinish:     boolean          (default true; false = bounce-back)
 *   botDifficulty:   easy|normal|hard (default normal)
 *   private:         boolean          (default false; unlisted room)
 *   teamMode:        boolean          (default false; 2v2 Red+Yellow
 *                                      vs Green+Blue, 4 seats required)
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GameConfig = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  var DEFAULT_OPTIONS = {
    piecesPerPlayer: 4,
    turnSeconds: 30,
    captureBonus: true,
    sixBonus: true,
    exactFinish: true,
    botDifficulty: 'normal',
    private: false,
    teamMode: false
  };

  var PIECES_CHOICES = [2, 3, 4];
  var TURN_SECONDS_CHOICES = [15, 30, 60];
  var OFFLINE_TURN_SECONDS_CHOICES = [0, 15, 30, 60];
  var BOT_DIFFICULTIES = ['easy', 'normal', 'hard'];
  var BOOLEAN_OPTION_KEYS = ['captureBonus', 'sixBonus', 'exactFinish', 'private', 'teamMode'];

  /*
   * Strict validation of host-supplied room options (server create-room
   * path). undefined/null -> defaults; unknown keys or out-of-range
   * values -> null (caller rejects with 400). Never throws.
   */
  function cleanOptions(value) {
    if (value === undefined || value === null) {
      return Object.assign({}, DEFAULT_OPTIONS);
    }
    if (!isObj(value)) return null;
    var out = Object.assign({}, DEFAULT_OPTIONS);
    var keys = Object.keys(value);
    for (var i = 0; i < keys.length; i++) {
      if (!(keys[i] in DEFAULT_OPTIONS)) return null; // unknown key: reject
    }
    if (value.piecesPerPlayer !== undefined) {
      if (PIECES_CHOICES.indexOf(value.piecesPerPlayer) === -1) return null;
      out.piecesPerPlayer = value.piecesPerPlayer;
    }
    if (value.turnSeconds !== undefined) {
      if (TURN_SECONDS_CHOICES.indexOf(value.turnSeconds) === -1) return null;
      out.turnSeconds = value.turnSeconds;
    }
    for (var b = 0; b < BOOLEAN_OPTION_KEYS.length; b++) {
      var key = BOOLEAN_OPTION_KEYS[b];
      if (value[key] !== undefined) {
        if (typeof value[key] !== 'boolean') return null;
        out[key] = value[key];
      }
    }
    if (value.botDifficulty !== undefined) {
      if (BOT_DIFFICULTIES.indexOf(value.botDifficulty) === -1) return null;
      out.botDifficulty = value.botDifficulty;
    }
    return out;
  }

  /*
   * Lenient normalisation for stored/legacy rooms and client display:
   * any invalid field falls back to its default; never rejects. This is
   * the exact behaviour the client (js/net.js) and server room reads
   * shared before extraction — kept field-for-field identical.
   */
  function normalizeOptions(raw) {
    var out = Object.assign({}, DEFAULT_OPTIONS);
    if (!isObj(raw)) return out;
    if (PIECES_CHOICES.indexOf(raw.piecesPerPlayer) !== -1) {
      out.piecesPerPlayer = raw.piecesPerPlayer;
    }
    if (OFFLINE_TURN_SECONDS_CHOICES.indexOf(raw.turnSeconds) !== -1) {
      out.turnSeconds = raw.turnSeconds;
    }
    for (var b = 0; b < BOOLEAN_OPTION_KEYS.length; b++) {
      var key = BOOLEAN_OPTION_KEYS[b];
      if (typeof raw[key] === 'boolean') out[key] = raw[key];
    }
    if (BOT_DIFFICULTIES.indexOf(raw.botDifficulty) !== -1) {
      out.botDifficulty = raw.botDifficulty;
    }
    return out;
  }

  /*
   * Strict offline options: identical to online cleanOptions except
   * turnSeconds may be 0 (timer off, device-local only) and private is
   * forced false. Online cleanOptions still rejects 0, so a client can
   * never create a no-timer online room through the server path.
   */
  function cleanOfflineOptions(value) {
    if (value === undefined || value === null) {
      var defaults = Object.assign({}, DEFAULT_OPTIONS);
      defaults.turnSeconds = 0;
      defaults.private = false;
      return defaults;
    }
    if (!isObj(value)) return null;
    var copy = Object.assign({}, value);
    var timerOff = copy.turnSeconds === 0;
    if (timerOff) copy.turnSeconds = 30;
    var cleaned = cleanOptions(copy);
    if (!cleaned) return null;
    if (timerOff) cleaned.turnSeconds = 0;
    cleaned.private = false;
    return cleaned;
  }

  /*
   * Server-side stored-room normalisation: strict-or-defaults. A stored
   * options object that fails cleanOptions wholesale falls back to the
   * full default set (exact pre-extraction server behaviour; stored
   * options are only ever written by the server after cleanOptions, so
   * this path is for legacy/corrupt data only).
   */
  function normalizeStoredOptions(raw) {
    var cleaned = cleanOptions(isObj(raw) ? raw : undefined);
    return cleaned || Object.assign({}, DEFAULT_OPTIONS);
  }

  /* Named presets for UI shortcuts. Each is a partial options object;
   * cleanOptions(preset) always yields a full valid options set. */
  var PRESETS = {
    standard: {},
    quick: { piecesPerPlayer: 2, turnSeconds: 15 },
    relaxed: { turnSeconds: 60, exactFinish: false },
    hardcore: { captureBonus: false, sixBonus: false, botDifficulty: 'hard' },
    team: { teamMode: true }
  };

  /* 2v2 teams: opposite seats. Team 0 = Red+Yellow, team 1 = Green+Blue. */
  var TEAMS = [[0, 2], [1, 3]];
  function teamOfSeat(seat) { return seat % 2; }
  function teammateSeat(seat) { return (seat + 2) % 4; }

  var EMOTES = ['wave', 'laugh', 'wow', 'cry', 'fire', 'clap', 'think', 'gg'];
  var AVATARS = ['star', 'moon', 'sun', 'bolt', 'gem', 'crown', 'leaf', 'wave'];
  var REPORT_REASONS = ['abuse', 'cheating', 'spam', 'other'];

  return {
    DEFAULT_OPTIONS: DEFAULT_OPTIONS,
    PIECES_CHOICES: PIECES_CHOICES,
    TURN_SECONDS_CHOICES: TURN_SECONDS_CHOICES,
    OFFLINE_TURN_SECONDS_CHOICES: OFFLINE_TURN_SECONDS_CHOICES,
    BOT_DIFFICULTIES: BOT_DIFFICULTIES,
    BOOLEAN_OPTION_KEYS: BOOLEAN_OPTION_KEYS,
    cleanOptions: cleanOptions,
    cleanOfflineOptions: cleanOfflineOptions,
    normalizeOptions: normalizeOptions,
    normalizeStoredOptions: normalizeStoredOptions,
    PRESETS: PRESETS,
    TEAMS: TEAMS,
    teamOfSeat: teamOfSeat,
    teammateSeat: teammateSeat,
    EMOTES: EMOTES,
    AVATARS: AVATARS,
    REPORT_REASONS: REPORT_REASONS
  };
});
