/*
 * transport.js — transport/session contract (Milestone 2).
 *
 * One interface for every way a game session can run:
 *   online  — server-authoritative (js/transport/online-transport.js)
 *   local   — vs-computer on-device (js/transport/local-transport.js)
 *   future  — pass-and-play (Milestone 5) implements the same contract
 *
 * A Transport is a session object with the methods below. Intents are
 * async and resolve result objects ({ok:true,...} or
 * {ok:false,error,code}); state arrives via onRoom/onOnline callbacks
 * with normalised room snapshots (see docs/CONTRACTS.md for shapes).
 * The UI (js/main.js) talks only to this contract, never to Firebase
 * or /api directly.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Transport = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* Methods every transport session must provide. */
  var SESSION_METHODS = [
    // identity / presence
    'setName', 'joinPresence', 'leavePresence', 'onOnline', 'onlineCount',
    // lobby / rooms
    'listRooms', 'createRoom', 'quickMatch', 'joinRoom', 'spectateRoom',
    'leaveRoom', 'onRoom', 'room', 'role',
    // room lifecycle + play intents
    'setReady', 'addBot', 'removeBot', 'startGame', 'rematch',
    'roll', 'move',
    // teardown
    'destroy'
  ];

  /* Optional methods (online/community); UI feature-detects them. */
  var OPTIONAL_METHODS = [
    'intent', 'onConnection', 'reclaimSeat', 'chat', 'hostMute'
  ];

  /*
   * Structural contract check. Returns {ok:true} or
   * {ok:false, missing:[...]}. Never throws — used by tests and by
   * main.js as a fail-closed guard before wiring a session.
   */
  function assertTransport(session) {
    if (!session || typeof session !== 'object') {
      return { ok: false, missing: SESSION_METHODS.slice() };
    }
    var missing = SESSION_METHODS.filter(function (m) {
      return typeof session[m] !== 'function';
    });
    return missing.length ? { ok: false, missing: missing } : { ok: true };
  }

  return {
    SESSION_METHODS: SESSION_METHODS,
    OPTIONAL_METHODS: OPTIONAL_METHODS,
    assertTransport: assertTransport
  };
});
