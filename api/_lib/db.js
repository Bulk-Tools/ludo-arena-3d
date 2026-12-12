'use strict';
/**
 * db.js — Firebase Realtime Database access over REST, as the server user.
 *
 * The server is the ONLY writer of rooms/ (enforced by database.rules.json),
 * so every game-state change funnels through here. transact() provides
 * optimistic concurrency with RTDB ETags: read with an ETag, compute the
 * next value, write conditionally with If-Match, retry on 412. That makes
 * concurrent intents (double roll, double move, two drivers) safe: exactly
 * one writer wins each round and the loser re-validates against fresh state.
 *
 * Error messages carry the path and HTTP status only — never the URL,
 * because the URL contains the auth token.
 */

const auth = require('./auth');

function encodePath(path) {
  return String(path)
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * Build a DB client. getToken is an async () => string so tests and the
 * real server-token cache share one code path.
 */
const TRANSIENT_STATUSES = new Set([429, 500, 502, 503, 504]);

/**
 * Bounded exponential backoff with full jitter:
 * delay = min(cap, base * 2^attempt) + random(0, base).
 * Exported for deterministic tests.
 */
function backoffDelay(attempt, baseMs, capMs, random) {
  const base = baseMs === undefined ? 50 : baseMs;
  const cap = capMs === undefined ? 1000 : capMs;
  const rand = typeof random === 'function' ? random : Math.random;
  return Math.min(cap, base * Math.pow(2, attempt)) +
    Math.floor(rand() * base);
}

function makeDb(opts) {
  const { dbUrl, getToken } = opts || {};
  if (!dbUrl || typeof getToken !== 'function') {
    throw new Error('makeDb requires { dbUrl, getToken }');
  }
  const sleep = typeof opts.sleep === 'function'
    ? opts.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const random = typeof opts.random === 'function' ? opts.random : Math.random;
  const maxTransientRetries =
    opts.maxTransientRetries === undefined ? 3 : opts.maxTransientRetries;
  const maxConflictRetries =
    opts.maxConflictRetries === undefined ? 7 : opts.maxConflictRetries;
  const base = String(dbUrl).replace(/\/+$/, '');

  async function request(method, path, options) {
    const opts = options || {};
    const token = await getToken();
    const url =
      base + '/' + encodePath(path) + '.json?auth=' + encodeURIComponent(token);
    const headers = Object.assign({}, opts.headers);
    let body;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body === undefined ? null : opts.body);
    }
    // Bounded retries on transient failures (network throw, 429/5xx).
    // Every RTDB REST call here is safe to repeat: GET/DELETE are
    // idempotent, PUT/PATCH resend the identical body, and transact's
    // conditional write is guarded by If-Match.
    let lastErr = null;
    for (let attempt = 0; attempt <= maxTransientRetries; attempt++) {
      let res;
      try {
        res = await fetch(url, { method, headers, body });
      } catch (networkErr) {
        lastErr = networkErr;
        if (attempt === maxTransientRetries) throw lastErr;
        await sleep(backoffDelay(attempt, 50, 1000, random));
        continue;
      }
      let data = null;
      const text = await res.text();
      if (text) {
        try {
          data = JSON.parse(text);
        } catch (parseErr) {
          data = null;
        }
      }
      if (TRANSIENT_STATUSES.has(res.status) &&
          attempt < maxTransientRetries) {
        await sleep(backoffDelay(attempt, 50, 1000, random));
        continue;
      }
      return { res, data };
    }
    throw lastErr || new Error('RTDB ' + method + ' ' + path + ' failed');
  }

  function fail(method, path, status) {
    throw new Error(
      'RTDB ' + method + ' ' + path + ' failed (HTTP ' + status + ')'
    );
  }

  async function get(path) {
    const { res, data } = await request('GET', path);
    if (!res.ok) fail('GET', path, res.status);
    return data === undefined ? null : data;
  }

  async function put(path, value) {
    const { res, data } = await request('PUT', path, {
      body: value === undefined ? null : value
    });
    if (!res.ok) fail('PUT', path, res.status);
    return data;
  }

  async function patch(path, partial) {
    const { res, data } = await request('PATCH', path, { body: partial });
    if (!res.ok) fail('PATCH', path, res.status);
    return data;
  }

  async function remove(path) {
    const { res } = await request('DELETE', path);
    if (!res.ok) fail('DELETE', path, res.status);
    return null;
  }

  /**
   * Conditional-write transaction. fn(currentValue) returns the new value,
   * or undefined to abort. Returning null deletes the node. fn must be
   * pure: on a 412 conflict it is called again with the fresh value.
   * Resolves { committed, value }.
   */
  async function transact(path, fn) {
    for (let attempt = 0; attempt <= maxConflictRetries; attempt++) {
      const read = await request('GET', path, {
        headers: { 'X-Firebase-ETag': 'true' }
      });
      if (!read.res.ok) fail('GET', path, read.res.status);
      const etag = read.res.headers.get('etag');
      const current = read.data === undefined ? null : read.data;

      const next = fn(current);
      if (next === undefined) {
        return { committed: false, value: current };
      }
      if (!etag) {
        // Without an ETag we cannot write conditionally; refuse rather
        // than risk clobbering a concurrent update.
        throw new Error('RTDB GET ' + path + ' returned no ETag');
      }
      const write = await request('PUT', path, {
        body: next === undefined ? null : next,
        headers: { 'if-match': etag }
      });
      if (write.res.status === 412) {
        // Someone else wrote first: bounded exponential backoff with
        // jitter, then re-read and re-validate against fresh state.
        if (attempt < maxConflictRetries) {
          await sleep(backoffDelay(attempt, 25, 500, random));
        }
        continue;
      }
      if (!write.res.ok) fail('PUT', path, write.res.status);
      return { committed: true, value: next };
    }
    throw new Error(
      'RTDB transact ' + path + ' failed: too many conflicts'
    );
  }

  return { get, put, patch, remove, transact };
}

let cachedServerDb = null;

/** Singleton DB client backed by env config + the server user's token. */
function serverDb() {
  if (cachedServerDb) return cachedServerDb;
  const dbUrl = process.env.FIREBASE_DB_URL;
  if (!dbUrl) {
    throw new Error('Missing required environment variable: FIREBASE_DB_URL');
  }
  cachedServerDb = makeDb({ dbUrl, getToken: auth.serverToken });
  return cachedServerDb;
}

module.exports = { makeDb, serverDb, backoffDelay };
