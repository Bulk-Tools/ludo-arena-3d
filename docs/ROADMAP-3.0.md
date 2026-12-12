# Ludo Arena 3D — Roadmap to v3.0 (Milestones 0–10)

Programme rules (Saud's decisions): product direction **both online and
offline**; code approach **upgrade/refactor** (preserve good modules, no
rewrite); priority **everything, in the correct order**; milestones run
**one at a time**; `main` stays deployable after every milestone; tests
+ acceptance checks pass before a milestone is marked complete; never
claim unverified work as done. After every successful push: play every
feature, find problems, fix, loop until perfect (standing rule).

Status legend: `[x]` complete (tests + acceptance green), `[ ]` pending.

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

## Milestone 2 — Shared core hardening `[ ]`

Extract/confirm shared pure modules (rules, bot, options, validation)
with a single source of truth for client, server, and offline mode;
typed intent/result contracts documented; fuzz/property tests for the
rules engine and payload validators.

Acceptance: no behaviour change (full suite green); contract docs;
fuzz corpus runs in CI within time budget.

## Milestone 3 — Offline mode completeness `[ ]`

Vs-computer parity with online options (pieces, bonuses, finish rule,
bot difficulty), local profiles/stats persistence, offline rematch and
pause/resume, installable PWA verified, graceful online→offline
fallback messaging.

Acceptance: full offline game playable with network disabled after
first load; options parity tested; no `/api` calls in offline mode.

## Milestone 4 — Online reliability `[ ]`

Reconnect/recovery end-to-end (seat reclaim, presence, tick driving),
room lifecycle cleanup audits, latency instrumentation, load/abuse
simulations against a staging deployment, error-code catalogue.

Acceptance: simulated disconnect/reconnect matrix passes; no stuck
rooms in soak test; live suites green on staging.

## Milestone 5 — UX, accessibility, localisation `[ ]`

Real-device phone/tablet/desktop verification matrix, RTL visual
verification, screen-reader pass, full log/chat localisation (structured
events), settings persistence, motion/contrast audit.

Acceptance: device matrix signed off with evidence; i18n completeness
test covers all user-facing strings; accessibility checks in CI where
automatable.

## Milestone 6 — Community & social `[ ]`

Friends/DMs/invites hardening, moderation tooling (report review flow),
block/mute consistency across surfaces, lobby chat scaling and
retention policy, profile privacy controls (friends/blocked visibility).

Acceptance: abuse-case tests (spam, block evasion, invite flooding)
green; moderation runbook documented.

## Milestone 7 — Progression & competition `[ ]`

Rating/season design, achievements expansion, leaderboards integrity
(anti-farming), ranked matchmaking quality, optional team mode 2v2 and
host-approve recovery re-evaluated with full test coverage before
shipping either.

Acceptance: rating maths property-tested; no client-submittable score
path; any new mode ships only with turn/winner correctness tests.

## Milestone 8 — Performance & PWA `[ ]`

Bundle/load budget, Three.js scene profiling on weak phones, asset
caching strategy, service-worker update flow, offline shell versioning,
Core Web Vitals targets on representative devices.

Acceptance: budgets measured and met or explicitly waived; SW update
does not strand users on stale shells.

## Milestone 9 — Security & privacy `[ ]`

Threat-model refresh, public-data minimisation (uid exposure, friends/
blocked maps), distributed rate limiting if an account becomes
available, dependency/pinned-engine review, privacy/fair-play copy
accuracy, secrets handling audit.

Acceptance: security test suite expanded and green; data-exposure table
in BASELINE updated; no secrets in repo (validate script enforced).

## Milestone 10 — Release hardening (v3.0) `[ ]`

Full regression (unit, security, live, browser play-test of every
feature), deployment runbook (rules-first order), rollback plan,
changelog/release notes, version 3.0.0.

Acceptance: Saud's loop rule satisfied — every feature played after the
final push, problems fixed and re-tested until clean; final link
delivered with honest unverified-items list.

## Deferred (with reasons)

- Distributed rate limiting (Redis/Upstash): no account exists; revisit
  in Milestone 9 if Saud provisions one.
- Tournaments/clubs: need moderation + scheduling design (post-3.0 or
  Milestone 6/7 re-evaluation).
- Voice chat/messages: cancelled by Saud — text only.
- RTDB region migration: separate decision; turn-based play is viable
  worldwide from asia-southeast1.
