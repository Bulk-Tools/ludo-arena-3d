'use strict';
/**
 * ratelimit.js — per-uid sliding-window rate limiter (in memory).
 *
 * Best-effort abuse control per warm function instance: it caps how fast
 * one authenticated uid can fire intents, so a scripted client cannot
 * hammer roll/move/tick. It is not a security boundary by itself — the
 * game service re-validates every intent regardless — and it resets when
 * the instance recycles, which is acceptable for this purpose.
 */

const windows = new Map(); // uid -> number[] of accepted timestamps (ms)
const MAX_TRACKED_UIDS = 5000;

/**
 * allow(uid, limit = 40, windowMs = 10000) -> boolean.
 * Records the attempt only when allowed, so a blocked caller recovers
 * predictably as their accepted calls age out of the window.
 * The optional nowMs parameter exists for deterministic tests.
 */
function allow(uid, limit, windowMs, nowMs, bucket) {
  const max = limit === undefined ? 40 : limit;
  const span = windowMs === undefined ? 10000 : windowMs;
  const now = nowMs === undefined ? Date.now() : nowMs;
  if (typeof uid !== 'string' || uid.length === 0) return false;

  const key = bucket ? uid + '|' + bucket : uid;
  let stamps = windows.get(key);
  if (!stamps) {
    if (windows.size >= MAX_TRACKED_UIDS) prune(now, span);
    stamps = [];
    windows.set(key, stamps);
  }
  const cutoff = now - span;
  let drop = 0;
  while (drop < stamps.length && stamps[drop] <= cutoff) drop++;
  if (drop > 0) stamps.splice(0, drop);

  if (stamps.length >= max) return false;
  stamps.push(now);
  return true;
}

function prune(now, span) {
  for (const [uid, stamps] of windows) {
    const cutoff = now - span;
    let drop = 0;
    while (drop < stamps.length && stamps[drop] <= cutoff) drop++;
    if (drop > 0) stamps.splice(0, drop);
    if (stamps.length === 0) windows.delete(uid);
  }
  // Still full of active uids: drop the oldest entries wholesale rather
  // than grow without bound. Their next call starts a fresh window.
  if (windows.size >= MAX_TRACKED_UIDS) windows.clear();
}

/** Test helper: forget all windows. */
function _reset() {
  windows.clear();
}

module.exports = { allow, _reset };
