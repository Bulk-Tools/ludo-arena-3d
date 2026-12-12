# Ludo Arena 3D — Baseline for the 3.0 programme (Milestone 0)

Recorded: 2026-12-12. This document is the factual starting point for the
Master Implementation Specification programme (target v3.0). Product
direction: **both online and offline**. Code approach:
**upgrade/refactor** — preserve good modules, no rewrite. Milestones run
one at a time (0–10), `main` stays deployable, and no milestone is
complete without tests + acceptance checks. Unverified work is never
claimed as done.

## Current version / commit

| Item | Value |
|---|---|
| Package version at baseline | `2.0.1` (`package.json`) |
| `main` head at baseline | `68bac16` |
| Repository | `Bulk-Tools/ludo-arena-3d` |
| Live site | https://ludo-arena-3d-neonic-tools.vercel.app |
| Runtime | Static site + one Vercel serverless dispatcher (`api/action.js`) |
| 3D engine | Three.js r160, self-hosted at `lib/three.module.js` (pinned, no CDN) |
| Node | `>=18` (`package.json` engines); CI uses Node 20 |

## Test results at baseline (run 2026-12-12, before Milestone 1 changes)

`npm test` — **all suites green**:

| Suite | Result |
|---|---|
| `tests/rules.test.js` | 93 checks passed |
| `tests/bot-games.test.js` | 36 bot games (24× 4-bot, 6× 2-bot, 6× 3-bot); 280,597 invariant checks passed |
| `tests/net-flow.test.js` | 54 checks, 0 failures; 25 piece moves, final moveSeq 38 |
| `tests/api-cheating.test.js` | 10,131 / 10,131 checks passed (incl. 10,000 server dice, distribution 1646/1662/1756/1666/1633/1637) |
| `tests/features.test.js` | 119 / 119 checks passed |

Gated live suites (not part of `npm test`, need production env):
`tests/live-http.test.js`, `tests/live-v2.test.js` (both gated on
`LUDO_LIVE_HTTP=1` + public Firebase config), `tests/live-api.test.js`
(gated on `LUDO_LIVE=1`, needs server password in env — prefer live-http).

## Deployment configuration summary

- **Vercel**: project `ludo-arena-3d`, production branch `main`,
  git-linked (push auto-deploys). Static files + `api/` functions deploy
  together. All 28 intent URLs (`/api/create-room` … `/api/report-player`)
  are rewritten in `vercel.json` to the single dispatcher
  `/api/action?action=<name>` because the Hobby plan caps deployments at
  12 functions. Security headers (CSP, `X-Content-Type-Options`,
  `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy` with
  camera/microphone/geolocation denied) are set in `vercel.json`.
  `cleanUrls` is on.
- **Firebase**: project `ludo-arena-3d-63991` ("Ludo Arena 3D"), Spark
  free plan, Realtime Database in **asia-southeast1**. Auth: Anonymous
  (players, invisible) + Email/Password (one dedicated server user, the
  only RTDB writer of game state). Public web client config lives in
  `js/firebase-config.js` by design (not a secret).
- **Environment variables (names only; values live in Vercel, never in
  the repo)**: `FIREBASE_API_KEY`, `FIREBASE_DB_URL`, `SERVER_EMAIL`,
  `SERVER_PASSWORD`.
- **RTDB rules** (`database.rules.json`, repo copy keeps the
  `__SERVER_UID__` placeholder; the published copy substitutes the
  server user's uid):
  - `presence/{uid}` — public read; write only by owner
    (`auth.uid === $uid`) with shape validation (`name` ≤ 24 chars,
    `ts` number, optional `pid` exactly 8 chars, no extra keys).
  - `rooms/`, `players/`, `lobbyChat/` — public read; write only by the
    server uid.
  - `secrets/`, `invites/`, `dms/`, `reports/` — read and write only by
    the server uid (locked to the public; server-only read is required
    or the server locks itself out — live bug found and fixed 12 Dec).
  - Root `.read`/`.write` are `false`; everything else is denied.

## Feature inventory (shipped at baseline)

### Gameplay
- Full standard rules: roll 6 to leave base; captures; safe squares
  (absolute 0/8/13/21/26/34/39/47); blockades (2+ same colour) cannot be
  captured or passed; exact roll to finish (or bounce-back option);
  extra turn on 6 / capture / reaching home; three consecutive 6s
  forfeit; turn timer with server auto-move.
- Host-set, server-validated room options (immutable after creation):
  pieces per player 2/3/4, turn time 15/30/60 s, capture bonus on/off,
  roll-6 bonus on/off, exact vs bounce-back finish, bot difficulty
  easy/normal/hard, private (unlisted) rooms. Defaults = standard game.
- 2–4 seats (Red/Green/Yellow/Blue), ready flow, host controls, bots
  fill empty seats, host migration, disconnect bot-takeover (60 s) and
  reclaim on return, rematch carrying the same options.
- Heuristic bots (shared client/server), three difficulty levels.

### Online / multiplayer
- No sign-in (anonymous auth), display name remembered locally.
- Lobby with live online-player count, open-room list, Create Room,
  Quick Match (ranked preference), invite links (`?room=CODE`),
  spectating live games with spectator counts, featured live games.
- Easy rejoin after phone death: per-seat rejoin link (token in URL
  fragment) + 8-char code, hashed secrets outside the public room node,
  rotation after every use, attempt limits, host reclaim, lobby
  "Rejoin a game", localStorage one-tap rejoin.
- Server-authoritative everything: dice (`crypto.randomInt`), move
  legality, captures, winner/score decided only in Vercel functions;
  clients POST intents and listen read-only, never write `rooms`.

### Offline
- Vs-computer mode: fully local, same rules/bot/flow code, in-memory
  transport, works offline after first load (PWA shell cached).
- PWA: manifest + 192/512 icons, service worker caches the static
  shell, never caches `/api`, installable portrait + landscape.

### Community
- Persistent profile without sign-in: avatar, country flag, level/XP,
  Elo-style rating, stats, 12 achievements, daily streak, profile code
  to move the profile to a new phone.
- Friend codes, friends list with online/in-game status, room invites
  (2-minute expiry), block list, report player.
- Leaderboards: all-time wins, weekly wins, rating — server-recorded
  only from finished games.
- Text chat only (no voice): room chat + preset emotes (spectators
  included), global lobby chat with slow mode, friend DMs (mutual
  friends only, fetched via intent from a locked node), profanity
  filter, host mute. All server intents, rate-limited,
  `textContent`-only rendering.

### Global / accessibility / presentation
- 9 UI languages (en/ur/hi/ar/bn/id/es/pt/fr), auto-detect, RTL for
  Urdu/Arabic, language picker persisted locally.
- Colour-blind seat symbols (★●▲◆) on pawns/bases/cards, large text,
  reduced motion, high contrast, keyboard play (R / 1–4 / Enter),
  aria-live announcements.
- Three.js scene: wooden table, inlaid board, glossy lathe pawns with
  symbol caps, tumbling dice settling on the server value, hop/capture/
  home animations, orbit camera with idle sway + capture/home pulse,
  procedural environment reflections, soft shadows, quality
  Auto/High/Low with FPS auto-drop and phone DPR caps.
- Fully synthesized WebAudio sound (no audio files) with mute + volume.
- Loading screen, settings, How to Play, Privacy + Fair Play pages,
  reconnect banner, fullscreen, WhatsApp invite/result sharing, share
  meta (OG/Twitter, EN + Urdu), winner celebration with game stats.
- Phone + PC responsive hardening (v2.0.1): 100dvh layout, 44px touch
  targets, 16px inputs (no iOS auto-zoom), chat starts closed on
  phones and lifts above the keyboard, top bar fits 320px screens.

## Architecture summary

```
 Browser (static, Vercel)                 Vercel function (api/)
 ┌──────────────────────────────┐ intents ┌─────────────────────────┐
 │ index.html + css/style.css   │ ──────► │ api/action.js dispatcher│
 │ js/main.js  (flow/HUD)       │  POST   │  auth + rate limit      │
 │ js/ui.js    (DOM rendering)  │ /api/*  │ api/_lib/game-service.js│
 │ js/community.js (social UI)  │ Bearer  │  every state transition │
 │ js/board3d.js (Three.js)     │ ID token│ api/_lib/auth.js        │
 │ js/net.js (online + local    │         │ api/_lib/db.js (ETag    │
 │   sessions, presence)        │         │  transactions)          │
 │ js/ludo-rules.js (shared)    │         │ api/_lib/ratelimit.js   │
 │ js/bot.js (shared)           │         └────────────┬────────────┘
 │ js/i18n.js, js/sound.js      │                      │ RTDB REST
 └──────┬───────────────────────┘                      │ (server user)
        │ read-only listeners + own presence           ▼
        └──────────────────────────────────► Firebase RTDB
                                  presence/ rooms/ players/ lobbyChat/
                                  secrets/ invites/ dms/ reports/
```

- `js/ludo-rules.js` — pure rules engine (no DOM/Firebase/`Date`/
  `Math.random`), UMD; the exact same file runs in browser and API, so
  client highlights and server legality cannot disagree.
- `js/bot.js` — heuristic bot, shared the same way.
- `js/net.js` — online session (anonymous auth, presence, read-only
  listeners, intent POSTs, bot driving + tick) and local session for
  vs-computer (in-memory transport, same flow code).
- `api/_lib/game-service.js` — every authoritative transition inside an
  ETag transaction on the room; pure over an injected db so tests drive
  it with an in-memory fake. Client errors are 4xx results, never
  throws; only infrastructure failures throw.
- Piece encoding: `-1` base, `0..50` track relative to own start
  (offsets Red 0/Green 13/Yellow 26/Blue 39), `51..55` home column,
  `56` finished.

## Public data exposure at baseline (audit notes)

- `rooms/` is world-readable by design (lobby + spectating; Ludo has no
  hidden information). It contains seat uids (needed by clients for
  presence matching and role derivation), display names, optional
  profile id/flag/level/rating, spectator uids+names, room chat
  (pid, name, seat, text/emote, ts; capped at 30 — no uid since
  v2.9.0), seat-keyed muted set, move log (capped 30), and game
  state (dice roller is a seat index). No hashes, tokens, or emails
  are stored in `rooms/` (rejoin/profile secrets are hashed in
  `secrets/`).
- `players/` is world-readable: name/avatar/flag, stats, rating,
  achievements (leaderboard). Friends/blocked/privacy/activity
  moved to server-only `secrets/social/` in v2.9.0 (legacy fields
  stripped on next profile write). No token material.
- `lobbyChat/` is world-readable: last 50 messages (pid, name, flag,
  level, filtered text, ts), 24 h retention.
- `presence/` is world-readable: ts per uid, plus pid only when the
  owner shows online status (no name since v2.9.0).
- Server-only: `secrets/` (profile hashes, social, moderation),
  `invites/`, `dms/` (last 50/conversation, 90 days), `reports/`
  queue. See docs/THREAT-MODEL.md + docs/MODERATION.md.
- Private rooms are *unlisted* (excluded from lobby list, quick match,
  featured), not secret: the room node is still readable by anyone who
  knows/guesses the 6-char code. Documented honest limit.
- Remaining exposure (documented residual, v2.9.0): seat/host/
  spectator uids + lobby pid are pseudonymous and needed for client
  self-recognition; everything else minimised above.

## Known limitations / deferred at baseline

- **Team mode 2v2** and **host-approve seat recovery** — deferred to
  protect turn/winner correctness; code+link rejoin covers phone death.
- **Tournaments / clubs** — Phase 2 design only (moderation,
  scheduling, no-show handling needed first).
- **Voice** — cancelled by Saud; text chat only. Microphone is denied
  in `Permissions-Policy`.
- **Rate limiting** is per warm serverless instance (in-memory);
  distributed limiting needs an external store account (none exists).
- **Reclaim attempt limiting** is in-memory per instance at baseline
  (fixed in Milestone 1).
- **No idempotency keys** at baseline: a retried roll/move relies on
  state checks (dice present / moveSeq) rather than stored results
  (fixed in Milestone 1).
- **Client legal-move fallback** at baseline treats all pieces as
  selectable if the rules engine throws (fixed in Milestone 1:
  fail closed).
- RTDB region asia-southeast1: excellent for Asia, higher latency for
  Americas/Europe; turn-based, so playable worldwide. Region migration
  is a separate decision.
- Phone layout is code-audited (v2.0.1) but not verified on a real
  device by the agent; RTL mirroring, PWA install prompt, sound
  quality, and weak-phone FPS likewise need device checks.
- Log lines are English templates with client-side pattern translation;
  capture/name lines can remain English in other languages.
- Friendly-play threat model: full state is visible (fine for Ludo);
  a player can stall until the turn timer auto-moves; displayed timer
  can skew slightly with client clock, server enforces the deadline.
