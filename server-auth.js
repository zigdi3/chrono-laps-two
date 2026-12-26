'use strict';

const { OAuth2Client } = require('google-auth-library');
const jwt = require('jsonwebtoken');

// Read lazily so that a .env loaded after this module is required still applies.
function googleClientId() {
  return process.env.GOOGLE_CLIENT_ID || '';
}
function jwtSecret() {
  return process.env.JWT_SECRET || '';
}
function jwtExpiresIn() {
  return process.env.JWT_EXPIRES_IN || '7d';
}

let _client = null;
let _clientIdFor = '';
function client() {
  const id = googleClientId();
  if (!_client || _clientIdFor !== id) {
    _client = new OAuth2Client(id);
    _clientIdFor = id;
  }
  return _client;
}

/**
 * SSO is only "enabled" when we can both verify Google credentials and sign our
 * own tokens. Any missing piece degrades to the ungated/static experience.
 */
function isConfigured() {
  return !!(googleClientId() && jwtSecret());
}

/**
 * Verify a Google Identity Services ID token (the "credential" from GSI) and
 * return a small profile. Throws on invalid/expired tokens.
 */
async function verifyGoogleCredential(credential) {
  if (!isConfigured()) throw new Error('auth not configured');
  const ticket = await client().verifyIdToken({
    idToken: String(credential || ''),
    audience: googleClientId(),
  });
  const p = ticket.getPayload() || {};
  if (!p.sub) throw new Error('invalid google token');
  return {
    sub: p.sub,
    email: p.email || '',
    name: p.name || p.email || '',
    picture: p.picture || '',
  };
}

function signToken(user) {
  if (!jwtSecret()) throw new Error('auth not configured');
  return jwt.sign(
    {
      sub: user.userId,
      googleId: user.googleId,
      email: user.email,
      name: user.name,
    },
    jwtSecret(),
    { expiresIn: jwtExpiresIn() }
  );
}

function verifyToken(token) {
  if (!jwtSecret()) throw new Error('auth not configured');
  return jwt.verify(token, jwtSecret());
}

/** Pull a Bearer token from an incoming request (Authorization header). */
function bearer(req) {
  const h = req.headers['authorization'] || req.headers['Authorization'] || '';
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : '';
}

module.exports = {
  isConfigured,
  verifyGoogleCredential,
  signToken,
  verifyToken,
  bearer,
  googleClientId,
};
