/*
 * online-transport.js — server-authoritative transport adapter.
 *
 * Thin factory over Net.createOnlineSession (js/net.js): clients send
 * intents via HTTPS POST /api/* with a Firebase Anonymous Auth ID
 * token; the server decides dice/moves/winner and writes RTDB;
 * clients listen to rooms read-only. Exposes the transport contract
 * (js/transport/transport.js). No behaviour of its own.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../net.js'));
  } else {
    root.OnlineTransport = factory(root.Net);
  }
})(typeof self !== 'undefined' ? self : this, function (Net) {
  'use strict';

  /* opts: {config, name, rules, bot, apiBase} — see Net.createOnlineSession. */
  function createOnlineTransport(opts) {
    if (!Net || typeof Net.createOnlineSession !== 'function') {
      throw new Error('OnlineTransport: Net.createOnlineSession unavailable');
    }
    return Net.createOnlineSession(opts || {});
  }

  return { createOnlineTransport: createOnlineTransport };
});
