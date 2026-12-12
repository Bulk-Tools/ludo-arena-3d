'use strict';
/**
 * auth.js — identity for the server-authoritative API.
 *
 * Two jobs, both via Firebase Auth REST (no SDK, no dependencies):
 *  1. verifyPlayer(req): prove who the caller is. The client sends its
 *     Firebase Anonymous Auth ID token; we ask Google to look it up and
 *     trust ONLY the returned uid. Nothing else in the request (names,
 *     seat claims, scores) is ever trusted for identity.
 *  2. serverToken(): sign in as the dedicated server Email/Password user
 *     whose uid is the only one RTDB rules allow to write rooms/.
 *
 * Secrets come only from environment variables. They are never logged,
 * never returned to clients, and never embedded in error messages.
 */

const IDENTITY_BASE = 'https://identitytoolkit.googleapis.com/v1';
const PLAYER_CACHE_MS = 5 * 60 * 1000;
const PLAYER_CACHE_MAX = 1000;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** token -> { uid, expiresAt } */
const playerCache = new Map();

/** Cached server session: { token, expiresAt } plus in-flight promise. */
let serverSession = null;
let serverSessionPromise = null;

function env(name) {
  const value = process.env[name];
  if (!value) {
    // Name only — never the value (there is none) or any other env data.
    throw new Error('Missing required environment variable: ' + name);
  }
  return value;
}

function unauthorized(message) {
  const err = new Error(message || 'Unauthorized');
  err.status = 401;
  return err;
}

async function postJson(url, payload) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  let data = null;
  try {
    data = await res.json();
  } catch (parseErr) {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

/**
 * Verify the caller's Firebase ID token and return their uid.
 * Throws an Error with .status === 401 for any missing/invalid token.
 * Successful lookups are cached for 5 minutes (tokens themselves live
 * about an hour; the cache only skips repeat lookups within a warm
 * function instance).
 */
async function verifyPlayer(req) {
  const header =
    req && req.headers
      ? req.headers.authorization || req.headers.Authorization
      : null;
  if (typeof header !== 'string') throw unauthorized('Missing bearer token');
  const match = /^Bearer\s+([A-Za-z0-9._-]+)$/.exec(header.trim());
  if (!match) throw unauthorized('Missing bearer token');
  const idToken = match[1];
  if (idToken.length > 8192) throw unauthorized('Invalid token');

  const now = Date.now();
  const cached = playerCache.get(idToken);
  if (cached && cached.expiresAt > now) return cached.uid;
  if (cached) playerCache.delete(idToken);

  const apiKey = env('FIREBASE_API_KEY');
  let result;
  try {
    result = await postJson(
      IDENTITY_BASE + '/accounts:lookup?key=' + encodeURIComponent(apiKey),
      { idToken }
    );
  } catch (networkErr) {
    // Do not leak upstream details; treat as an auth failure to retry.
    throw unauthorized('Token verification failed');
  }
  const users = result.data && result.data.users;
  const uid =
    result.ok && Array.isArray(users) && users[0] ? users[0].localId : null;
  if (typeof uid !== 'string' || uid.length === 0) {
    throw unauthorized('Invalid token');
  }

  if (playerCache.size >= PLAYER_CACHE_MAX) {
    for (const [token, entry] of playerCache) {
      if (entry.expiresAt <= now) playerCache.delete(token);
    }
    if (playerCache.size >= PLAYER_CACHE_MAX) playerCache.clear();
  }
  playerCache.set(idToken, { uid, expiresAt: now + PLAYER_CACHE_MS });
  return uid;
}

/**
 * ID token for the dedicated server user, cached until 5 minutes before
 * expiry. Concurrent callers share one sign-in request.
 */
async function serverToken() {
  const now = Date.now();
  if (serverSession && serverSession.expiresAt > now) {
    return serverSession.token;
  }
  if (serverSessionPromise) return serverSessionPromise;

  serverSessionPromise = (async () => {
    const apiKey = env('FIREBASE_API_KEY');
    const email = env('SERVER_EMAIL');
    const password = env('SERVER_PASSWORD');
    const result = await postJson(
      IDENTITY_BASE +
        '/accounts:signInWithPassword?key=' +
        encodeURIComponent(apiKey),
      { email, password, returnSecureToken: true }
    );
    const token = result.data && result.data.idToken;
    if (!result.ok || typeof token !== 'string' || token.length === 0) {
      throw new Error(
        'Server sign-in failed (HTTP ' + result.status + ')'
      );
    }
    const expiresInSec = Number(result.data.expiresIn) || 3600;
    const lifetimeMs = Math.max(
      0,
      expiresInSec * 1000 - TOKEN_REFRESH_MARGIN_MS
    );
    serverSession = { token, expiresAt: Date.now() + lifetimeMs };
    return token;
  })();

  try {
    return await serverSessionPromise;
  } finally {
    serverSessionPromise = null;
  }
}

module.exports = { verifyPlayer, serverToken };
