# Ludo Arena 3D — Error Code Catalogue

Every API failure body is structured: `{ ok: false, error, code }`.
`error` is a human-readable English string (kept for compatibility and
logs); `code` is the stable machine-readable reason clients branch on.
The web client maps user-facing codes to localised messages in all 9
languages (`ERROR_MESSAGE_KEYS` in `js/main.js`); unmapped codes fall
back to the server `error` text, then to a localised generic message.

Source of truth: `api/_lib/game-service.js` (`MESSAGE_CODES` +
per-status defaults), `api/action.js` (dispatcher), `js/net.js`
(client-side codes). `tests/reliability.test.js` asserts every code
below is catalogued here.

## Dispatcher errors (`api/action.js`)

| HTTP | code | Meaning | Client behaviour |
| --- | --- | --- | --- |
| 405 | `method_not_allowed` | Non-POST request to `/api/*` | Bug/config error; not shown to players |
| 404 | `unknown_action` | Action name not in the ACTIONS table | Bug/config error; not shown to players |
| 413 | `payload_too_large` | Body over the 8 KB cap | Intent refused; nothing applied |
| 400 | `invalid_json` | Body is not a JSON object | Intent refused; nothing applied |
| 429 | `rate_limited` | Per-uid or per-IP bucket exhausted (10 s window) | Localised "too many tries"; idempotent intents retry with backoff |
| 401 | `unauthorized` | Firebase ID token missing/invalid | Localised "session expired"; reload re-auths anonymously |
| 500 | `server_error` | Unexpected server failure (logged server-side) | Localised "server problem"; idempotent intents retry |

## Generic per-status codes (fallback when no specific code applies)

| HTTP | code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Malformed/invalid payload fields |
| 401 | `unauthorized` | Not authenticated |
| 403 | `forbidden` | Authenticated but not allowed (generic) |
| 404 | `not_found` | Target does not exist (generic) |
| 409 | `conflict` | State conflict (generic) |
| 413 | `payload_too_large` | Body too large |
| 429 | `rate_limited` | Rate limit (generic) |
| 500 | `server_error` | Server failure (generic) |

## Specific game codes (`MESSAGE_CODES`)

| HTTP | code | Server message | Localised client message |
| --- | --- | --- | --- |
| 404 | `room_not_found` | Room not found | Yes (`errRoomNotFound`) |
| 403 | `not_your_turn` | Not your turn / Not that seat's turn | Yes (`errNotYourTurn`) |
| 403 | `forbidden` | Cannot act for another player; Only a seated player can drive a bot; Only the host can drive a bot right now | Generic fallback |
| 403 | `host_only` | Host only | Yes (`errHostOnly`) |
| 400 | `illegal_move` | Illegal move | Yes (`errIllegalMove`) |
| 409 | `stale_move` | Stale move, state has moved on | Yes (`errStaleMove`) |
| 409 | `dice_already_rolled` | Dice already rolled | Yes (`errDiceRolled`) |
| 409 | `roll_first` | Roll first | Yes (`errRollFirst`) |
| 409 | `game_not_playing` | Game is not playing | Yes (`errGameNotPlaying`) |
| 409 | `game_finished` | Game is finished | Yes (`errGameFinished`) |
| 409 | `game_already_started` | Game already started | Server text |
| 409 | `game_not_finished` | Game is not finished | Server text |
| 409 | `need_two_players` | Need at least 2 players | Yes (`needTwoPlayers`) |
| 409 | `need_four_players` | Need 4 players for 2v2 | Yes (`needFourPlayers`) |
| 409 | `seat_taken` | Seat is taken | Yes (`errSeatTaken`) |
| 409 | `turn_seat_empty` | Turn seat is empty | Server text |
| 400/403 | `invalid_rejoin_code` | Invalid rejoin code / Rejoin code needed / That rejoin code does not match this room | Yes (`errRejoinCode`). Deliberately generic: wrong code, expired seat and deleted room are indistinguishable |
| 400 | `invalid_room_code` | Invalid room code | Server text |
| 400 | `invalid_name` | Invalid name | Server text |
| 403 | `invalid_profile` | Invalid profile | Server text |
| 403 | `join_to_chat` | Join the room to chat | Server text |
| 403 | `muted` | The host muted you in this room | Server text |
| 429 | `rate_limited` | Slow mode: wait a few seconds / Too many reports today | Yes (`errSlowMode` via `slow_mode` mapping where sent; generic `errRateLimited`) |
| 404 | `invite_expired` | Invite expired (incl. blocked sender — generic) | Yes (`inviteExpired`) |
| 404 | `replay_not_found` | Replay id malformed/unknown (generic, no enumeration) | Yes (`errReplayNotFound`) |
| 410 | `replay_expired` | Replay older than 90 days; deleted on access | Yes (`errReplayExpired`) |
| 403 | `chat_muted` | Chat is muted for a while (body carries `muteUntil`) | Yes (`errChatMuted`) |
| 403 | `blocked_room` | This room is not available (block relationship — generic, direction never revealed) | Yes (`errBlockedRoom`) |
| 409 | `friend_list_full` | Friend list is full (200) | Yes (`errFriendListFull`) |
| 409 | `block_list_full` | Block list is full (200) | Yes (`errBlockListFull`) |
| 429 | `invite_limit` | Too many invites (inbox 20 / per-sender 3) | Yes (`errInviteLimit`) |
| 404 | `player_not_found` | Player not found / Profile not found / No player with that code | Server text |
| 404 | `recovery_not_found` | Recovery request not found | Yes (`errRecoveryNotFound`) |
| 403 | `recovery_unavailable` | Seat is not available for recovery | Yes (`errRecoveryUnavailable`). Generic: active seat, bot seat, wrong name/profile all look the same |
| 403 | `recovery_pending` | Recovery not approved yet | Yes (`errRecoveryPending`) |
| 403 | `recovery_declined` | Recovery was declined | Yes (`errRecoveryDeclined`) |

## Idempotency / reclaim codes

| HTTP | code | Meaning |
| --- | --- | --- |
| 409 | `idempotency_conflict` | Same idempotency key reused for a different request (client bug). The original result stands; nothing re-applied |
| 429 | `reclaim_rate_limited` | Too many failed reclaim attempts (per-uid 5/10 min, room-global soft 20, hard 100). Correct code still works below the hard limit |

## Client-side codes (`js/net.js`)

| code | Meaning | Localised client message |
| --- | --- | --- |
| `network_error` | Fetch failed at network level (offline, DNS, connection reset); `lastErrorStatus` is 0 | Yes (`errNetwork`). Idempotent intents retry with exponential backoff + jitter (max 2 retries) |

## Rules for adding codes

1. Add the message → code mapping in `MESSAGE_CODES` (or an explicit
   `code` argument to `fail()`), never reuse a code for a new meaning.
2. Catalogue it here in the same change.
3. If players can hit it, add a localised message key × 9 languages
   and map it in `ERROR_MESSAGE_KEYS` (`js/main.js`).
4. Never leak existence through codes: reclaim failures stay generic
   (`invalid_rejoin_code`) whether the room, seat or code is wrong.
