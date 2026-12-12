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
  var ACH_LABELS = {
    'first-win': 'First Win', 'wins-10': '10 Wins', 'wins-50': '50 Wins',
    'games-10': '10 Games', 'games-50': '50 Games',
    'captures-100': '100 Captures', 'captures-500': '500 Captures',
    'sixes-100': '100 Sixes', 'streak-3': '3-Day Streak',
    'streak-7': '7-Day Streak', 'rating-1100': 'Rating 1100',
    'rating-1300': 'Rating 1300'
  };

  var hooks = {}; // set by main.js: getSession, getName, toast, onJoinRoom,
                  // onReclaim, applySettings, getRoom, getRole, getRooms
  var profile = null; // public profile object
  var profileCreds = null; // {playerId, profileToken}
  var lbMode = 'wins';
  var chatSeenCount = 0;
  // Chat starts closed on phones / short landscape so it never covers
  // the board, dice or Leave button; the badge still shows new messages.
  var chatOpen = typeof window === 'undefined' ||
    (window.innerWidth > 900 && window.innerHeight > 500);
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
    var defaults = {
      volume: 0.9, quality: 'auto', autoRotate: true,
      largeText: false, reducedMotion:
        !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches),
      highContrast: false
    };
    try {
      var raw = JSON.parse(storageGet('ludoSettings') || 'null');
      if (raw && typeof raw === 'object') {
        Object.keys(defaults).forEach(function (k) {
          if (raw[k] !== undefined) defaults[k] = raw[k];
        });
      }
    } catch (e) { /* defaults */ }
    return defaults;
  }
  var settings = loadSettings();
  function saveSettings() {
    storageSet('ludoSettings', JSON.stringify(settings));
    if (hooks.applySettings) hooks.applySettings(settings);
  }

  // ---------------------------------------------------------------- modal
  function openModal(title, buildBody) {
    var backdrop = $('modal-backdrop');
    var titleEl = $('modal-title');
    var body = $('modal-body');
    if (!backdrop || !body) return;
    titleEl.textContent = title;
    body.textContent = '';
    buildBody(body);
    backdrop.hidden = false;
  }
  function closeModal() {
    var backdrop = $('modal-backdrop');
    if (backdrop) backdrop.hidden = true;
    if (dmTimer) { window.clearInterval(dmTimer); dmTimer = null; }
  }
  function para(body, text) { body.appendChild(el('p', null, text)); }
  function heading(body, text) { body.appendChild(el('h3', null, text)); }

  function showHowTo() {
    openModal(t('howToPlay'), function (body) {
      para(body, 'Roll a 6 to bring a piece out of your base. Race all your pieces around the board and into the centre.');
      para(body, 'Land on an opponent to capture them back to base. Star squares and starting squares are safe — nobody can be captured there.');
      para(body, 'Two or more of your pieces on one square form a blockade: opponents cannot pass or land there.');
      para(body, 'Rolling a 6, capturing, or reaching home earns another roll. Three 6s in a row forfeits the turn.');
      para(body, 'You need the exact roll to finish (unless the room uses bounce-back). First to bring every piece home wins.');
      heading(body, 'Keyboard');
      para(body, 'R = roll · 1–4 = choose piece · Enter = confirm / roll. Touch and mouse work too — tap a glowing piece.');
      heading(body, 'Room options');
      para(body, 'The host can set pieces per player (2/3/4), turn time, bonus rules, bot level and private rooms when creating a room.');
    });
  }
  function showPrivacy() {
    openModal(t('privacy'), function (body) {
      para(body, 'No sign-in. You play with a display name only.');
      para(body, 'Stored: your display name, online presence, room state while a game runs, chat messages in rooms and the lobby, and your profile stats (games, wins, rating) if you use a profile.');
      para(body, 'Your profile code and rejoin codes are stored only as salted hashes on the server — never in public room data.');
      para(body, 'No tracking, no ads, no selling data. Rooms and their chat are deleted when the game ends and everyone leaves. Local settings and stats stay on your device.');
      para(body, 'Reports you send are private and used only for moderation.');
    });
  }
  function showFairPlay() {
    openModal(t('fairPlay'), function (body) {
      para(body, 'Dice are rolled on the server with a cryptographic random generator. Moves, captures and the winner are decided only by the server — a modified client cannot change scores or pieces.');
      para(body, 'Ratings and leaderboard wins are recorded by the server from finished games only. Nobody can submit a score.');
      para(body, 'Rules: 6 to leave base · capture sends pieces home · safe squares protect you · blockades cannot be passed · three 6s forfeit the turn · exact roll to finish (room option).');
      para(body, 'Rejoin: your private rejoin link/code can reclaim your seat on any phone. Anyone with the link can take the seat, so keep it private. Codes rotate after every use.');
      para(body, 'Chat is filtered and rate-limited. Block and report tools are in the friends list and chat. Hosts can mute players in their room.');
    });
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
      var langSel = el('select', 'text-input');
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
      [['auto', 'Auto'], ['high', 'High'], ['low', 'Low']].forEach(function (pair) {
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

      [['autoRotate', 'autoRotate'], ['largeText', 'largeText'],
       ['reducedMotion', 'reducedMotion'], ['highContrast', 'highContrast']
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

      if (profileCreds) {
        heading(body, t('profile'));
        para(body, t('yourCode') + ': ' + profileCreds.playerId);
        var showCode = el('button', 'btn btn-ghost btn-small', 'Show profile code (move to new phone)');
        showCode.type = 'button';
        var codeLine = el('p', 'profile-code-line');
        codeLine.hidden = true;
        showCode.addEventListener('click', function () {
          codeLine.hidden = false;
          codeLine.textContent = profileCreds.playerId + ':' + profileCreds.profileToken +
            ' — keep private. Anyone with this code can use your profile.';
        });
        body.appendChild(showCode);
        body.appendChild(codeLine);
        var restoreRow = el('div', 'field-row');
        var restoreInput = el('input', 'text-input');
        restoreInput.placeholder = 'Paste profile code';
        var restoreBtn = el('button', 'btn btn-ghost', 'Restore');
        restoreBtn.type = 'button';
        restoreBtn.addEventListener('click', function () {
          var parts = restoreInput.value.trim().split(':');
          if (parts.length !== 2) { toast('Invalid profile code', 'error'); return; }
          restoreProfile(parts[0], parts[1]);
        });
        restoreRow.appendChild(restoreInput);
        restoreRow.appendChild(restoreBtn);
        body.appendChild(restoreRow);
      }
    });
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
    if (s && s.setProfile) s.setProfile(profileCreds);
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
    var name = hooks.getName ? hooks.getName() : 'Player';
    var res = await s.intent('claim-profile', {
      playerId: playerId, profileToken: token, name: name
    });
    if (res && res.profile) {
      profileCreds = { playerId: playerId, profileToken: token };
      profile = res.profile;
      saveCreds();
      renderProfile();
      renderFriends();
      toast('Profile restored', 'success');
      closeModal();
    } else {
      toast('That profile code is not valid', 'error');
    }
  }
  async function updateProfileFields(fields) {
    var s = session();
    if (!s || !profileCreds) return;
    var body = credsBody({
      name: fields.name || (hooks.getName ? hooks.getName() : 'Player'),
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
    var card = $('profile-card');
    if (!card) return;
    card.textContent = '';
    if (!profile) {
      card.appendChild(el('p', 'muted', 'Connecting profile…'));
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
        badges.appendChild(el('span', 'badge', '🏅 ' + (ACH_LABELS[id] || id)));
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
      var opt = el('option', null, AVATARS[key] + ' ' + key);
      opt.value = key;
      if (profile.avatar === key) opt.selected = true;
      avatarSel.appendChild(opt);
    });
    avatarSel.setAttribute('aria-label', 'Avatar');
    avatarSel.addEventListener('change', function () {
      updateProfileFields({ avatar: avatarSel.value });
    });
    var flagSel = el('select', 'text-input');
    FLAGS.forEach(function (code) {
      var opt = el('option', null, code ? flagEmoji(code) + ' ' + code : 'No flag');
      opt.value = code;
      if ((profile.flag || '') === code) opt.selected = true;
      flagSel.appendChild(opt);
    });
    flagSel.setAttribute('aria-label', 'Country flag');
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
  async function renderFriends() {
    var list = $('friends-list');
    if (!list) return;
    list.textContent = '';
    if (!profile || !profile.friends || !Object.keys(profile.friends).length) {
      list.appendChild(el('p', 'muted', 'No friends yet — share your friend code.'));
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
      var row = el('div', 'friend-row');
      var status = inGamePids[pid] ? t('inGame')
        : onlinePids[pid] ? t('online') : t('offline');
      row.appendChild(el('span', 'friend-dot' + (onlinePids[pid] || inGamePids[pid] ? ' is-online' : '')));
      row.appendChild(el('span', 'friend-name',
        (friend ? (flagEmoji(friend.flag) ? flagEmoji(friend.flag) + ' ' : '') + friend.name : pid) +
        ' · ' + status +
        (friend ? ' · Lv ' + friend.level : '')));
      row.appendChild(smallBtn('💬', 'Message', function () { openDm(pid, friend); }));
      row.appendChild(smallBtn(t('invite'), 'Invite to room', function () { inviteFriend(pid); }));
      row.appendChild(smallBtn('🚫', t('block'), function () { blockFriend(pid, true); }));
      row.appendChild(smallBtn('✕', 'Remove friend', function () { removeFriend(pid); }));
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
    var fresh = await readPlayer(profileCreds.playerId);
    if (fresh) {
      profile = fresh;
      renderProfile();
      renderFriends();
    }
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
      toast('Friend added', 'success');
      refreshProfile();
    } else {
      toast(s.lastError || 'Could not add friend', 'error');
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
    toast(block ? 'Blocked' : 'Unblocked');
    refreshProfile();
  }
  async function reportPlayer(pid, roomId) {
    var s = session();
    if (!s || !profileCreds) return;
    openModal(t('report'), function (body) {
      para(body, 'Why are you reporting this player? Reports are private.');
      ['abuse', 'cheating', 'spam', 'other'].forEach(function (reason) {
        var btn = el('button', 'btn btn-ghost report-reason', reason);
        btn.type = 'button';
        btn.addEventListener('click', async function () {
          var payload = credsBody({ targetId: pid, reason: reason });
          if (roomId) payload.roomId = roomId;
          var res = await s.intent('report-player', payload);
          toast(res ? 'Report sent. Thank you.' : (s.lastError || 'Report failed'),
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
      toast('Create or join a room first, then invite');
      return;
    }
    var res = await s.intent('invite-friend',
      credsBody({ friendId: pid, roomId: room.id }));
    toast(res ? 'Invite sent' : (s.lastError || 'Invite failed'),
      res ? 'success' : 'error');
  }
  function inviteFromRoom() {
    if (!profile || !profile.friends || !Object.keys(profile.friends).length) {
      toast('Add friends first from the lobby');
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
        (res.messages || []).forEach(function (m) {
          var mine = profileCreds && m.fromPid === profileCreds.playerId;
          lines.appendChild(el('div', 'chat-line' + (mine ? ' is-mine' : ''),
            (mine ? 'You' : m.name) + ': ' + m.text));
        });
        lines.scrollTop = lines.scrollHeight;
      }
      async function doSend() {
        var text = input.value.trim();
        if (!text) return;
        input.value = '';
        var res = await s.intent('send-dm', credsBody({ friendId: pid, text: text }));
        if (!res) toast(s.lastError || 'Message failed', 'error');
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
  function renderLeaderboard(players) {
    var list = $('leaderboard-list');
    if (!list) return;
    var rows = Object.keys(players || {}).map(function (pid) {
      return Object.assign({ playerId: pid }, players[pid]);
    });
    function score(p) {
      if (lbMode === 'rating') return p.rating || 1000;
      if (lbMode === 'weekly') {
        return p.weekly && p.weekly.wins ? p.weekly.wins : 0;
      }
      return (p.stats && p.stats.won) || 0;
    }
    rows.sort(function (a, b) { return score(b) - score(a); });
    rows = rows.slice(0, 50);
    list.textContent = '';
    if (!rows.length) {
      list.appendChild(el('p', 'muted', 'No ranked players yet — win a game!'));
      return;
    }
    rows.forEach(function (p, i) {
      var mine = profileCreds && p.playerId === profileCreds.playerId;
      var row = el('div', 'lb-row' + (mine ? ' is-me' : ''));
      row.appendChild(el('span', 'lb-rank', String(i + 1)));
      row.appendChild(el('span', 'lb-name',
        (AVATARS[p.avatar] || '⭐') + ' ' +
        (flagEmoji(p.flag) ? flagEmoji(p.flag) + ' ' : '') + (p.name || 'Player') +
        ' · Lv ' + (p.level || 1)));
      row.appendChild(el('strong', null, String(score(p))));
      if (!mine) {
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
  function renderLobbyChat(messages) {
    var lines = $('lobby-chat-lines');
    if (!lines) return;
    var blocked = (profile && profile.blocked) || {};
    lines.textContent = '';
    (messages || []).slice(-50).forEach(function (m) {
      if (blocked[m.pid]) return;
      var line = el('div', 'chat-line');
      var who = el('button', 'chat-name',
        (flagEmoji(m.flag) ? flagEmoji(m.flag) + ' ' : '') + m.name +
        ' · Lv ' + (m.level || 1));
      who.type = 'button';
      who.title = 'Player options';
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
          var report = el('button', 'btn btn-ghost report-reason', t('report'));
          report.type = 'button';
          report.addEventListener('click', function () { reportPlayer(m.pid); });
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
      toast('Profile connecting… try again in a moment');
      return;
    }
    var text = input.value.trim();
    if (!text) return;
    input.value = '';
    var res = await s.intent('lobby-chat', credsBody({ text: text }));
    if (!res) toast(s.lastError || 'Message failed', 'error');
  }

  // ------------------------------------------------------------- room chat
  function emoteGlyph(id) {
    for (var i = 0; i < EMOTES.length; i++) {
      if (EMOTES[i][0] === id) return EMOTES[i][1];
    }
    return '';
  }
  function renderRoomChat(room, role) {
    var panel = $('chat-panel');
    if (!panel) return;
    var inRoom = !!room && room.status !== undefined;
    panel.hidden = !inRoom;
    if (!inRoom) { chatSeenCount = 0; return; }
    var lines = $('chat-lines');
    var chat = room.chat || [];
    lines.textContent = '';
    chat.forEach(function (m) {
      var line = el('div', 'chat-line');
      var seatTag = m.seat != null && window.UI
        ? window.UI.seatSymbol(m.seat) + ' ' : '';
      line.appendChild(el('strong', null, seatTag + m.name + ': '));
      line.appendChild(el('span', null, m.emote ? emoteGlyph(m.emote) : m.text));
      if (role && role.host && m.seat != null &&
          !(room.muted && room.muted[m.uid])) {
        line.appendChild(smallBtn('🔇', 'Mute in room', function () {
          hostMute(m.seat, true);
        }));
      }
      lines.appendChild(line);
    });
    lines.scrollTop = lines.scrollHeight;
    var badge = $('chat-badge');
    if (!chatOpen && chat.length > chatSeenCount) {
      badge.hidden = false;
      badge.textContent = String(chat.length - chatSeenCount);
    } else {
      badge.hidden = true;
      if (chatOpen) chatSeenCount = chat.length;
    }
  }
  async function hostMute(seat, muted) {
    var s = session();
    var room = hooks.getRoom ? hooks.getRoom() : null;
    if (!s || !room || !s.intent) return;
    var res = await s.intent('host-mute', { roomId: room.id, seat: seat, muted: muted });
    toast(res ? (muted ? 'Muted in room' : 'Unmuted') : (s.lastError || 'Mute failed'));
  }
  async function sendRoomChat(payload) {
    var room = hooks.getRoom ? hooks.getRoom() : null;
    if (!room) return;
    if (hooks.sendChat) {
      var ok = await hooks.sendChat(payload);
      if (!ok) toast('Message did not go through', 'error');
    }
  }

  // --------------------------------------------------------------- invites
  async function pollInvites() {
    var s = session();
    if (!s || !profileCreds) return;
    var res = await s.intent('list-invites', credsBody({}));
    var banner = $('invite-banner');
    if (!banner) return;
    if (!res || !res.invites || !res.invites.length) {
      banner.hidden = true;
      return;
    }
    var inv = res.invites[0];
    banner.textContent = '';
    banner.appendChild(el('span', null,
      '🎲 ' + inv.fromName + ' invited you to room ' + inv.roomId));
    var join = el('button', 'btn btn-primary btn-small', t('join'));
    join.type = 'button';
    join.addEventListener('click', async function () {
      banner.hidden = true;
      await s.intent('invite-respond',
        credsBody({ inviteId: inv.inviteId, accept: true }));
      if (hooks.onJoinRoom) hooks.onJoinRoom(inv.roomId);
    });
    var decline = el('button', 'btn btn-ghost btn-small', 'Decline');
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
        'My Ludo Arena rejoin link (keep private): ' + link);
    }
  }
  function showRejoinModal() {
    openModal(t('rejoin'), function (body) {
      para(body, t('rejoinHelp'));
      var roomInput = el('input', 'text-input');
      roomInput.placeholder = t('roomCode') + ' (6 letters)';
      roomInput.maxLength = 6;
      var codeInput = el('input', 'text-input');
      codeInput.placeholder = t('rejoinCode') + ' (8 letters)';
      codeInput.maxLength = 8;
      var btn = el('button', 'btn btn-primary btn-big', t('rejoin'));
      btn.type = 'button';
      btn.addEventListener('click', function () {
        var roomId = roomInput.value.trim().toUpperCase();
        var code = codeInput.value.trim().toUpperCase();
        if (roomId.length !== 6 || code.length !== 8) {
          toast('Enter the room code and rejoin code', 'error');
          return;
        }
        closeModal();
        if (hooks.onReclaim) hooks.onReclaim(roomId, { code: code });
      });
      body.appendChild(roomInput);
      body.appendChild(codeInput);
      body.appendChild(btn);
    });
  }

  // -------------------------------------------------------------- featured
  function renderFeatured(rooms) {
    var host = $('featured-list');
    if (!host) {
      var roomsPanel = document.querySelector('.lobby-rooms');
      if (!roomsPanel || !roomsPanel.parentNode) return;
      var section = el('section', 'panel featured-panel');
      section.appendChild(el('h2', 'panel-title', t('featured')));
      host = el('div', 'featured-list');
      host.id = 'featured-list';
      section.appendChild(host);
      roomsPanel.parentNode.insertBefore(section, roomsPanel.nextSibling);
    }
    var playing = (rooms || [])
      .filter(function (r) { return r.status === 'playing'; })
      .sort(function (a, b) {
        return (b.spectatorCount || 0) - (a.spectatorCount || 0);
      })
      .slice(0, 5);
    host.textContent = '';
    if (!playing.length) {
      host.appendChild(el('p', 'muted', 'No live games right now.'));
      return;
    }
    playing.forEach(function (room) {
      var row = el('div', 'friend-row');
      row.appendChild(el('span', 'friend-name',
        room.name + ' · ' + (room.spectatorCount || 0) + ' watching'));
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
    });
    var settingsBtn = $('btn-settings');
    if (settingsBtn) settingsBtn.addEventListener('click', showSettings);
    var howtoBtn = $('btn-howto');
    if (howtoBtn) howtoBtn.addEventListener('click', showHowTo);
    var privacyBtn = $('btn-privacy');
    if (privacyBtn) privacyBtn.addEventListener('click', showPrivacy);
    var fairBtn = $('btn-fairplay');
    if (fairBtn) fairBtn.addEventListener('click', showFairPlay);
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
    if (chatToggle) {
      var chatBodyInit = $('chat-body');
      if (chatBodyInit) chatBodyInit.hidden = !chatOpen;
      chatToggle.setAttribute('aria-expanded', chatOpen ? 'true' : 'false');
      chatToggle.addEventListener('click', function () {
        chatOpen = !chatOpen;
        var bodyEl = $('chat-body');
        if (bodyEl) bodyEl.hidden = !chatOpen;
        chatToggle.setAttribute('aria-expanded', chatOpen ? 'true' : 'false');
        if (chatOpen) {
          var room = hooks.getRoom ? hooks.getRoom() : null;
          chatSeenCount = room && room.chat ? room.chat.length : 0;
          var badge = $('chat-badge');
          if (badge) badge.hidden = true;
        }
      });
    }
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
    var name = hooks.getName ? hooks.getName() : 'Player';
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
    start: start,
    ensureProfile: ensureProfile,
    refreshProfile: refreshProfile,
    renderRoomChat: renderRoomChat,
    updateRejoinPanel: updateRejoinPanel,
    renderFeatured: renderFeatured,
    renderFriends: renderFriends,
    showSettings: showSettings,
    showHowTo: showHowTo,
    profile: function () { return profile; }
  };
})();
