'use strict';
/**
 * ratelimit.js — per-uid sliding-window rate limiter (in memory).
 *
 * Best-effort abuse control per warm function instance: it caps how fast
 * one authenticated uid can fire intents, so a scripted client cannot
 * hammer roll/move/tick. It is not a security boundary by itself — the
 * game service re-validates every intent regardless — and it resets when
 * the instance recycles, which is acceptable for this purpose.
 *
 * Milestone 1: sensitive buckets (create/quick/chat/reclaim) are ALSO
 * keyed by a hash of the client IP (first x-forwarded-for hop), so
 * rotating anonymous uids from one address still hits a limit. IPs are
 * never stored raw. A distributed store (Redis) remains deferred: no
 * account exists (see docs/ROADMAP-3.0.md).
 */

const crypto = require('crypto');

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

/**
 * First hop of x-forwarded-for (the original client as seen by the
 * platform proxy), or x-real-ip, or null. Bounded length; the value is
 * only ever hashed before use as a bucket key.
 */
function clientIpFromHeaders(headers) {
  if (!headers || typeof headers !== 'object') return null;
  const forwarded = headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const first = forwarded.split(',')[0].trim();
    if (first && first.length <= 64) return first;
  }
  const real = headers['x-real-ip'];
  if (typeof real === 'string' && real.trim() && real.trim().length <= 64) {
    return real.trim();
  }
  return null;
}

function hashIp(ip) {
  return crypto.createHash('sha256').update('ip|' + ip, 'utf8').digest('hex');
}

/**
 * Per-IP bucket check for sensitive actions. Missing IP (local tests,
 * direct calls) is allowed: per-uid limiting still applies, and the
 * platform always sets x-forwarded-for in production.
 */
function allowIp(headers, limit, windowMs, nowMs, bucket) {
  const ip = clientIpFromHeaders(headers);
  if (!ip) return true;
  return allow('ip:' + hashIp(ip), limit, windowMs, nowMs, bucket);
}

/** Test helper: forget all windows. */
function _reset() {
  windows.clear();
}

module.exports = { allow, allowIp, clientIpFromHeaders, hashIp, _reset };
