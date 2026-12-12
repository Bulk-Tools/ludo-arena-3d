# Changelog

All notable changes to Ludo Arena 3D are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [2.0.1] - 2026-12-12

### Fixed (phone + PC responsive hardening)
- Top bar fits 360px phones (online pill / how-to / fullscreen hidden
  on small screens, name becomes icon-only, logo collapses under
  380px); language + settings always reachable.
- Room chat starts closed on phones/short landscape, collapsed pill
  sits clear of dice and Leave, expanded chat replaces the move log
  instead of overlapping it, and the panel lifts above the on-screen
  keyboard (visualViewport).
- 100dvh layout so mobile browser chrome never cuts the game;
  modals/winner/name panels scroll internally on short screens;
  room panel scrolls instead of clipping in landscape.
- Touch targets at least 44px on coarse pointers; inputs/selects
  16px so iOS does not auto-zoom; player-card sub-line cannot spill.
- Camera framing margin widened (board clears HUD overlays);
  auto quality caps DPR at 1.75 on phone-sized screens and the FPS
  monitor now drops to 1.35 then 1.0.
- PWA orientation is `any` (portrait + landscape install); service
  worker cache bumped so phones pick up the new shell.

## [2.0.0] - 2026-12-12

### Fixed (play-test polish)
- Room name is genuinely optional; bots show Ready; player cards no
  longer wrap; dice button has a clear idle face and never shows stale
  pips as current (banner + button derive from one snapshot); turn
  timer shows seconds with a last-5-seconds warning, tick sound and
  timeout toast/log; movable pieces glow emissively with a larger ring
  and a fat invisible tap proxy; move log is a readable panel logging
  every roll/move accurately; three-6s forfeit no longer toasts a
  timeout; turn highlight softened to an edge glow; stacked pieces use
  wider offsets with height stagger; base slots are indented sockets
  with seat symbols instead of centre dots.

### Added
- Room options (host-set, server-validated): pieces per player 2/3/4,
  turn time 15/30/60s, capture bonus on/off, roll-6 bonus on/off,
  exact vs bounce-back finish, bot difficulty easy/normal/hard,
  private (unlisted) rooms. Defaults are the standard game.
- Room chat + preset emotes (spectators included), global lobby chat
  with slow mode, friend DMs (mutual friends only), profanity filter,
  host mute, block/report — all server intents, rate-limited,
  textContent-only rendering. No voice features.
- Easy rejoin: per-seat rejoin link + 8-char code, hashed secrets
  outside the public room node, rotation after use, hard attempt
  limits, host reclaim, lobby "Rejoin a game".
- Community: persistent profile without sign-in (avatar, country
  flag, level/XP, rating, stats, achievements, daily streak), friend
  codes + invites, leaderboards (all-time/weekly/rating, server-
  recorded only), ranked quick-match preference, featured live games.
- Global-ready: 9 UI languages (en/ur/hi/ar/bn/id/es/pt/fr) with RTL
  for Urdu/Arabic, PWA install + offline vs-computer, share meta,
  colour-blind seat symbols, large text / reduced motion / high
  contrast, keyboard play (R, 1-4, Enter), aria-live announcements,
  privacy + fair-play pages, loading screen, settings, How to Play,
  reconnect banner, fullscreen, WhatsApp invite/result sharing.
- Realism/smoothness: procedural environment reflections, soft
  shadows, symbol pawn caps, capture/home camera pulse, richer
  synthesized sound with volume control, quality Auto/High/Low.

### Security
- New RTDB nodes in `database.rules.json` (parent must publish):
  `players/` + `lobbyChat/` public-read/server-write; `secrets/`,
  `invites/`, `dms/`, `reports/` no-read/server-write; presence gains
  optional validated `pid`. Per-action rate-limit buckets (create-room
  and quick-match tightened). Options immutable after creation; chat,
  profile, friend, invite, DM and report intents fully validated.

### Deferred
- Team mode 2v2 and host-approve seat recovery: deferred to avoid
  destabilising turn ownership/winner logic; code+link rejoin ships.
- Tournaments/clubs: Phase 2 (needs moderation + scheduling design).

## [1.0.1] - 2026-12-12

### Changed
- All fourteen intent endpoints now run through one dispatcher
  (`api/action.js`, rewritten from the unchanged `/api/<action>` URLs in
  `vercel.json`) because the Vercel Hobby plan allows at most 12
  serverless functions per deployment. Auth, rate limits, body caps and
  the game service are untouched; unknown actions return 404.

## [1.0.0] - 2026-12-12

### Added
- Online multiplayer 3D Ludo in the browser — no sign-in (anonymous
  auth), display name remembered locally.
- Lobby with live online-player count, open-room list, Create Room,
  Quick Match, invite links (`?room=CODE`), and spectating of live
  games with spectator counts.
- Rooms for 2–4 seats (Red, Green, Yellow, Blue) with host controls,
  ready flow, bots filling empty seats, host migration, disconnect
  bot-takeover and reclaim on return.
- Full standard rules: roll 6 to leave base, captures, safe squares,
  blockades that cannot be captured or passed, exact roll to finish,
  extra turns (6 / capture / home), three-6s forfeit, 30-second turn
  timer with server auto-move.
- Server-authoritative architecture: Vercel functions in `api/`
  decide dice (`crypto.randomInt`), legality, captures, winner and
  score; clients send intents and listen read-only. Least-privilege
  RTDB rules, ID-token verification on every call, rate limiting,
  input validation, CSP + security headers.
- Three.js r160 scene (self-hosted, pinned): wooden table, inlaid
  board texture, glossy lathe-turned pieces, tumbling dice, hop /
  capture / celebration animations, orbit camera, quality auto-drop.
- Fully synthesized WebAudio sound (dice, hops, capture, chimes, win
  jingle, room tone) with mute toggle — no audio files.
- Play vs Computer mode (fully local, same rules/bot/flow code).
- Test suites: rules scenarios, 36 bot-vs-bot games, local session
  flow, API cheating tests (10k checks incl. 10,000 dice rolls),
  live API test (pending production env).
