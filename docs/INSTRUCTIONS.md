# Ludo Arena 3D — Saud's Instruction Register

Standing order (Saud, 12 Dec 2026, 14:34 PKT): *"whenever I give you
instructions, you have not need to mix up everything. You should keep
each and every instructions given from the very beginning till now and
work strategically."*

This file is the complete register of Saud's instructions for this
game, from the beginning, in chronological order. It is the memory of
the project: nothing Saud ordered lives only in chat.

## Rules for maintaining this register

1. Every new instruction from Saud is appended here — with date, a
   short quote of his words, category and status — **before or with**
   its implementation, never after the fact from memory.
2. Statuses are updated at every milestone and every push:
   `done/live`, `in progress`, `planned (Milestone N)`, `deferred`,
   `cancelled`.
3. Conflicts are resolved by the **latest** instruction, and the
   conflict + resolution are noted explicitly on both entries (see
   #10 voice, #1 BLACK RAIN).
4. An instruction is `done/live` only when it is deployed and
   verified (Saud's loop rule, #11) — built-but-unpushed work is
   `in progress`.
5. Linked from `README.md` and `docs/ROADMAP-3.0.md`. The roadmap
   plans the work; this register records what Saud actually ordered.

## Categories

Product · Security · Gameplay/Rules · Community/Chat · UI/UX ·
Mobile · Performance · Process/Loop · Deferred/Cancelled

## The register

### 1. Online multiplayer 3D Ludo, self-tested until perfect
- **Date:** 12 Dec 2026 · **Category:** Product, Process/Loop
- **His words:** online multiplayer 3D Ludo in the browser, no
  sign-in, live online count, rooms + quick match, spectate live
  games, bots fill seats, code on GitHub, deployed on Vercel;
  self-test as 3 players + a spectator with a feedback loop until
  perfect; final link only when 100% satisfied. Realism bar = the
  example game he showed.
- **Status:** done/live (v2.0.0 → v2.1.0; loop continues per #11/#15).
- **Where:** whole repo; live at
  https://ludo-arena-3d-neonic-tools.vercel.app
- **Conflict note:** the example game (BLACK RAIN) was later closed
  by Saud 12 Dec 13:38 — *"Forget about this game"*, it was only a
  realism example. Do not raise it again; the realism bar stays.

### 2. Firebase free tier backend
- **Date:** 12 Dec 2026 · **Category:** Product
- **His words:** backend = Firebase free tier (his choice).
- **Status:** done/live. Spark plan, no billing; RTDB
  asia-southeast1; Vercel serverless functions as the only writer.
- **Where:** `api/_lib/db.js`, `database.rules.json`, README.

### 3. Most secured game ever
- **Date:** 12 Dec 2026 · **Category:** Security
- **His words:** *"the most secured game ever; nobody can modify or
  influence scores or anything in bad ways."*
- **Status:** done/live, hardening continues every milestone.
- **Where:** server-authoritative design — dice (`crypto.randomInt`),
  move legality, captures, winner/score only in Vercel functions;
  clients POST intents and listen read-only, never write `rooms`;
  anonymous-auth ID token verified server-side; seat ownership
  enforced; dedicated server user is the only RTDB writer; rate
  limits, body cap, CSP/security headers, no secrets in repo.
  `docs/CONTRACTS.md`, `tests/api-cheating.test.js`.

### 4. Extremely professional programmer
- **Date:** 12 Dec 2026 · **Category:** Process/Loop
- **His words:** act as the most professional programmer possible.
- **Status:** in progress (standing standard for every change).
- **Where:** clean separated architecture, security first, tested
  rules + cheating tests with numbers reported, finished-product
  states (loading/empty/lost-connection), strict self-review,
  real multi-browser play-testing before claiming done.

### 5. Blanket permission; keep watching mail
- **Date:** 12 Dec 2026, 13:15 PKT · **Category:** Process/Loop
- **His words:** *"Don't ask again and again. You are permitted."*
  Same message: *"Keep watching mail as well."*
- **Status:** done/live (standing). No permission questions for steps
  inside an ordered job — do them and report. (Runtime approval
  cards cannot be switched off; batch calls to reduce them.)
  Mail-watch runs every 30 min, important mail only.

### 6. As realistic, secure, professional, smooth as possible; many rules, many features
- **Date:** 12 Dec 2026 · **Category:** Product, Gameplay/Rules,
  Performance
- **His words:** as realistic, secure, professional and smooth as
  possible; many playing rules; as many features as possible.
- **Status:** in progress (v2.x feature pack live; smoothness
  built in Milestone 3 / v2.3.0, see #14, awaiting live proof).
- **Where:** rules options (pieces 2/3/4, timer 15/30/60,
  capture/6 bonus, exact/bounce finish, bot difficulty, private
  rooms), `js/board3d.js`, `js/ludo-rules.js`.

### 7. Phone dies → easily join again
- **Date:** 12 Dec 2026 · **Category:** Gameplay/Rules, Mobile
- **His words:** if a player's phone dies, they can easily join
  again.
- **Status:** done/live.
- **Where:** rejoin token link + 8-character code, salted hashes in
  server-only `secrets/`, rotation on reclaim, persistent
  brute-force limits (`api/_lib/game-service.js` reclaim).

### 8. Globally accepted
- **Date:** 12 Dec 2026 · **Category:** Product, UI/UX
- **His words:** globally accepted, maximum reach.
- **Status:** done/live, completeness pass in Milestone 6.
- **Where:** 9 languages (en/ur/hi/ar/bn/id/es/pt/fr) + RTL, PWA
  offline vs-computer, colour-blind symbols ★●▲◆, accessibility
  options, privacy/fair-play pages. Full-string i18n coverage
  completed in v2.2.0 fix pack (item B); round-2 play-test found
  it partial live — exhaustive re-audit + hardened scan test in
  v2.2.1; round-3 leftovers ("1 room", "Lv 1") wired + scan-
  guarded in v2.2.2 (in progress, not live until push + re-test).
  Urdu quality/script: see #18.

### 9. Maximum community / multiplayer features
- **Date:** 12 Dec 2026 · **Category:** Community/Chat
- **His words:** as many community and multiplayer features as
  possible.
- **Status:** done/live (Phase 1); tournaments/clubs deferred.
- **Where:** profiles without sign-in (avatar/flag/level/XP/Elo/
  stats/12 achievements/streak/profile code), friends, invites,
  block, lobby + room chat + emotes, friend DMs, leaderboards,
  ranked quick match, featured live games (`js/community.js`).

### 10. Best chat mechanism — then: avoid voice
- **Date:** 12 Dec 2026; voice cancelled 13:51 PKT ·
  **Category:** Community/Chat, Deferred/Cancelled
- **His words:** best mechanism for community chatting, voice
  messages, room chat → then: *"Avoid voice."*
- **Status:** text chat done/live; **voice cancelled** — text only,
  no microphone anywhere (`Permissions-Policy: microphone=()`).
- **Conflict note:** latest instruction wins; voice was removed in
  full, not merely hidden. See also #16 (room chat role tags).

### 11. After every push: play every feature, fix, loop until perfect
- **Date:** 12 Dec 2026, 14:02 PKT · **Category:** Process/Loop
- **His words:** after every successful push, play each and every
  feature of the game, find any problem and fix it, keep in the
  feedback loop until everything is perfect.
- **Status:** in progress (standing rule; the v2.2.0 fix pack A–N
  came from exactly this loop on v2.1.0, the v2.2.1 pack from
  round 2 on v2.2.0 (root cause: cache-first service worker
  served the stale shell after deploy; now network-first), and
  the v2.2.2 pack from round 3 on v2.2.1 (in progress).

### 12. Playable on phone and PC
- **Date:** 12 Dec 2026 · **Category:** Mobile, UI/UX
- **His words:** playable on phone and PC.
- **Status:** done/live (responsive pass v2.0.1, mobile-first fixes
  v2.2.0); device-matrix verification in Milestone 6.
- **Where:** `css/style.css` breakpoints, touch piece-tapping with
  enlarged hit proxies.

### 13. ChatGPT master specification programme
- **Date:** 12 Dec 2026 · **Category:** Process/Loop, Product
- **His words:** act on the ChatGPT conversation (audit + master
  spec): both online + offline, upgrade/refactor, everything in the
  correct order.
- **Status:** in progress — Milestones 0–10 to v3.0, one at a time,
  `main` deployable after each. M0 + M1 done/live (v2.1.0); M2
  (shared core hardening + fix pack) = v2.2.0; v2.2.1 = round-2
  fix pack; v2.2.2 = round-3 fix pack + #18 (live, round-4
  play-test ALL PASS); M3 (menu-first + smoothness) = v2.3.0 live;
  M4 (offline completeness) = v2.4.0 live; M5 (online reliability)
  = v2.5.0 built, awaiting the one push + play-test.
- **Where:** `docs/BASELINE-3.0.md`, `docs/ROADMAP-3.0.md`.

### 14. Menu-first UI + smoothness top priority
- **Date:** 12 Dec 2026, 14:31 PKT (from playing the live game) ·
  **Category:** UI/UX, Performance
- **His words:** instead of *"garbaging everything on the screen"*,
  buttons/menus with the boxes under them; main menu realistic like
  any Ludo game, everything under menus; categorize strategically
  as per human psychology. Scrolling feels laggy, not smooth — work
  most on this. Incorporate into the milestones.
- **Status:** done/live in v2.3.0 (Milestone 3), round-5 checked:
  Play/Social/Compete/Me bottom nav (phone) / side rail (PC), one
  primary Play action, 4 primary choices, Create/vs-Computer
  sheets, everything ≤2 taps (`docs/MENU-MAP.md`); smoothness:
  board render modes (paused while lobby scrolls), phone blur
  capped, DPR caps, content-visibility, FPS meter in Settings.
  Live; real-phone scroll/FPS feel remains Saud's A16 check
  (loop rule #11).
- **Where:** `index.html` nav/panels, `js/ui.js` menu,
  `js/board3d.js` render modes, `css/style.css`, MENU-MAP.md.

### 15. Continuous loop with ChatGPT after every push
- **Date:** 12 Dec 2026, 14:32 PKT · **Category:** Process/Loop
- **His words:** continuous feedback loop without his intervention —
  after every push/modification: (1) Muse itself browser-checks
  each and everything worked on, (2) Muse talks to ChatGPT in the
  same project chat ("Analyze Repo Improvements") reporting what was
  done and asking what it thinks + suggestions, (3) Muse works on
  valid suggestions, then repeats.
- **Status:** in progress (standing; sending messages in that
  ChatGPT chat is authorised by Saud for this project).
- **ChatGPT cycle 1 (12 Dec 2026, after v2.2.2 play-test round 4
  ALL PASS):** ChatGPT endorsed the direction (server-authoritative,
  shared core, detail-level play-testing) with one condition —
  Milestone 3 must be measurement-driven, not just design-driven.
  Suggestions adopted into v2.3.0 before push: chat bottom sheet
  3 states (closed pill+unread / peek latest-message preview /
  expanded; never auto-opens, swipe-down + close, keyboard-safe);
  Low/Balanced/High quality profiles with device auto-select +
  measured-FPS degradation; FPS meter with median + p95 frame time
  + long-frame count; empty states explaining the next step
  (friends, rooms, leaderboard, lobby/room/DM chat, invites,
  stats, live games); per-seat connection indicators
  (online/away/reconnecting from presence heartbeat) + spectator
  count visible to players; on-demand rendering for provably
  static reduced-motion scenes. Deferred with reasons: distributed
  rate limiting (no Redis account — Milestone 9), tournaments/
  seasons (Phase 2, core match smoothness first), physical-device
  FPS proof (Saud's A16 after push — meter now reports p95/long).
- **ChatGPT cycle 2 (12 Dec 2026, after v2.5.0 play-test round 7
  ALL PASS):** suggestions adopted into Milestone 6 (v2.6.0) —
  semantic board interface (players/pieces/legal-moves list with
  buttons, concise aria-live announcements) as an M6 acceptance
  criterion; RTL structural mirroring (UI only, never board
  geometry) + bidi isolation for names/codes/numbers;
  localisation coverage gate (missing key in any of 9 languages
  fails tests/CI, fallback never shows a raw key, plurals + locale
  numbers); offline-save integrity hardening (versioned schema +
  migration, corrupt save discarded with message, two-tab
  overwrite guard); CI runs the full suite incl. i18n/accessibility
  (workflow file updated locally, needs browser upload — GitHub App
  lacks workflows permission) + rollback note (Vercel promote
  previous deployment); roadmap reorder — 2v2 before advanced AI,
  Android nearby stays a later native milestone.

### 16. Mobile-first; game screen primary; room chat role tags
- **Date:** 12 Dec 2026, 14:33 PKT (from playing on his phone) ·
  **Category:** Mobile, Community/Chat, UI/UX
- **His words:** most people use mobile phones, focus mostly on
  mobile UI; on his phone he saw the chat instead of the main game
  screen. Every room has its own chat including spectators, with a
  specific tag in front of main players' names (seat colour/symbol)
  vs a spectator tag, so everyone knows who is playing and who is
  replying.
- **Status:** in progress — mobile game-primary fixes + server-
  derived role tags in v2.2.0 fix pack; chat collapsed-by-default
  hardened in v2.2.1 (markup ships collapsed, reset on room/game
  entry, panel clear of dice/Roll/Leave) and confirmed PASS in
  round-3 play-test; mobile-first menu redesign built in v2.3.0
  (Milestone 3, in progress — nav hidden in room/game so board +
  dice stay primary; chat 3-state bottom sheet added in the
  ChatGPT cycle-1 pack, still collapsed by default).
- **Where:** `css/style.css` (chat collapsed/bottom-sheet, Play
  first), `api/_lib/game-service.js` chat `role`/`host` fields,
  `js/community.js` tag rendering. Root cause of "chat first":
  chat previously default-open on wide/landscape viewports and its
  panel covered the dice area; now collapsed at every size.

### 17. Keep every instruction, do not mix up, work strategically
- **Date:** 12 Dec 2026, 14:34 PKT · **Category:** Process/Loop
- **His words:** *"whenever I give you instructions, you have not
  need to mix up everything. You should keep each and every
  instructions given from the very beginning till now and work
  strategically."*
- **Status:** done (this register), maintained from now on per the
  rules at the top of this file.
- **Where:** `docs/INSTRUCTIONS.md`, linked from README + ROADMAP.

### 18. Proper relevant natural Urdu, in Nastaliq script
- **Date:** 12 Dec 2026, 16:00 + 16:01 PKT · **Category:** UI/UX
- **His words:** Urdu must be proper, relevant, natural Urdu
  (mutaliq Urdu) with correct gaming terms, not literal machine
  translation; and it must use Nastaliq Urdu script/font
  (نستعلیق), not Naskh — load Noto Nastaliq Urdu when Urdu is
  selected, with proper line-height.
- **Status:** done/live in v2.2.2 (round-4 play-test PASS:
  Nastaliq rendering, natural Urdu buttons, درجہ/کمرہ); v2.3.0
  adds Nastaliq line-height breathing room (2.0/1.95) after
  round-4 noted spacing tight-but-readable.
- **Where:** all Urdu strings reviewed/rewritten in
  `js/i18n.js` (one term per concept: پاسا، گوٹی، باری، کاٹنا،
  گھر، جیت، کمرہ، کھلاڑی، درجہ، چھکا); dynamic Google Fonts
  loader in `js/i18n.js` (Urdu → Noto Nastaliq Urdu, Arabic →
  Noto Naskh Arabic, `display=swap`, only on selection, system-
  font fallback offline); Nastaliq font-family + tall
  line-height in `css/style.css`; CSP font origins in
  `vercel.json`, guarded by `scripts/validate-deploy.js`.

### 19. All changes in one go, one push, then fix problems
- **Date:** 12 Dec 2026, 17:16 PKT · **Category:** Process/Loop
- **His words:** *"Create all the changes in one go... And then fix
  the problem. But try to keep less issues"*
- **Status:** in progress — applied again to Milestone 5 + play-test
  round-6 fixes as a single v2.5.0 batch (disconnect/reconnect
  matrix, stuck-room sweep, latency instrumentation, error-code
  catalogue, soak; round-6: Pause beside Leave, Leave keeps offline
  save, named pass-and-play banner, non-blocking update toast),
  built + thoroughly tested locally, awaiting the one push.
  First applied to Milestone 4 + play-test
  round-5 fixes as a single v2.4.0 batch (offline completeness:
  vs-computer option parity incl. timer-off, pass-and-play 2–4
  humans with bot fill, pause/resume autosave, separated local
  stats, PWA update prompt, graceful offline offer; round-5:
  ROLL-label clipping, highlight emissive 0.12, in-game 👁 count,
  FPS meter bottom-left, bot green dot, desktop primary-action
  check). Thoroughly tested before the one push (new offline suite
  179 checks, full `test:all` green); fixes after push per #11.
  Standing working style from now: batch a milestone's changes,
  push once, then fix — with issues kept minimal by testing first.
- **Where:** `js/core/offline.js`,
  `js/transport/local-transport.js`, `tests/offline.test.js`,
  CHANGELOG 2.4.0, ROADMAP Milestone 4.

### 20. Keep going automatically until all done
- **Date:** 12 Dec 2026, 18:15 PKT · **Category:** Process/Loop
- **His words:** keep doing automatically till all done.
- **Status:** in progress — milestones run one batch at a time
  without per-step asks; v3.0.0 (Milestone 10) is the final batch.
- **Where:** ROADMAP Milestones 0–10, CHANGELOG.

### 21. Keep watching mail after every run
- **Date:** 12 Dec 2026, 18:18 PKT · **Category:** Process
- **His words:** *"Keep watching mail after every run."*
- **Status:** done — mail-watch runs outside this repo (every
  30 min, important mail only).
- **Where:** outside repo (mail-watch cron).

### 22. 2D interface, not 3D — fix the lag
- **Date:** 12 Dec 2026, 20:08 PKT · **Category:** UX/Performance
- **His words:** ask ChatGPT why the browser interface is so laggy,
  freezing and slow; search Ludo Star's interface; "I need not 3D
  interface I need 2D interface to reduce the lagging."
- **Status:** in progress — BUILT as v3.1.0 (one batch #19): flat
  hybrid SVG board + DOM UI is the default renderer (ChatGPT lag
  diagnosis folded in: ranked causes, diff state updates,
  need-based tick, heartbeat never rerenders, A16 budgets, landing
  never implies online unavailable while connecting, PWA update
  safe-point only). Static board built once, diffed tokens, no
  idle rAF; Three.js/board3d.js lazy-loaded only for Settings →
  Board: 3D, removed from SW precache (~1.3 MB saved), WebGL
  context released on switch; backdrop blur removed in 2D mode;
  Ludo Star-style purple home (profile+level strip, big glossy
  mode buttons, bottom nav restyled; no fake currency/shop, no
  copied assets/branding); snapshot coalescing + HUD/chat diffs.
  Server/security unchanged. Not live until the one push +
  browser play-test (#11); real smoothness proof is Saud's A16.
- **Where:** `js/board2d.js`, `js/core/board-geometry.js`,
  `js/core/settings.js` (boardStyle, schema v4), `css/style.css`
  (body.board-2d), `tests/board2d.test.js`, CHANGELOG 3.1.0,
  docs/PERFORMANCE.md (diagnosis), RELEASE-CHECKLIST v3.0 evidence
  (8/8 play-test, commit ab6233f).

### 23. Automation + easy gameplay + dice randomness
- **Date:** 12 Dec 2026, 20:12 PKT · **Category:** Gameplay/UX
- **His words:** lots of automation and error correction in
  gameplay, auto moves where possible, general Ludo rules
  (Urdu/Pakistani style), easy gameplay, dice tapping easy and
  smooth, dice randomness even higher.
- **Status:** in progress — BUILT into v3.1.0 (same batch):
  auto-move single real choice (identical base pieces on a 6
  auto-pick first; on by default, clear delay/banner), auto-roll
  offline on / online off by default, instant no-move pass,
  tap tolerance to nearest legal pawn, wrong-pawn shake + correct
  highlight (no error toast), double-tap dice never double-rolls
  (instant press/haptic/dice tumble, settles on server value),
  accidental-Leave confirm, resync on mismatch, auto-reclaim seat
  on reconnect, chat/dice separation, huge dice target + Space/R.
  Rules audit vs Pakistani/Urdu general rules: no deviation;
  documented How to Play English + Urdu, tested per rule. Dice:
  server crypto.randomInt, offline crypto rejection sampling,
  chi-square tests, Fair Play note. Settings toggles ×9 natural
  Urdu. Not live until push + play-test (#11).
- **Where:** `js/core/automation.js`, `js/core/dice-random.js`,
  `js/main.js` (scheduleAutomation), `js/net.js`, `js/community.js`
  (toggles), `tests/automation.test.js`, CHANGELOG 3.1.0.

### 24. Realistic dice + animated pieces + local-first sync
- **Date:** 12 Dec 2026, 22:50 PKT · **Category:** Gameplay/UX/Architecture
- **His words:** "The dice roll so unrealistic. And the pieces
  movement is so lagging and not animative... It shouldn't
  directly talk to server. Make a local database first and then
  add it to server on your own time... But secured... Remember
  how online big Ludo game working as per animation movement
  dice roll.. just add those."
- **Status:** in progress — BUILT as v3.2.0 (one batch #19):
  IndexedDB local store (snapshot + roll/move/chat intent queue
  with idempotency keys + animation events; intents only, no
  trusted results/secrets ever stored), background sync with
  retry/backoff, queue survives reload, server snapshot always
  wins on reconcile (smooth correction, rollback animation on
  rejection). Optimistic animation: dice tumble starts on tap
  and settles only on the server face; piece hops immediately
  along the predicted legal path. Realistic big-Ludo dice
  (3D-look shaded faces, decelerating tumble ~780 ms + settle
  bounce, ground shadow, sound/haptic) and piece hops
  (~210 ms/square scaled, arc + squash, capture spin home,
  base pop, home-column glow). Opponent moves queue in order
  and speed up when behind — never teleport. Server-authoritative
  security unchanged: dice/move legality/winner server only.
  Not live until the one push + browser play-test (#11); real
  feel proof is Saud's A16.
- **Where:** `js/core/local-store.js`, `js/core/anim-core.js`,
  `js/board2d.js`, `js/main.js`, `css/style.css`,
  `tests/local-first.test.js`, CHANGELOG 3.2.0.

## Deferred / cancelled (explicit)

- **Voice chat/messages** — cancelled by Saud (#10). Text only.
- **BLACK RAIN** — closed (#1); realism example only, never raise.
- **2v2 team mode** — BUILT as v2.7.0 (12 Dec, cycle-2 order: 2v2
  before advanced AI): create/quick/offline vs+pass, opposite-seat
  teams, four seats (bots fill), no teammate capture/block, team
  blockades, both-teammates-home win, finished player moves teammate
  pieces, team-aware bots, team scoring, grouped lobby/team banners/
  chat tags, structured team events, 9 languages. Awaiting the one
  push + browser play-test (#11/#19); v2.7.0 live. **Milestone 8
  remainder BUILT as v2.8.0** (12 Dec): advanced AI with seeded
  benchmark, rating/season/soft-reset, achievements expansion,
  anti-farming (bot games unranked, repeat decay, distinct-opponent
  minimum, server-only flags), rating-band matchmaking with widening
  wait, round-8 board-controls fixes. **Host-approve recovery**
  re-evaluated and IMPLEMENTED safely in v2.8.0 (host approves, server
  validates, rate-limited, audit event) — not live until push +
  play-test.
- **Tournaments/clubs** — Phase 2 / post-3.0 (moderation +
  scheduling design needed).
- **Distributed rate limiting (Redis)** — no account exists;
  Milestone 9 if Saud provisions one. Still deferred at v2.9.0.
- **Milestones 7 + 9 BUILT as v2.9.0** (12 Dec, one batch #19/#20,
  incl. round-9 fixes: shared 2v2 preference, team-aware offline
  copy ×9, RTL Pause/Leave physical-right + board-controls guard):
  community hardening + moderation tiers + runbook, block
  consistency, privacy controls ×9, threat model, public-data
  minimisation, SRI/CSP/secrets audit. Not live until the one push
  (publish database.rules.json presence ts-only first/with) +
  browser play-test (#11). Remaining: Milestone 10 release
  hardening → v3.0.
- **Milestone 10 BUILT as v3.0.0** (12 Dec, one batch #19/#20):
  replay/history + viewer + share link, client error reporting +
  health action (37 actions), release checklist, deployment
  runbook, README/CHANGELOG, version 3.0.0 synced. Not live until
  the one push + browser play-test (#11) + ChatGPT cycle (#15).
  Deferred honestly: Android nearby (native, post-3.0),
  tournaments/clubs (Phase 2), Redis rate limiting (no account).
