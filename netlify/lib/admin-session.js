/**
 * Signed admin sessions, shared by the admin-login and api functions.
 *
 * Signing in gives the browser two keys, and an admin request needs both:
 * - "cookie", in an HttpOnly cookie, so page scripts never see it
 * - "tab", which the admin page keeps for as long as its tab is open and sends in
 *   the X-Admin-Session header. Without it, closing the tab would show the sign-in
 *   form while the cookie still gave access, which matters on a shared computer.
 *
 * Each is "<payload>.<signature>": the payload is base64url JSON holding the
 * username, expiry and which key it is, the signature is HMAC-SHA256 with
 * ADMIN_SESSION_SECRET. Changing ADMIN_SESSION_SECRET signs every admin out.
 */

const crypto = require('crypto');

const COOKIE_NAME = 'bttc_admin_session';
const SESSION_SECONDS = 12 * 60 * 60; // 12 hours: covers an event day
const MIN_SECRET_LENGTH = 32;

// Returns null when a setting is missing, so callers refuse access. There are
// deliberately no defaults.
const getAdminConfig = () => {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!username || !password || !secret || secret.length < MIN_SECRET_LENGTH) return null;
  return { username, password, secret };
};

const sign = (payload, secret) =>
  crypto.createHmac('sha256', secret).update(payload).digest('base64url');

// Compares digests so the time taken does not depend on where strings differ
const safeEqual = (a, b) => {
  const digest = (value) => crypto.createHash('sha256').update(String(value)).digest();
  return crypto.timingSafeEqual(digest(a), digest(b));
};

const createSession = (config, now = Date.now()) => {
  const expiresAt = now + SESSION_SECONDS * 1000;
  const createKey = (key) => {
    const payload = Buffer.from(JSON.stringify({ u: config.username, exp: expiresAt, key })).toString('base64url');
    return `${payload}.${sign(payload, config.secret)}`;
  };
  return { cookieKey: createKey('cookie'), tabKey: createKey('tab'), expiresAt };
};

const verifyKey = (token, expectedKey, config, now = Date.now()) => {
  if (!config || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2 || !safeEqual(parts[1], sign(parts[0], config.secret))) return false;
  try {
    const { u, exp, key } = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    return key === expectedKey && u === config.username && Number.isFinite(exp) && now < exp;
  } catch {
    return false;
  }
};

const readCookie = (event) => {
  const header = event.headers?.cookie || event.headers?.Cookie || '';
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === COOKIE_NAME) return part.slice(eq + 1).trim();
  }
  return null;
};

const isAdminRequest = (event) => {
  const config = getAdminConfig();
  return verifyKey(readCookie(event), 'cookie', config) && verifyKey(event.headers?.['x-admin-session'], 'tab', config);
};

// Secure is dropped only on localhost, where there is no HTTPS
const buildCookie = (event, value, maxAge) => {
  const host = (event.headers?.host || '').split(':')[0];
  const secure = host === 'localhost' || host === '127.0.0.1' ? '' : ' Secure;';
  return `${COOKIE_NAME}=${value}; Path=/.netlify/functions/; Max-Age=${maxAge}; HttpOnly;${secure} SameSite=Strict`;
};

const sessionCookie = (event, token) => buildCookie(event, token, SESSION_SECONDS);
const clearedCookie = (event) => buildCookie(event, '', 0);

module.exports = {
  getAdminConfig, safeEqual, createSession, isAdminRequest, sessionCookie, clearedCookie
};
