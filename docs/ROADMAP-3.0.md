# Ludo Arena 3D — Roadmap to v3.0 (Milestones 0–10)

Programme rules (Saud's decisions): product direction **both online and
offline**; code approach **upgrade/refactor** (preserve good modules, no
rewrite); priority **everything, in the correct order**; milestones run
**one at a time**; `main` stays deployable after every milestone; tests
+ acceptance checks pass before a milestone is marked complete; never
claim unverified work as done. After every successful push: play every
feature, find problems, fix, loop until perfect (standing rule).

Status legend: `[x]` complete (tests + acceptance green), `[ ]` pending.

Saud's instructions live in `docs/INSTRUCTIONS.md` (the register —
every instruction from the beginning, with status). This roadmap
plans the work; the register records what he ordered. New Saud
instructions are appended to the register before/with implementation.

## Milestone 0 — Baseline `[x]`

- [x] `docs/BASELINE-3.0.md`: version/commit, exact test results,
  deployment config (names only, no secrets), feature inventory,
  architecture, public-data audit, known limitations/deferred list.
- [x] `docs/ROADMAP-3.0.md` (this file) with acceptance criteria.
- [x] No functional changes.

Acceptance: baseline numbers reproduced by running `npm test`; docs
contain no secrets; repo behaviour unchanged.

## Milestone 1 — Core stabilisation `[x]` (v2.1.0)

- [x] Client legal-move computation fails closed (no permissive
  fallback): dice/pieces disabled, recoverable error surfaced, exception
  logged, fresh authoritative state requested.
- [x] Idempotency keys for roll/move (start/rematch/reclaim where
  clean): duplicate requests return the original result without
  re-applying; client generates a key per attempt and reuses it on
  retry.
- [x] Transaction/reconnect robustness: bounded exponential backoff
  with jitter on RTDB conflicts/timeouts; consistent structured error
  shape `{ok:false, error, code}`; client connection lifecycle states
  (connecting/reconnecting/recovering/failed) surfaced in the UI.
- [x] Rejoin brute-force limits persisted in RTDB (server-only node),
  holding across serverless instances and anonymous identities;
  legitimate owner with the correct code is not locked out by others'
  failures except under extreme flood (design documented).
- [x] Rate limiting: per-IP bucket keying (hashed first
  `x-forwarded-for` hop) alongside per-uid for create/quick/chat/
  reclaim. Distributed store (Redis) deferred — no account exists.
- [x] Deployment validation script (`npm run validate`): rules shape,
  rewrites cover every action, package scripts, manifest/icons,
  secret-pattern scan with public-config allowlist.
  `test:unit` / `test:security` / `test:all` scripts added.
- [x] Public-data minimisation quick wins audited and fixed/documented.
- [x] CI workflow (`.github/workflows/ci.yml`): Node 20, `npm test`,
  syntax-check all JS, validate script; no secrets, no live tests.

Acceptance: `npm test` green incl. new tests; duplicate roll/move
idempotent (tested); invalid states still rejected; online flow
unchanged (net-flow + api-cheating green); README/CHANGELOG updated;
version 2.1.0.

## Milestone 2 — Shared core hardening `[x]` (v2.2.0)

- [x] Shared pure modules as single source of truth:
  `js/core/game-config.js` (options defaults/strict+lenient
  normalisation/presets, emotes/avatars/report reasons),
  `js/core/validation.js` (payload validators, name/chat cleaning,
  profanity filter), `js/core/dice-orientation.js` (die settle
  mapping). Rules (`js/ludo-rules.js`) and bot (`js/bot.js`) verified
  not duplicated in service/UI; server + client import the same
  files. Team-rules deliberately skipped (2v2 is Milestone 8; no
  dead code).
- [x] Transport interface `js/transport/transport.js`
  (SESSION/OPTIONAL methods + fail-closed `assertTransport`) with
  `online-transport.js` (wraps `js/net.js`) and `local-transport.js`
  (vs-computer) adapters; `js/main.js` talks only to the contract.
  Prepares pass-and-play without implementing it.
- [x] `js/services/error-manager.js`: central client error
  log/toast/resync triggers + global handlers, wired in `main.js`.
- [x] Game coordinator **deferred deliberately**: `main.js` is
  ~1550 lines of coupled UI flow; a coordinator extraction now is a
  risky rewrite with no behaviour gain. Revisit in Milestone 4
  (pass-and-play needs a third session type — the natural seam).
- [x] `docs/CONTRACTS.md`: all 31 `/api` actions (28 at M2; +3 recovery at M8) (fields, response
  shapes, error codes, idempotency, rate buckets), state schema
  (room/seat/options/chat incl. `id`/`role`/`host`/log, piece
  encoding, offsets, safe squares), transport contract.
- [x] `tests/fuzz.test.js`: seeded property tests — 84 random legal
  games across 7 option variants (27,506 moves; piece bounds, turn
  rotation, capture correctness, winner detection), validators
  fuzzed with malformed inputs (never throw), dice orientation,
  transport contract, error manager, i18n parity + hardcoded-string
  scan, fix-pack static regressions. Wired into `npm test` +
  `test:unit`; runs in ~1 s.
- [x] Fix pack A–N from the 26-minute screenshot play-test of live
  v2.1.0 (Saud's loop rule): chat never covers dice (collapsed at
  every size, panel repositioned), full i18n coverage ×9 languages
  (+138 keys, re-render on language change), chat dedupe by stable
  id (client + server), zero-game profiles hidden from leaderboards,
  white-cyan movable-piece highlight with opacity floor, larger tap
  proxies + nearest-piece fallback, banner always shows next action,
  dice settle mapping unit-tested, YOU-badge clipping, log dedupe,
  footer overlay pointer-events, online-count placeholder, mute-pill
  inline layout, stale announcer cleared.
- [x] Saud live feedback 12 Dec 14:33: mobile game-screen-primary
  (compact hero, chat bottom-sheet on phones, Play actions first in
  lobby) + room-chat role tags (server-derived `role`/`host`,
  seat symbol+colour for players, 👁 Spectator tag; spoofed payload
  role ignored — tested). Root cause of "chat first on phone": chat
  default-open on wide/landscape viewports + panel over the dice
  area; now collapsed everywhere.
- [x] `docs/INSTRUCTIONS.md` register created (Saud 12 Dec 14:34),
  seeded with instructions #1–17, linked from README + here.
- [x] Validate script extended: SW shell covers every script
  `index.html` loads, cache name tracks package version, contract/
  register docs exist, fuzz wired into `npm test`.

Acceptance: `npm run test:all` green; no behaviour change except
fix-pack defect fixes; no new dependencies, no build system;
version 2.2.0. (Push + live/browser play-test by parent per loop
rule before this is claimed live.)

## Milestone 3 — Menu-first UX + 3D/mobile quality + smoothness `[x]` (v2.3.0 live; round-5 play-test done)

From Saud's live play feedback 12 Dec 14:31 + 14:33 (register
#14/#16): *"instead of garbaging everything on the screen"* — a
realistic main menu like commercial Ludo games, everything under
menus, categorized strategically per human psychology; scrolling
feels laggy — smoothness is top-priority work; mobile-first (most
people use phones), game screen primary.

Design order: **phone portrait primary** → landscape → tablet → PC.
Game-screen-primary rule: board + dice + banner always visible in a
room; chat is a pill/bottom-sheet that never hides them.

- [x] Clean home: hero board, ONE primary Play action, mode
  choices; ≤5 primary choices visible; no wall of boxes.
- [x] Menus: bottom nav on phone / side rail on PC — Play, Friends,
  Leaderboard, Profile, Settings; panels as sheets/modals;
  progressive disclosure; thumb-zone primary actions; F-pattern;
  every feature reachable in ≤2 taps.
- [x] Categories — Play: Quick Match, Create Room, Join by Code,
  vs Computer, Pass-and-Play (M4), Watch. Social: Friends, Lobby
  Chat, Invites, DMs. Compete: Leaderboards, Achievements, Stats.
  Me: Profile, Settings, Language, How to Play, Privacy.
- [x] Smoothness budget: 60 fps scroll + gameplay on Galaxy A16
  class hardware. Diagnose jank first (3D canvas rendering behind
  scrolling lobby, backdrop-filter blur cost, shadows/DPR, layout
  thrash); fixes: pause/reduce 3D while lobby scrolls or is
  covered, cap blur, transform/opacity-only animations,
  content-visibility for long lists, passive scroll listeners,
  will-change discipline, FPS meter in dev settings to prove it.
- [x] 3D/mobile quality pass at 360×640 and 390×844 (geometry
  verified, not eyeballed).

Acceptance: home ≤5 primary choices (4, test-asserted); every
feature ≤2 taps from menus (docs/MENU-MAP.md reachability checklist,
test-asserted); no feature lost; full suite green (features
169/169). Scroll FPS: Settings FPS-meter overlay shipped to measure
on-device; A16 measurement + browser play-test after push (loop
rule) — not claimed until then. Design as built: Play / Social /
Compete / Me (Saud's categories), Create/vs-Computer as in-place
sheets, board render modes full/lobby(~30fps, paused on scroll)/
covered(~15fps), phone blur capped 4px, DPR auto 1.5/1.75,
content-visibility lists, transform/opacity-only pulses.

## Milestone 4 — Offline mode completeness `[x]` (v2.4.0 live; round-6 play-test done, fixes in v2.5.0)

Saud's one-go order (register #19): M4 complete + round-5 fixes in a
single batch/push, issues kept minimal.

- [x] Vs-computer parity with online options: pieces 2/3/4, capture
  bonus, roll-6 bonus, exact/bounce finish, bot difficulty
  easy/normal/hard, turn timer 15/30/60 or off (offline-only;
  server still rejects timer-off online).
- [x] Pass-and-play local multiplayer: 2–4 humans same device
  (name + colour per seat), optional bot fill / empty seats, on the
  shared core/transport contract (`js/core/offline.js` setup/save/
  stats + multi-human proxy in `js/transport/local-transport.js`;
  no duplicated rules).
- [x] Local profiles/stats persistence, separated from online ranked
  stats (per-mode + per-local-player; never leaderboard entries).
- [x] Offline rematch; pause/resume (autosave on device, Pause in
  game, Resume/Discard in Play → Offline, resume after reload with
  timestamps shifted so no instant timeout).
- [x] PWA verified by tests: SW update prompt/refresh flow, offline
  shell versioning (cache tracks version, shell covers every script
  incl. offline core), full offline game to a winner in tests,
  ZERO /api/network calls in offline mode (fetch trap + static scan).
- [x] Graceful online→offline fallback messaging (banner offer +
  Offline sheet on online action; never silently switches mode).
- [x] Menu integration: Play → Play Offline → vs Computer / Pass and
  Play (≤2 taps to the choice, 4 primary Play choices), i18n ×9
  (359 keys, Urdu natural Nastaliq), empty states preserved.
- [x] Round-5 fixes: ROLL label safe-area clipping, highlight
  emissive 0.12 ring-led, in-game 👁 spectator count for players,
  FPS meter bottom-left pointer-events-none, bot green dot,
  desktop primary-action dominance documented (MENU-MAP).

Acceptance: full offline game playable with network disabled after
first load (test-proven logic; real-device/browser proof after push);
options parity tested; no `/api` calls in offline mode (asserted);
`npm run test:all` green incl. new offline suite (179 checks).

## Milestone 5 — Online reliability `[x]` (v2.5.0, built; one push + browser play-test pending per loop rule)

Saud's one-go order (register #19): M5 + play-test round-6 fixes in a
single batch/push, issues kept minimal.

- [x] Round-6 fixes: Pause beside Leave in one actions row (was covered
  by the chat pill at the same position; ≥44px, focusable, clear of
  chat/dice/toasts); Leave in an offline game = pause-and-exit (save
  kept, Resume offered; only Discard/finished clears); pass-and-play
  banner names the current human × 9 languages (Urdu natural);
  SW update toast top-centre, dismissible, auto-hides, never blocks
  taps (pointer-events on buttons only).
- [x] Disconnect/reconnect matrix (mocked, `tests/reliability.test.js`):
  drop mid-turn (takeover + host migration + reclaim on return), drop
  mid-roll (tick auto-acts, never stuck), host drop in waiting room,
  spectator drop (pruned; spectator roll/move/start/addBot/setReady
  all rejected), reclaim wrong code / right code / rotation / expired
  seat (deleted room) — generic `invalid_rejoin_code` throughout.
- [x] Room lifecycle cleanup audit + stuck-room sweep: playing room
  with no seated human present, no fresh spectator and 30 min
  inactivity is deleted (pre-tick activity, so auto-act cannot keep
  it alive); waiting 5 min absent / 12 h hard cap; finished 30 min.
  Rules documented in `docs/CONTRACTS.md` §8.
- [x] Latency instrumentation on existing intents (no ping endpoint,
  no extra load): last-30 RTT samples, median/p95, quality thresholds
  good ≤250 ms / fair ≤700 ms / poor above; Settings → Connection
  readout localised × 9 (`docs/CONTRACTS.md` §9).
- [x] Load/abuse simulations (mocked): concurrent duplicate roll/move
  same key applied once; concurrent rolls different keys → one 200,
  one 409 `dice_already_rolled`; stale `moveSeq` → `stale_move`;
  50 spectator rolls rejected, state untouched; per-uid + per-IP
  rate buckets cap and recover; idempotency records bounded.
- [x] Error-code catalogue `docs/ERRORS.md` (dispatcher, generic,
  specific `MESSAGE_CODES`, idempotency/reclaim, client
  `network_error`); user-facing codes mapped to localised client
  messages × 9 languages; catalogue completeness test-asserted.
- [x] Soak: 30 concurrent room creates (unique codes), 24 full games
  driven by tick alone to a winner, all swept after TTL, 30 abandoned
  waiting rooms swept, zero rooms left, heap growth bounded.

Acceptance: disconnect/reconnect matrix passes; no stuck rooms in
soak; `npm run test:all` green incl. reliability suite. Live/staging
suites run after the one push (loop rule) — not claimed until then.

## Milestone 6 — UX, accessibility, localisation `[x]` (v2.6.0, built; one push + browser play-test pending per loop rule)

Saud's one-go order (#19) + ChatGPT review cycle-2 suggestions folded in.

- [x] Structured log events (`js/core/events.js`): server + offline
  engine emit language-neutral events; client renders in viewer's
  language ×9 (Urdu natural Nastaliq); legacy English lines
  pattern-translated for back-compat rooms.
- [x] Semantic board interface: players/pieces/legal-moves list with
  real buttons executing moves without the canvas; board-summary live
  region; concise aria-live turn/dice/capture/win announcements;
  skip link; modal focus trap + return focus; keyboard full play
  (R / 1–4 / Enter) documented in How to Play.
- [x] Motion/contrast audit: reduced-motion honoured everywhere
  (sway/pulse/confetti off), WCAG AA text contrast computed in tests
  (normal + high-contrast), colour-blind seat symbols, large-text
  Nastaliq line-height.
- [x] RTL structural: UI mirrors, board geometry/logic never does;
  bidi isolation for names/codes/numbers; directional icons mirror.
- [x] Settings persistence: versioned schema v2 + migration,
  validation/clamping, reset-to-defaults.
- [x] Localisation gate: build/test fails on any missing key in any
  of 9 languages (419 keys, placeholder parity); fallback never shows
  a raw key; plural rules + locale number formatting for counts.
- [x] Offline-save integrity: save schema v2 + checksum, v1→v2
  migration (survives app update), corrupt save discarded with a
  message, two-tab overwrite guard (storage event + timestamp/tab).
- [x] CI quality gate: workflow runs full `npm run test:all` incl.
  i18n/accessibility suites (`.github/workflows/ci.yml` updated
  locally — workflow file needs browser upload, GitHub App lacks
  workflows permission). Rollback procedure in docs/DEVICE-MATRIX.md.
- [x] Device matrix doc with honest gaps (real A16 = Saud).

Acceptance: i18n completeness + accessibility checks in CI
(tests/accessibility.test.js); device matrix documented with
evidence/gaps; `npm run test:all` green. Real-device/SR proof after
the one push — not claimed until then.

## Milestone 7 — Community & social `[x]` (v2.9.0, with M9, one batch)

Friends/DMs/invites hardening (caps 200/200, invite dedupe + 2-min
expiry + inbox 20 + 3/sender, DM slow mode/dedupe/90-day retention,
room-chat slow mode, per-IP buckets on community actions), moderation
(report → server-only queue with reason categories + reporter
feedback, distinct-reporter auto chat-mute tiers 3→1 h/5→24 h/8→7 d,
runbook docs/MODERATION.md, appeal = automatic expiry, honest),
block/mute consistency (lobby/room chat hidden, DM/invite/friend-add
refused both ways, join/spectate/Quick Match refuse block
relationships generically, profile view 404 for blockers), lobby
chat capped 50 + 24 h retention + dedupe + simulated load test,
profile privacy controls (friends/blocked/online toggles,
server-enforced via set-privacy/profile-view/presence, i18n ×9).

Acceptance: abuse-case tests (spam, block evasion limits, invite/DM
flooding, report tiers) green in tests/community-security.test.js;
moderation runbook documented. Browser play-test after push.

## Milestone 8 — Progression & competition `[x]`

**2v2 team mode shipped as v2.7.0** (live): Red+Yellow vs Green+Blue
in create room, Quick Match preference and offline vs/pass; four seats
required (bots fill); teammates never capture/block each other, team
blockades bar the other team, safe squares unchanged; team wins only
when both teammates finish, and a finished player's turns move the
teammate's pieces; team-aware bots; team result/XP/rating per player;
grouped lobby, team banners/chat tags, structured team events,
9 languages. **Order (ChatGPT cycle 2, adopted): 2v2 before advanced
AI** — done.

**Remainder shipped as v2.8.0** (built + tested locally, awaiting the
one push + browser play-test):
- [x] Advanced AI: measurable difficulty by decision quality (easy
  mistakes/greedy, normal heuristic, hard lookahead — capture value,
  safety/threat, blockade, home race, team play, endgame exact-finish;
  no dice knowledge), seeded benchmark hard > normal and normal >
  easy, both > 55% (`tests/ai-benchmark.test.js`).
- [x] Rating/season: shared `js/core/progression.js`; Elo K=32
  bounded [100,4000], zero-sum before clamp, property-tested; monthly
  season record + season leaderboard + soft reset halfway to 1000 per
  elapsed season (max 3 steps), server-side only.
- [x] Achievements expansion (server-recorded only): team wins,
  100 wins/games, 1000 captures, win streaks 3/5, rating 1500.
- [x] Leaderboard integrity anti-farming: bot/guest-only games earn
  no ranked rating; repeat-opponent transfer decays x1/x0.5/x0.25/x0.1
  within 24 h; rating board needs >=3 ranked games vs >=3 distinct
  opponents; suspicious patterns flagged only in
  `secrets/integrity/{pid}` (never public).
- [x] Ranked matchmaking: rating band +-100 widening with wait,
  `{waiting:true}` hold-out up to 15 s, then nearest-room/new-room
  fallback explained in 9 languages; team/solo separation absolute.
- [x] Host-approve recovery: implemented safely (taken-over human
  seat only, exact name, profile proof when present, host-only
  approve/decline, 5-min expiry, caps, claim re-validation, audit
  events + server-only record; 3 new actions, 31 total).
- [x] Round-8 fixes: board-controls bar mouse-clickable (44px,
  pointer-events), panel physical-left in RTL+LTR so it never covers
  Roll, height-capped with internal scroll, move log/FPS hidden while
  open; phone sheet above dice/chat.
Android nearby play stays a later native milestone (needs a native
shell/Bluetooth/Wi-Fi Direct; not a web milestone).

Acceptance: rating maths property-tested; no client-submittable score
path; any new mode ships only with turn/winner correctness tests.

## Milestone 9 — Security & privacy `[x]` (v2.9.0, with M7, one batch)

Threat-model refresh (docs/THREAT-MODEL.md: assets, attackers,
mitigations, honest residuals — anonymous accounts, per-instance
rate buckets, public pseudonymous seat/host/spectator uid + lobby
pid), public-data minimisation (friends/blocked/privacy/activity →
server-only secrets/social with legacy migration; presence ts +
optional pid, no name; room chat pid not uid; seat-keyed host mute;
dice roller seat index; rules tests updated — presence validate
ts-only, publish rules before/with deploy), dependency review
(Three.js r160 self-hosted pinned, only external scripts Firebase
10.12.2 pinned + SRI sha384, CSP audit + worker-src/manifest-src,
validate-enforced), privacy/fair-play copy accurate ×9, secrets
audit (validate scan extended: service-account/AWS/GitHub/Slack/JWT
shapes; no secrets in repo; git history not scannable from local
tree, noted honestly). Distributed rate limiting still deferred —
no Redis account.

Acceptance: security suite expanded (community-security) and green;
BASELINE data-exposure updated; validate enforces no secrets.

## Milestone 10 — Release hardening (v3.0) `[x]` built; live-verify pending

Built as v3.0.0 in one batch (#19/#20): replay/history (server-
recorded event log, profile match history in Compete, replay viewer
play/pause/step/seek/speed, shareable read-only replay link,
offline on-device history, i18n ×9 → 510 keys), client error
reporting (bounded, scrubbed, server-only) + `health` action
(37 actions), full regression green incl. new replay suite,
`docs/RELEASE-CHECKLIST.md` (Saud #1–#21 → evidence/status),
`docs/DEPLOYMENT.md` (rules-first, rollback, smoke tests,
incidents), README/CHANGELOG v3.0.0, version synced everywhere,
SEO/social meta + PWA icon verification in validate.

Acceptance: Saud's loop rule — every feature played after the final
push, problems fixed and re-tested until clean, ChatGPT cycle,
final link with honest unverified-items list. That live half runs
after the push; until then v3.0.0 is built + tested, not claimed
live.

## Deferred (with reasons)

- Distributed rate limiting (Redis/Upstash): no account exists;
  still deferred at v3.0.0 (per-instance buckets, documented).
- Tournaments/clubs: need moderation + scheduling design (post-3.0 or
  Milestone 7/8 re-evaluation).
- Milestone renumbering (12 Dec): Saud's menu-first + smoothness +
  mobile-first feedback (#14/#16) became the new Milestone 3;
  offline completeness moved to 4 and later milestones shifted by
  one; the old performance/PWA milestone merged into 3 (smoothness)
  and 4 (PWA). Nothing was dropped.
- Voice chat/messages: cancelled by Saud — text only.
- RTDB region migration: separate decision; turn-based play is viable
  worldwide from asia-southeast1.
