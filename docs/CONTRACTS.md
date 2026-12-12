# Ludo Arena 3D — Contracts (v3.0.0, Milestone 10)

The typed contracts between client, server and future offline modes.
If code and this document disagree, the code + tests win and this
document must be fixed in the same change.

## 1. Transport envelope (every `/api/<action>`)

- `POST` only; any other method → `405 method_not_allowed`.
- Header `Authorization: Bearer <Firebase ID token>` (anonymous auth).
  Missing/invalid → `401 unauthorized`. The uid always comes from the
  verified token, never from the body.
- Body: one JSON object, ≤ 8192 chars. Non-object/invalid JSON →
  `400 invalid_json`; oversized → `413 payload_too_large`; unknown
  action → `404 unknown_action` (before any work).
- Success: HTTP 200, `{ ok: true, ... }` (fields per action below).
- Failure: `{ ok: false, error: "<human text>", code: "<stable>" }`.
  Clients branch on `code`/status, never on `error` text.
- `Cache-Control: no-store` on every response. The service worker
  never caches `/api`.

### Error codes

| HTTP | code | meaning |
| --- | --- | --- |
| 400 | `invalid_request` | malformed/invalid field, illegal move |
| 401 | `unauthorized` | ID token missing/invalid |
| 403 | `forbidden` | not host / not seated / not a member / muted / bad profile or rejoin secret |
| 404 | `not_found` | room/profile/invite does not exist (or expired) |
| 409 | `conflict` | state conflict: seat taken, not your turn phase, dice already rolled, stale `moveSeq`, game finished |
| 409 | `idempotency_conflict` | same idempotency key, different request fingerprint |
| 413 | `payload_too_large` | body > 8192 chars |
| 429 | `rate_limited` | rate bucket or reclaim throttle (see §4) |
| 500 | `server_error` | unexpected; safe to retry with same idempotency key |

Specific user-facing codes (`room_not_found`, `not_your_turn`,
`illegal_move`, `stale_move`, `dice_already_rolled`, `roll_first`,
`host_only`, `seat_taken`, `invalid_rejoin_code`, …) refine the
generic rows above; the full catalogue with client behaviour is
`docs/ERRORS.md`. Clients map codes to localised messages × 9
languages and never branch on `error` text.

## 2. Shared types

```ts
type Seat = 0 | 1 | 2 | 3;            // Red, Green, Yellow, Blue
type RoomId = string;                 // 6 chars, unambiguous alphabet
type PlayerId = string;               // 8 chars, profile/friend code
type Options = {
  piecesPerPlayer: 2 | 3 | 4;         // default 4
  turnSeconds: 15 | 30 | 60;          // default 30
  captureBonus: boolean;              // default true
  sixBonus: boolean;                  // default true
  exactFinish: boolean;               // default true (false = bounce-back)
  botDifficulty: 'easy'|'normal'|'hard'; // default 'normal'
  private: boolean;                   // default false (hidden from lobby/quick)
};
type RoleBody = { roomId: RoomId; seat: Seat|null;
                  spectator: boolean; host: boolean };
```

Options are validated strictly by `js/core/game-config.js`
`cleanOptions` (unknown keys or out-of-range values → `400`); they are
immutable once the room is created. Presets: `standard`, `quick`
(2 pieces/15s), `relaxed` (60s, bounce-back), `hardcore` (no bonuses,
hard bots).

Profile-bearing intents carry `{ playerId, profileToken }`; the token
is verified against its salted hash server-side. Client-supplied
stats/rating/XP are always ignored — only the server writes them.

## 3. Actions (31)

Rate = per-uid requests / 10 s sliding window; IP = extra per-IP
bucket (hashed first `x-forwarded-for` hop) where listed.
`idem` = accepts `idempotencyKey` (see §4).

| Action | Rate | IP | Request fields | Success body (besides `ok:true`) |
| --- | --- | --- | --- | --- |
| `create-room` | 6 | 18 | `name`, `roomName?`, `options?`, `playerId?`, `profileToken?` | `RoleBody + { name, rejoinToken?, rejoinCode? }` |
| `join-room` | 40 | – | `roomId`, `name`, `playerId?`, `profileToken?` | `RoleBody + { rejoinToken?, rejoinCode? }` (spectator role when full/playing) |
| `leave-room` | 40 | – | `roomId` | `{ roomId, left, deleted }` |
| `quick-match` | 10 | 30 | `name`, `teamMode?`, `waitMs?`, `playerId?`, `profileToken?` | `RoleBody + { matchQuality: close\|wide\|new-room, band }`, or `{ waiting:true, retryAfterMs, band }` while holding out for a close-rating room (band widens with wait, §10); never joins private rooms; team/solo never mix |
| `set-ready` | 40 | – | `roomId`, `ready:boolean` | `{ roomId, seat, ready }` |
| `add-bot` | 40 | – | `roomId`, `seat` (host only, waiting) | `{ roomId, seat }` |
| `remove-bot` | 40 | – | `roomId`, `seat` (host only, waiting) | `{ roomId, seat }` |
| `start-game` | 40 | – | `roomId`, `idempotencyKey?` (host only) | `{ roomId, status:'playing' }` |
| `roll` | 40 | – | `roomId`, `seat?` (bot-driving only), `idempotencyKey?` | `{ roomId, seat, value:1..6, moveSeq }` |
| `move` | 40 | – | `roomId`, `piece:0..3`, `moveSeq`, `seat?`, `idempotencyKey?` | `{ roomId, seat, piece, from, to, captured:[{seat,piece}], moveSeq, turn, winner:Seat\|null }` |
| `tick` | 120 | – | `roomId` | `{ roomId, acted, deleted }` — drives pass/forfeit/takeover/cleanup; safe for anyone to call |
| `rematch` | 40 | – | `roomId`, `idempotencyKey?` (finished games) | `{ roomId, status:'playing' }` |
| `spectate-join` | 40 | – | `roomId`, `name`, `playerId?`+`profileToken?` (block check) | `RoleBody`; 403 `blocked_room` generic |
| `spectate-leave` | 40 | – | `roomId` | `{ roomId, left }` |
| `chat` | 20 | 60 | `roomId`, exactly one of `text` (1–120 chars) / `emote` (preset) | `{ roomId }` |
| `host-mute` | 20 | – | `roomId`, `seat`, `muted:boolean` (host only) | `{ roomId, seat, muted }` |
| `reclaim-seat` | 10 | 30 | `roomId`, `token?` or `code?` (8 chars), `idempotencyKey?` | `RoleBody + { rejoinToken, rejoinCode }` (rotated) |
| `claim-profile` | 10 | 30 | `name`, `avatar?`, `flag?` (ISO 2-letter), `playerId?`+`profileToken?` to update | `{ playerId, profileToken? (create only), profile }` |
| `friend-add` | 10 | 30 | `playerId`, `profileToken`, `friendCode` | `{ friend:{playerId,name,flag,level} }`; cap 200 both sides (`friend_list_full`) |
| `friend-remove` | 20 | 60 | `playerId`, `profileToken`, `friendId` | `{}`; also deletes their pending invites to you |
| `block-player` | 20 | 60 | `playerId`, `profileToken`, `targetId`, `block?` (default true) | `{ blocked }`; cap 200 (`block_list_full`); purges invites + friendship |
| `invite-friend` | 10 | 30 | `playerId`, `profileToken`, `roomId`, `friendId` (must be friend, sender seated) | `{ inviteId, refreshed? }`; 2-min expiry, dedupe per sender+room, max 3/sender, inbox 20 (`invite_limit`) |
| `list-invites` | 40 | – | `playerId`, `profileToken` | `{ invites:[{inviteId,fromPid,fromName,roomId,ts}] }` |
| `invite-respond` | 20 | 60 | `playerId`, `profileToken`, `inviteId`, `accept` | `{ roomId: RoomId\|null }` |
| `lobby-chat` | 20 | 60 | `playerId`, `profileToken`, `text` (1–200) | `{}`; 3 s slow mode per profile |
| `send-dm` | 20 | 60 | `playerId`, `profileToken`, `friendId`, `text` (1–200); mutual friends only, block-aware | `{}` / `{ deduped:true }`; 1.5 s slow mode, identical dedupe 10 s, cap 50, 90-day retention, auto-mute applies |
| `get-dms` | 30 | 90 | `playerId`, `profileToken`, `friendId` | `{ messages:[{fromPid,name,text,ts}] }` (last 50, ≤90 days) |
| `report-player` | 10 | 30 | `playerId`, `profileToken`, `reason: abuse\|cheating\|spam\|other`, `targetId` (required), `roomId?` | `{ reported:true, duplicate, action:'recorded'\|'chat-restricted' }`; server-only queue, 24 h dedupe, 10/day cap, distinct-reporter mute tiers (docs/MODERATION.md) |
| `set-privacy` | 10 | 30 | `playerId`, `profileToken`, `showFriends?`/`showBlocked?`/`showOnline?` booleans | `{ privacy }` |
| `profile-view` | 30 | 90 | `targetId`, `playerId?`+`profileToken?` | `{ profile }` privacy-enforced: friends only if owner shows, blocked only if owner opted in, online only if owner shows; blocker sees 404 |
| `recovery-request` | 20 | 40 | `roomId`, `seat`, `name`, `playerId?`, `profileToken?` — or `roomId`, `requestId` to poll/claim | `{ requestId, status:'pending', expiresAt }`, `{ status:'pending' }`, or on claim `RoleBody + { rejoinToken, rejoinCode }` |
| `recovery-list` | 40 | – | `roomId` (host only) | `{ requests:[{requestId,seat,name,ts,expiresAt}] }` (no requester uid) |
| `recovery-decide` | 20 | – | `roomId`, `requestId`, `approve:boolean` (host only) | `{ requestId, status:'approved'\|'declined' }` |

Notes:

- `seat` on `roll`/`move` exists only so the host (or, when the host
  is stale, another seated human) can drive a bot seat. It can never
  act for another human seat; the server authorises it per request.
- `moveSeq` is an optimistic-concurrency guard: it must equal the
  room's current `state.moveSeq`, else `409` (stale state).
- Rejoin `rejoinToken`/`rejoinCode` are returned once per
  create/join/reclaim and stored only as salted hashes in the
  server-only `secrets/` node; they never appear in the room payload.
- Chat role tags are server-derived: any `role`/`seat`/`host` fields
  in a `chat` payload are ignored (tested).

## 4. Idempotency + throttling semantics

- `roll`, `move`, `start-game`, `rematch`, `reclaim-seat` accept
  `idempotencyKey` (client-generated per attempt, reused on retry).
  The server stores a bounded record per room (≤32, 10-min TTL):
  `sha256(uid|action|key)` → request fingerprint + original result.
  A duplicate returns the original body plus `idempotentReplay:true`
  without re-applying; same key with a different fingerprint → `409
  idempotency_conflict`. Malformed key → `400`.
- Rate buckets are in-memory sliding windows (per serverless
  instance); distributed limiting is deferred (no account — Roadmap
  Milestone 9). Reclaim throttling is persistent in
  `secrets/reclaimAttempts` (hashed uids, 10-min window): 5
  failures/uid+room blocks that uid; room-global soft limit turns
  wrong codes into `429` while the correct code still works;
  extreme-flood hard limit. Design: an attacker cannot spend the
  owner's allowance (owner returns on a new uid).

## 5. State schema (Firebase RTDB)

```
presence/{uid}     { name, ts, pid? }        public read, own-uid write (validated)
rooms/{roomId}     Room (below)              public read, server-uid write only
players/{playerId} Profile (below)           public read, server-uid write only
lobbyChat          { messages: [LobbyMsg] }  public read, server-uid write only
secrets/…          rejoin/profile hashes, reclaim attempts,
                   recovery requests, integrity history   server-only read+write
invites/{pid}/…    pending invites           server-only read+write
dms/{pidA_pidB}    { messages: [DmMsg] }     server-only read+write
reports/{id}       { fromPid, targetId, reason, roomId?, ts } server-only
```

```ts
type Room = {
  name: string; host: uid|null; options: Options;
  status: 'waiting'|'playing'|'finished';
  createdAt: number; startedAt: number|null;
  seats: { 0..3: SeatState|null };           // stored as numeric-key object
  spectators: { [uid]: { name, ts } };
  state: GameState|null;
  chat: ChatMsg[];                            // last 30
  log: string[];                              // last 30, no consecutive dupes
  muted: { [uid]: true };
  resultRecorded: boolean;
  resultSummary: { [seat]: { xpGain, ratingDelta, ranked, achievements[] } }|null;
  idem: { [sha256]: { fingerprint, result, expiresAt } };
};
type SeatState = { uid, name, bot:boolean, ready:boolean,
                   pid?, flag?, level?, rating? };
type GameState = {
  turn: Seat;
  dice: { value:1..6, by:uid, seq, ts }|null; // null = awaiting roll
  pieces: number[4][piecesPerPlayer];         // encoding below
  stats: { captures:number[4], sixes:number[4], forfeits:number[4] };
  moveSeq: number;                            // increments per applied move
  winner: Seat|null;                          // absent in RTDB until set
  winningTeam: 0|1|null;                      // 2v2 only (options.teamMode);
                                              // winner = final mover's seat
  lastMove: { seat, piece, from, to, captured:[{seat,piece}], ts,
              controllerSeat?, forfeit?, pass?, auto? }|null;
                                              // seat = piece owner (effective
                                              // seat); controllerSeat = turn
                                              // seat when it differs (2v2
                                              // finished-seat control)
  sixStreak: number;
};
type ChatMsg = {
  id: string;            // 16-hex stable id (dedupe key)
  uid, name: string;
  seat: Seat|null;
  role: 'player'|'spectator';   // server-derived at send time
  host: boolean;                // server-derived at send time
  team?: 0|1;                   // 2v2 only, server-derived from seat
  text?: string; emote?: string;  // exactly one
  ts: number;
};
type LobbyMsg = { id, pid, name, flag, level, text, ts };  // last 50
type Profile = {
  name, avatar, flag, xp, level, rating,          // rating 100..4000, start 1000
  stats: { played, won, captures, sixes, teamPlayed, teamWon,
           winStreak, bestWinStreak },
  season: { key:'YYYY-MM', wins, played, rating },
  ranked: { games, opponents },   // counts only; history is secret
  weekly: { week, wins }, streak, lastPlayedDay,
  achievements: string[], friends: {[pid]:true},
  blocked: {[pid]:true}, createdAt, lastSeen
};
```

RTDB quirks every reader must handle (normalisation lives in
`api/_lib/game-service.js` + `js/net.js`): null fields are dropped
(`winner` is `undefined` until someone wins); numeric-keyed nodes may
return as arrays; chat `role` is re-validated on read (`player` only
with a seat) so stored data can never fake a tag.

### Piece encoding + board geometry

- `-1` base · `0..50` main track relative to own start ·
  `51..55` home column · `56` finished.
- Start offsets: Red 0, Green 13, Yellow 26, Blue 39.
  Absolute square = `(offset[seat] + pos) % 52` (track positions only).
- Safe absolute squares: `0, 8, 13, 21, 26, 34, 39, 47`
  (starts + stars): no capture there. Blockades (2+ same colour)
  cannot be captured or passed.
- Single source of truth: `js/ludo-rules.js` (shared client+server).

## 6. Transport interface (client)

`js/transport/transport.js` defines the session contract the UI talks
to; `js/main.js` never touches Firebase or `/api` directly.

- Required methods (`SESSION_METHODS`): `setName`, `joinPresence`,
  `leavePresence`, `onOnline`, `onlineCount`, `listRooms`,
  `createRoom`, `quickMatch`, `joinRoom`, `spectateRoom`, `leaveRoom`,
  `onRoom`, `room`, `role`, `setReady`, `addBot`, `removeBot`,
  `startGame`, `rematch`, `roll`, `move`, `destroy`.
- Optional (`OPTIONAL_METHODS`, feature-detected): `intent`,
  `onConnection`, `reclaimSeat`, `chat`, `hostMute`.
- Intents are async and resolve result objects (`{ok:true,...}` or
  `{ok:false,error,code}`); they do not throw for game-level refusals.
- State arrives via `onRoom(snapshot)` / `onOnline(count)` callbacks
  with normalised snapshots in the §5 shapes. Rendering from a
  snapshot must be idempotent (chat deduped by `id`).
- Implementations: `online-transport.js` (server-authoritative,
  wraps `js/net.js`), `local-transport.js` (vs-computer on-device).
  Pass-and-play (Milestone 4) implements the same contract.
- `assertTransport(session)` is the fail-closed structural check
  (never throws; returns `{ok:false, missing:[...]}`).

## 7. Shared pure modules (single source of truth)

| Module | Used by | Contents |
| --- | --- | --- |
| `js/ludo-rules.js` | client, server, bot, tests | legal moves, captures, safe squares, bonuses, winner |
| `js/bot.js` | client, server | bot move choice (easy/normal/hard) |
| `js/core/game-config.js` | client, server | options defaults/validation/presets, emotes, avatars, report reasons |
| `js/core/validation.js` | client, server | payload validators, name/chat cleaning, profanity filter |
| `js/core/dice-orientation.js` | client, tests | die face values + settle quaternion mapping |
| `js/services/error-manager.js` | client | central error log/toast/resync triggers |

No rule logic may be reimplemented outside `js/ludo-rules.js`
(capture/safe-square/bonus checks in UI or service code are defects).

## 8. Room lifecycle cleanup (Milestone 5)

Cleanup runs inside `tick` (any authenticated caller; clients in a
room tick every 1.5 s). Deleting a room also removes its server-only
secrets (`secrets/rooms`, `secrets/reclaimAttempts`,
`secrets/idempotency` for that room).

| Room state | Rule |
| --- | --- |
| waiting, no seated human present | deleted 5 min after creation |
| waiting, someone present | hard cap: deleted 12 h after creation |
| playing, no seated human present, no fresh spectator, no activity (last move/dice/chat) for 30 min | deleted (stuck-room sweep; judged on pre-tick activity so auto-act cannot keep a dead room alive) |
| playing, anyone present or recently active | kept — rejoin/reclaim window |
| finished | deleted 30 min after the last move |

Presence freshness: heartbeat every 5 s; host "away" after 15 s;
bot takeover after 60 s absent; presence counts as present for
90 s. A returning player's own tick reclaims their taken-over seat
before any sweep can fire (their presence is fresh by definition).

## 9. Latency instrumentation (Milestone 5)

No ping endpoint and no extra traffic: the online session times the
fetch round-trip of EXISTING intents (the 1.5 s room `tick`, plus
roll/move/chat/…) and keeps the last 30 samples
(`session.latency` / `session.latencySamples()` in `js/net.js`).
Reported: last, median, p95, sample count. Quality label from the
median: **good ≤ 250 ms, fair ≤ 700 ms, poor > 700 ms** (turn-based
play remains usable well past "fair"; the label is diagnostic only).
Settings → Connection shows median + quality + p95, localised × 9.


## 10. Rating, seasons, anti-farming, matchmaking (Milestone 8, v2.8.0)

Maths lives in shared `js/core/progression.js` (client + server).

- **Rating**: Elo K=32, bounded [100, 4000], start 1000. Solo winner
  gains `gain`, losers share `-gain`; 2v2 each teammate `+gain`, each
  opponent `-gain` — zero-sum before the bound clamp. Property-tested.
- **Ranked only profile-vs-profile**: bot-only or guest-only opposition
  earns XP/stats/achievements but **no rating**. A seat under bot
  takeover does not count as a ranked participant.
- **Repeat-opponent diminishing returns**: same opponent set again
  within 24 h scales the transfer ×1 → ×0.5 → ×0.25 → ×0.1 (game
  factor = smallest participant factor, keeping it symmetric).
- **Leaderboard integrity**: rating tab requires ≥3 ranked games and
  ≥3 distinct ranked opponents. Opponent history + suspicious-pattern
  flags (8+ wins vs same set/24 h; ≥90% over ≥20 games/7 d vs ≤2 sets)
  live only in `secrets/integrity/{pid}` — never public, never an
  accusation shown to players.
- **Seasons**: calendar month (UTC). Season record `{key, wins,
  played, rating}`; season leaderboard counts current season only.
  Rollover soft-resets career rating halfway toward 1000 per elapsed
  season (max 3 steps) on the next recorded game / profile update.
- **Matchmaking**: rating band ±100 widening +100 per 5 s waited
  (cap ±1000). While only far rooms exist and wait < 15 s, the server
  answers `{waiting:true}` and the client retries; afterwards it joins
  the nearest room (`matchQuality:'wide'`) or creates one
  (`'new-room'`), and the UI explains. Team/solo separation absolute.
- **Host-approve recovery**: implemented with the bounds in
  `recoveryRequest` (taken-over human seat only, exact name, profile
  proof when the seat has one, host-only decide, 5-min expiry, caps,
  claim re-validates, audit event + server-only record).

## Replay / history / ops actions (v3.0.0, 37 actions total)

- `match-history` `{playerId, profileToken}` → `{history}` newest
  first, ≤50 entries `{id, ts, mode, teamMode, won, names, moves,
  winner}`. Profile proof required; expired entries filtered.
- `replay-get` `{replayId}` → `{replay}`. The unguessable id
  (24-char base64url) is the capability: participants get it from
  the finished room/history, anyone with the share link
  (`?replay=<id>`) can watch read-only. No list endpoint; unknown
  id → generic `404 replay_not_found`; older than 90 days →
  `410 replay_expired` and the record is deleted. Participant
  profile ids are stored server-only and never returned.
- Replay schema v1 (`js/core/replay.js`): `{v, id, createdAt,
  startedAt, finishedAt, roomId, mode, options, seats[{name,bot}],
  winner, winningTeam, stats, events[]}`; events ≤1000, compact
  `{q,s,d,p,m,f,t,c,pieces,turn,w,wt}` (seq, turn seat, dice,
  piece/-1 pass, move seat, from/to, captures, resulting piece
  matrix, next turn, winner, winning team). Server records events
  during play under `secrets/history-events/` and builds the replay
  at finish into `secrets/replays/<id>` + per-profile
  `secrets/history-index/<pid>`; raw log deleted after build.
  Offline games build the same schema on-device only (≤20 kept,
  never uploaded, no share link).
- `client-error` `{kind, message, version, lang}` → `{ok}`. Kind
  whitelist; message scrubbed (emails/URLs/long numbers removed,
  ≤200 chars); stored server-only newest 100 with no uid or
  personal data; identical kind+message deduped for 60 s. Clients
  never send it from offline mode.
- `health` `{}` → `{version, time, rooms:{waiting, playing,
  finished, stuck}}`. Counts only, no room ids or player data;
  `stuck` = playing rooms idle >30 min (sweep threshold).
