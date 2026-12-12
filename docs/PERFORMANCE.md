# Performance — quality profiles, FPS meter, render budget

Milestone 3 smoothness is measurement-driven (ChatGPT review cycle 1,
12 Dec 2026). Pure decisions live in `js/core/perf.js` (unit-tested);
`js/board3d.js` and `js/main.js` only feed measurements.

## Graphics quality profiles

Settings → Quality: **Auto / Low / Balanced / High**. Balanced is the
default budget. Auto picks from device signals
(`hardwareConcurrency`, `deviceMemory`, DPR, screen width,
data-saver / connection type) conservatively: unknown = Balanced,
High only on clearly strong desktop-class hardware, Low for
data-saver, 2G, ≤2 cores or ≤2 GiB. Whatever the setting, sustained
<45 FPS in game steps the *effective* profile down
(High → Balanced → Low) so play stays smooth; re-applying the
Settings quality resets to the chosen profile.

| Profile  | DPR cap (phone / desktop) | Shadows | Shadow map (phone / desktop) |
|----------|---------------------------|---------|------------------------------|
| Low      | 1 / 1                     | off     | —                            |
| Balanced | 1.5 / 1.75                | soft    | 1024 / 2048                  |
| High     | 2 / 2                     | soft    | 2048 / 2048                  |

Antialiasing is fixed at renderer creation (WebGL cannot change it
live); profiles trade resolution + shadows, the two dominant costs
on low-end Android.

## FPS meter (Settings → Show FPS meter)

Shows FPS + median frame time + p95 frame time + long-frame count
(>50 ms) over the last 240 frames, updated twice a second. Average
FPS alone hides freezes; median/p95/long make a reading from a real
phone (e.g. Galaxy A16) meaningful: smooth = median ≈16.7 ms,
p95 close to it, long frames near zero.

## Render budget

- Game/room (`full`): every frame while anything moves.
- Play menu (`lobby`): ~30 FPS cap, paused while scrolling.
- Social/Compete/Me (`covered`): ~15 FPS cap.
- Hidden tab: no rendering.
- **On-demand:** with reduced motion on and a provably static scene
  (no tweens/queue, confetti, glow pulses, camera sway/drag,
  turn-glow pulse) and no dirty change, frames are skipped —
  identical pixels, zero GPU work. Every mutator (pieces, dice,
  highlights, turn glow, resize, quality, camera input) marks the
  scene dirty, so a skipped frame can never go stale. Without
  reduced motion the board keeps rendering, because sway/pulse are
  time-based animations.

## Budgets (v3.0.0)

- Frame: 60 FPS target in game on a mid phone; p95 frame time
  ≤33 ms before quality auto-degrades (Low/Balanced/High profiles,
  FPS meter shows median/p95/long frames).
- Payloads: API body ≤8192 chars; replay ≤1000 events; history
  ≤50 online / ≤20 offline entries; client-error log ≤100.
- Lists: `content-visibility: auto` on room/friend/leaderboard/
  chat/history rows; board throttles behind menus (render budget
  above); replay viewer renders one board state per step, no
  extra network beyond one `replay-get`.
- Honest limit: budgets are enforced by caps + static tests;
  real-device fps remains Saud's A16 proof.
