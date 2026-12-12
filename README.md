# Ludo Arena 3D

Online multiplayer Ludo in the browser (v3.1.1). No sign-in: pick
a name and play. Live online-player count, rooms with invite links,
quick match, spectate live games, bots fill empty seats, instant
vs-computer and pass-and-play offline modes, 2v2 team mode
(Red+Yellow vs Green+Blue) online and offline, profiles/friends/
leaderboards/seasons, text chat with role tags, match history with
a step-through replay viewer and shareable replay links, and 9
languages (Urdu in Nastaliq script). Installable PWA; offline games
never touch the network and their history stays on the device. The
default board is a fast flat 2D canvas (Ludo Star-style purple
home, glossy tokens, animated dice) that stays smooth on weak
phones; a real 3D scene (Three.js) remains an opt-in Settings
choice, lazy-loaded only when picked. Synthesized sound — no audio
files, no image assets.

**Security first:** the game is server-authoritative. Dice, moves,
captures, winner and score are decided only by Vercel serverless
functions. Clients send *intents* and listen to state read-only; a
player with devtools open cannot write game state, fake a dice roll,
or move out of turn.

## Architecture

```
 Browser (static site, Vercel)              Vercel functions (api/)
 ┌──────────────────────────────┐  intents  ┌────────────────────────┐
 │ index.html + css/style.css   │ ────────► │ create-room  join-room │
 │ js/board2d.js  (SVG 2D)     │  POST     │ quick-match  roll      │
 │ js/ui.js + js/main.js        │  /api/*   │ move  tick  rematch …  │
 │ js/net.js  (intents +        │  Bearer   │ _lib/game-service.js   │
 │   read-only listeners)       │  ID token │ _lib/auth.js  _lib/db.js│
 │ js/ludo-rules.js (shared)    │           └───────────┬────────────┘
 │ js/bot.js        (shared)    │                       │ RTDB REST
 │ js/sound.js (synthesized)    │                       │ (server user)
 └──────┬───────────────────────┘                       ▼
        │ read-only listeners + own presence   ┌──────────────────┐
        └─────────────────────────────────────►│ Firebase RTDB    │
                                               │ presence/ rooms/ │
                                               └──────────────────┘
```

- `js/ludo-rules.js` — pure rules engine (no DOM, no Firebase, no
  `Date`/`Math.random`; dice values are passed in). UMD: the exact
  same file runs in the browser and in the api functions, so client
  highlights and server legality can never disagree.
- `js/bot.js` — heuristic bot, shared the same way.
- `js/core/` — shared pure modules (Milestone 2): `game-config.js`
  (options defaults/validation/presets, emotes/avatars/report
  reasons), `validation.js` (payload validators, name/chat cleaning,
  profanity filter), `dice-orientation.js` (die settle mapping).
  Client and server import the same files; no rule/validation logic
  is reimplemented elsewhere.
- `js/transport/` — session contract (`transport.js`) with
  `online-transport.js` (server-authoritative) and
  `local-transport.js` (vs-computer) adapters; `js/main.js` talks
  only to this contract, never to Firebase/`/api` directly.
- `js/services/error-manager.js` — central client error handling
  (log + toast + resync triggers).
- `js/board2d.js` — default fast board: hybrid SVG board + DOM UI,
  static board built once, diffed token updates, no idle rAF.
  Automation (auto-move/auto-roll), tap correction and crypto dice
  live in `js/core/automation.js` + `js/core/dice-random.js`.
  `js/core/board-geometry.js` holds the pure 15x15 geometry.
- `js/board3d.js` — optional Three.js scene (lazy-loaded): board
  texture painted on a
  2048² canvas, lathe-turned glossy pawns, rounded dice that tumble
  and settle on the server's value, hop/capture/celebrate animations,
  orbit camera with idle sway, quality auto-drop.
- `js/net.js` — online session (anonymous auth, presence, read-only
  room/presence listeners, intent POSTs, bot driving + tick calls)
  and the local session used for vs-computer (in-memory transport,
  same game-flow code, no server — that mode has no scores to
  protect).
- `api/action.js` — the single serverless dispatcher for all 31
  intent endpoints (`/api/create-room` … `/api/report-player`, rewritten
  in `vercel.json`): method/body checks, token verification, per-action
  rate limits, then the game service. One function because the Vercel
  Hobby plan caps deployments at 12 functions.
- `api/_lib/game-service.js` — every state transition: rooms, seats,
  host migration, dice (`crypto.randomInt`), move legality, extra
  turns, captures, winner, turn timer, disconnect takeover/reclaim,
  cleanup. All transitions run inside an ETag transaction on the room
  so concurrent intents cannot corrupt state.
- `api/_lib/auth.js` — verifies player ID tokens via Firebase Auth
  REST; signs in the dedicated server user and caches its token.
- `api/_lib/db.js` — RTDB REST get/put/patch/remove + ETag transact.
- `api/_lib/ratelimit.js` — per-uid sliding-window rate limiting.
- `lib/three.module.js` — Three.js **r160** module build, self-hosted
  (pinned; no CDN dependency for the engine).

## Data model (Firebase Realtime Database)

```
presence/{uid}        { name, ts }                     (owner-writable only)
rooms/{roomId}        { name, host, status, createdAt, startedAt,
                        seats: {0..3: {uid,name,bot,ready}|null},
                        spectators: {uid: {name,ts}},
                        state: { turn, dice:{value,by,seq,ts}|null,
                                 pieces:[[4 ints]x4], moveSeq, winner,
                                 lastMove, sixStreak } | null,
                        log: [strings, max 30] }       (server-writable only)
players/{pid}         public profile (server-writable only)
lobbyChat/…           lobby messages (server-writable only)
secrets/…             profile tokens, rejoin secrets, replays,
                      history index, client-error log
                      (server read+write only, never client-visible)
invites/ dms/ reports/  server-only community state
```

Piece encoding: `-1` base, `0..50` main track relative to own start
(absolute = `(startOffset[seat] + pos) % 52`, offsets Red 0, Green 13,
Yellow 26, Blue 39), `51..55` home column, `56` finished. Safe
absolute squares: `0, 8, 13, 21, 26, 34, 39, 47`.

Rules implemented: roll 6 to leave base; capture sends the opponent
home; safe squares (starts + stars) cannot be captured on; blockades
(2+ same colour) cannot be captured or passed; exact roll to finish;
extra turn on 6, capture, or reaching home; three consecutive 6s
forfeit the turn; 30-second turn timer with server auto-move so an
idle or disconnected player cannot freeze a room (bot takeover after
60 s absence, reclaim on return).

## Security model

- **Identity:** Firebase Anonymous Auth (invisible, no sign-in UI).
  Every `/api` call carries the ID token; the function verifies it
  via `accounts:lookup` and trusts only the returned uid. Seat
  ownership is enforced server-side on every intent.
- **Server authority:** dice, legality, captures, winner and score
  exist only as server transitions. Clients have no code path that
  writes `rooms` (verified by grep + harness test).
- **Least-privilege rules** (`database.rules.json`): `presence`
  writable only by its owner with shape validation (optional `pid`);
  `rooms`, `players`, `lobbyChat` readable by all, writable only by
  the server uid; `secrets` (rejoin/profile hashes, reclaim attempt
  records, reclaim idempotency records), `invites`, `dms` and
  `reports` are readable and writable only by the server uid (locked
  to the public; server-only read is required or the server locks
  itself out); everything else denied. **Deploy order: publish
  updated rules BEFORE deploying code that needs new nodes.**
- **Server identity:** a dedicated Email/Password Firebase user.
  Functions sign in via Auth REST using env vars and write RTDB via
  REST. No Admin SDK, no service-account key file in the repo.
- **Validation + rate limits:** every intent field validated (types,
  lengths, charset, ranges); per-uid rate limiting with per-action
  buckets (create-room 6/10 s, quick-match 10/10 s, chat 20/10 s,
  reclaim 10/10 s, tick 120/10 s), plus per-IP buckets (hashed first
  `x-forwarded-for` hop, 3x the uid budget for shared NAT) on
  create/quick/chat/lobby-chat/reclaim; 8 KB body cap; POST-only
  endpoints. Distributed rate limiting (Redis) is deferred — no
  account exists (see `docs/ROADMAP-3.0.md`).
- **Idempotency (v2.1.0):** roll/move/start/rematch/reclaim accept a
  client `idempotencyKey`; the server stores a bounded, expiring
  record (hashed key + request fingerprint + original result) and a
  duplicate request replays the original result without re-applying.
  The client generates one key per attempt and reuses it on bounded
  retries (network/429/5xx only). Reclaim records live in the
  server-only `secrets` node because the result carries fresh rejoin
  secrets; roll/move/start/rematch records live on the room with only
  the key hash stored.
- **Rejoin throttling (v2.1.0):** reclaim failures persist in
  `secrets/reclaimAttempts/{roomId}` (hashed uids only, 10-minute
  window, pruned on access), so limits hold across serverless
  instances and rotating anonymous identities: 5 failures/10 min per
  uid+room; past 20 failures/room wrong codes get 429 but the correct
  code still works; past 100 (extreme flood) even the correct code
  waits for the window to drain.
- **Structured errors:** every failure body is
  `{ ok:false, error, code }` with a stable machine-readable `code`.
- **Fail-closed client:** if legal-move calculation fails, no piece is
  selectable and the dice is disabled; the client logs, toasts a
  recoverable error, and resyncs authoritative state instead of
  guessing.
- **Headers:** CSP (self + gstatic scripts + Firebase endpoints,
  importmap allowed by sha256 hash), `X-Content-Type-Options`,
  `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy` — see
  `vercel.json`.
- **XSS:** user text (names, room names, log) is rendered with
  `textContent` only, and names are charset-validated server-side too.
- **Secrets:** none in the repo. Server config comes only from env
  vars; the Firebase web config in `js/firebase-config.js` is public
  client configuration by design.

### Honest limits

Friendly-play threat model. The server is the authority for dice,
moves and scores, so cheating those is not possible from a client.
A player can still *see* the full game state (Ludo has no hidden
information, so this is fine) and can stall until the turn timer
auto-moves for them. Rate limiting is per warm function instance
(basic), mitigated for sensitive actions by per-IP buckets and, for
reclaim, persistent RTDB-backed counters. Presence/rooms/players/
lobbyChat are world-readable by design (lobby and spectating);
display names, seat/spectator/chat anonymous uids (needed for
presence matching and mute filtering), profile friend/blocked id
maps, and capped chat history (room 30, lobby 50, DMs 50 in the
locked node) are public — see the exposure audit in
`docs/BASELINE-3.0.md`. No hashes, tokens, or emails are ever stored
in public nodes. Private rooms are unlisted, not secret. Clock skew
between clients can shift the *displayed* timer bar slightly; the
server enforces the real deadline.

## Run locally

```bash
npm start          # python3 -m http.server 8765
# open http://127.0.0.1:8765 — vs-computer + pass-and-play work fully offline.
# Online play needs the deployed /api functions + Firebase config.
npm test           # rules + bot games + local flow + cheating + features + offline + stabilisation + fuzz
npm run test:unit  # rules + bot games + local flow + fuzz/property
npm run test:security # api cheating + features + stabilisation
npm run validate   # deployment config validation (rules/rewrites/secrets scan)
npm run test:all   # validate + full test suite
```

Programme docs: `docs/INSTRUCTIONS.md` (Saud's instruction register —
every instruction from the beginning, with status; read this first),
`docs/ROADMAP-3.0.md` (Milestones 0–10), `docs/CONTRACTS.md`
(API/state/transport contracts), `docs/RELEASE-CHECKLIST.md`
(instructions → evidence), `docs/DEPLOYMENT.md` (runbook),
`docs/THREAT-MODEL.md`, `docs/MODERATION.md`, `docs/PERFORMANCE.md`.
CI
(`.github/workflows/ci.yml`) runs syntax checks, validate, and the
unit/security suites on Node 20; live suites stay out of CI.

## Deploy

Full runbook: `docs/DEPLOYMENT.md` (rules-first order, smoke tests,
rollback by Vercel promote, incident steps). Short version:

1. Firebase project: enable **Anonymous** and **Email/Password**
   auth; create the server user (email/password); create the
   Realtime Database.
2. Publish `database.rules.json` after replacing `__SERVER_UID__`
   with the server user's uid. For v2.0.0 this step must happen
   **before** deploying the new code (new nodes: `players`,
   `lobbyChat`, `secrets`, `invites`, `dms`, `reports`).
3. Put the web config in `js/firebase-config.js`.
4. Vercel: import the repo, set env vars (below), deploy. Static
   site + `api/` functions deploy together.

### Environment variables (Vercel, server-side only)

| Name | Value |
|---|---|
| `FIREBASE_API_KEY` | Firebase web API key |
| `FIREBASE_DB_URL` | `https://<project>-default-rtdb.<region>.firebasedatabase.app` |
| `SERVER_EMAIL` | dedicated server user's email |
| `SERVER_PASSWORD` | dedicated server user's password |

## Tests

| Suite | What it proves |
|---|---|
| `tests/rules.test.js` | 93 checks: every rule incl. blockades, safe squares, exact finish |
| `tests/bot-games.test.js` | 36 full bot games (2/3/4 players), winner every time, invariants held |
| `tests/net-flow.test.js` | local session flow: 3 clients + spectator, host migration, takeover, rejoin |
| `tests/api-cheating.test.js` | 10,131 checks: out-of-turn/illegal/spoofed/stale intents rejected, 10,000 server dice in 1..6, winner only via server transition, tick housekeeping |
| `tests/features.test.js` | 125 checks: room options, chat/filter/mute, rejoin token+code+rotation+rate limit, profile/friends/invites/DMs/block, lobby chat slow mode, reports, rating/XP/achievements, bot difficulty, i18n completeness, PWA manifest, rules privacy |
| `tests/live-http.test.js` | production end-to-end over HTTPS (59 checks): 3 players + bot + spectator play real turns on the deployed site; direct RTDB writes to `rooms` denied. Run with `LUDO_LIVE_HTTP=1` + public Firebase config (see file header) |
| `tests/live-v2.test.js` | production checks for the v2 pack: profiles, friends, DMs, lobby chat, room options, room chat, phone-death rejoin by code with rotation and old-owner lockout; secrets/dms nodes locked. Same gating as `live-http` |
| `tests/fuzz.test.js` | 778,224 checks: seeded property tests — 84 random legal games / 27,506 moves across option variants, malformed-payload validator fuzz (never throws), dice orientation, transport contract, i18n parity + hardcoded-string scan, fix-pack regressions |
| `tests/stabilisation.test.js` | 67 checks: fail-closed client (static), idempotent roll/move/start/reclaim, structured errors, persistent reclaim throttling across instances, per-IP buckets, DB backoff, deployment validation |
| `tests/replay.test.js` | 55 checks: replay core, server-recorded finished-game replay + profile history, share-link privacy/expiry, offline history, client-error bounds, health action, release statics |
| `tests/live-api.test.js` | in-process variant of the live flow; needs the server password in env, so prefer `live-http` against the deployment |

## Phase 2 design (not shipped)

- **Tournaments:** scheduled brackets need persistent moderation,
  no-show handling and abuse review before they are safe to run.
- **Clubs/guilds:** persistent groups need ownership transfer, member
  moderation and spam controls.
- **Android nearby play** is native-app work, post-3.0.
- **Redis/distributed rate limiting** needs an account; buckets are
  per serverless instance until then (documented residual).
- Firebase RTDB is in asia-southeast1: excellent for Asia, higher
  latency for the Americas/Europe. The game is turn-based, so it stays
  playable worldwide; a region migration is a separate decision.
