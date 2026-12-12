# Changelog

All notable changes to Ludo Arena 3D are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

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
