/*
 * local-transport.js — on-device offline transport (Milestone 4).
 * Vs-computer and pass-and-play share the session contract + rules
 * engine with online play. One local session per human seat sits on a
 * shared in-memory tree; a proxy presents them as one session whose
 * current seat follows the human whose turn it is. Bots are driven by
 * the host local session. Nothing here touches network/Firebase//api.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('../net.js'), require('../core/offline.js'),
      require('../core/events.js'));
  } else {
    root.LocalTransport = factory(root.Net, root.LudoOffline, root.GameEvents);
  }
})(typeof self !== 'undefined' ? self : this, function (Net, Offline, GameEvents) {
  'use strict';
  function assertNet() {
    if (!Net || typeof Net.createSession !== 'function' ||
        typeof Net.memoryTransport !== 'function') {
      throw new Error('LocalTransport: Net local session unavailable');
    }
  }
  function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function createLocalTransport(opts) {
    assertNet();
    return Net.createSession(Net.memoryTransport(), opts || {});
  }
  function sharedTree() { assertNet(); return Net.memoryTransport(); }
  function createLocalTransportOn(tree, opts) {
    assertNet();
    if (!tree) throw new Error('LocalTransport: shared tree required');
    return Net.createSession(tree, opts || {});
  }

  /* {setup, restoredRoom, ownerUid, ownerSeat, sessionOpts, tree}
   * -> proxy session; await proxy.ready before startGame(). */
  function createOfflineTransport(opts) {
    assertNet();
    opts = opts || {};
    if (!Offline) throw new Error('LocalTransport: offline core unavailable');
    var setup = Offline.normalizeSetup(opts.setup);
    if (!setup) throw new Error('LocalTransport: invalid offline setup');
    var tree = opts.tree || sharedTree();
    var sessionOpts = opts.sessionOpts || {};
    var ownerSeat = typeof opts.ownerSeat === 'number'
      ? opts.ownerSeat : Offline.firstHumanSeat(setup);
    if (!setup.seats[ownerSeat] || setup.seats[ownerSeat].type !== 'human') {
      ownerSeat = Offline.firstHumanSeat(setup);
    }
    var ownerUid = String(opts.ownerUid || 'local-owner');
    var restored = opts.restoredRoom ? clone(opts.restoredRoom) : null;
    if (restored && !Offline.validRoomSnapshot(restored, setup)) {
      throw new Error('LocalTransport: invalid saved offline room');
    }
    var roomId = restored ? restored.id
      : 'OFF' + Math.floor(Math.random() * 1e9).toString(36).toUpperCase();
    var humans = Offline.humanSeats(setup);
    var hostSeat = humans[0];
    function uidForSeat(seat) {
      if (restored && restored.seats[seat]) return restored.seats[seat].uid;
      if (seat === ownerSeat) return ownerUid;
      return 'local-' + setup.mode + '-seat-' + seat + '-' + ownerUid;
    }
    var sessions = {};
    humans.forEach(function (seat) {
      sessions[seat] = Net.createSession(tree, Object.assign({}, sessionOpts, {
        uid: uidForSeat(seat), name: setup.seats[seat].name
      }));
    });
    var hostSession = sessions[hostSeat];
    var destroyed = false;
    var paused = false;
    function seedRoom() {
      if (restored) return tree.set('rooms/' + roomId, restored);
      var seats = {};
      setup.seats.forEach(function (seat, i) {
        if (seat.type === 'empty') seats[String(i)] = null;
        else if (seat.type === 'bot') {
          seats[String(i)] = { uid: 'bot-' + i + '-' + roomId,
            name: seat.name, bot: true, ready: true };
        } else {
          seats[String(i)] = { uid: uidForSeat(i), name: seat.name,
            bot: false, ready: true };
        }
      });
      return tree.set('rooms/' + roomId, {
        name: (typeof window !== 'undefined' && window.I18N)
          ? window.I18N.t(setup.mode === 'pass' ? 'passPlay' : 'vsComputer')
          : (setup.mode === 'pass' ? 'Pass and Play' : 'Play vs Computer'),
        host: uidForSeat(hostSeat), options: clone(setup.options),
        chat: [], muted: {}, status: 'waiting', createdAt: Date.now(),
        startedAt: null, seats: seats, spectators: {}, state: null,
        log: [GameEvents.make('roomCreated')]
      });
    }
    var ready = seedRoom().then(function () {
      var chain = Promise.resolve();
      humans.forEach(function (seat) {
        chain = chain.then(function () {
          return sessions[seat].joinPresence();
        }).then(function () { return sessions[seat].joinRoom(roomId); });
      });
      return chain;
    }).then(function () { return proxy; });
    function currentRoom() {
      return typeof hostSession.room === 'function' ? hostSession.room() : null;
    }
    function roleFor(room) {
      var seat = ownerSeat;
      if (room && room.state) {
        if (room.status === 'playing' &&
            setup.seats[room.state.turn].type === 'human') {
          seat = room.state.turn;
        } else if (room.status === 'finished' && room.state.winner != null) {
          // 2v2: either winning teammate represents the finished game.
          var winSeats = room.state.winningTeam === 0 ||
              room.state.winningTeam === 1
            ? [room.state.winningTeam, room.state.winningTeam + 2]
            : [room.state.winner];
          for (var w = 0; w < winSeats.length; w++) {
            if (setup.seats[winSeats[w]].type === 'human') {
              seat = winSeats[w];
              break;
            }
          }
        }
      }
      return { seat: seat, spectator: false, host: true };
    }
    function turnSession() {
      var room = currentRoom();
      return room && room.state ? (sessions[room.state.turn] || null) : null;
    }
    function stopSessions() {
      humans.forEach(function (seat) {
        try { sessions[seat]._crash(); } catch (e) { /* stopped */ }
      });
    }
    var proxy = {
      uid: ownerUid, name: setup.seats[ownerSeat].name,
      mode: setup.mode, ownerSeat: ownerSeat, ready: ready,
      setup: function () { return clone(setup); },
      isPaused: function () { return paused; },
      exportSave: function (savedAt) {
        return Offline.makeSave(setup, currentRoom(), savedAt);
      },
      pause: function () {
        var save = proxy.exportSave();
        paused = true; stopSessions();
        return save;
      },
      setName: function (newName) {
        setup.seats[ownerSeat].name = String(newName).slice(0, 16);
        proxy.name = setup.seats[ownerSeat].name;
        return sessions[ownerSeat].setName(proxy.name);
      },
      joinPresence: function () {
        return Promise.all(humans.map(function (s) {
          return sessions[s].joinPresence();
        })).then(function () {});
      },
      leavePresence: function () {
        return Promise.all(humans.map(function (s) {
          return sessions[s].leavePresence();
        })).then(function () {});
      },
      onOnline: function (cb) { cb(humans.length); return function () {}; },
      onlineCount: function () { return humans.length; },
      listRooms: function (cb) { cb([]); return function () {}; },
      createRoom: function () { return Promise.resolve(roomId); },
      quickMatch: function () { return Promise.resolve(false); },
      joinRoom: function () { return Promise.resolve(roleFor(currentRoom())); },
      spectateRoom: function () { return Promise.resolve(false); },
      leaveRoom: function () {
        if (destroyed) return Promise.resolve();
        destroyed = true; stopSessions();
        var jobs = [tree.remove('rooms/' + roomId)];
        humans.forEach(function (seat) {
          jobs.push(tree.remove('presence/' + uidForSeat(seat)));
        });
        return Promise.all(jobs).then(function () {});
      },
      onRoom: function (cb) {
        return hostSession.onRoom(function (room) { cb(room, roleFor(room)); });
      },
      room: currentRoom,
      role: function () { return roleFor(currentRoom()); },
      chat: function (payload) {
        return (turnSession() || hostSession).chat(payload);
      },
      setReady: function () { return Promise.resolve(true); },
      addBot: function (seat) { return hostSession.addBot(seat); },
      removeBot: function (seat) { return hostSession.removeBot(seat); },
      startGame: function () {
        return ready.then(function () { return hostSession.startGame(); });
      },
      rematch: function () { return hostSession.rematch(); },
      roll: function () {
        var s = turnSession();
        return s ? s.roll() : Promise.resolve(false);
      },
      move: function (piece) {
        var s = turnSession();
        return s ? s.move(piece) : Promise.resolve(false);
      },
      destroy: function () { return proxy.leaveRoom(); },
      _crash: function () { paused = true; stopSessions(); }
    };
    return proxy;
  }

  return {
    createLocalTransport: createLocalTransport,
    sharedTree: sharedTree,
    createLocalTransportOn: createLocalTransportOn,
    createOfflineTransport: createOfflineTransport
  };
});
