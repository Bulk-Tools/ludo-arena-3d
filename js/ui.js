/*
 * Ludo Arena 3D — UI renderers.
 * Classic script: window.UI. main.js owns state and logic; this file only
 * builds DOM. All user text (names, room names, log lines) is written with
 * textContent — never interpolated into innerHTML.
 */
(function () {
  'use strict';

  var SEAT_NAMES = ['Red', 'Green', 'Yellow', 'Blue'];
  var SEAT_COLORS = ['#d92b1f', '#159947', '#f0a500', '#1f66d1'];
  // Pip positions on a 3x3 grid (row-major indices 0..8) for each dice value.
  var PIPS = {
    1: [4],
    2: [0, 8],
    3: [0, 4, 8],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8]
  };

  function $(selector, root) {
    return (root || document).querySelector(selector);
  }
  function $all(selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  }

  /*
   * el('div', {class:'x', text:'hi', attrs:{...}, on:{click:fn}}, [children])
   * `text` is always set via textContent.
   */
  function el(tag, props, children) {
    var node = document.createElement(tag);
    props = props || {};
    if (props.class) node.className = props.class;
    if (props.id) node.id = props.id;
    if (props.text != null) node.textContent = String(props.text);
    if (props.title) node.title = props.title;
    if (props.attrs) {
      Object.keys(props.attrs).forEach(function (key) {
        node.setAttribute(key, props.attrs[key]);
      });
    }
    if (props.style) {
      Object.keys(props.style).forEach(function (key) {
        node.style[key] = props.style[key];
      });
    }
    if (props.on) {
      Object.keys(props.on).forEach(function (event) {
        node.addEventListener(event, props.on[event]);
      });
    }
    (children || []).forEach(function (child) {
      if (child == null) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  var SEAT_KEYS = ['colorRed', 'colorGreen', 'colorYellow', 'colorBlue'];
  function seatName(seat) {
    return SEAT_KEYS[seat] ? t(SEAT_KEYS[seat]) : t('player');
  }
  var SEAT_SYMBOLS = ['★', '●', '▲', '◆'];
  function seatSymbol(seat) { return SEAT_SYMBOLS[seat] || ''; }
  function flagEmoji(code) {
    if (!code || !/^[A-Z]{2}$/.test(code)) return '';
    return String.fromCodePoint(
      0x1F1E6 + code.charCodeAt(0) - 65,
      0x1F1E6 + code.charCodeAt(1) - 65
    );
  }
  function t(key, vars) {
    return window.I18N ? window.I18N.t(key, vars) : key;
  }
  function teamLabel(team) {
    return window.I18N && window.I18N.teamName
      ? window.I18N.teamName(team) : (team === 1 ? 'Team B' : 'Team A');
  }
  function optionsSummary(options) {
    if (!options) return '';
    var parts = [];
    if (options.teamMode) parts.push(t('teamMode'));
    if (options.piecesPerPlayer && options.piecesPerPlayer !== 4) {
      parts.push(t('piecesSummary', { n: options.piecesPerPlayer }));
    }
    if (options.turnSeconds === 0) parts.push(t('timerOff'));
    else if (options.turnSeconds && options.turnSeconds !== 30) {
      parts.push(t('turnsSummary', { n: options.turnSeconds }));
    }
    if (options.botDifficulty && options.botDifficulty !== 'normal') {
      var lvl = { easy: 'easy', hard: 'hard' }[options.botDifficulty];
      parts.push(t('botsSummary', { level: lvl ? t(lvl) : options.botDifficulty }));
    }
    if (options.exactFinish === false) parts.push(t('bounceFinish'));
    if (options.captureBonus === false) parts.push(t('noCaptureBonus'));
    if (options.sixBonus === false) parts.push(t('noSixBonus'));
    if (options.private) parts.push(t('privateShort'));
    return parts.join(' · ');
  }
  function seatColor(seat) {
    return SEAT_COLORS[seat] || '#d9a441';
  }

  /*
   * Per-seat connection indicator (ChatGPT cycle 1), derived only
   * from data clients already receive: seat.bot/uid + the public
   * presence heartbeat map. Thresholds mirror the server: heartbeat
   * every 5s, away after 15s, bot takeover after 60s.
   *   online       fresh heartbeat (or me, or local game)
   *   away         heartbeat 15-60s old
   *   reconnecting seat taken over by a bot / heartbeat >60s / gone
   *   bot seats    green online dot beside the BOT pill (round 5)
   *   empty        no seat
   * Pure + exported for tests. Presence is display-only: it never
   * authorises anything (server decides turns/takeover).
   */
  function seatConnectionState(seatData, presence, nowMs, myUid) {
    if (!seatData) return 'empty';
    var uid = seatData.uid || '';
    if (uid.indexOf('bot-') === 0) return 'online'; // real bot: always here
    if (myUid && uid === myUid) return 'online';
    if (!presence) return 'online'; // local game: no presence map
    var entry = presence[uid];
    var age = entry && entry.ts ? (nowMs || Date.now()) - entry.ts
      : Infinity;
    if (seatData.bot) return 'reconnecting'; // human seat, bot driving
    if (age <= 15000) return 'online';
    if (age <= 60000) return 'away';
    return 'reconnecting';
  }
  function connectionDot(seatData, presence, nowMs, myUid) {
    var state = seatConnectionState(seatData, presence, nowMs, myUid);
    if (state === 'empty') return null;
    var label = state === 'online' ? t('online')
      : state === 'away' ? t('connAway') : t('connReconnecting');
    return el('span', {
      class: 'conn-dot is-' + state,
      attrs: { role: 'img', 'aria-label': label, title: label }
    });
  }

  /* ---------------- Toasts ---------------- */

  var toastTimers = [];
  function toast(message, type, durationMs) {
    var wrap = $('#toast-wrap');
    if (!wrap || !message) return;
    // Replace an identical toast instead of stacking duplicates.
    $all('.toast', wrap).forEach(function (n) {
      if (n.textContent === message) n.parentNode.removeChild(n);
    });
    // Keep at most 3 toasts on screen.
    while (wrap.children.length >= 3) wrap.removeChild(wrap.firstChild);
    var node = el('div', {
      class: 'toast' + (type ? ' is-' + type : ''),
      text: message,
      attrs: { role: 'status' }
    });
    wrap.appendChild(node);
    var timer = window.setTimeout(function () {
      node.classList.add('is-leaving');
      window.setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 340);
    }, durationMs || 3400);
    toastTimers.push(timer);
  }
  // Turn-scoped toasts (time-up etc.) must not linger into the next
  // turn (play-test round 2, item 7): main.js clears on turn change.
  function clearToasts() {
    toastTimers.forEach(function (timer) { window.clearTimeout(timer); });
    toastTimers = [];
    var wrap = $('#toast-wrap');
    if (wrap) clear(wrap);
  }

  /* ---------------- Screens ---------------- */

  // name: 'lobby' | 'room' | 'hud'  (winner + name modal are overlays)
  function showScreen(name) {
    var announcer = $('#sr-announcer');
    if (announcer) announcer.textContent = '';
    var lobby = $('#screen-lobby');
    var room = $('#screen-room');
    var hud = $('#hud');
    if (lobby) lobby.hidden = name !== 'lobby';
    if (room) room.hidden = name !== 'room';
    if (hud) hud.hidden = name !== 'hud';
    // Main menu belongs to the lobby only: in a room/game the board is
    // primary and the nav must never cover dice/chat (Saud 14:33).
    var nav = $('#main-nav');
    if (nav) nav.hidden = name !== 'lobby';
    var screenChanged = document.body.getAttribute('data-screen') !== name;
    document.body.setAttribute('data-screen', name);
    // v3.1.3: every screen CHANGE starts at the top — leaving a
    // game must not return Home scrolled mid-page with hero clipped.
    // (Guarded: showScreen also fires on every room snapshot.)
    if (screenChanged) {
      if (lobby) lobby.scrollTop = 0;
      if (room) room.scrollTop = 0;
      try { window.scrollTo(0, 0); } catch (e) { /* fixed layout */ }
    }
    // main.js listens to throttle the 3D render loop outside the game.
    try {
      document.dispatchEvent(new window.CustomEvent('ludo:screen', {
        detail: { screen: name, menu: currentMenu }
      }));
    } catch (e) { /* older engines: board keeps full rate */ }
  }

  /* ---------------- Main menu (Milestone 3) ----------------
   * Play / Social / Compete / Me. One panel visible at a time; every
   * feature is <=2 taps away (docs/MENU-MAP.md). Buttons keep
   * aria-current; ArrowLeft/Right move between tabs (RTL-aware). */
  var MENUS = ['play', 'social', 'compete', 'me'];
  var currentMenu = 'play';
  function setMenu(name, focusBtn) {
    if (MENUS.indexOf(name) === -1) name = 'play';
    currentMenu = name;
    document.body.setAttribute('data-menu', name);
    $all('[data-menu-panel]').forEach(function (panel) {
      panel.hidden = panel.getAttribute('data-menu-panel') !== name;
    });
    $all('.main-nav-btn').forEach(function (btn) {
      var active = btn.getAttribute('data-menu') === name;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
      if (active && focusBtn) btn.focus();
    });
    var lobby = $('#screen-lobby');
    if (lobby) lobby.scrollTop = 0;
    try {
      document.dispatchEvent(new window.CustomEvent('ludo:screen', {
        detail: { screen: currentScreen(), menu: name }
      }));
    } catch (e) { /* ignore */ }
    return name;
  }
  function initMenu() {
    var nav = $('#main-nav');
    if (!nav) return;
    $all('.main-nav-btn', nav).forEach(function (btn) {
      btn.addEventListener('click', function () {
        setMenu(btn.getAttribute('data-menu'));
      });
      btn.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        var rtl = document.documentElement.getAttribute('dir') === 'rtl';
        var dir = (e.key === 'ArrowRight') !== rtl ? 1 : -1;
        var i = MENUS.indexOf(currentMenu);
        setMenu(MENUS[(i + dir + MENUS.length) % MENUS.length], true);
      });
    });
    // Progressive disclosure sheets on the Play screen: Create Room and
    // vs Computer options open in place; only one open at a time.
    [['btn-open-create', 'create-sheet'], ['btn-open-vs', 'vs-sheet']]
      .forEach(function (pair) {
        var btn = document.getElementById(pair[0]);
        var sheet = document.getElementById(pair[1]);
        if (!btn || !sheet) return;
        btn.addEventListener('click', function () {
          var open = sheet.hidden;
          ['create-sheet', 'vs-sheet'].forEach(function (id) {
            var other = document.getElementById(id);
            if (other) other.hidden = true;
          });
          $all('.menu-choice[aria-controls]').forEach(function (b) {
            b.setAttribute('aria-expanded', 'false');
          });
          sheet.hidden = !open;
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
          if (open) {
            var first = sheet.querySelector('input,select,button');
            if (first && window.matchMedia &&
                window.matchMedia('(hover: hover)').matches) first.focus();
          }
        });
      });
    setMenu('play');
  }

  function currentScreen() {
    if (!$('#screen-lobby').hidden) return 'lobby';
    if (!$('#screen-room').hidden) return 'room';
    if (!$('#hud').hidden) return 'hud';
    return 'lobby';
  }

  /* ---------------- Top bar ---------------- */

  var lastOnlineCount = null;
  function renderOnline(count) {
    var pill = $('#online-pill');
    var label = $('#online-count');
    if (!pill || !label) return;
    if (count === undefined) count = lastOnlineCount;
    else lastOnlineCount = count;
    var text = count == null || !isFinite(count)
      ? '— ' + t('online') : count + ' ' + t('online');
    pill.classList.remove('is-offline');
    if (label.textContent !== text) label.textContent = text;
  }

  function renderNameButton(name) {
    var label = $('#name-btn-label');
    if (label) label.textContent = name || t('setName');
    var input = $('#lobby-name-input');
    if (input && document.activeElement !== input) input.value = name || '';
  }

  function renderSoundButton(muted) {
    var btn = $('#sound-btn');
    if (!btn) return;
    btn.classList.toggle('is-muted', !!muted);
    btn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    btn.setAttribute('aria-label', muted ? t('sound') : t('sound'));
  }

  /*
   * Landing online state. While connecting/reconnecting the page
   * must never imply online is unavailable: buttons stay enabled
   * (the intent waits for auth) and the note says "connecting".
   * Only a genuinely unconfigured/broken SDK disables online.
   */
  var lastOnlineState = null;
  function setOnlineState(state) {
    lastOnlineState = state;
    var note = $('#online-note');
    var noteText = $('#online-note-text');
    var unavailable = state === 'unavailable';
    var noteKeys = {
      connecting: 'connectingNote',
      reconnecting: 'reconnectingNote',
      recovering: 'backOnlineResync',
      failed: 'connectionLostOffline',
      unavailable: 'onlineSetupNote'
    };
    if (note) note.hidden = state === 'available' || state === 'connected';
    if (noteText && noteKeys[state]) {
      noteText.removeAttribute('data-i18n');
      noteText.textContent = t(noteKeys[state]);
    }
    $all('.online-action').forEach(function (btn) {
      btn.disabled = unavailable;
      btn.setAttribute('aria-busy',
        state === 'connecting' || state === 'reconnecting' ? 'true' : 'false');
    });
    if (unavailable) { lastOnlineCount = null; renderOnline(null); }
  }
  function setOnlineAvailable(available) {
    setOnlineState(available ? 'available' : 'unavailable');
  }
  // Language switch: the online note text is dynamic (data-i18n was
  // removed when set), so re-apply it in the new language instead of
  // leaving the previous language's status string behind.
  function refreshOnlineLanguage() {
    if (lastOnlineState) setOnlineState(lastOnlineState);
  }

  /* ---------------- Lobby rooms ---------------- */

  function filledCount(seats) {
    if (!seats) return 0;
    return seats.filter(function (s) { return !!s; }).length;
  }

  function hostName(room) {
    if (!room || !room.seats) return null;
    for (var i = 0; i < room.seats.length; i++) {
      var s = room.seats[i];
      if (s && room.host && s.uid === room.host) return s.name;
    }
    return null;
  }

  function renderRooms(rooms, handlers) {
    handlers = handlers || {};
    var list = $('#rooms-list');
    var empty = $('#rooms-empty');
    var count = $('#rooms-count');
    if (!list) return;
    rooms = (rooms || []).slice();
    // Waiting rooms first, then newest.
    rooms.sort(function (a, b) {
      var rank = { waiting: 0, playing: 1, finished: 2 };
      var d = (rank[a.status] != null ? rank[a.status] : 3) - (rank[b.status] != null ? rank[b.status] : 3);
      if (d !== 0) return d;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    clear(list);
    if (count) {
      count.textContent = rooms.length && window.I18N
        ? window.I18N.tPlural('roomCount', rooms.length) : '';
    }
    if (empty) empty.hidden = rooms.length > 0;

    rooms.forEach(function (room) {
      var filled = filledCount(room.seats);
      var status = room.status || 'waiting';
      var canJoin = status === 'waiting' && filled < 4;

      var pips = el('div', { class: 'room-card-seats', attrs: { 'aria-hidden': 'true' } });
      for (var i = 0; i < 4; i++) {
        pips.appendChild(el('span', {
          class: 'seat-pip seat-' + i + (room.seats && room.seats[i] ? ' is-filled' : '')
        }));
      }

      var metaParts = [t('playersCount', { n: filled })];
      var optSummary = optionsSummary(room.options);
      if (optSummary) metaParts.push(optSummary);
      var host = hostName(room);
      if (host) metaParts.push(t('hostIs', { name: host }));
      if (room.spectatorCount) {
        metaParts.push(t('spectatorsCount', { n: room.spectatorCount }));
      }

      var joinBtn = el('button', {
        class: 'btn btn-primary btn-small',
        text: canJoin ? t('join') : (status === 'playing' ? t('inGame') : t('full')),
        attrs: { type: 'button' },
        on: {
          click: function () {
            if (handlers.onJoin) handlers.onJoin(room.id);
          }
        }
      });
      joinBtn.disabled = !canJoin;

      var watchBtn = el('button', {
        class: 'btn btn-ghost btn-small',
        text: t('watch'),
        attrs: { type: 'button' },
        on: {
          click: function () {
            if (handlers.onWatch) handlers.onWatch(room.id);
          }
        }
      });

      var card = el('article', { class: 'room-card' }, [
        el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' } }, [
          el('div', { class: 'room-card-name', text: room.name || t('ludoRoom'), title: room.name || '' }),
          el('span', {
            class: 'status-pill' + (status !== 'waiting' ? ' is-' + status : ''),
            text: status === 'waiting' ? t('waiting') : status === 'playing' ? t('playing') : t('finished')
          })
        ]),
        pips,
        el('div', { class: 'room-card-meta', text: metaParts.join('  ·  ') }),
        el('div', { class: 'room-card-actions' }, [joinBtn, watchBtn])
      ]);
      list.appendChild(card);
    });
  }

  // Bot/computer seats are NEVER labelled empty (v3.1.1): a bot seat
  // with a missing/blank name reads Computer, and a local offline
  // bot seat whose snapshot has not landed yet (localBotSeats hint
  // from main.js setup) also reads Computer + BOT, not "— empty".
  function seatIsBot(seatData, seat, localBotSeats) {
    return !!(seatData && seatData.bot) ||
      !!(localBotSeats && localBotSeats[seat]);
  }
  function seatDisplayName(seatData, seat, localBotSeats) {
    if (seatData && seatData.name) return seatData.name;
    if (seatIsBot(seatData, seat, localBotSeats)) return t('computerName');
    return null;
  }

  /* ---------------- Room (waiting) ---------------- */

  function renderRoom(room, role, myUid, handlers) {
    handlers = handlers || {};
    role = role || { seat: null, spectator: true, host: false };
    if (!room) return;

    var title = $('#room-title');
    if (title) title.textContent = room.name || t('ludoRoom');
    var code = $('#room-code');
    if (code) code.textContent = room.id || '—';
    var status = $('#room-status');
    if (status) {
      var st = room.status || 'waiting';
      status.textContent = st === 'waiting' ? t('waiting') : st === 'playing' ? t('playing') : t('finished');
      status.className = 'status-pill' + (st !== 'waiting' ? ' is-' + st : '');
    }
    var invite = $('#invite-link');
    if (invite && handlers.inviteUrl) invite.value = handlers.inviteUrl;

    var rows = $('#seat-rows');
    clear(rows);
    var filled = 0;
    var teamMode = !!(room.options && room.options.teamMode);
    // 2v2 lobby: seats grouped by team (Red+Yellow, then Green+Blue)
    // with a labelled header per team — colour + symbol + team label.
    var seatOrder = teamMode ? [0, 2, 1, 3] : [0, 1, 2, 3];
    seatOrder.forEach(function (seat) {
      var seatData = (room.seats || [])[seat];
      if (teamMode && (seat === 0 || seat === 1)) {
        var team = seat % 2;
        rows.appendChild(el('div', {
          class: 'team-group-head team-' + team,
          text: (team === 0 ? '★▲ ' : '●◆ ') + teamLabel(team)
        }));
      }
      var localBot = seatIsBot(seatData, seat, handlers.localBotSeats);
      if (seatData || localBot) filled++;
      var isMe = !!seatData && seatData.uid === myUid;
      var tags = el('div', { class: 'seat-tags' });
      if (seatData || localBot) {
        if (room.host && seatData && seatData.uid === room.host) {
          tags.appendChild(el('span', { class: 'tag tag-host', text: t('host') }));
        }
        if (localBot) tags.appendChild(el('span', { class: 'tag tag-bot', text: t('bot') }));
        if (teamMode) {
          tags.appendChild(el('span', {
            class: 'tag tag-team team-' + (seat % 2), text: teamLabel(seat % 2)
          }));
        }
        if (isMe) tags.appendChild(el('span', { class: 'tag tag-you', text: t('you') }));
        // Bots are always ready to start; humans show their real state.
        if (localBot || (seatData && seatData.ready)) {
          tags.appendChild(el('span', { class: 'tag tag-ready', text: t('ready') }));
        } else {
          tags.appendChild(el('span', { class: 'tag tag-notready', text: t('notReady') }));
        }
      }

      var action = null;
      if (role.host && !seatData && !localBot) {
        action = el('button', {
          class: 'btn btn-ghost btn-small',
          text: t('addBot'),
          attrs: { type: 'button' },
          on: { click: function () { if (handlers.onAddBot) handlers.onAddBot(seat); } }
        });
      } else if (role.host && seatData && seatData.bot) {
        action = el('button', {
          class: 'btn btn-ghost btn-small',
          text: t('remove'),
          attrs: { type: 'button' },
          on: { click: function () { if (handlers.onRemoveBot) handlers.onRemoveBot(seat); } }
        });
      }

      var row = el('div', {
        class: 'seat-row' + (isMe ? ' is-me' : '') + (!seatData && !localBot ? ' is-empty' : '')
      }, [
        el('span', {
          class: 'seat-chip seat-' + seat, text: seatSymbol(seat),
          attrs: { 'aria-hidden': 'true' }
        }),
        connectionDot(seatData, handlers.presence,
          handlers.nowMs, myUid),
        el('div', { class: 'seat-info' }, [
          el('div', { class: 'seat-color-name', text: seatName(seat) }),
          el('div', {
            class: 'seat-name' + (!seatData && !localBot ? ' is-empty-name' : ''),
            text: (seatData || localBot)
              ? ((seatData && flagEmoji(seatData.flag) ? flagEmoji(seatData.flag) + ' ' : '') +
                 (seatDisplayName(seatData, seat, handlers.localBotSeats) || t('player')) +
                 (seatData && seatData.level ? '  ·  ' + t('levelShort', { n: seatData.level }) : '') +
                 (seatData && seatData.rating ? '  ·  ' + seatData.rating : ''))
              : t('emptySeat')
          })
        ]),
        tags,
        action
      ]);
      rows.appendChild(row);
    });

    var optLine = $('#room-options-line');
    if (optLine) {
      var summary = optionsSummary(room.options);
      optLine.textContent = summary ? t('optionsSummary', { summary: summary }) : '';
      optLine.hidden = !summary;
    }
    var spec = $('#spectator-line');
    if (spec) {
      var n = room.spectatorCount || 0;
      spec.textContent = n > 0
        ? t('spectatorsCount', { n: n })
        : t('noSpectators');
    }

    var hint = $('#room-hint');
    if (hint) {
      if (role.spectator) {
        hint.textContent = t('hintSpectating');
      } else if (role.host && teamMode && filled < 4) {
        hint.textContent = t('needFourPlayers');
      } else if (role.host && filled < 2) {
        hint.textContent = t('hintNeedPlayer');
      } else if (role.host) {
        hint.textContent = t('hintStartWhenReady');
      } else {
        hint.textContent = t('hintWaitingHost');
      }
    }

    var readyBtn = $('#btn-ready');
    if (readyBtn) {
      var mySeatData = role.seat != null && room.seats ? room.seats[role.seat] : null;
      readyBtn.hidden = role.seat == null;
      var isReady = !!(mySeatData && mySeatData.ready);
      readyBtn.classList.toggle('is-ready', isReady);
      var readyLabel = $('#btn-ready-label');
      if (readyLabel) readyLabel.textContent = isReady ? t('readyBang') : t('ready');
      readyBtn.onclick = function () {
        if (handlers.onReady) handlers.onReady(!isReady);
      };
    }

    var startBtn = $('#btn-start');
    if (startBtn) {
      startBtn.hidden = !role.host;
      var needSeats = teamMode ? 4 : 2;
      startBtn.disabled = filled < needSeats;
      startBtn.title = filled < needSeats
        ? t(teamMode ? 'needFourPlayers' : 'needTwoPlayers')
        : t('startGame');
      startBtn.onclick = function () {
        if (handlers.onStart) handlers.onStart();
      };
    }

    var leaveBtn = $('#btn-leave-room');
    if (leaveBtn) {
      leaveBtn.onclick = function () {
        if (handlers.onLeave) handlers.onLeave();
      };
    }
    var copyBtn = $('#btn-copy-invite');
    if (copyBtn) {
      copyBtn.onclick = function () {
        if (handlers.onCopyInvite) handlers.onCopyInvite();
      };
    }
  }

  /* ---------------- HUD ---------------- */

  function finishedCount(room, seat) {
    var pieces = room && room.state && room.state.pieces;
    if (!pieces || !pieces[seat]) return 0;
    if (window.LudoRules && typeof window.LudoRules.finishedCount === 'function') {
      try { return window.LudoRules.finishedCount(pieces, seat); } catch (e) { /* fall through */ }
    }
    return pieces[seat].filter(function (p) { return p === 56; }).length;
  }

  /*
   * value: 1..6 to show pips, or null for the ready-to-roll idle face
   * (a clear "?" instead of a blank square). stale: value is a previous
   * roll that is no longer live — dimmed so it cannot be misread.
   */
  var lastDiceRenderKey = '';
  function renderDice(value, canRoll, label, stale) {
    var btn = $('#dice-btn');
    var pips = $('#dice-pips');
    var labelEl = $('#dice-label');
    if (!btn || !pips) return;
    var renderKey = [value, canRoll, label, stale,
      window.I18N && window.I18N.lang()].join('|');
    if (renderKey === lastDiceRenderKey && pips.children.length === 9) return;
    lastDiceRenderKey = renderKey;
    // v3.2.0: while the dice tumbles, board2d owns the pips
    // (decelerating flips, settle on server face). HUD repaints
    // still update label/disabled/aria below, never the face.
    if (btn.classList.contains('is-rolling')) {
      btn.classList.toggle('can-roll', !!canRoll);
      btn.disabled = !canRoll;
      btn.setAttribute('aria-label', canRoll ? t('rollDiceAria')
        : (value ? t('diceRolledAria', { n: value }) : t('diceAria')));
      if (labelEl) labelEl.textContent = label || (canRoll ? t('roll') : t('diceAria'));
      lastDiceRenderKey = ''; // repaint settled face after tumble
      return;
    }
    clear(pips);
    var on = PIPS[value] || [];
    for (var i = 0; i < 9; i++) {
      var isOn = on.indexOf(i) !== -1;
      pips.appendChild(el('span', {
        class: 'dice-pip' + (isOn ? ' is-on' : '') + (value === 1 && i === 4 ? ' is-center-red' : '')
      }));
    }
    btn.classList.toggle('is-idle', value == null);
    btn.classList.toggle('is-stale', !!stale && value != null);
    btn.classList.toggle('can-roll', !!canRoll);
    btn.disabled = !canRoll;
    btn.setAttribute('aria-label', canRoll ? t('rollDiceAria')
      : (value ? t('diceRolledAria', { n: value }) : t('diceAria')));
    if (labelEl) labelEl.textContent = label || (canRoll ? t('roll') : t('diceAria'));
  }

  // fraction: 1 = full time left, 0 = expired. null hides the timer.
  // secondsLeft: whole seconds for the numeric countdown (urgent <= 5).
  function updateTimer(fraction, secondsLeft) {
    var track = $('#timer-track');
    var bar = $('#timer-bar');
    var seconds = $('#timer-seconds');
    var urgent = fraction != null && secondsLeft != null
      ? secondsLeft <= 5
      : fraction != null && fraction < 0.25;
    if (track) track.classList.toggle('is-active', fraction != null);
    if (bar) {
      var f = fraction == null ? 0 : Math.max(0, Math.min(1, fraction));
      bar.style.transform = 'scaleX(' + f + ')';
      bar.classList.toggle('is-urgent', urgent);
    }
    if (seconds) {
      var show = fraction != null && secondsLeft != null;
      seconds.classList.toggle('is-active', show);
      seconds.classList.toggle('is-urgent', show && urgent);
      seconds.textContent = show ? t('seconds', { n: Math.max(0, secondsLeft) }) : '';
    }
    $all('.card-timer-fill').forEach(function (fill) {
      var f2 = fraction == null ? 0 : Math.max(0, Math.min(1, fraction));
      fill.style.transform = 'scaleX(' + f2 + ')';
      fill.classList.toggle('is-urgent', urgent);
    });
  }

  /*
   * uiState: { myTurn, canRoll, canMovePieces, deadlineMs, nowMs,
   *            bannerText, diceValue, diceLabel, myUid }
   */
  function renderHud(room, role, uiState, handlers) {
    handlers = handlers || {};
    uiState = uiState || {};
    role = role || { seat: null, spectator: true, host: false };
    if (!room) return;
    var state = room.state || null;
    var turn = state ? state.turn : null;
    var playing = room.status === 'playing';

    var wrap = $('#hud-players');
    clear(wrap);
    (room.seats || []).forEach(function (seatData, seat) {
      var isTurn = playing && turn === seat;
      var isMe = !!seatData && ((uiState.myUid && seatData.uid === uiState.myUid) ||
        uiState.mySeat === seat);
      var done = finishedCount(room, seat);

      var totalPieces = room.options && room.options.piecesPerPlayer
        ? room.options.piecesPerPlayer : 4;
      var pips = el('span', { class: 'finished-pips', attrs: { 'aria-hidden': 'true' } });
      for (var i = 0; i < totalPieces; i++) {
        pips.appendChild(el('span', { class: 'finished-pip' + (i < done ? ' is-done' : '') }));
      }

      var subChildren = [pips, el('span', {
        class: 'home-count', text: t('homeCount', { done: done, total: totalPieces })
      })];
      if (seatData && seatData.level) {
        subChildren.push(el('span', { class: 'tag tag-level', text: t('levelShort', { n: seatData.level }) }));
      }
      var localBot = seatIsBot(seatData, seat, uiState.localBotSeats);
      if (localBot) subChildren.push(el('span', { class: 'tag tag-bot', text: t('bot') }));
      if (room.options && room.options.teamMode) {
        subChildren.push(el('span', {
          class: 'tag tag-team team-' + (seat % 2), text: teamLabel(seat % 2)
        }));
      }
      if (isMe) subChildren.push(el('span', { class: 'tag tag-you', text: t('you') }));
      var connDot = connectionDot(seatData, uiState.presence,
        uiState.nowMs, uiState.myUid);
      if (connDot) subChildren.push(connDot);
      if (isTurn && !uiState.myTurn) {
        subChildren.push(el('span', { class: 'thinking', attrs: { 'aria-label': t('thinking') } }, [
          el('i'), el('i'), el('i')
        ]));
      }

      var isEffective = playing && uiState.effectiveSeat === seat &&
        uiState.effectiveSeat !== turn;
      var card = el('div', {
        class: 'player-card' + (isTurn ? ' is-turn' : '') +
          (isEffective ? ' is-effective' : '') +
          (room.options && room.options.teamMode ? ' team-' + (seat % 2) : '') +
          (!seatData && !localBot ? ' is-empty' : '')
      }, [
        el('span', {
          class: 'seat-chip seat-' + seat, text: seatSymbol(seat),
          attrs: { 'aria-hidden': 'true' }
        }),
        el('div', { class: 'player-info' }, [
          el('div', {
            class: 'player-name',
            text: (seatData || localBot)
              ? ((seatData && flagEmoji(seatData.flag) ? flagEmoji(seatData.flag) + ' ' : '') +
                 (seatDisplayName(seatData, seat, uiState.localBotSeats) || seatName(seat)))
              : t('seatEmpty', { color: seatName(seat) }),
            title: seatData ? (seatData.name || '') : ''
          }),
          el('div', { class: 'player-sub' }, subChildren)
        ]),
        el('div', { class: 'card-timer', attrs: { 'aria-hidden': 'true' } }, [
          el('div', { class: 'card-timer-fill' })
        ])
      ]);
      wrap.appendChild(card);
    });

    var banner = $('#turn-banner');
    if (banner) {
      banner.textContent = uiState.bannerText || defaultBanner(room, role, uiState);
      banner.classList.toggle('is-my-turn', !!uiState.myTurn && playing);
    }

    if (uiState.deadlineMs && playing) {
      var now = uiState.nowMs || Date.now();
      var msLeft = uiState.deadlineMs - now;
      updateTimer(msLeft / (uiState.turnMs || 30000), Math.ceil(msLeft / 1000));
    } else {
      updateTimer(null);
    }

    var specBanner = $('#spectator-banner');
    if (specBanner) {
      var specN = room.spectatorCount || 0;
      // Round 5: spectator count always visible IN GAME for players
      // too (👁 n, including 0), not only in the lobby/waiting room.
      specBanner.hidden = false;
      specBanner.setAttribute('aria-label', t('spectatorsCount', { n: specN }));
      var specText = $('#spectator-banner-text');
      if (specText) {
        var teamPrefix = room.options && room.options.teamMode
          ? t('teamMode') + ' · ' : '';
        specText.textContent = teamPrefix + (role.spectator
          ? t('spectating') + ' · 👁 ' + specN
          : '👁 ' + specN);
      }
    }

    renderDice(uiState.diceValue, !!uiState.canRoll, uiState.diceLabel, !!uiState.diceStale);

    var diceBtn = $('#dice-btn');
    if (diceBtn) {
      diceBtn.onclick = function () {
        if (handlers.onRoll) handlers.onRoll();
      };
    }
    var leaveBtn = $('#btn-leave-hud');
    if (leaveBtn) {
      leaveBtn.onclick = function () {
        if (handlers.onLeave) handlers.onLeave();
      };
    }
    var pauseBtn = $('#btn-pause-hud');
    if (pauseBtn) {
      pauseBtn.hidden = !uiState.canPause;
      pauseBtn.onclick = function () {
        if (handlers.onPause) handlers.onPause();
      };
    }
  }

  function defaultBanner(room, role, uiState) {
    if (room.status === 'finished') return t('gameOver');
    if (room.status !== 'playing' || !room.state) return t('waiting') + '…';
    if (uiState.myTurn) {
      return uiState.canMovePieces ? t('tapPiece') : t('yourTurn');
    }
    var seatData = room.seats && room.seats[room.state.turn];
    var who = seatData && seatData.name ? seatData.name : seatName(room.state.turn);
    if (room.options && room.options.teamMode) {
      return t('teamTurnBanner', {
        team: teamLabel(room.state.turn % 2), name: who
      });
    }
    return t('isPlaying', { name: who });
  }

  function renderLog(lines) {
    var wrap = $('#move-log');
    var list = $('#log-lines');
    if (!wrap || !list) return;
    var deduped = (lines || []).filter(function (line, i, arr) {
      if (i === 0) return true;
      var prev = arr[i - 1];
      var same = JSON.stringify(line) === JSON.stringify(prev);
      var timeout = (line && line.e && line.e.indexOf('timeout') === 0) ||
        String(line).indexOf('ran out of time') !== -1;
      return !(same && timeout);
    });
    var shown = deduped.slice(-6);
    wrap.classList.toggle('is-empty', shown.length === 0);
    clear(list);
    shown.forEach(function (line, i) {
      list.appendChild(el('div', {
        class: 'log-line' + (i === shown.length - 1 ? ' is-newest' : ''),
        text: window.I18N ? window.I18N.translateLog(line) : line
      }));
    });
  }

  /* ---------------- Winner ---------------- */

  function showWinner(info, handlers) {
    handlers = handlers || {};
    info = info || {};
    var overlay = $('#winner-overlay');
    if (!overlay) return;
    var title = $('#winner-title');
    var isTeamWin = info.team === 0 || info.team === 1;
    if (title) {
      title.textContent = isTeamWin
        ? t('teamWins', { team: teamLabel(info.team) }).toUpperCase()
        : t('redWins', { color: seatName(info.seat) }).toUpperCase();
      title.style.color = seatColor(info.seat);
    }
    var name = $('#winner-name');
    if (name) {
      if (isTeamWin) {
        var both = (info.teamNames || []).filter(Boolean).join(' + ');
        name.textContent = (info.isMe ? t('yourTeamWon') + ' ' : '') +
          (both || teamLabel(info.team));
      } else {
        name.textContent = info.isMe
          ? t('congratulations', { name: info.name || t('champion') })
          : (info.name || seatName(info.seat));
      }
    }
    var stats = $('#winner-stats');
    if (stats) {
      var parts = [];
      if (info.moves != null) {
        parts.push(t('finishedInMoves', { n: info.moves }));
      }
      if (info.durationSec != null) {
        var mins = Math.floor(info.durationSec / 60);
        var secs = info.durationSec % 60;
        parts.push(mins > 0 ? mins + 'm ' + secs + 's' : secs + 's');
      }
      if (info.captures != null) parts.push(t('capturesCount', { n: info.captures }));
      if (info.sixes != null) parts.push(t('sixesCount', { n: info.sixes }));
      if (info.xpGain != null) parts.push('+' + info.xpGain + ' XP');
      if (info.ratingDelta != null) {
        parts.push(t('ratingDelta', {
          delta: (info.ratingDelta >= 0 ? '+' : '') + info.ratingDelta
        }));
      }
      if (info.achievements && info.achievements.length) {
        parts.push(t('badgeEarned', { badges: info.achievements.join(', ') }));
      }
      stats.textContent = parts.join('  ·  ');
    }
    var shareBtn = $('#btn-share-result');
    if (shareBtn) {
      shareBtn.onclick = function () {
        if (handlers.onShare) handlers.onShare();
      };
    }
    var rematch = $('#btn-rematch');
    if (rematch) {
      rematch.disabled = !info.canRematch;
      var label = $('#btn-rematch-label');
      if (label) label.textContent = info.canRematch ? t('rematch') : t('waitingHost');
      rematch.onclick = function () {
        if (handlers.onRematch) handlers.onRematch();
      };
    }
    var watchReplay = $('#btn-watch-replay');
    if (watchReplay) {
      watchReplay.hidden = !handlers.onWatchReplay;
      watchReplay.onclick = function () {
        if (handlers.onWatchReplay) handlers.onWatchReplay();
      };
    }
    var copyReplay = $('#btn-copy-replay');
    if (copyReplay) {
      copyReplay.hidden = !handlers.onCopyReplay;
      copyReplay.onclick = function () {
        if (handlers.onCopyReplay) handlers.onCopyReplay();
      };
    }
    var lobby = $('#btn-winner-lobby');
    if (lobby) {
      lobby.onclick = function () {
        if (handlers.onLobby) handlers.onLobby();
      };
    }
    overlay.hidden = false;
  }

  function hideWinner() {
    var overlay = $('#winner-overlay');
    if (overlay) overlay.hidden = true;
  }

  function isWinnerVisible() {
    var overlay = $('#winner-overlay');
    return !!overlay && !overlay.hidden;
  }

  /* ---------------- Name modal ---------------- */

  var nameSubmitHandler = null;

  function bindNameModal(handlers) {
    handlers = handlers || {};
    nameSubmitHandler = handlers.onSubmit || null;
    var btn = $('#btn-name-play');
    var input = $('#name-input');
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.addEventListener('click', submitName);
    }
    if (input && !input.dataset.bound) {
      input.dataset.bound = '1';
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          submitName();
        }
      });
      input.addEventListener('input', function () { setNameError(''); });
    }
  }

  function submitName() {
    var input = $('#name-input');
    var value = input ? input.value.trim() : '';
    if (nameSubmitHandler) nameSubmitHandler(value);
  }

  function showNameModal(prefill) {
    var modal = $('#name-modal');
    if (!modal) return;
    var input = $('#name-input');
    if (input && prefill != null) input.value = prefill;
    setNameError('');
    modal.hidden = false;
    if (input) {
      // Slight delay so mobile keyboards open after the panel animation.
      window.setTimeout(function () {
        input.focus();
        input.select();
      }, 60);
    }
  }

  function hideNameModal() {
    var modal = $('#name-modal');
    if (modal) modal.hidden = true;
  }

  function isNameModalVisible() {
    var modal = $('#name-modal');
    return !!modal && !modal.hidden;
  }

  function setNameError(message) {
    var error = $('#name-error');
    if (!error) return;
    error.textContent = message || '';
    error.hidden = !message;
  }

  /* ---------------- Colour picker ---------------- */

  function bindColorPicker(onPick) {
    var picker = $('#color-picker');
    if (!picker) return;
    $all('.color-dot', picker).forEach(function (dot) {
      dot.addEventListener('click', function () {
        var seat = parseInt(dot.getAttribute('data-seat'), 10);
        setColorPicker(seat);
        if (onPick) onPick(seat);
      });
    });
  }

  function setColorPicker(seat) {
    var picker = $('#color-picker');
    if (!picker) return;
    $all('.color-dot', picker).forEach(function (dot) {
      var selected = parseInt(dot.getAttribute('data-seat'), 10) === seat;
      dot.classList.toggle('is-selected', selected);
      dot.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
    var label = $('#color-picker-name');
    if (label) label.textContent = seatName(seat);
  }

  window.UI = {
    $: $,
    $all: $all,
    el: el,
    escapeHtml: escapeHtml,
    SEAT_NAMES: SEAT_NAMES,
    SEAT_COLORS: SEAT_COLORS,
    seatName: seatName,
    seatColor: seatColor,
    seatSymbol: seatSymbol,
    flagEmoji: flagEmoji,
    optionsSummary: optionsSummary,
    teamLabel: teamLabel,
    toast: toast,
    clearToasts: clearToasts,
    showScreen: showScreen,
    currentScreen: currentScreen,
    initMenu: initMenu,
    setMenu: setMenu,
    MENUS: MENUS,
    currentMenu: function () { return currentMenu; },
    renderOnline: renderOnline,
    renderNameButton: renderNameButton,
    renderSoundButton: renderSoundButton,
    setOnlineAvailable: setOnlineAvailable,
    setOnlineState: setOnlineState,
    refreshOnlineLanguage: refreshOnlineLanguage,
    seatDisplayName: seatDisplayName,
    seatConnectionState: seatConnectionState,
    renderRooms: renderRooms,
    renderRoom: renderRoom,
    renderHud: renderHud,
    renderDice: renderDice,
    updateTimer: updateTimer,
    renderLog: renderLog,
    showWinner: showWinner,
    hideWinner: hideWinner,
    isWinnerVisible: isWinnerVisible,
    bindNameModal: bindNameModal,
    showNameModal: showNameModal,
    hideNameModal: hideNameModal,
    isNameModalVisible: isNameModalVisible,
    setNameError: setNameError,
    bindColorPicker: bindColorPicker,
    setColorPicker: setColorPicker
  };
})();
