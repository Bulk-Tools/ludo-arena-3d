'use strict';
/**
 * POST /api/<action> — single dispatcher for every game intent.
 *
 * All intent endpoints (create-room, join-room, leave-room,
 * quick-match, set-ready, add-bot, remove-bot, start-game, roll, move,
 * tick, rematch, spectate-join, spectate-leave) are rewritten to this one
 * serverless function by vercel.json, because the Vercel Hobby plan allows
 * at most 12 functions per deployment. The public URLs are unchanged.
 *
 * Security model is identical to the former per-action wrappers: the
 * caller's Firebase ID token is verified, requests are rate-limited by
 * uid (tick gets a higher budget) and, for sensitive buckets, by hashed
 * client IP as well; every state decision is delegated to the game
 * service. The request body can only express an intent; it can never
 * write state. Unknown actions are rejected before any work. Every
 * error body is structured: { ok:false, error, code }.
 */
const auth = require('./_lib/auth');
const ratelimit = require('./_lib/ratelimit');
const { getDefaultService } = require('./_lib/game-service');

const MAX_BODY_CHARS = 8192;

// action name (public URL) -> game-service method + per-uid rate budget.
const ACTIONS = {
  'create-room': { method: 'createRoom', rate: 6, bucket: 'create', ipRate: 18 },
  'join-room': { method: 'joinRoom', rate: 40 },
  'leave-room': { method: 'leaveRoom', rate: 40 },
  'quick-match': { method: 'quickMatch', rate: 10, bucket: 'quick', ipRate: 30 },
  'set-ready': { method: 'setReady', rate: 40 },
  'add-bot': { method: 'addBot', rate: 40 },
  'remove-bot': { method: 'removeBot', rate: 40 },
  'start-game': { method: 'startGame', rate: 40 },
  'roll': { method: 'roll', rate: 40 },
  'move': { method: 'move', rate: 40 },
  'tick': { method: 'tick', rate: 120 },
  'rematch': { method: 'rematch', rate: 40 },
  'spectate-join': { method: 'spectateJoin', rate: 40 },
  'spectate-leave': { method: 'spectateLeave', rate: 40 },
  'chat': { method: 'chat', rate: 20, bucket: 'chat', ipRate: 60 },
  'host-mute': { method: 'hostMute', rate: 20, bucket: 'mute' },
  'reclaim-seat': { method: 'reclaimSeat', rate: 10, bucket: 'reclaim', ipRate: 30 },
  'recovery-request': { method: 'recoveryRequest', rate: 20, bucket: 'recovery', ipRate: 40 },
  'recovery-list': { method: 'recoveryList', rate: 40, bucket: 'recovery' },
  'recovery-decide': { method: 'recoveryDecide', rate: 20, bucket: 'recovery' },
  'claim-profile': { method: 'claimProfile', rate: 10, bucket: 'profile', ipRate: 30 },
  'friend-add': { method: 'friendAdd', rate: 10, bucket: 'friend', ipRate: 30 },
  'friend-remove': { method: 'friendRemove', rate: 20, bucket: 'friend', ipRate: 60 },
  'block-player': { method: 'blockPlayer', rate: 20, bucket: 'friend', ipRate: 60 },
  'invite-friend': { method: 'inviteFriend', rate: 10, bucket: 'invite', ipRate: 30 },
  'list-invites': { method: 'listInvites', rate: 40, bucket: 'invite' },
  'invite-respond': { method: 'inviteRespond', rate: 20, bucket: 'invite', ipRate: 60 },
  'lobby-chat': { method: 'lobbyChat', rate: 20, bucket: 'lobbychat', ipRate: 60 },
  'send-dm': { method: 'sendDm', rate: 20, bucket: 'dm', ipRate: 60 },
  'get-dms': { method: 'getDms', rate: 30, bucket: 'dmread', ipRate: 90 },
  'report-player': { method: 'reportPlayer', rate: 10, bucket: 'report', ipRate: 30 },
  'set-privacy': { method: 'setPrivacy', rate: 10, bucket: 'privacy', ipRate: 30 },
  'profile-view': { method: 'profileView', rate: 30, bucket: 'profileview', ipRate: 90 },
  'match-history': { method: 'matchHistory', rate: 20, bucket: 'history', ipRate: 60 },
  'replay-get': { method: 'replayGet', rate: 20, bucket: 'replay', ipRate: 60 },
  'client-error': { method: 'clientError', rate: 5, bucket: 'clienterror', ipRate: 20 },
  'health': { method: 'health', rate: 6, bucket: 'health', ipRate: 18 }
};

function actionFromRequest(req) {
  if (req.query && typeof req.query.action === 'string') return req.query.action;
  if (typeof req.url === 'string') {
    try {
      const url = new URL(req.url, 'http://localhost');
      const fromQuery = url.searchParams.get('action');
      if (fromQuery) return fromQuery;
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length === 2 && parts[0] === 'api') return parts[1];
    } catch (parseErr) {
      return null;
    }
  }
  return null;
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Method not allowed', code: 'method_not_allowed' });
  }
  const actionName = actionFromRequest(req);
  const action = actionName ? ACTIONS[actionName] : undefined;
  if (!action) {
    return res.status(404).json({ ok: false, error: 'Unknown action', code: 'unknown_action' });
  }
  const maxBody = action.maxBody || MAX_BODY_CHARS;
  let body = req.body;
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') {
    if (body.length > maxBody) {
      return res.status(413).json({ ok: false, error: 'Body too large', code: 'payload_too_large' });
    }
    try {
      body = body ? JSON.parse(body) : {};
    } catch (parseErr) {
      return res.status(400).json({ ok: false, error: 'Invalid JSON body', code: 'invalid_json' });
    }
  }
  if (body === undefined || body === null) body = {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Invalid JSON body', code: 'invalid_json' });
  }
  if (JSON.stringify(body).length > maxBody) {
    return res.status(413).json({ ok: false, error: 'Body too large', code: 'payload_too_large' });
  }
  try {
    const uid = await auth.verifyPlayer(req);
    if (!ratelimit.allow(uid, action.rate, 10000, undefined, action.bucket) ||
        (action.ipRate &&
          !ratelimit.allowIp(req.headers, action.ipRate, 10000, undefined,
            action.bucket))) {
      return res.status(429).json({ ok: false, error: 'Too many requests', code: 'rate_limited' });
    }
    const result = await getDefaultService()[action.method](uid, body);
    return res.status(result.status).json(result.body);
  } catch (err) {
    if (err && err.status === 401) {
      return res.status(401).json({ ok: false, error: 'Unauthorized', code: 'unauthorized' });
    }
    console.error('api/' + actionName + ' failed:', err && err.message);
    return res.status(500).json({ ok: false, error: 'Server error', code: 'server_error' });
  }
}

module.exports = handler;
module.exports.ACTIONS = ACTIONS;
