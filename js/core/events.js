/*
 * events.js — structured game-log events (Milestone 6).
 * Server/offline engine emit language-neutral events; the client renders
 * them in the viewer's language (js/i18n.js renderEvent). Legacy string
 * log lines (pre-2.6.0 rooms) pass through normalize unchanged and are
 * pattern-translated client-side for back-compat.
 * Event shape: {e:type, s:seat?, n:number?, name?, v:[victimSeats],
 *               team:0|1? (2v2 events: teamWon)}
 * Whitelisted + bounded: a forged/oversized entry can never inject text
 * beyond a short display name, which clients render via textContent.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GameEvents = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var TYPES = [
    'roomCreated', 'gameStarted', 'rematch', 'joined', 'leftBot',
    'disconnectedBot', 'reconnected', 'rejoined', 'hostChanged',
    'botAdded', 'rolled', 'moved', 'captured', 'reachedHome',
    'enteredTrack', 'won', 'timeoutAuto', 'timeout', 'threeSixes',
    'noMoveRollAgain', 'noMove', 'muted', 'unmuted',
    // 2v2 team mode (v2.7.0), replay/history-ready structured types:
    'teamGameStarted', 'seatFinished', 'teamWon',
    // Host-approve recovery audit events (v2.8.0):
    'recoveryRequested', 'recoveryApproved', 'recoveryDeclined'
  ];
  function isObj(x) { return !!x && typeof x === 'object' && !Array.isArray(x); }
  function seatOk(s) { return Number.isInteger(s) && s >= 0 && s <= 3; }

  function make(type, fields) {
    var ev = { e: type };
    fields = fields || {};
    if (seatOk(fields.s)) ev.s = fields.s;
    if (Number.isInteger(fields.n) && fields.n >= 1 && fields.n <= 6) ev.n = fields.n;
    if (typeof fields.name === 'string' && fields.name) {
      ev.name = fields.name.slice(0, 32);
    }
    if (fields.team === 0 || fields.team === 1) ev.team = fields.team;
    if (Array.isArray(fields.v)) {
      var v = fields.v.filter(seatOk).slice(0, 12);
      if (v.length) ev.v = v;
    }
    return ev;
  }

  /** Validate one stored entry; legacy strings pass through (bounded). */
  function normalizeEntry(raw) {
    if (typeof raw === 'string') {
      var s = raw.slice(0, 120);
      return s ? s : null;
    }
    if (!isObj(raw) || TYPES.indexOf(raw.e) === -1) return null;
    return make(raw.e, raw);
  }

  function normalizeLog(raw, cap) {
    var arr = Array.isArray(raw) ? raw
      : (isObj(raw) ? Object.keys(raw).sort(function (a, b) {
          return Number(a) - Number(b);
        }).map(function (k) { return raw[k]; }) : []);
    var out = [];
    arr.forEach(function (x) {
      var e = normalizeEntry(x);
      if (e !== null) out.push(e);
    });
    return out.slice(-(cap || 30));
  }

  /** Stable identity for dedupe (timeout double-log guard). */
  function key(entry) {
    return typeof entry === 'string' ? 's:' + entry : 'e:' + JSON.stringify(entry);
  }
  function isTimeout(entry) {
    return (isObj(entry) && (entry.e === 'timeout' || entry.e === 'timeoutAuto')) ||
      (typeof entry === 'string' && entry.indexOf('ran out of time') !== -1);
  }

  return {
    TYPES: TYPES, make: make, normalizeEntry: normalizeEntry,
    normalizeLog: normalizeLog, key: key, isTimeout: isTimeout
  };
});
