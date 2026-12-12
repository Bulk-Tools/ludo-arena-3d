/*
 * local-transport.js — on-device (vs-computer / offline) transport.
 *
 * Thin factory over Net.createSession(Net.memoryTransport()): the
 * whole flow (presence, rooms, bot driving, turn timer) runs locally
 * on an in-memory tree. Same transport contract as online
 * (js/transport/transport.js), which is what lets pass-and-play
 * (Milestone 5) reuse the UI without a second code path.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../net.js'));
  } else {
    root.LocalTransport = factory(root.Net);
  }
})(typeof self !== 'undefined' ? self : this, function (Net) {
  'use strict';

  function assertNet() {
    if (!Net || typeof Net.createSession !== 'function' ||
        typeof Net.memoryTransport !== 'function') {
      throw new Error('LocalTransport: Net local session unavailable');
    }
  }

  /* opts: {uid, name, turnMs, botDelayMs, heartbeatMs, awayMs}. */
  function createLocalTransport(opts) {
    assertNet();
    return Net.createSession(Net.memoryTransport(), opts || {});
  }

  /*
   * Shared-tree variant: several local sessions on one in-memory tree
   * (e.g. the vs-computer setup host that fills seats then leaves).
   * const tree = LocalTransport.sharedTree();
   * const a = LocalTransport.createLocalTransportOn(tree, {...});
   */
  function sharedTree() {
    assertNet();
    return Net.memoryTransport();
  }
  function createLocalTransportOn(tree, opts) {
    assertNet();
    if (!tree) throw new Error('LocalTransport: shared tree required');
    return Net.createSession(tree, opts || {});
  }

  return {
    createLocalTransport: createLocalTransport,
    sharedTree: sharedTree,
    createLocalTransportOn: createLocalTransportOn
  };
});
