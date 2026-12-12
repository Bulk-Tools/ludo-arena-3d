# Threat Model — Ludo Arena 3D

Milestone 9 (v2.9.0) refresh. Saud's order (12 Dec): "most secured
game ever, nobody can modify/influence scores or anything in bad
ways." This document states what is protected, from whom, how —
and the honest residual risks that remain.

## Assets

- Game integrity: dice, moves, captures, winner, scores, XP,
  rating, season, achievements, leaderboard.
- Player identity: profile token, rejoin token/code, recovery.
- Social graph: friends, blocked, DMs, invites, reports.
- Availability: rooms, lobby, chat (spam/flood resistance).
- Secrets: server account password, Firebase service access —
  Vercel sensitive env vars only, never in repo or client.

## Attackers

- Modified client / direct API caller with a valid anonymous
  Firebase token (anyone can get one — no sign-in by design).
- Scripted abuser rotating anonymous accounts and profiles.
- Malicious player: cheating, chat abuse, invite/DM flooding,
  block evasion, report brigading.
- Curious reader of the public RTDB nodes.
- Supply chain: compromised CDN script or dependency.

## Mitigations (in place, tested)

- **Server-authoritative**: dice (`crypto.randomInt`), moves,
  captures, winner, score/XP/rating decided only in Vercel
  functions. Clients POST intents and listen read-only; RTDB rules
  deny client writes to `rooms/`, `players/`, `lobbyChat/`, and
  deny all client access to `secrets/`, `invites/`, `dms/`,
  `reports/`. One dedicated server uid is the only writer.
- **Auth**: Firebase Anonymous Auth ID token verified server-side
  on every intent; profile actions additionally require the
  profile token (salted hash in `secrets/`, constant-time compare).
- **Validation**: every field shape/range-checked server-side;
  names/chat rendered with `textContent` only (no HTML injection);
  profanity filter + slow modes + caps on every chat surface.
- **Idempotency + throttling**: idempotency keys on roll/move/
  create/join/reclaim; persistent reclaim throttling; per-uid and
  per-IP rate buckets on all 33 actions.
- **Public-data minimisation (v2.9.0)**: friends, blocked,
  privacy and activity days moved from public `players/` to
  server-only `secrets/social/` (legacy fields stripped on next
  profile write); presence is a timestamp plus profile id only
  when the owner shows online status (no name); room chat carries
  profile id, not uid; host mutes keyed by seat, not uid; dice
  roller is a seat index, not a uid. Privacy toggles (friends /
  blocked / online visibility) enforced by `profile-view` and
  presence omission.
- **Browser hardening**: CSP `default-src 'self'` with only
  Firebase/Google-Fonts origins, `object-src 'none'`,
  `frame-ancestors 'none'`, `worker-src 'self'`, nosniff, DENY
  framing, strict referrer, camera/microphone/geolocation denied.
  Three.js r160 self-hosted and pinned; the only external scripts
  are Firebase compat 10.12.2 from gstatic, pinned **and** SRI
  sha384-hashed (validate script enforces both). Fonts load only
  for Urdu/Arabic.
- **Secrets audit**: validate script scans the repo for private
  keys, service-account fields, AWS/GitHub/Slack token shapes,
  JWT literals, bearer literals and long secret assignments.
  No secrets in the repo; the public Firebase web config is
  public by design. (Git history cannot be scanned from this
  local tree — no `.git` here; the scan covers the pushed tree,
  and server credentials have only ever lived in Vercel env.)

## Residual risks (honest)

- **Anonymous accounts**: anyone can mint a new uid/profile, so a
  pid block is evadable by a determined person. Mitigations make
  evasion costly and low-reach (friends-only DM/invite, friend
  code needed, profile + slow mode + distinct-reporter auto-mute
  for lobby chat, per-IP buckets), but it is not elimination.
  Guests without a profile cannot be block-checked for room entry.
- **Per-instance rate buckets**: limits live in warm serverless
  instance memory; parallel instances each get their own bucket.
  A distributed limiter needs a Redis-like account (deferred —
  no account provisioned; revisit if abuse appears).
- **Public pseudonymous ids**: seat/host/spectator uids and lobby
  chat profile ids remain in public nodes — the client needs them
  to recognise itself, seats and senders, and Ludo has no hidden
  information. They are random, unlinkable to real identity, and
  carry no credentials. Profile stats (name, avatar, level,
  rating) are public by design for leaderboards.
- **Presence**: when a player shows online status, their profile
  id + timestamp are public while the tab is open. The toggle
  removes the id entirely.
- **Private rooms** are unlisted, not secret: anyone with the
  room code/link can try to join (block checks still apply).
- **Report brigading**: 3 colluding profiles can mute a target's
  chat for 1 hour. Tiers require distinct profiles, daily caps
  and dedupe raise the cost, mutes expire automatically, and
  games are never blocked — accepted friendly-play trade-off.
- **RTDB region** asia-southeast1 latency and Firebase Spark
  quotas bound scale; turn-based play stays viable.
