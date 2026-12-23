/**
 * Admin sign-in.
 *
 * POST   {username, password}  sets the signed session cookie, and returns the tab key
 * DELETE                       signs out
 *
 * Required environment variables (there are no defaults; sign-in is refused
 * until all three are set):
 * - ADMIN_USERNAME
 * - ADMIN_PASSWORD
 * - ADMIN_SESSION_SECRET: at least 32 random characters
 *
 * The api function checks both on every admin route (see ../lib/admin-session.js).
 */

const {
  getAdminConfig, safeEqual, createSession, sessionCookie, clearedCookie
} = require('../lib/admin-session');

const FAILED_LOGIN_DELAY_MS = 1000;

const respond = (statusCode, body, headers = {}) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  body: JSON.stringify(body)
});

exports.handler = async (event) => {
  if (event.httpMethod === 'DELETE') {
    return respond(200, { success: true, message: 'Signed out.' }, { 'Set-Cookie': clearedCookie(event) });
  }
  if (event.httpMethod !== 'POST') {
    return respond(405, { success: false, message: 'Method not allowed. Use POST.' });
  }

  const config = getAdminConfig();
  if (!config) {
    console.error('[AdminLogin] ADMIN_USERNAME, ADMIN_PASSWORD or ADMIN_SESSION_SECRET is missing or too short');
    return respond(503, { success: false, message: 'Admin sign-in is not set up. Please contact the site maintainer.' });
  }

  let credentials;
  try {
    credentials = JSON.parse(event.body || '{}') || {};
  } catch {
    return respond(400, { success: false, message: 'Invalid request.' });
  }
  const { username, password } = credentials;
  if (!username || !password) {
    return respond(400, { success: false, message: 'Username and password are required.' });
  }

  // Check both, so the response does not reveal which one was wrong
  const usernameOk = safeEqual(username, config.username);
  const passwordOk = safeEqual(password, config.password);
  if (!usernameOk || !passwordOk) {
    console.log('[AdminLogin] Failed login attempt');
    await new Promise((resolve) => setTimeout(resolve, FAILED_LOGIN_DELAY_MS));
    return respond(401, { success: false, message: 'Invalid username or password.' });
  }

  const { cookieKey, tabKey, expiresAt } = createSession(config);
  console.log('[AdminLogin] Successful login');
  return respond(200, { success: true, message: 'Login successful.', expiresAt, tabKey }, { 'Set-Cookie': sessionCookie(event, cookieKey) });
};
