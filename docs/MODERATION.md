# Moderation Runbook — Ludo Arena 3D

Milestone 7 (v2.9.0). Text chat only (voice cancelled by Saud).
Everything here is server-side: clients send intents, the server
decides. No client can mute, unmute or read the report queue.

## Report flow

1. Any profile holder reports a player from the leaderboard, lobby
   chat, friends list or room chat. Reason categories:
   `abuse | cheating | spam | other` (`REPORT_REASONS`).
2. The report lands in the **server-only** queue `reports/{id}`
   (`{ fromPid, targetId, reason, roomId?, ts, status: 'new' }`).
   RTDB rules: only the server uid can read/write `reports/`.
3. Reporter feedback is immediate and honest: "Report sent", or
   "Report sent — action was taken" when the report trips an
   auto-mute tier. Tier details are never revealed.
4. Guards: target required and must exist, no self-reports, same
   reporter + target deduped for 24 h (no double counting),
   reporter cap 10 reports/day, endpoint rate limits per uid + IP.

## Auto chat-mute tiers

Distinct reporters inside a rolling 7-day window
(`secrets/moderation/targets/{pid}`, reporter identity stored
hashed, never raw):

| Distinct reporters (7 days) | Chat mute |
| --- | --- |
| 3 | 1 hour |
| 5 | 24 hours |
| 8 | 7 days |

One angry reporter can never mute anyone — the count is distinct
profiles. A muted profile cannot lobby-chat, room-chat (as a seated
profile) or send DMs until expiry; the error is `chat_muted` with
`muteUntil` in the body, localised in all 9 languages. Games
themselves are never blocked by a chat mute.

## Appeal

There is no support inbox in the game today, so the honest appeal
path is expiry: every mute ends automatically at the time shown,
and the Fair Play copy says so in all 9 languages. A host unmuting
in their room does **not** lift a global auto-mute. If Saud adds a
contact channel later, appeals should check the queue record
(reason, room, timestamps) before lifting anything manually in
`secrets/moderation/targets/{pid}` (`muteUntil: 0`).

## Reviewing the queue (operator)

- Firebase console → Realtime Database → `reports/` (sign in with
  the project owner account; the node is invisible to players).
- Each record: `fromPid`, `targetId`, `reason`, optional `roomId`,
  `ts`, `status: 'new'`. Set `status` to `reviewed` after looking;
  delete records older than 90 days.
- Cross-check `secrets/moderation/targets/{targetId}` for the
  distinct-reporter count and current `muteUntil`.
- Manual action if ever needed: set `muteUntil` in that record
  (epoch ms). Never edit `players/` stats by hand to "punish" —
  ratings are server-recorded from finished games only.

## Block / mute consistency

Blocked means invisible + unreachable, enforced server-side:

- Lobby chat, room chat: blocked senders' messages are hidden.
- DMs and invites: refused in both directions; pending invites
  from a newly blocked sender are deleted.
- Friend add: refused in both directions; blocking removes the
  friendship on both sides.
- Room entry: a profile holder cannot join or spectate a room
  where a seated profile is in a block relationship with them
  (either direction), and Quick Match never seats them together.
  The error is generic (`blocked_room`) — who blocked whom is
  never revealed.
- Profile view: a player who blocked you is "not found".
- Host mute is per-room, per-seat, and separate from block and
  from the global auto-mute.

Honest limits: guests without a profile cannot be block-checked
for room entry (no identity to check); a determined person can
make a new anonymous profile — DM/invite stay friends-only,
friend-add needs the code, lobby chat needs a profile + slow mode
+ auto-mute, and per-IP rate buckets slow rotation down. See
`docs/THREAT-MODEL.md`.

## Spam / flooding caps (all server-side, abuse-tested)

- Lobby chat: profile required, 3 s slow mode, last 50 kept,
  24 h retention, identical-text dedupe 10 min.
- Room chat: 1.2 s slow mode per player+room, last 30 kept,
  deleted with the room.
- DMs: mutual friends only, 1.5 s slow mode, identical-text
  dedupe 10 s, last 50 per conversation, 90-day retention.
- Invites: friends only, 2-minute expiry, one live invite per
  sender+room (re-invite refreshes), max 3 rooms per sender to
  one friend, inbox cap 20, expired/blocked purged on read.
- Friends list cap 200, block list cap 200.
- Endpoint rate limits per uid and per IP on every community
  action (`api/action.js`).
