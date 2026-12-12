/*
 * validation.js — shared payload validators (Milestone 2).
 *
 * Single source of truth for the input shapes accepted by the server
 * intents (api/_lib/game-service.js), the client session layer
 * (js/net.js), and future offline modes. Every function is pure and
 * total: malformed input yields null/false/a default, never a throw
 * (property-tested in tests/fuzz.test.js). Runs in Node (require) and
 * in the browser (window.Validation). Load before js/net.js.
 *
 * Semantics are byte-for-byte the pre-extraction implementations.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Validation = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I
  var ROOM_ID_RE = /^[A-Z2-9]{6}$/;
  var UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
  var PLAYER_ID_RE = /^[A-HJ-NP-Z2-9]{8}$/;
  var IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
  // Display names: no control characters and no HTML-significant
  // characters (defense in depth; the UI also renders with textContent).
  var BAD_NAME_CHARS_RE = /[\u0000-\u001f\u007f<>&"']/;
  var CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
  var MAX_NAME_LEN = 24;
  var MAX_ROOM_NAME_LEN = 40;
  var MAX_CHAT_LEN = 120;
  var MAX_LOBBY_CHAT_LEN = 200;

  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }
  function payloadOf(input) {
    return isObj(input) ? input : {};
  }
  function clone(v) {
    return v === undefined ? null : JSON.parse(JSON.stringify(v));
  }
  function toInt(v, dflt) {
    var n;
    if (typeof v === 'number') n = v;
    else if (typeof v === 'string') n = parseInt(v, 10);
    else return dflt; // total: symbols/objects never throw
    return isFinite(n) ? Math.floor(n) : dflt;
  }
  /* Firebase drops nulls and returns sparse arrays as numeric-key
   * objects; accept both shapes. */
  function toArray(v) {
    if (Array.isArray(v)) return v.slice();
    if (isObj(v)) {
      return Object.keys(v)
        .filter(function (k) { return /^\d+$/.test(k); })
        .sort(function (a, b) { return Number(a) - Number(b); })
        .map(function (k) { return v[k]; });
    }
    return [];
  }

  function validUid(uid) {
    return typeof uid === 'string' && UID_RE.test(uid);
  }
  function validRoomId(value) {
    return typeof value === 'string' && ROOM_ID_RE.test(value);
  }
  function validPlayerId(value) {
    return typeof value === 'string' && PLAYER_ID_RE.test(value);
  }
  function validSeat(value) {
    return Number.isInteger(value) && value >= 0 && value <= 3;
  }
  function validPiece(value) {
    return Number.isInteger(value) && value >= 0 && value <= 3;
  }

  /* Trimmed display name, or null when invalid. */
  function cleanName(value) {
    if (typeof value !== 'string') return null;
    var name = value.trim();
    if (name.length < 1 || name.length > MAX_NAME_LEN) return null;
    if (BAD_NAME_CHARS_RE.test(name)) return null;
    return name;
  }
  /*
   * Room name: null = absent/empty (caller applies its default),
   * undefined = present but invalid (caller rejects), string = cleaned.
   */
  function cleanRoomName(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') return undefined;
    var name = value.trim();
    if (name.length === 0) return null;
    if (name.length > MAX_ROOM_NAME_LEN) return undefined;
    if (BAD_NAME_CHARS_RE.test(name)) return undefined;
    return name;
  }

  /*
   * Idempotency key from the client: undefined/null -> null (not
   * supplied, legacy behaviour), a bounded token string -> the key,
   * anything else -> false (invalid).
   */
  function cleanIdempotencyKey(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !IDEMPOTENCY_KEY_RE.test(value)) return false;
    return value;
  }

  /*
   * Chat/DM text: trimmed, length-bounded, no control characters.
   * Returns the cleaned string or null. Profanity filtering is a
   * separate step (filterProfanity) so callers keep exact ordering.
   */
  function cleanChatText(value, maxLen) {
    if (typeof value !== 'string') return null;
    var text = value.trim();
    var cap = typeof maxLen === 'number' && maxLen > 0 ? maxLen : MAX_CHAT_LEN;
    if (text.length < 1 || text.length > cap) return null;
    if (CONTROL_CHARS_RE.test(text)) return null;
    return text;
  }

  // Basic profanity filter (word-boundary, case-insensitive).
  var PROFANITY_RE = /\b(fuck|shit|bitch|bastard|asshole|dick|pussy|whore|slut|nigger|faggot|chutiya|madarchod|behenchod|bhosdi|gandu|harami)\b/gi;
  function filterProfanity(text) {
    return String(text).replace(PROFANITY_RE, '***');
  }

  return {
    ROOM_CODE_ALPHABET: ROOM_CODE_ALPHABET,
    ROOM_ID_RE: ROOM_ID_RE,
    UID_RE: UID_RE,
    PLAYER_ID_RE: PLAYER_ID_RE,
    IDEMPOTENCY_KEY_RE: IDEMPOTENCY_KEY_RE,
    BAD_NAME_CHARS_RE: BAD_NAME_CHARS_RE,
    CONTROL_CHARS_RE: CONTROL_CHARS_RE,
    MAX_NAME_LEN: MAX_NAME_LEN,
    MAX_ROOM_NAME_LEN: MAX_ROOM_NAME_LEN,
    MAX_CHAT_LEN: MAX_CHAT_LEN,
    MAX_LOBBY_CHAT_LEN: MAX_LOBBY_CHAT_LEN,
    isObj: isObj,
    payloadOf: payloadOf,
    clone: clone,
    toInt: toInt,
    toArray: toArray,
    validUid: validUid,
    validRoomId: validRoomId,
    validPlayerId: validPlayerId,
    validSeat: validSeat,
    validPiece: validPiece,
    cleanName: cleanName,
    cleanRoomName: cleanRoomName,
    cleanIdempotencyKey: cleanIdempotencyKey,
    cleanChatText: cleanChatText,
    filterProfanity: filterProfanity
  };
});
