/*
 * offline.js — pure offline-mode domain logic (Milestone 4).
 *
 * One validated setup shape for vs-computer and pass-and-play, saved-game
 * snapshots for pause/resume, and device-local stats that are explicitly
 * separate from online ranked profile/leaderboard data. No DOM, network,
 * Firebase or /api access: the same module runs in Node tests and browser.
 */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./game-config.js'));
  } else {
    root.LudoOffline = factory(root.GameConfig);
  }
})(typeof self !== 'undefined' ? self : this, function (GameConfig) {
  'use strict';

  var SAVE_VERSION = 2; // v2: checksum + tab stamp (M6 integrity)
  var SEAT_TYPES = ['human', 'bot', 'empty'];
  var MODES = ['computer', 'pass'];

  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function cleanName(v, fallback) {
    var s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
    if (s.length < 2) s = fallback || 'Player';
    return s.slice(0, 16);
  }

  function normalizeOptions(raw) {
    if (GameConfig && typeof GameConfig.cleanOfflineOptions === 'function') {
      return GameConfig.cleanOfflineOptions(raw) ||
        GameConfig.cleanOfflineOptions(null);
    }
    return {
      piecesPerPlayer: 4, turnSeconds: 0, captureBonus: true,
      sixBonus: true, exactFinish: true, botDifficulty: 'normal',
      private: false, teamMode: false
    };
  }

  /*
   * Setup contract:
   * { mode:'computer'|'pass',
   *   seats:[{type:'human'|'bot'|'empty', name} x4],
   *   options:{...offline options, turnSeconds may be 0=off,
   *            teamMode:true for 2v2} }
   * Returns a fresh normalised setup or null. Computer mode is exactly
   * one human plus at least one bot; pass-and-play is 2-4 humans with
   * optional bot fill / empty seats. At least two seats must be filled.
   * 2v2 (options.teamMode) requires ALL four seats filled (bots fill):
   * vs-computer is you + bot teammate vs two bots; pass-and-play is
   * 2-4 humans with bot fill to four.
   */
  function normalizeSetup(raw) {
    if (!isObj(raw) || MODES.indexOf(raw.mode) === -1 ||
        !Array.isArray(raw.seats) || raw.seats.length !== 4) return null;
    var seats = [];
    var humans = 0, bots = 0, filled = 0;
    for (var i = 0; i < 4; i++) {
      var s = raw.seats[i];
      if (!isObj(s) || SEAT_TYPES.indexOf(s.type) === -1) return null;
      var fallback = s.type === 'bot' ? 'Computer' : 'Player ' + (i + 1);
      seats.push({
        type: s.type,
        name: s.type === 'empty' ? '' : cleanName(s.name, fallback)
      });
      if (s.type === 'human') humans++;
      if (s.type === 'bot') bots++;
      if (s.type !== 'empty') filled++;
    }
    if (filled < 2) return null;
    if (raw.mode === 'computer' && (humans !== 1 || bots < 1)) return null;
    if (raw.mode === 'pass' && humans < 2) return null;
    var options = GameConfig &&
      typeof GameConfig.cleanOfflineOptions === 'function'
      ? GameConfig.cleanOfflineOptions(raw.options)
      : normalizeOptions(raw.options);
    if (!options) return null;
    options.private = false;
    if (options.teamMode && filled !== 4) return null;
    return { mode: raw.mode, seats: seats, options: options };
  }

  function humanSeats(setup) {
    var out = [];
    (setup && setup.seats || []).forEach(function (s, i) {
      if (s.type === 'human') out.push(i);
    });
    return out;
  }
  function firstHumanSeat(setup) {
    var h = humanSeats(setup);
    return h.length ? h[0] : null;
  }

  function validRoomSnapshot(room, setup) {
    if (!isObj(room) || typeof room.id !== 'string' || !room.id ||
        ['waiting', 'playing', 'finished'].indexOf(room.status) === -1 ||
        !Array.isArray(room.seats) || room.seats.length !== 4) return false;
    for (var i = 0; i < 4; i++) {
      var want = setup.seats[i].type;
      var seat = room.seats[i];
      if (want === 'empty') { if (seat) return false; continue; }
      if (!isObj(seat) || typeof seat.uid !== 'string' || !seat.uid) return false;
      if (want === 'bot' && seat.bot !== true) return false;
      if (want === 'human' && seat.bot === true) return false;
    }
    if (room.status === 'waiting') return room.state == null;
    var st = room.state;
    if (!isObj(st) || !Array.isArray(st.pieces) || st.pieces.length !== 4 ||
        !(st.turn >= 0 && st.turn <= 3) ||
        typeof st.moveSeq !== 'number' || st.moveSeq < 0) return false;
    var pieces = setup.options.piecesPerPlayer;
    for (var a = 0; a < 4; a++) {
      if (!Array.isArray(st.pieces[a]) || st.pieces[a].length !== pieces) {
        return false;
      }
      for (var b = 0; b < pieces; b++) {
        var p = st.pieces[a][b];
        if (typeof p !== 'number' || p < -1 || p > 56 ||
            Math.floor(p) !== p) return false;
      }
    }
    if (st.dice != null &&
        (!isObj(st.dice) || !(st.dice.value >= 1 && st.dice.value <= 6))) {
      return false;
    }
    if (st.winningTeam != null &&
        st.winningTeam !== 0 && st.winningTeam !== 1) return false;
    return true;
  }

  /* FNV-1a checksum over the save payload: detects corruption/tamper
   * truncation in storage. Not a security MAC (device-local data). */
  function checksum(text) {
    var h = 0x811c9dc5;
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = (h * 0x01000193) >>> 0;
    }
    return ('0000000' + h.toString(16)).slice(-8);
  }
  function saveChecksum(save) {
    return checksum(JSON.stringify([save.savedAt, save.setup, save.room]));
  }
  function makeSave(setup, room, savedAt, tabId) {
    var cleanSetup = normalizeSetup(setup);
    if (!cleanSetup || !validRoomSnapshot(room, cleanSetup) ||
        room.status === 'finished') return null;
    var save = {
      version: SAVE_VERSION,
      savedAt: typeof savedAt === 'number' ? savedAt : Date.now(),
      tabId: typeof tabId === 'string' ? tabId.slice(0, 32) : '',
      setup: cleanSetup,
      room: clone(room)
    };
    save.checksum = saveChecksum(save);
    return save;
  }

  /* Parse + migrate. v1 saves (pre-2.6.0, no checksum) migrate to v2
   * so a saved game survives the app update. A v2 save whose checksum
   * mismatches is corrupt: rejected, never partially restored. */
  function parseSave(raw) {
    var value = raw;
    if (typeof raw === 'string') {
      try { value = JSON.parse(raw); } catch (e) { return null; }
    }
    if (!isObj(value) || (value.version !== 1 && value.version !== 2)) {
      return null;
    }
    var setup = normalizeSetup(value.setup);
    if (!setup || !validRoomSnapshot(value.room, setup) ||
        value.room.status === 'finished') return null;
    var save = {
      version: SAVE_VERSION,
      savedAt: typeof value.savedAt === 'number' ? value.savedAt : 0,
      tabId: typeof value.tabId === 'string' ? value.tabId.slice(0, 32) : '',
      setup: setup,
      room: clone(value.room)
    };
    if (value.version === 2) {
      if (value.checksum !== saveChecksum(save)) return null;
      save.checksum = value.checksum;
    } else {
      save.checksum = saveChecksum(save); // migrated v1 -> v2
    }
    return save;
  }
  /* Distinguish "no save" from "corrupt save" so the UI can discard
   * with a message instead of silently vanishing (M6). */
  function parseSaveDetailed(raw) {
    if (raw == null || raw === '') return { save: null, corrupt: false };
    var save = parseSave(raw);
    return { save: save, corrupt: !save };
  }

  /*
   * Prepare a saved room for resume: timestamps move to "now" so a game
   * paused yesterday does not instantly time out, while turn/dice/pieces
   * are preserved exactly. Spectators/chat from the old in-memory room
   * are dropped (offline room chat is device-local and ephemeral).
   */
  function prepareRestore(save, nowMs) {
    var parsed = parseSave(save);
    if (!parsed) return null;
    var room = clone(parsed.room);
    var now = typeof nowMs === 'number' ? nowMs : Date.now();
    room.options = clone(parsed.setup.options);
    room.spectators = {};
    room.spectatorCount = 0;
    room.chat = [];
    room.createdAt = now;
    if (room.status === 'playing') {
      room.startedAt = now;
      if (room.state) {
        if (room.state.dice) room.state.dice.ts = now;
        if (room.state.lastMove) room.state.lastMove.ts = now;
      }
    }
    return { setup: parsed.setup, room: room, savedAt: parsed.savedAt };
  }

  function emptyStats() {
    return {
      played: 0, won: 0, captures: 0,
      byMode: {
        computer: { played: 0, won: 0 },
        pass: { played: 0, won: 0 }
      },
      profiles: {}
    };
  }
  function nonNegInt(v) {
    return typeof v === 'number' && isFinite(v) && v > 0
      ? Math.floor(v) : 0;
  }
  function normalizeStats(raw) {
    var out = emptyStats();
    if (!isObj(raw)) return out;
    out.played = nonNegInt(raw.played);
    out.won = Math.min(out.played, nonNegInt(raw.won));
    out.captures = nonNegInt(raw.captures);
    MODES.forEach(function (mode) {
      var m = isObj(raw.byMode) && isObj(raw.byMode[mode])
        ? raw.byMode[mode] : {};
      out.byMode[mode].played = nonNegInt(m.played);
      out.byMode[mode].won = Math.min(
        out.byMode[mode].played, nonNegInt(m.won));
    });
    if (isObj(raw.profiles)) {
      Object.keys(raw.profiles).slice(0, 24).forEach(function (name) {
        var p = raw.profiles[name];
        if (!isObj(p)) return;
        var clean = String(name).trim().replace(/\s+/g, ' ').slice(0, 16);
        if (!clean) return;
        var played = nonNegInt(p.played);
        out.profiles[clean] = {
          played: played,
          won: Math.min(played, nonNegInt(p.won)),
          captures: nonNegInt(p.captures)
        };
      });
    }
    return out;
  }

  /*
   * Record one finished OFFLINE game. `winnerSeat` is compared with the
   * device owner's seat for the headline won count; every human profile
   * gets a played game and the winning human (if any) gets the win.
   * 2v2: BOTH teammates get the win (state.winningTeam decides).
   * This never touches online profile/rating/leaderboard data.
   */
  function recordResult(rawStats, setup, room, ownerSeat) {
    var stats = normalizeStats(rawStats);
    var cleanSetup = normalizeSetup(setup);
    if (!cleanSetup || !isObj(room) || room.status !== 'finished' ||
        !isObj(room.state) || room.state.winner == null) return stats;
    var winner = room.state.winner;
    var teamMode = !!(cleanSetup.options && cleanSetup.options.teamMode);
    var winTeam = teamMode ? room.state.winningTeam : null;
    function seatWon(i) {
      return teamMode
        ? (winTeam === 0 || winTeam === 1) && i % 2 === winTeam
        : winner === i;
    }
    stats.played += 1;
    if (seatWon(ownerSeat)) stats.won += 1;
    stats.byMode[cleanSetup.mode].played += 1;
    if (seatWon(ownerSeat)) stats.byMode[cleanSetup.mode].won += 1;
    var captures = room.state.stats && room.state.stats.captures;
    cleanSetup.seats.forEach(function (seat, i) {
      if (seat.type !== 'human') return;
      var profile = stats.profiles[seat.name] ||
        { played: 0, won: 0, captures: 0 };
      profile.played += 1;
      if (seatWon(i)) profile.won += 1;
      if (Array.isArray(captures)) {
        profile.captures += nonNegInt(captures[i]);
        if (i === ownerSeat) stats.captures += nonNegInt(captures[i]);
      }
      stats.profiles[seat.name] = profile;
    });
    return stats;
  }

  /* Offer offline only as a choice; never silently switch modes. */
  function shouldOfferOffline(state, activeKind) {
    return activeKind !== 'local' &&
      (state === 'failed' || state === 'reconnecting' ||
       state === 'offline' || state === 'unavailable');
  }

  return {
    SAVE_VERSION: SAVE_VERSION,
    SEAT_TYPES: SEAT_TYPES.slice(),
    MODES: MODES.slice(),
    normalizeSetup: normalizeSetup,
    humanSeats: humanSeats,
    firstHumanSeat: firstHumanSeat,
    validRoomSnapshot: validRoomSnapshot,
    makeSave: makeSave,
    parseSave: parseSave,
    parseSaveDetailed: parseSaveDetailed,
    checksum: checksum,
    prepareRestore: prepareRestore,
    emptyStats: emptyStats,
    normalizeStats: normalizeStats,
    recordResult: recordResult,
    shouldOfferOffline: shouldOfferOffline
  };
});
