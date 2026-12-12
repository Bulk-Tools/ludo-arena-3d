'use strict';
/**
 * POST /api/spectate-join — Join a room as a spectator (or report the caller's seat).
 *
 * Intent endpoint: verifies the caller's Firebase ID token, rate-limits
 * by uid, and delegates every state decision to the game service. The
 * request body can only express an intent; it can never write state.
 */
const auth = require('./_lib/auth');
const ratelimit = require('./_lib/ratelimit');
const { getDefaultService } = require('./_lib/game-service');

const MAX_BODY_CHARS = 8192;

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }
  let body = req.body;
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    if (body.length > MAX_BODY_CHARS) {
      return res.status(413).json({ ok: false, error: 'Body too large' });
    }
    try {
      body = body ? JSON.parse(body) : {};
    } catch (parseErr) {
      return res.status(400).json({ ok: false, error: 'Invalid JSON body' });
    }
  }
  if (body === undefined || body === null) body = {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Invalid JSON body' });
  }
  if (JSON.stringify(body).length > MAX_BODY_CHARS) {
    return res.status(413).json({ ok: false, error: 'Body too large' });
  }
  try {
    const uid = await auth.verifyPlayer(req);
    if (!ratelimit.allow(uid, 40)) {
      return res.status(429).json({ ok: false, error: 'Too many requests' });
    }
    const result = await getDefaultService().spectateJoin(uid, body);
    return res.status(result.status).json(result.body);
  } catch (err) {
    if (err && err.status === 401) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    console.error('api/spectate-join failed:', err && err.message);
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
};
