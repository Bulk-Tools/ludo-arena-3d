# Menu map — Milestone 3 (v2.3.0) + Milestone 4 offline (v2.4.0)

Saud's order (12 Dec 14:31/14:33 PKT, register #14/#16): no more
"garbaging everything on the screen" — a realistic main menu like
commercial Ludo games, everything under menus, categorized per human
psychology, mobile-first, game screen primary.

## Structure

Bottom navigation on phone (thumb zone), side rail on PC (≥900px).
Four categories, one panel visible at a time, every feature ≤2 taps:

| Menu | Contents (≤2 taps) |
|---|---|
| **Play** (کھیلیں) | Quick Match (the one primary action) + 2v2 team-match toggle under it, Create Room → sheet (room name, game options incl. 2v2 Team Mode, create), Play Offline → sheet (vs Computer tab: colour + full options incl. 2v2 + start; Pass and Play tab: seat names/types + options incl. 2v2 (bots fill empty seats) + start; Resume saved game when present), Rejoin a game, Live rooms (Join / Watch spectate), your name |
| **Social** (دوست) | Friends (list, add by code, invites, DMs, block), Lobby chat |
| **Compete** (مقابلہ) | Leaderboard (all-time / weekly / rating), Match history (Watch replay → viewer), local Stats |
| **Me** (میں) | Profile (avatar, flag, level/XP, rating, achievements, streak, friend code), Settings, How to Play, Privacy, Fair Play |

Top bar (always, incl. in game): online count, sound, language,
How to Play, fullscreen, Settings, name. The main nav is lobby-only:
in a room/game it hides so board + dice + chat pill stay primary.

Play screen primary choices: 4 (Quick Match, Create Room,
Play Offline, Rejoin) — asserted ≤5 by tests. Offline mode choice
(vs Computer / Pass and Play) is the 2nd tap inside the sheet.

Desktop Play (round-5 check): Quick Match is the one dominant
primary action (large gold button, first in the start panel);
Create/Offline/Rejoin are ghost choices under it. Live rooms /
featured games sit beside the start panel as a secondary column —
they do not compete with the primary action, so no change was made.

## Reachability checklist (no feature lost vs v2.2.2)

Every v2.2.2 lobby feature and its new path; the M3 test asserts each
element id exists inside its mapped `data-menu-panel`:

- Play: `btn-quick`, `btn-open-create`→`create-sheet`
  (`room-name-input`, `btn-create`, `room-options`), `btn-open-vs`→
  `vs-sheet` (Offline: `btn-mode-vs`/`btn-mode-pass`,
  `vs-mode-panel` with `color-picker`, full vs options,
  `btn-vs-computer`; `pass-mode-panel` with `pass-type-0..3`,
  `pass-name-0..3`, full pass options, `btn-pass-play`;
  `resume-card`/`btn-resume-offline`/`btn-discard-save`),
  `btn-rejoin-open`, `rooms-list`, `rooms-count`,
  `lobby-name-input`, `online-note`
- Social: `friends-list`, `friend-code-input`, `btn-add-friend`,
  `lobby-chat-lines`, `lobby-chat-input`, `btn-lobby-chat-send`
- Compete: `leaderboard-list` (+ `.lb-tab` ×3), `match-history`
  (online profile history + offline on-device history, Watch replay),
  `local-stats`. Replay viewer overlay: restart/back/play/forward,
  speed, seek, copy link; also from winner overlay (Watch replay /
  Copy replay link) and `?replay=<id>` deep link (no name needed)
- Me: `profile-card`, `[data-open-modal]` ×4 (settings/howto/
  privacy/fairplay — same modals as the top bar / footer)
- Footer (all menus): `app-version`, `btn-privacy`, `btn-fairplay`

Pass-and-play joined Play in Milestone 4 (v2.4.0, inside the Offline
sheet); tournaments/clubs stay Phase 2. Nothing was removed to make
room for the menu.

## Smoothness budget (60fps, Galaxy A16 class)

Diagnosed jank sources and fixes:

1. **3D canvas rendering behind the scrolling lobby** — board render
   modes (`js/board3d.js`): `full` in room/game, ~30fps cap on the
   Play menu, ~15fps behind Social/Compete/Me, and **paused while
   the lobby scrolls** (passive scroll listener, resumes 160ms after
   scroll ends) so scrolling gets the whole frame budget.
2. **Backdrop-filter blur over a moving canvas** — capped to 4px on
   phones (was 10–14px) with near-opaque panels: same look, far
   less GPU per scrolled pixel.
3. **DPR** — auto cap 1.5 on phones / 1.75 desktop (was 1.75/2);
   quality High still allows 2, Low forces 1 + no shadows; the FPS
   degradation monitor (full mode only) still steps down under load.
4. **Repaint animations** — online-dot and turn-glow pulses are now
   transform/opacity only (box-shadow keyframes repainted every
   frame); all other keyframes already were.
5. **Long lists** — `content-visibility: auto` on room cards,
   friend/leaderboard rows and chat lines.
6. **Proof** — Settings → "Show FPS meter" overlay (UI frame rate,
   updated 2×/s) so smoothness is measurable on the player's phone.

Honest limit: real-device fps/scroll feel and menu look need Saud's
A16 + browser play-test after push (loop rule #11); geometry, caps
and wiring are static-tested here.
