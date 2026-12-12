# Changelog

All notable changes to Ludo Arena 3D are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [3.2.0] - 2026-12-12

Local-first animation batch (Saud 22:50: dice unrealistic, piece
movement lagging/not animated, local database first then sync
to server in own time but secured, big online Ludo animation).

### Added
- **Local-first store** (`js/core/local-store.js`): IndexedDB
  snapshot + intent queue (roll/move/chat only, idempotency
  keys, retry/backoff, survives reload) + animation-event ring.
  Queue holds intents only — forged dice/winner/pieces and every
  secret-shaped field are stripped by whitelist; server still
  decides dice, move legality and winner, snapshot always wins.
- **Optimistic animation**: dice tumble starts on tap, settles
  only on the server face (slow server = keep tumbling, never
  freeze/guess); piece hops immediately along the predicted
  legal path, confirmed silently by snapshot or animated back
  with a clear message on rejection.
- **Realistic dice**: 3D-look shaded faces, decelerating face
  flips with real pips, physics bounce/rotation, ground shadow
  scaling, settle bounce, sound/haptic (~780 ms + 260 ms).
- **Piece movement**: hop per square (~210 ms scaled by
  distance), arc + stretch + landing squash, capture spin
  flight home, base-exit pop, home-column glow, finish
  confetti. Opponent moves queue in order and speed up when
  behind instead of teleporting; snap only for hidden tabs.
- Pure timing/pose maths in `js/core/anim-core.js`;
  transform/opacity only, reduced-motion respected.
- Tests: `tests/local-first.test.js` (queue/idempotency/
  reconcile/rollback/dice-settle/animation state machine).

## [3.1.5] - 2026-12-12

URGENT connection fix (Saud + Muse browser both stuck on
"Connecting…", Live rooms empty, Create Room silently failing).

### Fixed
- **Root cause**: the Firebase RTDB socket never came up for those
  clients (.info/connected stayed false), so presence/rooms/room
  listeners never fired. Create Room actually succeeded server-side
  over HTTPS, but room entry waited only for the socket listener, so
  it silently returned to the form and left a stale active-session
  flag ("Leave your current game first" with no game). Verified
  server-side healthy: anonymous auth, presence PUT, rooms GET,
  create-room and leave-room all 200 over HTTPS; live suite 24/24.
- **REST fallback**: if the socket is not up within 8 s but HTTPS
  works, the session polls presence/rooms/current room over HTTPS
  and reports connected; presence writes go over HTTPS while the
  socket is down. Socket recovery switches back automatically.
- **No infinite Connecting**: auth/intents/REST reads time out; if
  HTTPS also fails the state becomes failed with a banner Retry
  button (i18n ×9, 528 keys) plus quiet auto re-probing.
- **Create/join never silent**: room entry pulls the snapshot over
  HTTPS immediately; failure shows the real error with the room
  code. Stale current-game flag is cleared when no room exists.
- Stale persisted anonymous users are replaced with a fresh
  sign-in instead of failing every intent.

## [3.1.4] - 2026-12-12

Small fix batch after the v3.1.3 re-test (6/6 PASS), not pushed yet.

### Fixed
- **Dice state agrees with itself**: on "Your turn" the dice could
  show a pulsing "… · Roll" label while the button was still
  disabled with aria-label "Dice, rolled N" (animation backlog /
  roll lock gated `canRoll`). `canRoll` is now the single control
  fact for label, pulse, aria-label and disabled; a tap during
  animation/lock settle is queued (same room/moveSeq/seat guard)
  instead of swallowed. The dice button/label no longer carry
  "Roll" i18n attributes (neutral "Dice" keys instead), so a
  language switch cannot stamp "Roll the dice" onto a disabled
  control; it starts disabled
  with a neutral "Dice" label until the first HUD render.
- **Update banner never covers Live rooms**: the raised bottom
  offset now spans the whole bottom-nav range (≤899px; at
  761–899px the banner previously sat on the nav), reserved lobby
  space clears even a wrapped two-line banner at max scroll
  (164px desktop / 232px ≤899px), and scroll-padding keeps
  focus/scrollIntoView landings clear pre-acceptance.

## [3.1.3] - 2026-12-12

Play-test polish fixes for v3.1.2 (one batch, not pushed yet).
Rolls stay instant; no gameplay/server change.

### Fixed
- **Live rooms heading clear**: update banner moves to the bottom
  of the lobby with reserved content space while visible; lobby
  topbar has a solid backdrop + scroll padding so headings/count
  slide under the top-right pills without overlapping.
- **Dice remembers**: face always shows the last rolled value and
  whose roll it was until the next roll — no "?" reset after an
  offline auto-move, no stale value shown as a bot's current roll.
- **Timer/watcher off board**: in game the board starts below the
  banner/timer/watcher strip, so top track cells are never covered.
- **Urdu/RTL**: chat button clear of player cards (desktop right
  under Leave in both directions; phone pill above dice zone, log
  on the opposite side in RTL); Nastaliq log line boxes padded so
  the last moves line is never clipped.
- **Leave returns clean**: screen changes scroll to top (Home hero
  never clipped mid-page); a room you left is filtered out of
  Live rooms immediately instead of still listing as PLAYING.

## [3.1.2] - 2026-12-12

Play-test defect fixes for v3.1.1 (one batch, not pushed yet):

### Fixed
- **Saved-game card overflow**: "Discard saved game" overflowed the
  Saved offline game card and was partly hidden behind the Live
  rooms panel (nowrap buttons in a non-wrapping row inside the
  narrow lobby column). Resume/Discard now wrap and shrink inside
  the card at every width, phone and desktop.
- **Auto-roll off in one tap**: auto-roll offline stays ON by
  default (automation order), but a small Auto-roll chip now sits
  directly above the dice in-game; one tap turns it off (or back
  on) for the current mode without opening Settings. Turning it
  off cancels a pending auto-roll immediately.

## [3.1.1] - 2026-12-12

Play-test defect fixes for v3.1.0 (one batch, not pushed yet):

### Fixed
- **Single dice**: removed the SVG board dice that overlapped the
  DOM dice button in the same corner; the DOM dice is the one dice
  visual/tap target, roll tumble animates its face. Roll/Rolled
  label gets bottom clearance + pill background, never clipped
  (negative-margin dice card removed).
- **Clean home**: board layer hidden in the lobby — no translucent
  board/tokens/clipped dice behind the hero; solid purple gradient,
  solid hero. Desktop side rail / phone bottom nav unchanged.
- **Computer seats**: bot seats always label Computer + BOT (blank
  name or snapshot not landed yet), never "Green — empty".
- **Language switch**: connection status, online note, board
  summary + semantic board re-render in the new language; no stale
  Urdu status string after switching to English.
- **One busy status**: only the clicked lobby button shows its busy
  label (Creating… no longer appears with Finding a game…).
- **Connecting vs Reconnecting**: first connect says Connecting…
  with no reconnect banner; Reconnecting… only after a real drop.

## [3.1.0] - 2026-12-12

Saud's orders (register #22 + #23): the 3D browser interface lagged,
froze and felt slow — build a Ludo Star-style **2D interface, not
3D** — plus automation, error correction, easy dice tapping and
higher dice randomness. One batch (#19). Server authority, security
and features unchanged; automation only sends the same intents a
tap would. Built and tested locally; not live until pushed +
play-tested.

### Added
- Fast flat 2D board (`js/board2d.js`): hybrid **SVG board + DOM
  UI** (ChatGPT architecture review: crisp at any DPR, individually
  updatable, semantic board stays the screen-reader interface).
  15x15 board, coloured corner bases with sockets, star safe
  squares, centre triangles, glossy symbol tokens, highlight ring
  pulse (CSS transform/opacity), animated 2D dice, capture flight,
  home confetti. Static board built once; token updates are
  diffed (unchanged pawns get no DOM write); **no rAF loop when
  idle**; exact + generous tap hit-testing with nearest-legal-pawn
  correction and stack fan-out (`js/core/board-geometry.js`, pure +
  unit-tested, TRACK asserted identical to the 3D renderer).
- Settings → Board: **2D Fast (recommended, default)** / 3D.
  Three.js + board3d.js are dynamic-imported only when 3D is chosen
  and removed from the service-worker precache (runtime-cached
  after first online 3D use; offline 2D complete). Switching to 2D
  disposes the renderer and releases the WebGL context — no hidden
  canvas. Settings schema v4.
- Automation + easy gameplay (`js/core/automation.js`, Settings
  toggles ×9): auto-move when only one real choice exists
  (identical base pieces on a 6 auto-pick first; on by default,
  650 ms clear delay + banner), auto-roll (offline on / online off
  by default), instant no-move pass banner + immediate server
  resolution, wrong-pawn tap shakes + pulses the correct pieces
  (no error toast), accidental-Leave confirm, huge dice target
  with instant press/haptic/sound and dice tumble before the
  network answer (settles on the authoritative value; double-tap
  can never double-roll), keyboard Space/R, state resync on
  mismatch, auto-reclaim of a bot-converted seat on reconnect.
- Dice randomness audit: server `crypto.randomInt(1, 7)` (fresh
  entropy, no modulo bias); offline `crypto.getRandomValues` with
  rejection sampling (`js/core/dice-random.js`, bytes 252-255
  rejected); chi-square distribution tests for both; fairness note
  in Fair Play ×9. Pakistani/Urdu general-rules audit documented in
  How to Play (English + Urdu) and tested rule by rule — no
  deviation found.
- Ludo Star-style home (own art, no copied assets/branding, no
  fake currency/shop): deep purple/blue gradient, profile+level
  header strip from the real profile, big glossy mode buttons
  (Quick gold / Private blue / Offline green / Rejoin purple),
  solid bottom nav with gold active pill. Menu rules unchanged
  (Play/Social/Compete/Me, ≤5 choices, ≤2 taps).
- i18n ×9 (527 keys/language): board style, automation toggles,
  leave confirm, rules/fairness notes, hero kicker now "fast on
  every phone" (Urdu natural + Nastaliq).

### Changed
- Ranked lag fixes: no Three.js/WebGL in the default path; 2D mode
  removes every backdrop-filter blur over the board; RTDB snapshot
  bursts coalesced to one render per animation frame; identical
  snapshots diffed out (chat never repaints pawns/HUD); 1.5 s tick
  is need-based only and heartbeat never rerenders UI; timer loop
  paints only on displayed-second change.
- Landing page never implies online is unavailable while
  connecting (connecting state keeps buttons enabled); PWA update
  banner/refresh only at a safe point (lobby) — never a
  force-refresh during gameplay.
- Version 3.1.0 synced (package, client constant, server
  `SERVER_VERSION`, SW cache, footer); validate enforces the
  lazy-3D guards (no static Board3D import, no three in 2D path,
  no precache of board3d/three).

## [3.0.0] - 2026-12-12

Milestone 10 Release hardening + replay/history, ONE batch per
Saud's order (register #19/#20). Built and tested locally; not live
until pushed and browser play-tested. Server-authoritative
invariants unchanged. Deploy note: no database-rules change needed
(new data lives under `secrets/`, already server-only); publish
rules before code as always (see `docs/DEPLOYMENT.md`).

### Added
- Replay/history: server-recorded structured event log per finished
  online game (schema v1, ≤1000 events, 90-day expiry), profile
  match history in Compete (≤50, result/opponents/team), replay
  viewer on the board (play/pause/step/seek/speed, keyboard),
  shareable read-only replay link `?replay=<unguessable id>`
  (participants + link holders only, no list endpoint, participant
  ids never returned), winner-overlay Watch replay / Copy link,
  offline games history on-device only (≤20, never uploaded).
  i18n ×9 (510 keys/language, Urdu natural + Nastaliq).
- Client error reporting to a server-only log (kind whitelist,
  scrubbed ≤200 chars, newest 100, deduped, no uid/personal data,
  never sent from offline mode) + `health` action (version + room
  counts incl. stuck; 37 actions total).
- `docs/RELEASE-CHECKLIST.md` (Saud instructions #1–#21 → evidence/
  status, deferred list honest), `docs/DEPLOYMENT.md` (rules-first
  order, env vars, rollback, smoke tests, incidents), performance
  budgets, README refresh.
- SEO/social: canonical + absolute Open Graph/Twitter image URLs;
  PWA manifest icon dimensions machine-verified in validate.

### Changed
- Version 3.0.0 synced everywhere (package, client constant,
  server `SERVER_VERSION`, service-worker cache, footer); validate
  enforces the sync.

## [2.9.0] - 2026-12-12

Milestone 7 Community & social + Milestone 9 Security & privacy +
play-test round-9 fixes, ONE batch per Saud's order (register
#19/#20). Built and tested locally; not live until pushed and
browser play-tested. Server-authoritative invariants unchanged.
Deploy note: publish `database.rules.json` (presence validate now
ts-only) before/with the push.

### Added
- Profile privacy controls (Settings, profile holders): show
  friends list / show blocked list / show online status —
  server-enforced via new `set-privacy` + `profile-view` actions
  (33 actions total) and presence pid omission; profile view wired
  into leaderboard + lobby chat; i18n ×9 (486 keys/language).
- Moderation: report flow complete — reason categories, server-only
  queue (`reports/`, status `new`), reporter feedback including
  "action was taken", 24 h same-reporter dedupe, 10/day reporter
  cap, distinct-reporter auto chat-mute tiers (3 in 7 days → 1 h,
  5 → 24 h, 8 → 7 d) across lobby/room/DM, `docs/MODERATION.md`
  runbook + honest appeal note (automatic expiry; no inbox yet).
- `docs/THREAT-MODEL.md`: assets, attackers, mitigations, honest
  residuals (anonymous accounts/block evasion limits, per-instance
  rate buckets, public pseudonymous seat/host/spectator uid).

### Changed
- Public-data minimisation: friends/blocked/privacy/activity moved
  from public `players/` to server-only `secrets/social/` (legacy
  profiles migrate on next claim-profile, which runs every app
  start); presence is timestamp + optional profile id (no name);
  room chat carries profile id, not uid; host mutes keyed by seat;
  dice roller is a seat index. BASELINE data-exposure table updated.
- Community hardening: friends cap 200, block cap 200, invites
  deduped per sender+room with 2-min expiry, max 3 rooms per
  sender, inbox cap 20, expired/blocked purged; DM slow mode
  1.5 s + identical dedupe + 90-day retention; room-chat slow mode
  1.2 s; per-IP rate buckets added/tuned on community actions.
- Block consistency: blocked = invisible + unreachable — lobby/room
  chat hidden, DM/invite/friend-add refused both ways, pending
  invites purged on block/friend-remove, join/spectate/Quick Match
  refuse block relationships with a generic error, profile view
  404 for blockers. Guests without a profile cannot be checked
  (documented).
- Dependency/CSP: Firebase compat scripts pinned 10.12.2 + SRI
  sha384; Three.js r160 self-hosted pin validate-enforced; CSP
  adds `worker-src 'self'` + `manifest-src 'self'`; validate
  secret scan extended (service-account/AWS/GitHub/Slack/JWT
  shapes). No secrets in repo (git history not scannable locally).
- Privacy/Fair Play copy rewritten ×9 to match actual data flows
  (server-only social/DM/invites/reports, lobby 50/24 h, DM
  50/90 days, presence, auto-mute + expiry).

### Fixed (play-test round 9)
- One shared 2v2 team preference: ticking "2v2 team match" on the
  main menu now pre-ticks Create Room + vs-computer + pass-and-play
  (and vice versa), instead of Quick Match only.
- Offline helper text is team-aware ×9 ("partner is a computer
  player, against two computer rivals") instead of always
  "Three computer rivals".
- RTL Urdu: Pause/Leave anchored physical-right in all directions
  (was inline-end = top-left over the player cards in RTL);
  board-controls physical-left anchor verified in CSS and locked
  with static guard tests so it cannot cover Roll again.

## [2.8.0] - 2026-12-12

Milestone 8 remainder + advanced AI + round-8 fixes, ONE batch per
Saud's order (register #19/#20). Built and tested locally; not live
until pushed and browser play-tested. Security invariants unchanged:
server-authoritative, intents only, secrets server-only, no client
score path.

### Added
- Advanced AI with measurable difficulty: easy makes greedy mistakes,
  normal keeps the heuristic, hard adds lookahead (capture value,
  safety/threat, blockade, home race, team play, endgame exact-finish
  planning; expectimax-style over dice outcomes, no dice knowledge).
  Seeded benchmark in `tests/ai-benchmark.test.js`: hard beats normal 267-233 (53.4%) and normal beats easy 391-109
  (78.2%) over 500 seeded games each; hard vs easy 163-37 (81.5%);
  hard `chooseMove` averages 0.10 ms. Honest note: Ludo dice variance
  caps the head-to-head skill edge — large-sample self-play puts hard
  at ~53-55% vs normal, not a rout.
- Rating/season (`js/core/progression.js`, shared client+server):
  Elo K=32 bounded [100, 4000], zero-sum before clamp, property
  tested; monthly season record + Season leaderboard tab; soft reset
  halfway toward 1000 per elapsed season (max 3 steps) on rollover.
- Achievements expansion, server-recorded only: first/10 team wins,
  100 wins, 100 games, 1000 captures, win streaks 3/5, rating 1500
  (20 total).
- Leaderboard integrity anti-farming: bot-only/guest-only games earn
  XP/stats but no ranked rating; repeat-opponent transfers decay
  x1/x0.5/x0.25/x0.1 within 24 h; rating board needs >=3 ranked games
  vs >=3 distinct opponents; suspicious patterns flagged only in
  server-only `secrets/integrity` (never shown publicly).
- Ranked matchmaking quality: rating band +-100 widening +100 per
  5 s waited; server holds out (`{waiting:true}`) up to 15 s for a
  close room, then joins nearest/new room with a clear message in
  9 languages. Team/solo separation preserved.
- Host-approve recovery (re-evaluated, implemented safely): a player
  who lost their rejoin code asks the host from the Rejoin panel;
  only a bot-taken-over human seat is eligible, exact name (+ profile
  proof when the seat has one), host-only approve/decline, 5-minute
  expiry, per-room/seat/uid caps, claim re-validates the seat, fresh
  rejoin secrets issued, audit events + server-only record.
  3 new actions (`recovery-request/list/decide`), 31 total.
- 28 new i18n keys x9 languages (465 total; natural Urdu, Nastaliq),
  structured recovery log events localised in all 9.

### Fixed
- Round-8 board-controls: collapsed bar is mouse/touch clickable
  (44 px, pointer-events restored — `.hud` had disabled it), panel is
  anchored physical-left in both LTR and RTL so it never covers the
  dice/Roll (Urdu included), height-capped with internal scroll,
  move log/FPS hidden while open, phone sheet sits above dice/chat,
  short-landscape column kept clear of the centred dice.

### Tests
- New `tests/progression.test.js` (rating/season property tests,
  anti-farming, matchmaking band, recovery abuse matrix, season
  leaderboard, round-8 CSS guards) + `tests/ai-benchmark.test.js`,
  wired into `npm test`/`test:unit`/`test:security`.
  `npm run test:all` green: validate OK (31 actions), rules 93,
  bot-games, net-flow 54, api-cheating 10131, features 180, offline
  188, stabilisation 67, reliability 424, fuzz, accessibility 8837,
  team 222, progression 1711, ai-benchmark 6.

## [2.7.0] - 2026-12-12

2v2 Team Mode (ChatGPT cycle-2 order: 2v2 before advanced AI), one
batch per Saud's order (register #19). Live. Security model unchanged:
server-authoritative, intents only, no new client writes.

### Added
- 2v2 team mode everywhere: create-room option, Quick Match team
  preference (solo and team quick match never mix), offline
  vs-computer (you + bot teammate vs two bots) and pass-and-play
  (2-4 humans, bots fill). Red+Yellow vs Green+Blue (opposite seats);
  all four seats required, bots fill; start/rematch below four seats
  rejected with `need_four_players`.
- Team rules in the shared rules engine: teammates can never capture
  or block each other; two pieces of one team form a blockade the
  other team cannot pass, land on or capture; safe squares unchanged.
  A team wins only when BOTH teammates finish every piece; a finished
  player's turns keep rolling and move the teammate's pieces
  (effective-seat control, documented in How to Play in 9 languages).
- Team-aware bots: enemy-team threats only, team blockades protect,
  protecting/helping the teammate scores higher, finished-seat control
  of teammate pieces handled at every difficulty.
- Scoring: both teammates record the team win/loss (XP, weekly wins,
  streaks); rating delta from team-average vs team-average, equal per
  side; leaderboard structure unchanged; winner overlay and match
  summary show the team result and both teammates.
- UI: team indicators (colour + symbol + Team A/B label), lobby seats
  grouped by team, banner names the team turn and finished-seat
  control, chat tags show the server-derived team, spectator/featured
  surfaces label 2v2. Menu access stays within two taps.
- Structured team events (`teamGameStarted`, `seatFinished`,
  `teamWon` with validated `team` field) rendered in all 9 languages
  (437 keys x9; Urdu natural, Nastaliq) — replay/history-ready.
- Tests: `tests/team.test.js` (rules matrix, full 2v2 bot games,
  server cheating incl. teammate-capture and early-control rejection,
  quick-match separation, chat-tag spoof resistance, team result
  recording, offline 2v2, fuzz variant), wired into `npm test`,
  `test:unit` and `test:security`.

## [2.6.0] - 2026-12-12

Milestone 6 — UX, accessibility, localisation + ChatGPT cycle-2
suggestions, in ONE batch per Saud's order (register #19). Built and
tested locally; not live until pushed and browser play-tested.
Security model unchanged: server-authoritative, intents only, no new
client writes, CSP untouched.

### Added
- Structured log events: server and offline engine emit
  language-neutral events (`js/core/events.js`); the move log renders
  in the viewer's language in all 9 languages (Urdu natural Nastaliq).
  Legacy English log lines from older rooms are pattern-translated.
- Semantic board interface: players/pieces/legal-moves list with real
  buttons that execute moves without the 3D canvas; board-summary
  live region; concise aria-live turn/dice/capture/win announcements;
  skip link; modal focus trap + return focus; chat log regions.
- Localisation gate: 419 keys x9 with placeholder parity — a missing
  key in any language fails tests/CI; fallback never shows a raw key;
  plural rules (Intl.PluralRules) + locale number formatting.
- Settings schema v2 with migration/validation and
  reset-to-defaults; settings survive reloads and app updates.
- Offline-save integrity: save schema v2 with checksum, v1 saves
  migrate (survive update), corrupt saves discarded with a message,
  two-tab overwrite guard (storage event + timestamp/tab stamp).
- RTL structural pass: UI mirrors, board geometry never does; bidi
  isolation for names/room codes/numbers; directional icons mirror.
- Motion/contrast audit: reduced-motion honoured everywhere,
  WCAG AA text contrast computed in tests, large-text Nastaliq.
- CI runs the full suite (`npm run test:all`) incl. the new
  accessibility/i18n suite (workflow file needs browser upload).
  Device matrix + Vercel rollback procedure in docs/DEVICE-MATRIX.md.
- Roadmap reorder: 2v2 team mode before advanced AI; Android nearby
  stays a later native milestone.

## [2.5.0] - 2026-12-12

Milestone 5 — online reliability + play-test round-6 fixes, in ONE
batch per Saud's order (register #19). Built and tested locally; not
live until pushed and browser play-tested. Security model unchanged:
server-authoritative, intents only, no new client writes, CSP
untouched, no new endpoint (latency rides existing intents).

### Fixed (play-test round 6)
- Pause button invisible/covered in offline games: it sat at the same
  top-right position as the chat pill. Pause + Leave now share one
  actions row (Pause beside Leave, >=44px, focusable, clear of chat,
  dice and toasts at every size; layout regression-tested).
- Leaving an offline game destroyed the resume save: Leave is now
  pause-and-exit (save kept, Resume offered in Play → Offline); only
  explicit Discard or a finished game clears it.
- Pass-and-play banner now names the current human ("{name} — your
  turn, roll the dice" / rolled / no-moves) in all 9 languages, Urdu
  natural; vs-computer banner unchanged.
- Service-worker update toast overlapped sheets: now top-centre,
  dismissible, auto-hides after 20 s, and never blocks taps
  (pointer-events only on its buttons).

### Added (online reliability)
- Disconnect/reconnect matrix tests: drop mid-turn (bot takeover,
  host migration, reclaim on return), drop mid-roll (tick auto-acts),
  host drop in waiting room, spectator drop (pruned; spectator
  roll/move/start/addBot/setReady rejected), reclaim wrong/right/
  rotated/expired codes.
- Room lifecycle cleanup: stuck-room sweep deletes a playing room
  with no seated human present, no fresh spectator and 30 min
  inactivity (judged on pre-tick activity); waiting rooms 5 min
  absent / 12 h hard cap; finished 30 min. Documented in
  docs/CONTRACTS.md §8.
- Latency instrumentation: RTT timed on existing intents (tick,
  roll, move, chat — no ping endpoint, no extra load), last-30
  samples with median/p95; quality good <=250 ms, fair <=700 ms,
  poor above; Settings → Connection readout in 9 languages.
- Load/abuse simulations: concurrent duplicate roll/move (same key
  applied once; different keys one 200 one 409), stale moveSeq,
  spectator flood, per-uid/per-IP rate-limit behaviour.
- Error-code catalogue docs/ERRORS.md; specific stable codes for
  user-facing failures (room_not_found, not_your_turn, illegal_move,
  stale_move, dice_already_rolled, roll_first, host_only, seat_taken,
  invalid_rejoin_code, …) mapped to localised client messages in
  9 languages (24 new keys each, 383 per language).
- Soak test: 30 concurrent creates, 24 full tick-driven games to a
  winner, all rooms swept after TTL, zero left behind, bounded heap.
- New tests/reliability.test.js (419 checks) wired into npm test and
  test:security; validate script requires docs/ERRORS.md.

## [2.4.0] - 2026-12-12

Milestone 4 — offline completeness + play-test round-5 fixes, in ONE
batch per Saud's order (register #19): all changes together, one push,
then fix problems; keep issues minimal. Built and tested locally; not
live until pushed and browser play-tested. Security model unchanged:
online stays server-authoritative, intents only, no new client
writes, CSP untouched. Offline modes make zero /api/network calls
(test-asserted).

### Added (offline completeness)
- Vs-computer option parity with online rooms: pieces 2/3/4, capture
  bonus, roll-6 bonus, exact/bounce finish, bot difficulty
  easy/normal/hard, turn timer 15/30/60 or OFF (offline-only; the
  server still rejects timer-off online rooms).
- Pass-and-play: 2–4 humans on one device (name + colour per seat),
  optional bot fill / empty seats, on the shared core/transport
  contract — one local session per human seat behind a proxy whose
  current seat follows the turn; no duplicated rules.
- Pause/resume: offline games autosave to this device; Pause button
  in game; Resume/Discard card in Play → Offline; resume after reload
  preserves pieces/turn/dice exactly and shifts timestamps so a
  paused game never instantly times out. Finished/left games clear
  the save.
- Local profiles/stats persistence, clearly separated from online
  ranked stats: per-mode (vs/pass) and per-local-player played/won/
  captures on this device only; never enters the online leaderboard.
- PWA: service-worker update prompt (Refresh now) instead of silent
  shell swap; offline shell includes the offline core; navigation
  fallback offline; /api still never cached.
- Graceful online→offline fallback: connection-loss banner offers
  "Play offline" and online actions open the Offline sheet with an
  explanation — never silently switches mode.
- Menu: Play → Play Offline sheet with vs Computer / Pass and Play
  tabs (choice in ≤2 taps, still 4 primary Play choices); 24 new
  i18n keys × 9 languages = 359 each, Urdu natural + Nastaliq.

### Fixed (play-test round 5)
- ROLL label clipped by viewport bottom: dice button raised with
  safe-area clearance at all sizes, label line box cannot clip
  (Nastaliq included).
- Highlighted pawn still bleached pale pink: emissive 0.45 → 0.12,
  ring-led white/cyan double ring unchanged; pawn colour saturated.
- Spectator count visible IN GAME for players (👁 n, including 0),
  not only lobby/waiting room.
- FPS meter moved bottom-left, small, pointer-events none — never
  covers Leave/controls.
- Bot seats show the green connection dot beside the BOT pill;
  empty seats show none. (Bot-takeover human seats still show
  reconnecting.)
- Desktop Play: Quick Match remains the one dominant primary action;
  live rooms/featured beside the start panel documented in
  docs/MENU-MAP.md (no change needed).

### Tests
- New `tests/offline.test.js` (179 checks): options parity matrix,
  setup validation, transport contract, vs/pass games, empty-seat
  skipping, bot driving, pause/save/resume, timer-off idle, full
  offline game to a winner + rematch, zero fetch calls, stats
  separation, PWA/update flow, menu/i18n, round-5 regressions.
  Wired into `npm test` + `test:unit`; validate script guards it.

## [2.3.0] - 2026-12-12

Milestone 3 — menu-first UX + smoothness + 3D/mobile quality
(Saud 12 Dec 14:31/14:33 PKT, register #14/#16). Built and tested
locally; not live until pushed and browser play-tested per the
standing loop. Security model unchanged: server-authoritative,
clients send intents only, no new client writes, CSP untouched.

### Added
- Main menu: Play / Social / Compete / Me — bottom navigation in
  the thumb zone on phones, side rail on PC (≥900px), safe-area
  aware, RTL-correct, keyboard arrows, `aria-current`. Lobby-only:
  hidden in room/game so board + dice stay primary.
- Play screen: ONE primary action (Quick Match), 4 primary choices
  total (Quick Match, Create Room, vs Computer, Rejoin); Create and
  vs-Computer options open as in-place sheets (progressive
  disclosure, one at a time); Live rooms (Join/Watch) below.
- Social = Friends + Lobby chat; Compete = Leaderboard + Stats;
  Me = Profile + Settings/How to Play/Privacy/Fair Play. Every
  feature ≤2 taps, none lost — `docs/MENU-MAP.md` reachability
  checklist, asserted by tests.
- FPS meter: Settings toggle + overlay (UI frame rate, 2×/s) to
  prove the 60fps budget on the player's own phone.
- 8 i18n keys × 9 languages (menu labels, Stats, FPS meter) —
  325 keys each; Urdu menu in natural terms (کھیلیں/دوست/مقابلہ/میں).

### Changed (smoothness)
- Board render budget: full rate in room/game, ~30fps cap behind
  the Play menu, ~15fps behind Social/Compete/Me, and paused while
  the lobby scrolls (passive listener) so scrolling owns the frame.
- Phone backdrop blur capped 14px → 4px with near-opaque panels
  (blur over a moving 3D canvas was the main scroll-jank source).
- Auto DPR cap 1.5 phone / 1.75 desktop (was 1.75/2); High still 2,
  Low still 1 + no shadows; FPS degradation monitor full-mode only.
- Online-dot + turn-glow pulses are transform/opacity only
  (box-shadow keyframes repainted); `content-visibility: auto` on
  room cards, friend/leaderboard rows, chat lines.

### Fixed (play-test round 4 minors)
- Settings (and How to/Privacy/Fair Play) modal re-renders live in
  the new language when language changes inside it.
- Movable-piece highlight emissive 0.9 → 0.45: pawn colour no
  longer bleached white; white/cyan ring unchanged.
- Nastaliq line-height breathing room (body 2.0, controls 1.95).

### Added (ChatGPT review cycle 1, same v2.3.0)
- Chat bottom sheet, 3 states on mobile: closed (pill + unread
  badge) / peek (latest-message preview with role symbol, tap to
  expand, dismissible, never covers dice) / expanded (messages +
  input, close button, swipe-down on the header, keyboard-safe via
  visualViewport lift). New messages never auto-open; desktop keeps
  the pill/panel. Role tags preserved.
- Graphics quality profiles Low/Balanced/High (Settings:
  Auto/Low/Balanced/High; Balanced default). Auto-selects from
  cores/memory/DPR/screen/data-saver; sustained <45 FPS in game
  steps the effective profile down. Pure logic in `js/core/perf.js`,
  table in `docs/PERFORMANCE.md`.
- FPS meter upgraded: FPS + median + p95 frame time + long-frame
  (>50ms) count over the last 240 frames.
- Empty states with a next step everywhere: friends, live rooms,
  leaderboard, lobby chat, room chat, DMs, invites, stats, featured
  live games — never a blank panel.
- Per-seat connection indicators (online/away/reconnecting) in the
  room and HUD, from the public presence heartbeat (thresholds
  mirror the server: 15s away, 60s takeover); spectator count now
  visible to players too. Display-only, no new client writes.
- On-demand rendering: provably static reduced-motion scenes skip
  frames (dirty-flagged mutators); anything moving renders at once.
- 10 more i18n keys × 9 languages (335 each), Urdu natural.

### Tests
- `npm run test:all` green: validate OK, rules 93, bot-games
  280,597, net-flow 54, api-cheating 10,131, features 180/180
  (7 M3 checks + 11 ChatGPT cycle-1 checks: chat state machine,
  quality auto-select/degradation, frameStats math, empty states,
  connection thresholds, render decision), stabilisation 67,
  fuzz green.
- Browser-only after push: menu look/feel, real scroll smoothness
  + FPS meter (median/p95/long) on Galaxy A16, Nastaliq nav labels,
  chat peek/sheet behaviour + keyboard, connection dots live.

## [2.2.2] - 2026-12-12

Fix pack from browser play-test round 3 of live v2.2.1 (chat
collapsed/clear, leaderboard test rows, Privacy, role tags and die
face confirmed PASS) plus Saud's Urdu orders (12 Dec 16:00/16:01
PKT, instruction #18). Built and tested locally; not live until
pushed and browser re-tested per the standing loop.

### Fixed
- Visible build version: `v2.2.2` in the lobby footer and
  Settings/About, from one client constant (`js/core/version.js`)
  that `validate-deploy` keeps in sync with `package.json` and the
  service-worker cache, so play-testers can confirm the build.
- Lobby chat legacy duplicates: client collapse key is now only
  normalised display name + normalised text (case/whitespace/
  trailing test timestamp folded; flag/level decorations stripped),
  ignoring pid/level/flag/ts/id and collapsing non-consecutive
  repeats already stored in the DB. Room chat repeats unchanged.
- Urdu leftovers: room count (`1 کمرہ` / `{n} کمرے`) and level
  (`درجہ {n}`) fully wired through i18n; scan test now fails on
  hardcoded `Lv` or room-count literals in render code.
- Highlight/banner/toast are snapshot-derived only: legal moves,
  banner and the white/cyan ring update the instant a server
  snapshot arrives, never gated on dice/move animation backlog.
  No-legal-move rolls show the no-move/pass state atomically;
  any moveSeq/turn/dice change clears stale toasts + highlights
  unconditionally (late click / auto-move safe).
- Base-socket ring visibility: double ring enlarged outside the
  painted socket ring (white r 0.54–0.68, cyan r 0.68–0.86),
  raised to y=0.2 with depth-test off, scale floor 1, and applied
  synchronously on `setHighlights`/`setPieces` (no fade-in).
- Leaderboard: own zero-game profile also hidden; instead a
  localised "Play your first game to appear here" hint shows
  (`leaderboardHintNeeded`, fixture-tested).

### Added
- Nastaliq Urdu: selecting Urdu dynamically loads Noto Nastaliq
  Urdu from Google Fonts (`display=swap`, only on selection);
  Arabic loads Noto Naskh Arabic the same way. Nastaliq
  font-family + tall line-height in CSS; system-font fallback
  offline. CSP allows `fonts.googleapis.com` (style-src) and
  `fonts.gstatic.com` (font-src), validated in `validate-deploy`.
- Proper natural Urdu: all Urdu strings reviewed and rewritten
  in natural Pakistani gaming Urdu with one term per concept
  (پاسا، گوٹی، باری، کاٹنا، گھر، جیت، کمرہ، کھلاڑی، درجہ،
  چھکا); literal/machine phrasing and mixed terminology removed.
  Keys unchanged; +3 keys (about/version/first-game hint) × 9
  languages = 317 keys each.
- Instruction register: #18 (Nastaliq + proper Urdu) added;
  statuses for #8/#11/#13/#16 updated.

### Tests
- `test:all` green; features suite gains the v2.2.2 regression
  pack (version sync, legacy-chat fixture, Lv/count scan,
  snapshot-UI statics, ring geometry, leaderboard hint, font
  loader functional test, Urdu terminology scan). Browser
  verification after push still required (ring in base, Nastaliq
  rendering, footer version) per the standing feedback loop.

## [2.2.1] - 2026-12-12

Fix pack from browser play-test round 2 of live v2.2.0 (several
Milestone 2 fixes appeared not to take effect live). Root cause of
the pattern: the service worker was cache-first, so returning
browsers were served the old shell on first load after deploy.

### Fixed
- Service worker is now network-first for the shell (cache fallback
  offline, `/api` still never cached); cache `ludo-arena-v2.2.1`.
  Shipped fixes now take effect on the first load after deploy.
- Room chat: markup itself ships collapsed (`hidden` +
  `aria-expanded="false"`), state re-synced on every render, and
  force-collapsed on entering a room and at game start. Desktop
  panel moved top-right below Leave with capped height, so expanded
  chat can never cover the dice, Roll or Leave; collapsed pill is
  compact at every size. Phones keep the bottom-sheet above dice.
- Lobby chat duplicates fixed at every layer: server dedupes
  identical text from the same player within 10 minutes; retention
  is last 50 AND max age 24 h (pruned on write, existing duplicates
  age out); client collapses consecutive identical sender+text when
  rendering the lobby; live test sends a unique timestamped message
  per run and asserts dedupe + retention.
- Leaderboard: zero-game profiles hidden from all tabs with no
  exceptions (own-row exception removed); pure `leaderboardRows`
  exported and fixture-tested. Own stats remain in the profile card.
- i18n exhaustive pass: +71 keys × 9 languages (314 keys each).
  Every user-facing string in `index.html`, `js/ui.js`,
  `js/community.js`, `js/main.js` now routes through `t()`,
  including aria-labels/titles/placeholders (`data-i18n-aria` /
  `data-i18n-title`), options summary, rooms/spectator counts,
  dice labels, winner stats, achievements, avatar names, report
  reasons, share texts and error fallbacks. Language change
  re-renders all panels (profile/friends/leaderboard/live rooms/
  featured/colour picker/online count/room/winner), with a
  generation guard so async friend rows cannot overwrite in the
  old language. Hardened scan test: prose literals in render code
  and bare HTML text nodes now fail the suite.
- Movable highlight: constant white inner + cyan outer double ring
  (depth-test off, so base sockets cannot hide it) and emissive
  floor 0.9 — no pulse, no off phase, distinct from seat colours,
  visible in base and on track.
- Footer Privacy/Fair Play links: own stacking context, 44 px tap
  height; invite/reconnect banners are click-through except their
  buttons, so nothing can cover the footer links.
- Turn toasts (time-up/three-6s) live 2.2 s and are cleared the
  moment the turn changes; identical toasts replace, never stack.
- Piece tapping: a non-movable piece's proxy no longer swallows a
  tap aimed at a glowing piece (glowing hit wins, then
  nearest-highlighted fallback within a wider radius); proxy
  enlarged, tap window 800 ms, drag threshold 12 px,
  `pointercancel` is no longer treated as a tap.

### Tests
- `test:all` green; features 147/147 (22 new round-2 regression
  checks: functional server dedupe/retention, leaderboard fixture
  on all tabs, client collapse, hardened i18n scan, static
  geometry/highlight/footer/toast/tap/SW guards), fuzz statics
  updated to the new geometry. Browser verification after push
  still required per the standing feedback loop.

## [2.2.0] - 2026-12-12

Milestone 2 (shared core hardening) of the 3.0 programme, plus the
fix pack from the 26-minute screenshot play-test of live v2.1.0 and
Saud's live phone feedback (12 Dec 14:31 menu-first/smoothness —
roadmapped as Milestone 3; 14:33 mobile-first + chat role tags —
fixed here; 14:34 instruction register — `docs/INSTRUCTIONS.md`).

### Added
- Shared pure modules, single source of truth for client + server:
  `js/core/game-config.js` (options/presets/emotes/avatars/report
  reasons), `js/core/validation.js` (payload validators, cleaning,
  profanity filter), `js/core/dice-orientation.js` (die settle
  mapping). Duplicated validation/options code deleted from the game
  service and client; rule logic verified not duplicated anywhere.
- Transport interface `js/transport/transport.js` with
  `online-transport.js` + `local-transport.js` adapters; the UI
  talks only to the contract (prepares pass-and-play, Milestone 4).
- `js/services/error-manager.js`: central client error log/toast/
  resync triggers + global handlers.
- `docs/CONTRACTS.md`: typed contracts for all 28 `/api` actions,
  state schema, transport interface.
- `docs/INSTRUCTIONS.md`: Saud's instruction register — every
  instruction from the beginning (#1–17), categorized, with status;
  appended on every new instruction from now on.
- `tests/fuzz.test.js` (778,224 checks, ~1 s): seeded property tests
  for the rules engine (84 random legal games, 27,506 moves, option
  variants incl. bounce-back/pieces 2–4) and payload validators
  (malformed inputs never throw), dice orientation, transport
  contract, i18n parity/hardcoded-string scan. Wired into
  `npm test` + `test:unit`.
- Room-chat role tags: seated players show seat symbol + colour
  (★●▲◆, colour-blind safe) and a Host tag; spectators show
  "👁 Spectator". `role`/`host` are derived server-side at send time;
  a spoofed role in the payload is ignored (tested).

### Fixed (play-test fix pack A–N + mobile feedback)
- A: room chat starts collapsed at every size and its panel no
  longer covers the dice/Roll/Leave controls.
- B: complete i18n coverage for all 9 languages (+138 keys; every
  user-facing string wired; language switch re-renders rooms, stats,
  leaderboards, community and room chat — no stale labels).
- C: lobby/room chat duplicates removed — stable message ids,
  idempotent snapshot rendering, server-side dedupe.
- D: zero-game profiles hidden from leaderboards (data kept).
- E: movable-piece highlight is now white-cyan with a constant ring
  and opacity floor (never fully off, distinct from seat colours).
- F: piece tapping — larger hit proxies + nearest-highlighted-piece
  fallback; stacked pieces individually tappable.
- G: banner always shows the next action, atomic with the button.
- H: 3D die settle orientation mapping extracted to a pure module
  and unit-tested for all 6 values.
- I: "YOU" badge no longer clipped at the player-card edge.
- J: duplicate auto-move log lines deduped (server + client).
- K: footer Privacy button clickable again (overlay pointer-events).
- L: online count shows a placeholder until the first presence
  snapshot instead of 0.
- M: chat mute pill sits inline with the message.
- N: stale "Your turn" live-region text cleared on screen change.
- Mobile-first: compact hero (Play in the first screenful), expanded
  chat is a bottom sheet that keeps board + dice visible, lobby
  order is Play first, chat never first. Root cause of Saud seeing
  chat instead of the game: chat default-open on wide/landscape
  viewports with its panel over the dice area.
- Chat `id`/`role`/`host` now survive room normalisation across
  transactions (found by the new role-tag tests), re-validated on
  read so stored data cannot fake a player tag.

### Changed
- Roadmap: Milestone 3 is now "Menu-first UX + 3D/mobile quality +
  smoothness" (Saud 14:31/14:33); offline completeness moved to
  Milestone 4, later milestones shifted, old performance/PWA merged
  into 3/4 — nothing dropped. Game-coordinator extraction deferred
  to Milestone 4 with reasons recorded.
- Validate script also checks SW shell completeness vs `index.html`,
  cache-name/version sync, contract/register docs, fuzz wiring.
- Service-worker cache bumped to `ludo-arena-v2.2.0`.

## [2.1.0] - 2026-12-12

Milestone 1 (core stabilisation) of the 3.0 programme; Milestone 0
baseline + roadmap in `docs/BASELINE-3.0.md` / `docs/ROADMAP-3.0.md`.
No gameplay or feature changes; online flow unchanged.

### Added
- Idempotency keys for roll/move/start/rematch/reclaim: bounded,
  expiring server records (hashed key + fingerprint + original
  result); duplicates replay the original result without re-applying.
  Client generates one key per attempt and reuses it on bounded
  retries (network/429/5xx, exponential backoff with jitter).
- Persistent reclaim throttling in the server-only
  `secrets/reclaimAttempts` node (hashed uids, 10-minute window):
  5 failures/uid+room, global soft limit throttles wrong codes while
  the correct code still works, extreme-flood hard limit. Holds
  across serverless instances and rotating anonymous identities.
- Per-IP rate-limit buckets (hashed first `x-forwarded-for` hop) for
  create/quick/chat/lobby-chat/reclaim, alongside per-uid buckets.
  Distributed limiting (Redis) deferred: no account exists.
- Structured error bodies everywhere: `{ ok:false, error, code }`.
- RTDB client: bounded exponential backoff with jitter on transaction
  conflicts (412) and transient failures (network/429/5xx).
- Client connection lifecycle states (connecting / reconnecting /
  recovering / failed / connected) surfaced on the existing banner,
  with presence + room resync on recovery.
- `scripts/validate-deploy.js` (`npm run validate`): rules shape,
  rewrite coverage for all 28 actions, package scripts, manifest/
  icons, secret-pattern scan with public-config allowlist.
  `test:unit` / `test:security` / `test:all` scripts.
- CI workflow (Node 20): syntax-check all JS, validate, unit +
  security suites. No secrets, no live tests in CI.
- `tests/stabilisation.test.js` (67 checks).

### Fixed
- Client legal-move computation now fails closed: the permissive
  all-pieces-selectable fallback is removed. On rules-engine failure
  the dice/pieces disable, a recoverable error is shown and logged,
  and fresh authoritative state is requested via session resync.
- Public-data minimisation: idempotency keys and reclaim uids stored
  only as hashes; room result summary bounded to seat-indexed numeric
  fields on read; chat retention caps (room 30 / lobby 50 / DM 50)
  verified enforced. Remaining exposure documented in
  `docs/BASELINE-3.0.md`.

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
