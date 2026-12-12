/*
 * community.js — profile, friends, lobby/room chat, DMs, leaderboard,
 * invites, settings + trust modals, rejoin panel. All writes go through
 * server intents (online session.intent); reads use public nodes only
 * (players/, lobbyChat/). Names/messages render via textContent only.
 */
(function () {
  'use strict';

  var EMOTES = [
    ['wave', '👋'], ['laugh', '😂'], ['wow', '😮'], ['cry', '😢'],
    ['fire', '🔥'], ['clap', '👏'], ['think', '🤔'], ['gg', '🏆']
  ];
  var AVATARS = {
    star: '⭐', moon: '🌙', sun: '☀️', bolt: '⚡',
    gem: '💎', crown: '👑', leaf: '🍃', wave: '🌊'
  };
  var FLAGS = ['', 'PK', 'IN', 'BD', 'ID', 'EG', 'SA', 'AE', 'GB', 'US',
    'ES', 'PT', 'FR', 'BR', 'MX', 'NG', 'KE', 'PH', 'MY', 'TR', 'DE', 'IT'];
  var ACH_KEYS = {
    'first-win': 'achFirstWin', 'wins-10': 'achWins10', 'wins-50': 'achWins50',
    'games-10': 'achGames10', 'games-50': 'achGames50',
    'captures-100': 'achCaptures100', 'captures-500': 'achCaptures500',
    'sixes-100': 'achSixes100', 'streak-3': 'achStreak3',
    'streak-7': 'achStreak7', 'rating-1100': 'achRating1100',
    'rating-1300': 'achRating1300',
    'team-win-1': 'achTeamWin1', 'team-wins-10': 'achTeamWins10',
    'wins-100': 'achWins100', 'games-100': 'achGames100',
    'captures-1000': 'achCaptures1000',
    'win-streak-3': 'achWinStreak3', 'win-streak-5': 'achWinStreak5',
    'rating-1500': 'achRating1500'
  };
  var AVATAR_KEYS = {
    star: 'avatarStar', moon: 'avatarMoon', sun: 'avatarSun',
    bolt: 'avatarBolt', gem: 'avatarGem', crown: 'avatarCrown',
    leaf: 'avatarLeaf', wave: 'avatarWave'
  };

  var hooks = {}; // set by main.js: getSession, getName, toast, onJoinRoom,
                  // onReclaim, applySettings, getRoom, getRole, getRooms
  var profile = null; // public profile object
  var profileCreds = null; // {playerId, profileToken}
  var lbMode = 'wins';
  var chatSeenCount = 0;
  // Chat starts collapsed at every size so it can never cover the
  // dice/Roll/Leave at game start (play-test major A); the badge
  // still shows new messages and one tap expands it.
  var chatOpen = false;
  // Chat bottom sheet, 3 states on mobile (ChatGPT cycle 1):
  // closed (pill + unread badge) / peek (latest-message preview,
  // tap expands, never covers dice) / expanded (messages + input).
  // New messages NEVER auto-open: closed -> peek on mobile only;
  // desktop keeps the current pill/panel behaviour. chatOpen mirrors
  // (chatState === 'expanded') for the existing badge logic.
  var chatState = 'closed';
  var chatPeekDismissedFor = 0; // message count at peek dismissal
  var lastRoomChatKey = ''; // diff guard: unchanged chat never re-renders
  function chatIsMobile() {
    return !!(window.matchMedia &&
      window.matchMedia('(max-width: 760px)').matches);
  }
  // Pure state machine, exported for tests.
  function nextChatState(state, event, isMobile) {
    if (event === 'reset') return 'closed';
    if (event === 'toggle') {
      return state === 'expanded' ? 'closed' : 'expanded';
    }
    if (event === 'peekTap') return 'expanded';
    if (event === 'close' || event === 'swipeDown' ||
        event === 'peekDismiss') return 'closed';
    if (event === 'newMessage') {
      if (state === 'expanded') return 'expanded';
      return isMobile ? 'peek' : 'closed';
    }
    return state;
  }
  function setChatState(state) {
    chatState = state;
    chatOpen = state === 'expanded';
    syncChatOpen();
  }
  var dmTimer = null;
  var inviteTimer = null;
  var started = false;

  function $(id) { return document.getElementById(id); }
  function t(key, vars) { return window.I18N ? window.I18N.t(key, vars) : key; }
  function toast(msg, type) { if (hooks.toast) hooks.toast(msg, type); }
  function session() { return hooks.getSession ? hooks.getSession() : null; }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function storageGet(key) {
    try { return window.localStorage.getItem(key); } catch (e) { return null; }
  }
  function storageSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) { /* ignore */ }
  }
  function flagEmoji(code) {
    return window.UI ? window.UI.flagEmoji(code) : '';
  }

  // ------------------------------------------------------------- settings
  function loadSettings() {
    var prefersReduced = !!(window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var raw = null;
    try { raw = JSON.parse(storageGet('ludoSettings') || 'null'); }
    catch (e) { raw = null; }
    // Versioned schema + migration (M6): v1 unversioned blobs and
    // corrupt/future shapes validate to canonical settings.
    return window.SettingsCore
      ? window.SettingsCore.migrate(raw, prefersReduced)
      : { volume: 0.9, quality: 'auto', boardStyle: '2d', autoRotate: true,
          autoMove: true, autoRollOffline: true, autoRollOnline: false,
          haptics: true, largeText: false,
          reducedMotion: prefersReduced, highContrast: false, showFps: false };
  }
  var settings = loadSettings();
  function saveSettings() {
    storageSet('ludoSettings', window.SettingsCore
      ? window.SettingsCore.serialize(settings) : JSON.stringify(settings));
    if (hooks.applySettings) hooks.applySettings(settings);
  }
  function resetSettings() {
    var prefersReduced = !!(window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    settings = window.SettingsCore
      ? window.SettingsCore.defaults(prefersReduced) : loadSettings();
    saveSettings();
    toast(t('settingsReset'));
    showSettings(); // re-render controls at default values
  }

  // ---------------------------------------------------------------- modal
  // Static modals (Settings/How to/Privacy/Fair Play) register a reopen
  // function so a language change re-renders the OPEN modal in the new
  // language at once (play-test round 4 minor defect). Stateful modals
  // (DM/report/invite) pass no reopen and are left untouched.
  var modalReopen = null;
  var modalReturnFocus = null;
  function modalFocusables() {
    var backdrop = $('modal-backdrop');
    if (!backdrop) return [];
    return Array.prototype.filter.call(
      backdrop.querySelectorAll('button,input,select,textarea,a[href],[tabindex]'),
      function (n) {
        return !n.disabled && n.tabIndex >= 0 && n.offsetParent !== null;
      });
  }
  function openModal(title, buildBody, reopen) {
    var backdrop = $('modal-backdrop');
    var titleEl = $('modal-title');
    var body = $('modal-body');
    if (!backdrop || !body) return;
    if (backdrop.hidden) modalReturnFocus = document.activeElement;
    modalReopen = reopen || null;
    titleEl.textContent = title;
    body.textContent = '';
    buildBody(body);
    backdrop.hidden = false;
    var close = $('modal-close');
    if (close) close.focus();
  }
  function closeModal() {
    var backdrop = $('modal-backdrop');
    var wasOpen = backdrop && !backdrop.hidden;
    if (backdrop) backdrop.hidden = true;
    modalReopen = null;
    if (dmTimer) { window.clearInterval(dmTimer); dmTimer = null; }
    if (wasOpen && modalReturnFocus &&
        typeof modalReturnFocus.focus === 'function') {
      modalReturnFocus.focus();
    }
    modalReturnFocus = null;
  }
  function trapModalTab(e) {
    var backdrop = $('modal-backdrop');
    if (!backdrop || backdrop.hidden || e.key !== 'Tab') return;
    var items = modalFocusables();
    if (!items.length) return;
    var first = items[0];
    var last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault(); last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault(); first.focus();
    }
  }
  function refreshOpenModal() {
    var backdrop = $('modal-backdrop');
    if (!backdrop || backdrop.hidden || !modalReopen) return;
    var reopen = modalReopen;
    reopen();
    // Keep keyboard users where they were: the language select.
    var langSel = backdrop.querySelector('.lang-setting-select');
    if (langSel) langSel.focus();
  }
  function para(body, text) { body.appendChild(el('p', null, text)); }
  function heading(body, text) { body.appendChild(el('h3', null, text)); }

  function showHowTo() {
    openModal(t('howToPlay'), function (body) {
      para(body, t('howto1'));
      para(body, t('howto2'));
      para(body, t('howto3'));
      para(body, t('howto4'));
      para(body, t('howto5'));
      para(body, t('howto6'));
      heading(body, t('keyboard'));
      para(body, t('howtoKeys'));
      heading(body, t('teamRulesTitle'));
      para(body, t('teamRulesBody'));
      heading(body, t('options'));
      para(body, t('howtoOptions'));
    }, showHowTo);
  }
  function showPrivacy() {
    openModal(t('privacy'), function (body) {
      para(body, t('privacy1'));
      para(body, t('privacy2'));
      para(body, t('privacy3'));
      para(body, t('privacy4'));
      para(body, t('privacy5'));
    }, showPrivacy);
  }
  function showFairPlay() {
    openModal(t('fairPlay'), function (body) {
      para(body, t('fair1'));
      para(body, t('fair2'));
      para(body, t('fair3'));
      para(body, t('fair4'));
      para(body, t('fair5'));
      para(body, t('fair6'));
    }, showFairPlay);
  }
  function showSettings() {
    openModal(t('settings'), function (body) {
      function row(labelKey, control) {
        var wrap = el('label', 'settings-row');
        wrap.appendChild(el('span', null, t(labelKey)));
        wrap.appendChild(control);
        body.appendChild(wrap);
        return control;
      }
      var langSel = el('select', 'text-input lang-setting-select');
      (window.I18N ? window.I18N.LANGS : []).forEach(function (l) {
        var opt = el('option', null, l.label);
        opt.value = l.code;
        if (window.I18N && window.I18N.lang() === l.code) opt.selected = true;
        langSel.appendChild(opt);
      });
      langSel.addEventListener('change', function () {
        if (hooks.setLanguage) hooks.setLanguage(langSel.value);
      });
      row('language', langSel);

      var vol = el('input');
      vol.type = 'range'; vol.min = '0'; vol.max = '1'; vol.step = '0.05';
      vol.value = String(settings.volume);
      vol.addEventListener('input', function () {
        settings.volume = Number(vol.value);
        saveSettings();
      });
      row('volume', vol);

      var quality = el('select', 'text-input');
      [['auto', t('qualityAuto')], ['low', t('qualityLow')],
       ['balanced', t('qualityBalanced')], ['high', t('qualityHigh')]].forEach(function (pair) {
        var opt = el('option', null, pair[1]);
        opt.value = pair[0];
        if (settings.quality === pair[0]) opt.selected = true;
        quality.appendChild(opt);
      });
      quality.addEventListener('change', function () {
        settings.quality = quality.value;
        saveSettings();
      });
      row('quality', quality);

      // Board style (v3.1.0): 2D Fast is the default; 3D lazy-loads
      // Three.js only when chosen, so phones never pay for it.
      var boardStyle = el('select', 'text-input');
      [['2d', t('boardFast2d')], ['3d', t('board3dStyle')]].forEach(function (pair) {
        var opt = el('option', null, pair[1]);
        opt.value = pair[0];
        if ((settings.boardStyle || '2d') === pair[0]) opt.selected = true;
        boardStyle.appendChild(opt);
      });
      boardStyle.addEventListener('change', function () {
        settings.boardStyle = boardStyle.value;
        saveSettings();
      });
      row('boardStyle', boardStyle);
      para(body, t('boardStyleHint'));

      // Automation (Saud 12 Dec 20:12): easy gameplay toggles.
      // Auto-move on; auto-roll on offline, off online by default.
      heading(body, t('automation'));
      [['autoMove', 'autoMove'], ['autoRollOffline', 'autoRollOffline'],
       ['autoRollOnline', 'autoRollOnline'], ['haptics', 'haptics']
      ].forEach(function (pair) {
        var check = el('input');
        check.type = 'checkbox';
        check.checked = pair[0] === 'autoRollOnline'
          ? settings[pair[0]] === true : settings[pair[0]] !== false;
        check.addEventListener('change', function () {
          settings[pair[0]] = check.checked;
          saveSettings();
        });
        row(pair[1], check);
      });
      para(body, t('autoMoveHint'));

      [['autoRotate', 'autoRotate'], ['largeText', 'largeText'],
       ['reducedMotion', 'reducedMotion'], ['highContrast', 'highContrast'],
       ['showFps', 'fpsMeter']
      ].forEach(function (pair) {
        var check = el('input');
        check.type = 'checkbox';
        check.checked = !!settings[pair[0]];
        check.addEventListener('change', function () {
          settings[pair[0]] = check.checked;
          saveSettings();
        });
        row(pair[1], check);
      });

      // Profile privacy (Milestone 7): friends/blocked visibility
      // and online status, enforced server-side (set-privacy +
      // profile-view + presence pid omission). Profile holders only.
      if (profileCreds && profile) {
        heading(body, t('privacySettings'));
        para(body, t('privacySettingsHint'));
        [['showFriends', 'privacyShowFriends'],
         ['showBlocked', 'privacyShowBlocked'],
         ['showOnline', 'privacyShowOnline']].forEach(function (pair) {
          var check = el('input');
          check.type = 'checkbox';
          var privacy = profile.privacy || {};
          check.checked = pair[0] === 'showBlocked'
            ? privacy.showBlocked === true
            : privacy[pair[0]] !== false;
          check.addEventListener('change', async function () {
            var sess2 = session();
            if (!sess2 || !sess2.intent) return;
            var payload = credsBody({});
            payload[pair[0]] = check.checked;
            var res = await sess2.intent('set-privacy', payload);
            if (res && res.privacy) {
              profile.privacy = res.privacy;
              saveCreds(); // presence pid follows showOnline at once
              toast(t('privacySaved'), 'success');
            } else {
              check.checked = !check.checked;
              toast(sess2.lastError || t('privacyFailed'), 'error');
            }
          });
          row(pair[1], check);
        });
      }

      var resetBtn = el('button', 'btn btn-ghost', t('resetSettings'));
      resetBtn.type = 'button';
      resetBtn.addEventListener('click', resetSettings);
      body.appendChild(resetBtn);

      heading(body, t('connection'));
      var connLine = el('p', 'connection-readout');
      var sess = session();
      var lat = sess && sess.latency ? sess.latency : null;
      if (lat && lat.medianMs != null) {
        var qualityKey = lat.quality === 'good' ? 'connGood'
          : lat.quality === 'fair' ? 'connFair' : 'connPoor';
        connLine.textContent = t('latencyMs', { n: lat.medianMs }) +
          ' · ' + t(qualityKey) + ' · p95 ' + lat.p95Ms + ' ms';
      } else {
        connLine.textContent = t('latencyUnknown');
      }
      body.appendChild(connLine);

      heading(body, t('about'));
      para(body, t('versionLabel', {
        version: window.LudoVersion || ''
      }));

      if (profileCreds) {
        heading(body, t('profile'));
        para(body, t('yourCode') + ': ' + profileCreds.playerId);
        var showCode = el('button', 'btn btn-ghost btn-small', t('showProfileCode'));
        showCode.type = 'button';
        var codeLine = el('p', 'profile-code-line');
        codeLine.hidden = true;
        showCode.addEventListener('click', function () {
          codeLine.hidden = false;
          codeLine.textContent = profileCreds.playerId + ':' + profileCreds.profileToken +
            ' — ' + t('keepPrivateCode');
        });
        body.appendChild(showCode);
        body.appendChild(codeLine);
        var restoreRow = el('div', 'field-row');
        var restoreInput = el('input', 'text-input');
        restoreInput.placeholder = t('pasteProfileCode');
        var restoreBtn = el('button', 'btn btn-ghost', t('restore'));
        restoreBtn.type = 'button';
        restoreBtn.addEventListener('click', function () {
          var parts = restoreInput.value.trim().split(':');
          if (parts.length !== 2) { toast(t('invalidProfileCode'), 'error'); return; }
          restoreProfile(parts[0], parts[1]);
        });
        restoreRow.appendChild(restoreInput);
        restoreRow.appendChild(restoreBtn);
        body.appendChild(restoreRow);
      }
    }, showSettings);
  }

  // -------------------------------------------------------------- profile
  function credsBody(extra) {
    var body = extra || {};
    if (profileCreds) {
      body.playerId = profileCreds.playerId;
      body.profileToken = profileCreds.profileToken;
    }
    return body;
  }
  function saveCreds() {
    if (profileCreds) storageSet('ludoProfile', JSON.stringify(profileCreds));
    var s = session();
    if (s && s.setProfile) {
      var wire = profileCreds ? Object.assign({}, profileCreds) : null;
      if (wire) {
        wire.showOnline = !(profile && profile.privacy &&
          profile.privacy.showOnline === false);
      }
      s.setProfile(wire);
    }
  }
  function loadCreds() {
    try {
      var raw = JSON.parse(storageGet('ludoProfile') || 'null');
      if (raw && raw.playerId && raw.profileToken) profileCreds = raw;
    } catch (e) { /* ignore */ }
  }
  async function ensureProfile(name) {
    var s = session();
    if (!s || !s.intent) return null;
    if (profileCreds) {
      var existing = await s.intent('claim-profile', credsBody({ name: name }));
      if (existing && existing.profile) {
        profile = existing.profile;
        renderProfile();
        renderFriends();
        return profile;
      }
      profileCreds = null; // stale creds: fall through and create fresh
    }
    var created = await s.intent('claim-profile', { name: name });
    if (created && created.playerId) {
      profileCreds = { playerId: created.playerId, profileToken: created.profileToken };
      profile = created.profile;
      saveCreds();
      renderProfile();
      renderFriends();
      return profile;
    }
    return null;
  }
  async function restoreProfile(playerId, token) {
    var s = session();
    if (!s) return;
    var name = hooks.getName ? hooks.getName() : t('player');
    var res = await s.intent('claim-profile', {
      playerId: playerId, profileToken: token, name: name
    });
    if (res && res.profile) {
      profileCreds = { playerId: playerId, profileToken: token };
      profile = res.profile;
      saveCreds();
      renderProfile();
      renderFriends();
      toast(t('profileRestored'), 'success');
      closeModal();
    } else {
      toast(t('profileCodeInvalid'), 'error');
    }
  }
  // Match history + replay fetch (v3.0.0): server intents only;
  // history is profile-verified, replay needs its unguessable id.
  async function matchHistory() {
    var s = session();
    if (!s || !s.intent || !profileCreds) return null;
    var res = await s.intent('match-history', credsBody({}));
    return res && Array.isArray(res.history) ? res.history : null;
  }
  async function replayGet(replayId) {
    var s = session();
    if (!s || !s.intent) return null;
    var res = await s.intent('replay-get', { replayId: replayId });
    return res && res.replay ? res.replay : null;
  }
  async function updateProfileFields(fields) {
    var s = session();
    if (!s || !profileCreds) return;
    var body = credsBody({
      name: fields.name || (hooks.getName ? hooks.getName() : t('player')),
      avatar: fields.avatar || (profile && profile.avatar) || 'star',
      flag: fields.flag !== undefined ? fields.flag : (profile && profile.flag) || ''
    });
    var res = await s.intent('claim-profile', body);
    if (res && res.profile) {
      profile = res.profile;
      renderProfile();
    }
  }
  function renderProfile() {
    // Ludo Star-style home header: avatar + name + level/rating on
    // the Play screen, from the real profile (no fake currency).
    var strip = $('home-profile-strip');
    if (strip) {
      if (profile) {
        strip.hidden = false;
        var av = strip.querySelector('.home-avatar');
        if (av) av.textContent = AVATARS[profile.avatar] || '⭐';
        var nm = $('home-profile-name');
        if (nm) nm.textContent =
          (flagEmoji(profile.flag) ? flagEmoji(profile.flag) + ' ' : '') +
          profile.name;
        var lv = $('home-profile-level');
        if (lv) lv.textContent = t('level') + ' ' + profile.level +
          ' · ' + t('rating') + ' ' + profile.rating;
      } else {
        strip.hidden = true;
      }
    }
    var card = $('profile-card');
    if (!card) return;
    card.textContent = '';
    if (!profile) {
      card.appendChild(el('p', 'muted', t('connectingProfile')));
      return;
    }
    var head = el('div', 'profile-head');
    head.appendChild(el('span', 'profile-avatar', AVATARS[profile.avatar] || '⭐'));
    var who = el('div');
    who.appendChild(el('div', 'profile-name',
      (flagEmoji(profile.flag) ? flagEmoji(profile.flag) + ' ' : '') + profile.name));
    who.appendChild(el('div', 'muted',
      t('level') + ' ' + profile.level + ' · ' + t('rating') + ' ' + profile.rating +
      (profile.streak >= 2 ? ' · 🔥 ' + t('streak', { n: profile.streak }) : '')));
    head.appendChild(who);
    card.appendChild(head);

    var stats = el('div', 'profile-stats');
    [[t('gamesPlayed'), profile.stats.played],
     [t('gamesWon'), profile.stats.won],
     [t('captures'), profile.stats.captures]].forEach(function (pair) {
      var cell = el('div', 'profile-stat');
      cell.appendChild(el('strong', null, String(pair[1])));
      cell.appendChild(el('span', null, pair[0]));
      stats.appendChild(cell);
    });
    card.appendChild(stats);

    if (profile.achievements && profile.achievements.length) {
      var badges = el('div', 'badge-row');
      profile.achievements.forEach(function (id) {
        badges.appendChild(el('span', 'badge',
          '🏅 ' + (ACH_KEYS[id] ? t(ACH_KEYS[id]) : id)));
      });
      card.appendChild(badges);
    }

    var codeRow = el('div', 'field-row');
    codeRow.appendChild(el('span', 'muted', t('yourCode') + ':'));
    codeRow.appendChild(el('strong', 'room-code', profile.playerId));
    var copyBtn = el('button', 'btn btn-ghost btn-small', t('copy'));
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', function () { copyText(profile.playerId); });
    codeRow.appendChild(copyBtn);
    card.appendChild(codeRow);

    var pickRow = el('div', 'field-row');
    var avatarSel = el('select', 'text-input');
    Object.keys(AVATARS).forEach(function (key) {
      var opt = el('option', null,
        AVATARS[key] + ' ' + t(AVATAR_KEYS[key] || key));
      opt.value = key;
      if (profile.avatar === key) opt.selected = true;
      avatarSel.appendChild(opt);
    });
    avatarSel.setAttribute('aria-label', t('avatar'));
    avatarSel.addEventListener('change', function () {
      updateProfileFields({ avatar: avatarSel.value });
    });
    var flagSel = el('select', 'text-input');
    FLAGS.forEach(function (code) {
      var opt = el('option', null, code ? flagEmoji(code) + ' ' + code : t('noFlag'));
      opt.value = code;
      if ((profile.flag || '') === code) opt.selected = true;
      flagSel.appendChild(opt);
    });
    flagSel.setAttribute('aria-label', t('countryFlag'));
    flagSel.addEventListener('change', function () {
      updateProfileFields({ flag: flagSel.value });
    });
    pickRow.appendChild(avatarSel);
    pickRow.appendChild(flagSel);
    card.appendChild(pickRow);
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast(t('copied'), 'success');
      }, function () { toast(text); });
    } else {
      toast(text);
    }
  }

  // -------------------------------------------------------------- friends
  var friendsRenderGen = 0;
  async function renderFriends() {
    var gen = ++friendsRenderGen;
    var list = $('friends-list');
    if (!list) return;
    list.textContent = '';
    if (!profile || !profile.friends || !Object.keys(profile.friends).length) {
      list.appendChild(el('p', 'muted', t('noFriendsYet')));
      return;
    }
    var s = session();
    var presence = s && s.presenceMap ? s.presenceMap() : {};
    var onlinePids = {};
    Object.keys(presence).forEach(function (uid) {
      var entry = presence[uid];
      if (entry && entry.pid && Date.now() - entry.ts <= 90000) {
        onlinePids[entry.pid] = true;
      }
    });
    var inGamePids = {};
    (hooks.getRooms ? hooks.getRooms() : []).forEach(function (room) {
      if (room.status !== 'playing') return;
      (room.seats || []).forEach(function (seat) {
        if (seat && seat.pid) inGamePids[seat.pid] = true;
      });
    });
    var ids = Object.keys(profile.friends);
    for (var i = 0; i < ids.length; i++) {
      var pid = ids[i];
      var friend = await readPlayer(pid);
      // A newer render (e.g. language switch) supersedes this one;
      // never append stale-language rows after it.
      if (gen !== friendsRenderGen) return;
      var row = el('div', 'friend-row');
      var status = inGamePids[pid] ? t('inGame')
        : onlinePids[pid] ? t('online') : t('offline');
      row.appendChild(el('span', 'friend-dot' + (onlinePids[pid] || inGamePids[pid] ? ' is-online' : '')));
      row.appendChild(el('span', 'friend-name',
        (friend ? (flagEmoji(friend.flag) ? flagEmoji(friend.flag) + ' ' : '') + friend.name : pid) +
        ' · ' + status +
        (friend ? ' · ' + t('levelShort', { n: friend.level }) : '')));
      row.appendChild(smallBtn('💬', t('message'), function () { openDm(pid, friend); }));
      row.appendChild(smallBtn(t('invite'), t('inviteToRoom'), function () { inviteFriend(pid); }));
      row.appendChild(smallBtn('🚫', t('block'), function () { blockFriend(pid, true); }));
      row.appendChild(smallBtn('✕', t('removeFriend'), function () { removeFriend(pid); }));
      list.appendChild(row);
    }
  }
  function smallBtn(label, title, onClick) {
    var btn = el('button', 'btn btn-ghost btn-small', label);
    btn.type = 'button';
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.addEventListener('click', onClick);
    return btn;
  }
  function readPlayer(pid) {
    var s = session();
    if (!s || !s.dbRef) return Promise.resolve(null);
    return s.dbRef('players/' + pid).then(function (ref) {
      return ref.once('value');
    }).then(function (snap) {
      var value = snap.val();
      return value && typeof value === 'object'
        ? Object.assign({ playerId: pid }, value) : null;
    }).catch(function () { return null; });
  }
  async function refreshProfile() {
    if (!profileCreds) return;
    // Own social data (friends/blocked/privacy) is server-only
    // since v2.9.0: refresh through claim-profile with the current
    // name/avatar/flag so nothing is overwritten.
    var s = session();
    if (!s || !s.intent) return;
    var res = await s.intent('claim-profile', credsBody({
      name: (profile && profile.name) ||
        (hooks.getName ? hooks.getName() : 'Player'),
      avatar: profile ? profile.avatar : undefined,
      flag: profile ? profile.flag : undefined
    }));
    if (res && res.profile) {
      profile = res.profile;
      saveCreds();
      renderProfile();
      renderFriends();
    }
  }
  // Privacy-enforced view of another player (profile-view intent).
  async function showProfileView(pid) {
    var s = session();
    if (!s || !s.intent || !pid) return;
    var res = await s.intent('profile-view',
      credsBody({ targetId: pid }));
    if (!res || !res.profile) {
      toast(s.lastError || t('playerNotFound'), 'error');
      return;
    }
    var view = res.profile;
    openModal(view.name, function (body) {
      para(body, t('level') + ' ' + view.level + ' · ' +
        t('rating') + ' ' + view.rating);
      if (view.online !== undefined) {
        para(body, view.online ? t('onlineNow') : t('offlineNow'));
      }
      if (view.friends) {
        para(body, t('friends') + ': ' + view.friends.length);
      }
      if (view.blocked) {
        para(body, t('blockedList') + ': ' + view.blocked.length);
      }
    });
  }
  async function addFriend() {
    var input = $('friend-code-input');
    var s = session();
    if (!input || !s || !profileCreds) return;
    var code = input.value.trim().toUpperCase();
    if (!code) return;
    var res = await s.intent('friend-add', credsBody({ friendCode: code }));
    if (res) {
      input.value = '';
      toast(t('friendAdded'), 'success');
      refreshProfile();
    } else {
      toast(s.lastError || t('couldNotAddFriend'), 'error');
    }
  }
  async function removeFriend(pid) {
    var s = session();
    if (!s) return;
    await s.intent('friend-remove', credsBody({ friendId: pid }));
    refreshProfile();
  }
  async function blockFriend(pid, block) {
    var s = session();
    if (!s) return;
    await s.intent('block-player', credsBody({ targetId: pid, block: block }));
    toast(block ? t('blocked') : t('unblocked'));
    refreshProfile();
  }
  async function reportPlayer(pid, roomId) {
    var s = session();
    if (!s || !profileCreds) return;
    openModal(t('report'), function (body) {
      para(body, t('reportWhy'));
      [['abuse', 'reasonAbuse'], ['cheating', 'reasonCheating'],
       ['spam', 'reasonSpam'], ['other', 'reasonOther']].forEach(function (pair) {
        var reason = pair[0];
        var btn = el('button', 'btn btn-ghost report-reason', t(pair[1]));
        btn.type = 'button';
        btn.addEventListener('click', async function () {
          var payload = credsBody({ targetId: pid, reason: reason });
          if (roomId) payload.roomId = roomId;
          var res = await s.intent('report-player', payload);
          toast(res
            ? t(res.action === 'chat-restricted'
              ? 'reportActionTaken' : 'reportSent')
            : (s.lastError || t('reportFailed')),
            res ? 'success' : 'error');
          closeModal();
        });
        body.appendChild(btn);
      });
    });
  }
  async function inviteFriend(pid) {
    var s = session();
    var room = hooks.getRoom ? hooks.getRoom() : null;
    if (!s || !room) {
      toast(t('createOrJoinFirst'));
      return;
    }
    var res = await s.intent('invite-friend',
      credsBody({ friendId: pid, roomId: room.id }));
    toast(res ? t('inviteSent') : (s.lastError || t('inviteFailed')),
      res ? 'success' : 'error');
  }
  function inviteFromRoom() {
    if (!profile || !profile.friends || !Object.keys(profile.friends).length) {
      toast(t('addFriendsFirst'));
      return;
    }
    openModal(t('invite') + ' — ' + t('friends'), function (body) {
      Object.keys(profile.friends).forEach(function (pid) {
        readPlayer(pid).then(function (friend) {
          var btn = el('button', 'btn btn-ghost report-reason',
            friend ? friend.name : pid);
          btn.type = 'button';
          btn.addEventListener('click', function () {
            inviteFriend(pid);
            closeModal();
          });
          body.appendChild(btn);
        });
      });
    });
  }

  // ------------------------------------------------------------------ DMs
  function openDm(pid, friend) {
    var s = session();
    if (!s) return;
    openModal('💬 ' + (friend ? friend.name : pid), function (body) {
      var lines = el('div', 'chat-lines dm-lines');
      body.appendChild(lines);
      var row = el('div', 'field-row');
      var input = el('input', 'text-input');
      input.maxLength = 200;
      input.placeholder = t('typeMessage');
      var send = el('button', 'btn btn-primary', t('send'));
      send.type = 'button';
      row.appendChild(input);
      row.appendChild(send);
      body.appendChild(row);
      async function load() {
        var res = await s.intent('get-dms', credsBody({ friendId: pid }));
        if (!res) return;
        lines.textContent = '';
        if (!res.messages || !res.messages.length) {
          lines.appendChild(el('p', 'muted empty-state', t('dmEmpty')));
        }
        (res.messages || []).forEach(function (m) {
          var mine = profileCreds && m.fromPid === profileCreds.playerId;
          lines.appendChild(el('div', 'chat-line' + (mine ? ' is-mine' : ''),
            (mine ? t('dmYou') : m.name) + ': ' + m.text));
        });
        lines.scrollTop = lines.scrollHeight;
      }
      async function doSend() {
        var text = input.value.trim();
        if (!text) return;
        input.value = '';
        var res = await s.intent('send-dm', credsBody({ friendId: pid, text: text }));
        if (!res) toast(s.lastError || t('messageFailed'), 'error');
        load();
      }
      send.addEventListener('click', doSend);
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') doSend();
      });
      load();
      dmTimer = window.setInterval(load, 5000);
    });
  }

  // ----------------------------------------------------------- leaderboard
  var lastPlayers = null;
  var lastLobbyMessages = null;
  function currentSeasonKey() {
    return window.LudoProgression
      ? window.LudoProgression.seasonKey(Date.now()) : '';
  }
  function leaderboardScore(p, mode) {
    if (mode === 'rating') return p.rating || 1000;
    if (mode === 'weekly') return p.weekly && p.weekly.wins ? p.weekly.wins : 0;
    if (mode === 'season') {
      // Only the CURRENT season counts; stale season records read 0
      // until the server rolls them over on the next recorded game.
      return p.season && p.season.key === currentSeasonKey()
        ? (p.season.wins || 0) : 0;
    }
    return (p.stats && p.stats.won) || 0;
  }
  // Pure + exported for tests: zero-game profiles (test/idle accounts)
  // are hidden from EVERY tab, no exceptions — own stats live in the
  // profile card. (Round-2 play-test: previous own-row exception plus
  // stale cached shell left 32 zero-win rows on screen.)
  function leaderboardRows(players, mode) {
    var rows = Object.keys(players || {}).map(function (pid) {
      return Object.assign({ playerId: pid }, players[pid]);
    }).filter(function (p) {
      if (!p || !p.stats || Number(p.stats.played) <= 0) return false;
      // Anti-farming: rating board needs a minimum of distinct ranked
      // opponents + ranked games (server-recorded counts only).
      if (mode === 'rating') {
        var minOpp = window.LudoProgression
          ? window.LudoProgression.MIN_RANKED_OPPONENTS : 3;
        var minGames = window.LudoProgression
          ? window.LudoProgression.MIN_RANKED_GAMES : 3;
        return p.ranked && Number(p.ranked.opponents) >= minOpp &&
          Number(p.ranked.games) >= minGames;
      }
      if (mode === 'season') {
        return p.season && p.season.key === currentSeasonKey() &&
          Number(p.season.played) > 0;
      }
      return true;
    });
    rows.sort(function (a, b) {
      var byScore = leaderboardScore(b, mode) - leaderboardScore(a, mode);
      if (byScore !== 0) return byScore;
      var ar = mode === 'season' && a.season ? a.season.rating : a.rating;
      var br = mode === 'season' && b.season ? b.season.rating : b.rating;
      return (br || 1000) - (ar || 1000);
    });
    return rows.slice(0, 50);
  }
  // Pure + exported for tests: my own zero-game profile never gets a
  // leaderboard row (leaderboardRows already filters it); instead the
  // panel explains how to appear. True when I have a profile identity
  // but no finished game yet (own entry absent or played = 0).
  function leaderboardHintNeeded(players, ownId, ownProfile) {
    if (!ownId && !ownProfile) return false;
    if (ownProfile && ownProfile.stats &&
        Number(ownProfile.stats.played) > 0) return false;
    var mine = ownId && players ? players[ownId] : null;
    if (mine && mine.stats && Number(mine.stats.played) > 0) return false;
    return true;
  }
  function renderLeaderboard(players) {
    lastPlayers = players;
    var list = $('leaderboard-list');
    if (!list) return;
    var rows = leaderboardRows(players, lbMode);
    function score(p) { return leaderboardScore(p, lbMode); }
    list.textContent = '';
    var hint = leaderboardHintNeeded(
      players, profileCreds && profileCreds.playerId, profile);
    if (!rows.length) {
      list.appendChild(el('p', 'muted', t('noRankedYet')));
      if (hint) {
        list.appendChild(el('p', 'muted', t('firstGameLeaderboardHint')));
      }
      return;
    }
    rows.forEach(function (p, i) {
      var mine = profileCreds && p.playerId === profileCreds.playerId;
      var row = el('div', 'lb-row' + (mine ? ' is-me' : ''));
      row.appendChild(el('span', 'lb-rank', String(i + 1)));
      row.appendChild(el('span', 'lb-name',
        (AVATARS[p.avatar] || '⭐') + ' ' +
        (flagEmoji(p.flag) ? flagEmoji(p.flag) + ' ' : '') + (p.name || t('player')) +
        ' · ' + t('levelShort', { n: p.level || 1 })));
      row.appendChild(el('strong', null, String(score(p))));
      if (!mine) {
        row.appendChild(smallBtn('👁', t('viewProfile'), function () {
          showProfileView(p.playerId);
        }));
        row.appendChild(smallBtn('＋', t('addFriend'), function () {
          var input = $('friend-code-input');
          if (input) input.value = p.playerId;
          addFriend();
        }));
        row.appendChild(smallBtn('⚑', t('report'), function () {
          reportPlayer(p.playerId);
        }));
      }
      list.appendChild(row);
    });
    if (hint) {
      list.appendChild(el('p', 'muted', t('firstGameLeaderboardHint')));
    }
  }
  function watchLeaderboard() {
    var s = session();
    if (!s || !s.dbRef) return;
    s.dbRef('players').then(function (ref) {
      ref.on('value', function (snap) {
        renderLeaderboard(snap.val() || {});
      });
    }).catch(function () { /* offline */ });
  }

  // ------------------------------------------------------------ lobby chat
  // Lobby duplicate collapse (round-3 defect): legacy rows already in
  // the DB can repeat the same display name + text under different
  // pids, levels, flags and timestamps, and not necessarily back to
  // back (other messages / a timestamped variant can sit between
  // them). The collapse key is therefore ONLY normalised display
  // name + normalised text/emote — pid/level/flag/ts/id are ignored.
  // Normalisation folds case, whitespace and a trailing epoch-style
  // timestamp (live-test messages), and strips flag/level decorations
  // from a legacy display name. Room chat (collapse=false) keeps
  // legitimate repeats; only exact id / sender+ts+text retries dedupe.
  function normaliseChatName(name) {
    return String(name || '')
      .replace(/[\u{1F1E6}-\u{1F1FF}]/gu, ' ') // flag emoji
      .replace(/\b(?:lv|level)\s*\d+\b/gi, ' ')
      .replace(/درجہ\s*\d+/g, ' ')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim().replace(/\s+/g, ' ').toLowerCase();
  }
  function normaliseChatText(text) {
    return String(text || '')
      .normalize('NFKC')
      .replace(/\s+/g, ' ')
      .trim().toLowerCase()
      // Trailing epoch seconds/ms from test messages: "... 1765530000000."
      .replace(/[\s:.-]*\b1\d{9,12}\b[.!?]*$/, '')
      .replace(/[.!?]+$/, '')
      .trim();
  }
  function dedupeChat(messages, collapse) {
    var seen = {};
    var seenCollapsed = {};
    var out = [];
    (messages || []).forEach(function (m) {
      if (!m) return;
      var key = m.id ? 'id:' + m.id
        : [m.pid || m.uid || '', m.ts || '', m.text || m.emote || ''].join('|');
      if (seen[key]) return;
      seen[key] = true;
      if (collapse) {
        var collapseKey = normaliseChatName(m.name) + '|' +
          normaliseChatText(m.text || m.emote || '');
        if (collapseKey !== '|' && seenCollapsed[collapseKey]) return;
        seenCollapsed[collapseKey] = true;
      }
      out.push(m);
    });
    return out;
  }
  function renderLobbyChat(messages) {
    lastLobbyMessages = messages;
    var lines = $('lobby-chat-lines');
    if (!lines) return;
    var blocked = (profile && profile.blocked) || {};
    lines.textContent = '';
    var visible = dedupeChat(messages, true).slice(-50)
      .filter(function (m) { return !blocked[m.pid]; });
    if (!visible.length) {
      lines.appendChild(el('p', 'muted empty-state',
        t('lobbyChatEmpty')));
    }
    visible.forEach(function (m) {
      if (blocked[m.pid]) return;
      var line = el('div', 'chat-line');
      var who = el('button', 'chat-name',
        (flagEmoji(m.flag) ? flagEmoji(m.flag) + ' ' : '') + m.name +
        ' · ' + t('levelShort', { n: m.level || 1 }));
      who.type = 'button';
      who.title = t('playerOptions');
      who.addEventListener('click', function () {
        if (profileCreds && m.pid === profileCreds.playerId) return;
        openModal(m.name, function (body) {
          var add = el('button', 'btn btn-ghost report-reason', t('addFriend'));
          add.type = 'button';
          add.addEventListener('click', function () {
            var input = $('friend-code-input');
            if (input) input.value = m.pid;
            closeModal();
            addFriend();
          });
          var block = el('button', 'btn btn-ghost report-reason', t('block'));
          block.type = 'button';
          block.addEventListener('click', function () {
            closeModal();
            blockFriend(m.pid, true);
          });
          var view = el('button', 'btn btn-ghost report-reason', t('viewProfile'));
          view.type = 'button';
          view.addEventListener('click', function () {
            showProfileView(m.pid);
          });
          var report = el('button', 'btn btn-ghost report-reason', t('report'));
          report.type = 'button';
          report.addEventListener('click', function () { reportPlayer(m.pid); });
          body.appendChild(view);
          body.appendChild(add);
          body.appendChild(block);
          body.appendChild(report);
        });
      });
      line.appendChild(who);
      line.appendChild(el('span', null, ': ' + m.text));
      lines.appendChild(line);
    });
    lines.scrollTop = lines.scrollHeight;
  }
  function watchLobbyChat() {
    var s = session();
    if (!s || !s.dbRef) return;
    s.dbRef('lobbyChat').then(function (ref) {
      ref.on('value', function (snap) {
        var value = snap.val();
        var messages = value && value.messages
          ? (Array.isArray(value.messages)
              ? value.messages : Object.values(value.messages))
          : [];
        renderLobbyChat(messages);
      });
    }).catch(function () { /* offline */ });
  }
  async function sendLobbyChat() {
    var input = $('lobby-chat-input');
    var s = session();
    if (!input || !s) return;
    if (!profileCreds) {
      toast(t('profileConnectingRetry'));
      return;
    }
    var text = input.value.trim();
    if (!text) return;
    input.value = '';
    var res = await s.intent('lobby-chat', credsBody({ text: text }));
    if (!res) toast(s.lastError || t('messageFailed'), 'error');
  }

  // ------------------------------------------------------------- room chat
  function emoteGlyph(id) {
    for (var i = 0; i < EMOTES.length; i++) {
      if (EMOTES[i][0] === id) return EMOTES[i][1];
    }
    return '';
  }
  function syncChatOpen() {
    var bodyEl = $('chat-body');
    if (bodyEl) bodyEl.hidden = chatState !== 'expanded';
    var peek = $('chat-peek');
    if (peek) peek.hidden = chatState !== 'peek';
    var panel = $('chat-panel');
    if (panel) panel.setAttribute('data-chat-state', chatState);
    var toggle = $('chat-toggle');
    if (toggle) {
      toggle.setAttribute('aria-expanded',
        chatState === 'expanded' ? 'true' : 'false');
    }
  }
  // Entering a room/game always starts with chat collapsed, whatever
  // state it was left in last game (round-2 item 1).
  function resetChat() {
    chatSeenCount = 0;
    chatPeekDismissedFor = 0;
    lastRoomChatKey = '';
    setChatState(nextChatState(chatState, 'reset', chatIsMobile()));
  }
  function renderRoomChat(room, role) {
    var panel = $('chat-panel');
    if (!panel) return;
    syncChatOpen();
    var inRoom = !!room && room.status !== undefined;
    panel.hidden = !inRoom;
    syncRecoveryPoll(inRoom && role && role.host ? room.id : null);
    if (!inRoom) { chatSeenCount = 0; lastRoomChatKey = ''; return; }
    // Diff state updates: a pawn/dice snapshot with identical chat
    // must not rebuild chat DOM (and vice versa in main.js).
    var chatKey = JSON.stringify([
      room.id, room.chat || [], room.muted || null,
      !!(room.options && room.options.teamMode),
      !!(role && role.host),
      Object.keys((profile && profile.blocked) || {}).sort(),
      profileCreds && profileCreds.playerId,
      window.I18N && window.I18N.lang(), chatState
    ]);
    if (chatKey === lastRoomChatKey) return;
    lastRoomChatKey = chatKey;
    var lines = $('chat-lines');
    var blockedMap = (profile && profile.blocked) || {};
    var chat = dedupeChat(room.chat || []).filter(function (m) {
      return !m.pid || !blockedMap[m.pid] ||
        (profileCreds && m.pid === profileCreds.playerId);
    });
    lines.textContent = '';
    if (!chat.length) {
      lines.appendChild(el('p', 'muted empty-state',
        t('roomChatEmpty')));
    }
    chat.forEach(function (m) {
      var line = el('div', 'chat-line');
      // Role tag: seated players show symbol+colour (colour-blind
      // safe), host marked, spectators clearly labelled. Role/seat
      // are server-derived at send time; legacy messages fall back
      // to seat presence.
      var isPlayer = m.role ? m.role === 'player' : m.seat != null;
      var tag;
      if (isPlayer && m.seat != null) {
        var colorKeys = ['colorRed', 'colorGreen', 'colorYellow', 'colorBlue'];
        // 2v2: server-derived team tag, shown only when it matches
        // the seat's team in a team room (spoof-proof display).
        var teamTag = room.options && room.options.teamMode &&
            m.team === m.seat % 2 && window.I18N && window.I18N.teamName
          ? ' · ' + t('teamChatTag', { team: window.I18N.teamName(m.team) })
          : '';
        tag = el('span', 'chat-role-tag seat-' + m.seat,
          (window.UI ? window.UI.seatSymbol(m.seat) + ' ' : '') +
          t(colorKeys[m.seat]) + teamTag +
          (m.host ? ' · ' + t('host') : ''));
      } else {
        tag = el('span', 'chat-role-tag is-spectator',
          '👁 ' + t('spectatorTag'));
      }
      line.appendChild(tag);
      line.appendChild(el('strong', null, m.name + ': '));
      line.appendChild(el('span', null, m.emote ? emoteGlyph(m.emote) : m.text));
      if (role && role.host && m.seat != null &&
          !(room.muted && room.muted[String(m.seat)])) {
        line.appendChild(smallBtn('🔇', t('muteInRoom'), function () {
          hostMute(m.seat, true);
        }));
      }
      lines.appendChild(line);
    });
    lines.scrollTop = lines.scrollHeight;
    var badge = $('chat-badge');
    var unread = chat.length - chatSeenCount;
    if (chatState === 'expanded') {
      chatSeenCount = chat.length;
      unread = 0;
    } else if (unread > 0 && chat.length > chatPeekDismissedFor) {
      // New message: peek on mobile, stay a pill on desktop.
      // Never auto-expand over the board/dice.
      var next = nextChatState(chatState, 'newMessage', chatIsMobile());
      if (next !== chatState) setChatState(next);
    }
    if (chatState === 'peek' && chat.length) {
      var last = chat[chat.length - 1];
      var peekText = $('chat-peek-text');
      if (peekText) {
        var rolePrefix = '';
        if (window.UI && last.seat != null &&
            (last.role ? last.role === 'player' : true)) {
          rolePrefix = window.UI.seatSymbol(last.seat) + ' ' +
            (room.options && room.options.teamMode &&
             last.team === last.seat % 2 && window.I18N.teamName
              ? window.I18N.teamName(last.team) + ' · ' : '');
        } else if (last.role === 'spectator' || last.seat == null) {
          rolePrefix = '👁 ';
        }
        peekText.textContent = rolePrefix + last.name + ': ' +
          (last.emote ? emoteGlyph(last.emote) : last.text);
      }
    }
    if (unread > 0 && chatState !== 'expanded') {
      badge.hidden = false;
      badge.textContent = String(unread);
    } else {
      badge.hidden = true;
    }
  }
  async function hostMute(seat, muted) {
    var s = session();
    var room = hooks.getRoom ? hooks.getRoom() : null;
    if (!s || !room || !s.intent) return;
    var res = await s.intent('host-mute', { roomId: room.id, seat: seat, muted: muted });
    toast(res ? (muted ? t('mutedInRoom') : t('unblocked')) : (s.lastError || t('muteFailed')));
  }
  async function sendRoomChat(payload) {
    var room = hooks.getRoom ? hooks.getRoom() : null;
    if (!room) return;
    if (hooks.sendChat) {
      var ok = await hooks.sendChat(payload);
      if (!ok) toast(t('messageNotThrough'), 'error');
    }
  }

  // ------------------------------------------- host-approve recovery (M8)
  var recoveryTimer = null;
  var recoveryRoomId = null;
  var recoveryShown = {};
  function syncRecoveryPoll(roomId) {
    if (roomId === recoveryRoomId) return;
    recoveryRoomId = roomId;
    if (recoveryTimer) {
      window.clearInterval(recoveryTimer);
      recoveryTimer = null;
    }
    if (roomId) {
      pollRecovery();
      recoveryTimer = window.setInterval(pollRecovery, 5000);
    }
  }
  async function pollRecovery() {
    var s = session();
    if (!s || !s.intent || !recoveryRoomId) return;
    var res = await s.intent('recovery-list', { roomId: recoveryRoomId });
    if (!res || !res.requests || !res.requests.length) return;
    var req = res.requests[0];
    if (recoveryShown[req.requestId]) return;
    recoveryShown[req.requestId] = true;
    openModal(t('recoveryAskHost'), function (body) {
      para(body, t('recoveryHostPrompt', { name: req.name }));
      var approve = el('button', 'btn btn-primary btn-big', t('recoveryApprove'));
      approve.type = 'button';
      approve.addEventListener('click', async function () {
        closeModal();
        await s.intent('recovery-decide', {
          roomId: recoveryRoomId, requestId: req.requestId, approve: true
        });
      });
      var decline = el('button', 'btn btn-ghost btn-big', t('recoveryDecline'));
      decline.type = 'button';
      decline.addEventListener('click', async function () {
        closeModal();
        await s.intent('recovery-decide', {
          roomId: recoveryRoomId, requestId: req.requestId, approve: false
        });
      });
      body.appendChild(approve);
      body.appendChild(decline);
    });
  }

  // --------------------------------------------------------------- invites
  async function pollInvites() {
    var s = session();
    if (!s || !profileCreds) return;
    var res = await s.intent('list-invites', credsBody({}));
    var banner = $('invite-banner');
    if (!banner) return;
    var invitesEmpty = $('invites-empty');
    if (!res) return; // unknown: keep last known state, never guess
    if (!res.invites || !res.invites.length) {
      banner.hidden = true;
      if (invitesEmpty) invitesEmpty.hidden = false;
      return;
    }
    if (invitesEmpty) invitesEmpty.hidden = true;
    var inv = res.invites[0];
    banner.textContent = '';
    banner.appendChild(el('span', null,
      '🎲 ' + t('invitedYou', { name: inv.fromName, room: inv.roomId })));
    var join = el('button', 'btn btn-primary btn-small', t('join'));
    join.type = 'button';
    join.addEventListener('click', async function () {
      banner.hidden = true;
      await s.intent('invite-respond',
        credsBody({ inviteId: inv.inviteId, accept: true }));
      if (hooks.onJoinRoom) hooks.onJoinRoom(inv.roomId);
    });
    var decline = el('button', 'btn btn-ghost btn-small', t('decline'));
    decline.type = 'button';
    decline.addEventListener('click', async function () {
      banner.hidden = true;
      await s.intent('invite-respond',
        credsBody({ inviteId: inv.inviteId, accept: false }));
    });
    banner.appendChild(join);
    banner.appendChild(decline);
    banner.hidden = false;
  }

  // ---------------------------------------------------------------- rejoin
  function updateRejoinPanel(room) {
    var panel = $('rejoin-panel');
    if (!panel) return;
    var s = session();
    var info = s && s.rejoinInfo ? s.rejoinInfo() : null;
    if (!room || !info || info.roomId !== room.id) {
      // Same-device one-tap: stored token for this room.
      var stored = room ? storageGet('ludoRejoin:' + room.id) : null;
      if (stored) {
        try { info = JSON.parse(stored); } catch (e) { info = null; }
      }
    }
    if (!room || !info || !info.rejoinToken) {
      panel.hidden = true;
      return;
    }
    storageSet('ludoRejoin:' + room.id, JSON.stringify(info));
    panel.hidden = false;
    var codeEl = $('rejoin-code-text');
    if (codeEl) codeEl.textContent = room.id + ' · ' + info.rejoinCode;
    var link = window.location.origin + window.location.pathname +
      '?room=' + room.id + '#rejoin=' + info.rejoinToken;
    var copyBtn = $('btn-copy-rejoin');
    if (copyBtn) {
      copyBtn.onclick = function () { copyText(link); };
    }
    var wa = $('btn-rejoin-whatsapp');
    if (wa) {
      wa.href = 'https://wa.me/?text=' + encodeURIComponent(
        t('rejoinShareText', { link: link }));
    }
  }
  function showRejoinModal() {
    openModal(t('rejoin'), function (body) {
      para(body, t('rejoinHelp'));
      var roomInput = el('input', 'text-input');
      roomInput.placeholder = t('roomCode') + ' (' + t('lettersCount', { n: 6 }) + ')';
      roomInput.maxLength = 6;
      var codeInput = el('input', 'text-input');
      codeInput.placeholder = t('rejoinCode') + ' (' + t('lettersCount', { n: 8 }) + ')';
      codeInput.maxLength = 8;
      var btn = el('button', 'btn btn-primary btn-big', t('rejoin'));
      btn.type = 'button';
      btn.addEventListener('click', function () {
        var roomId = roomInput.value.trim().toUpperCase();
        var code = codeInput.value.trim().toUpperCase();
        if (roomId.length !== 6 || code.length !== 8) {
          toast(t('enterCodes'), 'error');
          return;
        }
        closeModal();
        if (hooks.onReclaim) hooks.onReclaim(roomId, { code: code });
      });
      body.appendChild(roomInput);
      body.appendChild(codeInput);
      body.appendChild(btn);
      // Lost code: ask the host to approve seat recovery (M8).
      para(body, t('recoveryHelp'));
      var seatSel = el('select', 'text-input');
      seatSel.setAttribute('aria-label', t('recoverySeat'));
      ['colorRed', 'colorGreen', 'colorYellow', 'colorBlue']
        .forEach(function (key, i) {
          var opt = el('option', null, t(key));
          opt.value = String(i);
          seatSel.appendChild(opt);
        });
      var askBtn = el('button', 'btn btn-ghost btn-big', t('recoveryAskHost'));
      askBtn.type = 'button';
      askBtn.addEventListener('click', async function () {
        var roomId = roomInput.value.trim().toUpperCase();
        if (roomId.length !== 6) {
          toast(t('enterCodes'), 'error');
          return;
        }
        var s = session();
        if (!s || !s.intent) return;
        var res = await s.intent('recovery-request', credsBody({
          roomId: roomId,
          seat: Number(seatSel.value),
          name: hooks.getName ? hooks.getName() : ''
        }));
        if (!res || !res.requestId) {
          toast((s && s.lastError) || t('errRecoveryUnavailable'), 'error');
          return;
        }
        toast(t('recoverySent'));
        closeModal();
        if (hooks.onRecovery) hooks.onRecovery(roomId, res.requestId);
      });
      body.appendChild(seatSel);
      body.appendChild(askBtn);
    });
  }

  // -------------------------------------------------------------- featured
  function renderFeatured(rooms) {
    var host = $('featured-list');
    if (!host) {
      var roomsPanel = document.querySelector('.lobby-rooms');
      if (!roomsPanel || !roomsPanel.parentNode) return;
      var section = el('section', 'panel featured-panel');
      var featTitle = el('h2', 'panel-title', t('featured'));
      featTitle.id = 'featured-title';
      section.appendChild(featTitle);
      host = el('div', 'featured-list');
      host.id = 'featured-list';
      section.appendChild(host);
      roomsPanel.parentNode.insertBefore(section, roomsPanel.nextSibling);
    }
    var featTitleEl = $('featured-title');
    if (featTitleEl) featTitleEl.textContent = t('featured');
    var playing = (rooms || [])
      .filter(function (r) { return r.status === 'playing'; })
      .sort(function (a, b) {
        return (b.spectatorCount || 0) - (a.spectatorCount || 0);
      })
      .slice(0, 5);
    host.textContent = '';
    if (!playing.length) {
      host.appendChild(el('p', 'muted', t('noLiveGames')));
      return;
    }
    playing.forEach(function (room) {
      var row = el('div', 'friend-row');
      row.appendChild(el('span', 'friend-name',
        (room.options && room.options.teamMode ? t('teamMode') + ' · ' : '') +
        room.name + ' · ' + t('spectatorsCount', { n: room.spectatorCount || 0 })));
      var watch = el('button', 'btn btn-ghost btn-small', t('watch'));
      watch.type = 'button';
      watch.addEventListener('click', function () {
        if (hooks.onWatchRoom) hooks.onWatchRoom(room.id);
      });
      row.appendChild(watch);
      host.appendChild(row);
    });
  }

  // ------------------------------------------------------------------ init
  function bind() {
    var close = $('modal-close');
    if (close) close.addEventListener('click', closeModal);
    var backdrop = $('modal-backdrop');
    if (backdrop) {
      backdrop.addEventListener('click', function (e) {
        if (e.target === backdrop) closeModal();
      });
    }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') closeModal();
      trapModalTab(e);
    });
    var settingsBtn = $('btn-settings');
    if (settingsBtn) settingsBtn.addEventListener('click', showSettings);
    var howtoBtn = $('btn-howto');
    if (howtoBtn) howtoBtn.addEventListener('click', showHowTo);
    var privacyBtn = $('btn-privacy');
    if (privacyBtn) privacyBtn.addEventListener('click', showPrivacy);
    var fairBtn = $('btn-fairplay');
    if (fairBtn) fairBtn.addEventListener('click', showFairPlay);
    // Me menu (Milestone 3): same modals, second entry point.
    var modalOpeners = {
      settings: showSettings, howto: showHowTo,
      privacy: showPrivacy, fairplay: showFairPlay
    };
    Array.prototype.forEach.call(
      document.querySelectorAll('[data-open-modal]'), function (btn) {
        btn.addEventListener('click', function () {
          var open = modalOpeners[btn.getAttribute('data-open-modal')];
          if (open) open();
        });
      });
    var addBtn = $('btn-add-friend');
    if (addBtn) addBtn.addEventListener('click', addFriend);
    var lobbySend = $('btn-lobby-chat-send');
    if (lobbySend) lobbySend.addEventListener('click', sendLobbyChat);
    var lobbyInput = $('lobby-chat-input');
    if (lobbyInput) {
      lobbyInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') sendLobbyChat();
      });
    }
    document.querySelectorAll('.lb-tab').forEach(function (tab) {
      tab.addEventListener('click', function () {
        lbMode = tab.getAttribute('data-lb');
        document.querySelectorAll('.lb-tab').forEach(function (other) {
          other.classList.toggle('is-active', other === tab);
        });
        watchLeaderboardOnce();
      });
    });
    var chatToggle = $('chat-toggle');
    function markChatSeen() {
      var room = hooks.getRoom ? hooks.getRoom() : null;
      chatSeenCount = room && room.chat ? room.chat.length : 0;
      var badge = $('chat-badge');
      if (badge) badge.hidden = true;
    }
    function applyChatEvent(event) {
      setChatState(nextChatState(chatState, event, chatIsMobile()));
      if (chatState === 'expanded') markChatSeen();
    }
    if (chatToggle) {
      syncChatOpen();
      chatToggle.addEventListener('click', function () {
        applyChatEvent('toggle');
      });
    }
    var peekOpen = $('chat-peek-open');
    if (peekOpen) {
      peekOpen.addEventListener('click', function () {
        applyChatEvent('peekTap');
      });
    }
    var peekClose = $('chat-peek-close');
    if (peekClose) {
      peekClose.addEventListener('click', function () {
        var room = hooks.getRoom ? hooks.getRoom() : null;
        chatPeekDismissedFor = room && room.chat ? room.chat.length : 0;
        applyChatEvent('peekDismiss');
      });
    }
    var chatClose = $('chat-close');
    if (chatClose) {
      chatClose.addEventListener('click', function () {
        applyChatEvent('close');
      });
    }
    // Swipe down on the sheet header collapses it (mobile). Bound to
    // the toggle/peek header only, so scrolling messages never closes.
    var swipeStartY = null;
    [chatToggle, $('chat-peek')].forEach(function (node) {
      if (!node) return;
      node.addEventListener('touchstart', function (e) {
        swipeStartY = e.touches && e.touches[0]
          ? e.touches[0].clientY : null;
      }, { passive: true });
      node.addEventListener('touchend', function (e) {
        if (swipeStartY === null) return;
        var endY = e.changedTouches && e.changedTouches[0]
          ? e.changedTouches[0].clientY : swipeStartY;
        if (endY - swipeStartY > 60 && chatState === 'expanded') {
          applyChatEvent('swipeDown');
        }
        swipeStartY = null;
      }, { passive: true });
    });
    var emoteRow = $('emote-row');
    if (emoteRow) {
      EMOTES.forEach(function (pair) {
        var btn = el('button', 'emote-btn', pair[1]);
        btn.type = 'button';
        btn.setAttribute('aria-label', pair[0]);
        btn.addEventListener('click', function () {
          sendRoomChat({ emote: pair[0] });
        });
        emoteRow.appendChild(btn);
      });
    }
    var chatSend = $('btn-chat-send');
    var chatInput = $('chat-input');
    function doChatSend() {
      if (!chatInput) return;
      var text = chatInput.value.trim();
      if (!text) return;
      chatInput.value = '';
      sendRoomChat({ text: text });
    }
    if (chatSend) chatSend.addEventListener('click', doChatSend);
    if (chatInput) {
      chatInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') doChatSend();
      });
    }
    // On-screen keyboard: lift the chat panel above it (iOS Safari
    // overlays the keyboard on fixed elements instead of resizing).
    if (window.visualViewport) {
      var liftChat = function () {
        var panel = $('chat-panel');
        if (!panel) return;
        var vv = window.visualViewport;
        var kb = window.innerHeight - vv.height - vv.offsetTop;
        panel.style.bottom = kb > 80 ? (kb + 10) + 'px' : '';
      };
      window.visualViewport.addEventListener('resize', liftChat);
      window.visualViewport.addEventListener('scroll', liftChat);
    }
    var rejoinOpen = $('btn-rejoin-open');
    if (rejoinOpen) rejoinOpen.addEventListener('click', showRejoinModal);
    var inviteBtn = $('btn-invite-friend');
    if (inviteBtn) inviteBtn.addEventListener('click', inviteFromRoom);
  }
  function watchLeaderboardOnce() {
    var s = session();
    if (!s || !s.dbRef) return;
    s.dbRef('players').then(function (ref) {
      return ref.once('value');
    }).then(function (snap) {
      renderLeaderboard(snap.val() || {});
    }).catch(function () { /* ignore */ });
  }

  function start() {
    if (started) return;
    started = true;
    loadCreds();
    bind();
    saveSettings();
    var name = hooks.getName ? hooks.getName() : t('player');
    ensureProfile(name).then(function () {
      watchLeaderboard();
      watchLobbyChat();
      pollInvites();
      inviteTimer = window.setInterval(pollInvites, 15000);
      window.setInterval(refreshProfile, 60000);
    });
  }

  window.Community = {
    hooks: hooks,
    settings: function () { return settings; },
    // One-tap in-game toggles (auto-roll chip) write through the
    // same save+apply path as the Settings modal.
    setSetting: function (key, value) {
      settings[key] = value;
      saveSettings();
    },
    start: start,
    ensureProfile: ensureProfile,
    refreshProfile: refreshProfile,
    renderRoomChat: renderRoomChat,
    showProfileView: showProfileView,
    resetChat: resetChat,
    leaderboardRows: leaderboardRows,
    leaderboardHintNeeded: leaderboardHintNeeded,
    dedupeChat: dedupeChat,
    nextChatState: nextChatState,
    chatState: function () { return chatState; },
    updateRejoinPanel: updateRejoinPanel,
    renderFeatured: renderFeatured,
    refreshLanguage: function (rooms) {
      refreshOpenModal();
      renderProfile();
      renderFriends();
      if (lastPlayers) renderLeaderboard(lastPlayers);
      if (lastLobbyMessages) renderLobbyChat(lastLobbyMessages);
      renderFeatured(rooms || (hooks.getRooms ? hooks.getRooms() : []));
    },
    renderFriends: renderFriends,
    showSettings: showSettings,
    showHowTo: showHowTo,
    showPrivacy: showPrivacy,
    showFairPlay: showFairPlay,
    refreshOpenModal: refreshOpenModal,
    profile: function () { return profile; },
    matchHistory: matchHistory,
    replayGet: replayGet,
    hasProfile: function () { return !!profileCreds; }
  };
})();
