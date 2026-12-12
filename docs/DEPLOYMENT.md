# Ludo Arena 3D — Deployment runbook

Live: https://ludo-arena-3d-neonic-tools.vercel.app (Vercel project
`ludo-arena-3d`, team `neonic-tools`, `main` auto-deploys).
Backend: Firebase project `ludo-arena-3d-63991` (Spark/free),
RTDB `asia-southeast1`. No secrets in this repo or this document —
names only.

## Environment variables (Vercel, sensitive)

- `FIREBASE_API_KEY` — Firebase web API key (server auth exchange).
- `FIREBASE_DB_URL` — RTDB URL.
- `SERVER_EMAIL` — dedicated server user email.
- `SERVER_PASSWORD` — dedicated server user password. Vercel only;
  never commit, print, or copy it anywhere else.

## Deploy order (rules first, always)

1. **Database rules first.** Publish `database.rules.json` in the
   Firebase console, replacing the `__SERVER_UID__` placeholder with
   the real dedicated-server UID (console → Authentication → server
   user). Rules must land before code that relies on them; code that
   lands first can be locked out or, worse, briefly over-permitted.
   v3.0.0 note: no rules change needed (replay/history/client-error
   data lives under `secrets/`, already server-UID-only).
2. **CI gates green** on the commit: `npm run test:all`
   (validate-deploy + every suite). CI runs the same gates.
3. **Push to `main`** — Vercel builds and deploys automatically.
   One dispatcher function (`api/action.js`, 37 actions via
   rewrites) keeps us inside Hobby function limits.
4. **Smoke tests** (below), then browser play-test round, then the
   ChatGPT review cycle (standing loop).

## Smoke tests after every deploy

1. Open the live URL: version footer shows the new version; board
   renders; online count moves.
2. Quick match or create a room; join from a second browser/profile;
   roll + move; chat with role tags; spectate from a third.
3. Finish or abandon cleanly; check Compete → Match history shows
   the game; open Watch replay; step/play/seek; copy replay link and
   open it in a private window (no name needed).
4. Offline: vs computer + pass-and-play with network off (DevTools
   offline) — zero `/api` calls; finish → local history entry.
5. `health` action (authenticated): version matches, room counts
   sane, `stuck` is 0 or explained.
6. PWA: reload prompts update once; old cache replaced
   (`ludo-arena-v<version>`).

## Rollback

Vercel dashboard → project → Deployments → previous good deployment
→ **Promote to Production**. Client + API roll back together (same
deployment). Database rules are separate: if a rules change caused
the incident, re-publish the previous rules in the Firebase console
first, then promote. Replay/history data is additive under
`secrets/`; old code ignores it, so rollback never needs data
migration. Service worker cache name carries the version, so clients
pick up the rolled-back shell on next load/update check.

## Incidents

- **Stuck rooms:** `health` reports `rooms.stuck` (playing rooms
  idle >30 min). The server sweep (tick-driven) deletes stale
  waiting/finished rooms and force-resolves idle playing rooms;
  a persistent stuck count means ticks stopped arriving — check
  Vercel function logs, then Firebase RTDB usage/quota (Spark caps).
- **Client errors:** server-only `secrets/client-errors` (newest
  100, kind + scrubbed message + version/lang, no uid/personal
  data). Read via Firebase console with the server account context;
  never expose through the API.
- **Replay privacy:** replays live server-only at
  `secrets/replays/<unguessable id>`; the finished room publishes
  only the id (the share link). Expired (90 days) replays return
  `410 replay_expired` and are deleted on access. There is no list
  endpoint; unknown ids return a generic 404.
- **Auth failures spike:** check Firebase Auth (anonymous sign-in
  enabled), server user still exists, Vercel env vars present.
- **Rate limiting:** buckets are per serverless instance (no Redis
  account — documented residual). Abuse beyond that: tighten action
  rates in `api/action.js` and redeploy.
- **Moderation:** see `docs/MODERATION.md`.

## Retention bounds (enforced in code)

- Replay events ≤1000/game; online history ≤50/profile; offline
  history ≤20/device (localStorage only); replays expire after
  90 days; client-error log newest 100; raw per-room event log
  deleted once the replay is built or the room is swept.
