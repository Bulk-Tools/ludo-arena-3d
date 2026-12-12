# Device matrix — Ludo Arena 3D (Milestone 6)

Breakpoints (CSS): phone ≤760px (bottom nav, chat bottom-sheet),
small phone ≤480px, tablet/laptop >760px, desktop ≥900px (side rail).
Design order: phone portrait → landscape → tablet → PC. Touch targets
≥44px on coarse pointers; safe-area insets honoured; `100dvh` so
mobile browser chrome/keyboard never cuts the game.

| Surface | Verified how | Evidence | Honest gap |
|---|---|---|---|
| Desktop browser (wide) | Browser play-tests rounds 1–7, screenshot-verified | Menu, game, chat, Urdu/Nastaliq, settings live-language, highlight, banner | Test browser is slow (1–2 FPS meter) — scroll smoothness not judgeable there |
| Phone layout (CSS geometry) | Static tests + breakpoint rules (44px targets, dvh, safe-area, bottom nav/sheet) | tests/features + accessibility suites | No real-device rendering by Muse |
| Galaxy A16 (Saud's phone) | Saud's own live feedback each round | Chat-first defect found by Saud, fixed; FPS meter shipped for on-device proof | **Real A16 FPS/scroll/feel = Saud's verdict after each push** |
| Tablet | Breakpoint rules only | Layout falls between phone/desktop rules | Not device-verified |
| RTL (Urdu/Arabic) | Browser play-test (Nastaliq, mirrored rail/nav) + static bidi/dir tests | Round 4–5 screenshots; accessibility suite | Nastaliq clipping at large-text on real phone unverified |
| Screen reader | Semantic board list/buttons, live regions, focus trap — static-tested | tests/accessibility.test.js | No real NVDA/VoiceOver/TalkBack session yet |
| Keyboard only | R/1–4/Enter, focus-visible, skip link, modal trap — static-tested | accessibility suite | Full keyboard-only game not yet played end-to-end in browser |
| Offline/PWA | Logic tests (zero /api calls, SW shell, save migration) | tests/offline + accessibility | Install prompt + offline-after-first-load on real phone unverified |

## Rollback (Vercel)

Production is the Vercel project `ludo-arena-3d` (team neonic-tools),
auto-deployed from `main`. To roll back a bad deploy: Vercel dashboard
→ project → Deployments → previous known-good deployment → ⋯ →
**Promote to Production** (instant, no rebuild). Then fix forward on
`main`; the next push redeploys. Database rules are separate from
deploys — a code rollback never needs a rules change, and structured
log events (v2.6.0) degrade gracefully on older clients (unknown
entries are filtered, legacy strings still render). Service worker is
network-first with an update prompt, so clients pick up the rollback
on next load/refresh.
