# Ludo Arena 3D — Release checklist (v3.1.0)

Maps every instruction from Saud (`docs/INSTRUCTIONS.md` #1–#23) to
evidence and honest status at the v3.1.0 batch
(v3.0.0 live evidence recorded below). Status words:
**done** = built + tested locally; **live-verify** = built, needs the
post-push browser play-test / real device to be called proven;
**deferred** = intentionally not in v3.0, reason given;
**cancelled** = Saud closed it.

| # | Instruction | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Online multiplayer 3D Ludo, no sign-in, online count, rooms/quick match, spectate, bots fill, GitHub+Vercel, self-test 3 players + spectator until perfect | done + live-verify | v3.0.0 LIVE: final play-test round 8/8 PASS, live suite 24/24, commit ab6233f |
| 2 | Firebase free tier backend | done | Spark plan, RTDB asia-southeast1, Anonymous + dedicated server user; no billing |
| 3 | Most secured game ever; nobody can modify/influence scores | done (honest residuals) | Server-only dice/moves/score/replay; clients intent-only, never write rooms; rules server-UID-only for state/secrets; cheating suite; residuals in `docs/THREAT-MODEL.md` (anonymous ≠ unique human, per-instance rate buckets) |
| 4 | Act as most professional programmer | done | Separated core/transport/server, typed contracts, tests before done, docs per milestone |
| 5 | Don't ask again and again; keep watching mail | done | Standing orders followed; mail-watch runs outside this repo |
| 6 | Realistic, secure, professional, smooth; many rules/features | done + live-verify | 3D board/dice/sound, full rule set + options, 2v2, progression, community; realism/smoothness final proof is real-device |
| 7 | Phone dies → easily join again | done + live-verify | Rejoin token/code, seat reclaim, bot takeover, host-approve recovery |
| 8 | Globally accepted | done + live-verify | 9 languages incl. natural Urdu in Nastaliq, RTL, accessibility suite, PWA |
| 9 | Maximum community/multiplayer features | done | Profile/friends/invites/block/mute/DMs/leaderboards/achievements/seasons; tournaments/clubs deferred (below) |
| 10 | Best chat; avoid voice | done; voice cancelled | Text chat lobby/room/DM, emotes, slow mode, role tags; no microphone anywhere (Permissions-Policy denies it) |
| 11 | After every push play every feature, fix, loop until perfect | live-verify (process) | v3.0.0 final round 8/8 PASS (commit ab6233f); v3.1.0 round runs after its push |
| 12 | Playable on phone and PC | done + live-verify | Mobile-first bottom nav, desktop side rail; real A16 check still Saud's |
| 13 | ChatGPT master spec: online+offline, Milestones 0–10 to v3.0 | done | ROADMAP milestones 0–10; this batch is Milestone 10 |
| 14 | Menu-first UI, smoothness top priority | done + live-verify | Play/Social/Compete/Me, one primary action, render modes, FPS meter, `docs/PERFORMANCE.md` budgets |
| 15 | Continuous ChatGPT loop after every push | live-verify (process) | Cycles 1–2 adopted; next cycle after v3.0.0 push + play-test |
| 16 | Mobile-first, game primary, chat role tags incl. spectators | done + live-verify | Chat bottom sheet (closed/peek/expanded), seat symbol/Host/team/👁 Spectator tags server-derived |
| 17 | Keep every instruction, don't mix up | done | `docs/INSTRUCTIONS.md` register, appended per instruction |
| 18 | Proper natural Urdu in Nastaliq script | done + live-verify | 527 keys × 9 languages (v3.1.0); Urdu gaming terms; Noto Nastaliq Urdu loaded only for Urdu |
| 19 | All changes in one go, one push, then fix | done | Every milestone shipped as one batch; v3.0.0 same |
| 20 | Keep going automatically until all done | done | Milestones run without per-step asks |
| 21 | Keep watching mail after every run | done (outside repo) | Mail-watch cron; not a game feature |

## v3.0.0 additions (Milestone 10)

- Replay/history: server-recorded structured event log per finished
  online game (schema v1, ≤1000 events), profile match history in
  Compete (≤50 entries), replay viewer (play/pause/step/seek/speed),
  shareable read-only replay link (`?replay=<unguessable id>`,
  participants + link holders only, 90-day expiry), offline history
  on-device only (≤20 games, never uploaded). i18n ×9 (510 keys).
- Client error reporting: kind + scrubbed short message to a
  server-only log (newest 100, no uid/personal data, never sent from
  offline mode). `health` action: version + room counts incl.
  stuck-room count, no ids.
- Release hardening: version 3.0.0 synced (package, client, server,
  service worker, footer), canonical/OG/Twitter meta, PWA manifest
  icon sizes machine-verified, deployment runbook, this checklist.

## v3.1.0 additions (register #22 + #23, built locally, not live)

- 2D fast default: hybrid SVG board + DOM UI, diffed tokens, no
  idle rAF, no Three.js/WebGL in default path, lazy 3D toggle with
  context release, backdrop blur removed, Ludo Star-style purple
  home (own art, no fake shop/currency).
- Lag fixes: snapshot coalescing, HUD/chat/board diffs, need-based
  tick, heartbeat never rerenders, landing connecting state, PWA
  update safe-point only. A16 budgets in docs/PERFORMANCE.md.
- Automation/easy gameplay: auto-move/auto-roll defaults, tap
  correction, wrong-pawn nudge, instant dice feedback, leave
  confirm, resync + auto-reclaim; Pakistani/Urdu rules audit (no
  deviation); crypto dice both sides + chi-square tests.
- Gate: `npm run test:all` green locally; NOT live until the one
  push + browser play-test (#11) + ChatGPT cycle (#15); real A16
  smoothness remains Saud's device proof.

## Deferred (honest, with reasons)

- **Android nearby play** — native app work, post-3.0; browser game
  is the v3.0 surface.
- **Tournaments/clubs** — Phase 2; need scheduling + moderation
  design beyond v3.0.
- **Redis/distributed rate limiting** — no account exists; buckets
  are per serverless instance (documented residual).
- **Voice chat** — cancelled by Saud (#10), not deferred.
- **Real-device proof** (A16 fps/scroll, TalkBack/VoiceOver) — needs
  Saud's phone; browser play-test approximates, never replaces it.

## Release gate

`npm run test:all` green (validate + all suites incl. replay),
CI green on `main`, rules published before code (see
`docs/DEPLOYMENT.md`), post-deploy smoke tests, browser play-test
round, ChatGPT cycle. Nothing above is claimed live until those run.
