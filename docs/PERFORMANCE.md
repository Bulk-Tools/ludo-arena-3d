# Performance — quality profiles, FPS meter, render budget

Milestone 3 smoothness is measurement-driven (ChatGPT review cycle 1,
12 Dec 2026). Pure decisions live in `js/core/perf.js` (unit-tested);
`js/board3d.js` and `js/main.js` only feed measurements.

## v3.1.0 — why 3D lagged, and the 2D default (register #22/#23)

Saud reported the browser interface laggy/freezing/slow on his
phone. Ranked diagnosis (ChatGPT review + local audit; logic was
never the bottleneck):

1. **Three.js/GPU + DPR** — many draw calls, soft shadows render
   the scene twice, high DPR multiplies fragment work, shader
   compile hitches; ~1.3 MB module to download/parse/WebGL-init.
2. **Backdrop blur over canvas** — `backdrop-filter: blur()` panels
   force expensive compositing every frame on low-end Android.
3. **Main-thread congestion** — rendering shares the thread with
   RTDB snapshots, chat, HUD and timers; per-frame allocations/GC.
4. **Firebase listener work per callback** — every snapshot could
   repaint HUD/chat/board even when nothing visible changed.
5. **1.5 s tick** — unconditional server tick + bot evaluation.
6. **DOM allocations** — dice pips/player cards/chat rebuilt on
   unchanged facts.
7. **Network** — separate from frame lag; handled by instant local
   dice feedback that settles on the authoritative value.

Architecture (hybrid **SVG board + DOM UI**, chosen over Canvas:
crisp at any DPR, tokens individually diff-updatable, semantics
preserved; no real-device Canvas-vs-SVG measurement existed to
justify Canvas): static SVG board built once, 16 reused token
groups updated only when their transform/highlight actually
changes, CSS transform/opacity pulses, rAF only during token/dice/
confetti animation — **no idle loop**. No Three.js/WebGL in the
default path; switching 3D→2D disposes the renderer and releases
the WebGL context (no hidden canvas). Animation is presentation
only; authority stays server/local-engine snapshots. Diff rules:
identical room snapshots never reach UI, chat snapshots never
repaint pawns/HUD, heartbeat never rerenders UI, tick fires only
when needed (pass/forfeit, deadline, absent seat/host, 15 s safety
in a live room). FPS meter works in 2D (idle 2D reads display
rate, not draw cost).

**A16 budgets:** median frame ≤12 ms, p95 ≤16.7 ms, long frames
~0, tap feedback <100 ms, no idle loop. Enforced by architecture +
static tests; real smoothness proof remains Saud's Galaxy A16.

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

## Local-first animation (v3.2.0)

- Dice/piece animation is local rAF from `js/core/anim-core.js`
  timing/pose maths; network latency never gates a frame. Dice
  tumble ~780 ms + 260 ms settle, transform/opacity only; piece
  hops ~210 ms/square scaled by distance, capture flight 560 ms.
- Intents write to IndexedDB first (`js/core/local-store.js`)
  and sync in the background with backoff; snapshot saves are
  keyed by moveSeq/diceSeq so unchanged snapshots never rewrite.
- Opponent animation queue speeds up (×1.35/×1.7/×2.2) when
  behind instead of teleporting; snap only for hidden tabs.
