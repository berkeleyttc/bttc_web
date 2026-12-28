const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { ADMIN_ENV, startFakeApi, loadFunction, request } = require('./helpers');

const API = '/.netlify/functions/api';
const LOGIN = '/.netlify/functions/admin-login';
let fake;
let env;

before(async () => {
  fake = await startFakeApi();
  env = { ...ADMIN_ENV, BTTC_API_URL: fake.url, BTTC_API_KEY: 'fake-key' };
});
after(() => fake.close());
beforeEach(() => { fake.requests.length = 0; });

const call = (method, route, options) => loadFunction('api', env)(request(method, API + route, options));
const login = (body, overrides = {}) =>
  loadFunction('admin-login', { ...env, ...overrides })(request('POST', LOGIN, { body }));
const signIn = async () => {
  const response = await login({ username: 'test-admin', password: 'test-password' });
  return { cookie: response.headers['Set-Cookie'].split(';')[0], 'x-admin-session': JSON.parse(response.body).tabKey };
};

const ADMIN_CALLS = [
  ['GET', '/rr/roster', { query: { include_id: 'true' } }],
  ['GET', '/rr/registration-audit'],
  ['POST', '/rr/registration/confirm', { body: { internal_user_id: 1 } }],
  ['POST', '/rr/waitlist/promote', { body: { internal_user_id: 1 } }],
  ['POST', '/events/all', { body: {} }],
  ['POST', '/events/open', { body: {} }],
  ['POST', '/events/close', { body: { event_id: 1 } }],
  ['POST', '/events/update', { body: { event_id: 1 } }]
];

test('admin routes are refused without a session and never reach the API', async () => {
  for (const [method, route, options] of ADMIN_CALLS) {
    const response = await call(method, route, options);
    assert.equal(response.statusCode, 401, `${method} ${route}`);
  }
  assert.equal(fake.requests.length, 0);
});

test('admin routes work with a session', async () => {
  const session = await signIn();
  for (const [method, route, options] of ADMIN_CALLS) {
    const response = await call(method, route, { ...options, session });
    assert.equal(response.statusCode, 200, `${method} ${route}`);
  }
  assert.equal(fake.requests.length, ADMIN_CALLS.length);
  assert.equal(fake.requests[0].url, '/rr/roster?include_id=true');
  assert.equal(fake.requests[0].headers['x-api-key'], 'fake-key');
});

test('routes the site does not use are refused, even for an admin', async () => {
  const session = await signIn();
  const calls = [
    ['GET', '/player/db/search'], ['DELETE', '/player/1'],
    ['POST', '/users/export'], ['POST', '/users/bulk-update'], ['GET', '/refresh/all'],
    ['GET', '/openapi.json'], ['GET', '/rr/search/../../player/db/search'],
    ['GET', '//player/db/search'], ['GET', '/rr/%2e%2e/player/db/search'], ['GET', '/constructor'], ['GET', '']
  ];
  for (const [method, route] of calls) {
    const response = await call(method, route, { session });
    assert.equal(response.statusCode, 404, `${method} ${route}`);
  }
  assert.equal(fake.requests.length, 0);
});

test('an admin session does not let anyone change a member: that needs an operator', async () => {
  const response = await call('PUT', '/player/1', { session: await signIn(), body: { first_name: 'Ann' } });
  assert.equal(response.statusCode, 401);
  assert.equal(fake.requests.length, 0);
});

test('an admin page whose session has ended is told so on a route League Manager uses too', async () => {
  const { cookie } = await signIn();
  const response = await call('POST', '/events/update', { session: { cookie, 'x-admin-session': 'expired' }, body: {} });
  assert.equal(JSON.parse(response.body).code, 'ADMIN_LOGIN_REQUIRED');
  assert.equal(fake.requests.length, 0);
});

test('public routes work, and only known query parameters are passed on', async () => {
  await call('GET', '/rr/search', { query: { phone: '5105550111', event_id: '7' } });
  await call('GET', '/rr/roster');
  await call('GET', '/player/search', { query: { type: 'lastname', value: 'O & P' } });
  await call('POST', '/rr/register', { body: { a: 1 } });
  assert.deepEqual(fake.requests.map((r) => r.url), [
    '/rr/search?phone=5105550111', '/rr/roster', '/player/search?type=lastname&value=O+%26+P', '/rr/register'
  ]);
  assert.equal(fake.requests[3].body, '{"a":1}');
});

test('any include_id value on the roster needs a session', async () => {
  for (const include_id of ['true', '1', 'yes', 'false, true', '']) {
    assert.equal((await call('GET', '/rr/roster', { query: { include_id } })).statusCode, 401);
  }
});

test('forged, altered and expired sessions are refused', async () => {
  const { createSession, getAdminConfig } = require('../netlify/lib/admin-session');
  const session = await signIn();
  const good = { cookie: session.cookie.split('=')[1], tab: session['x-admin-session'] };
  const expired = createSession(getAdminConfig(), Date.now() - 13 * 60 * 60 * 1000);
  const other = createSession({ ...getAdminConfig(), username: 'someone-else' });
  const forgeries = (token, key) => {
    const [payload, signature] = token.split('.');
    const longer = Buffer.from(JSON.stringify({ u: 'test-admin', exp: Date.now() * 2, key })).toString('base64url');
    return ['', 'x', 'a.b', payload, `${longer}.${signature}`, `${token}x`, `${token}.x`];
  };
  const attempt = async ({ cookie, tab }) => (await call('GET', '/rr/registration-audit', {
    session: { cookie: `bttc_admin_session=${cookie}`, 'x-admin-session': tab }
  })).statusCode;

  assert.equal(await attempt(good), 200);
  for (const cookie of [...forgeries(good.cookie, 'cookie'), expired.cookieKey, other.cookieKey, good.tab]) {
    assert.equal(await attempt({ ...good, cookie }), 401, `cookie ${cookie}`);
  }
  for (const tab of [...forgeries(good.tab, 'tab'), expired.tabKey, other.tabKey, good.cookie]) {
    assert.equal(await attempt({ ...good, tab }), 401, `tab ${tab}`);
  }
});

test('the cookie alone gives no access, as after closing the tab', async () => {
  const { cookie, ...tab } = await signIn();
  assert.equal((await call('GET', '/rr/roster', { query: { include_id: 'true' }, session: { cookie } })).statusCode, 401);
  assert.equal((await call('GET', '/rr/roster', { query: { include_id: 'true' }, session: tab })).statusCode, 401);
});

test('signing in needs both the right username and the right password, and a wrong try takes a second', async () => {
  for (const wrong of [{ username: 'test-admin', password: 'wrong' }, { username: 'wrong', password: 'test-password' }]) {
    const started = Date.now();
    const response = await login(wrong);
    assert.equal(response.statusCode, 401);
    assert.equal(response.headers['Set-Cookie'], undefined);
    assert.equal(JSON.parse(response.body).tabKey, undefined);
    assert.ok(Date.now() - started >= 950);
  }
});

test('signing out clears the cookie', async () => {
  const response = await loadFunction('admin-login', env)(request('DELETE', LOGIN));
  assert.match(response.headers['Set-Cookie'], /^bttc_admin_session=; .*Max-Age=0;/);
});

test('admin routes pass on the query parameters the panels use', async () => {
  const session = await signIn();
  await call('GET', '/rr/registration-audit', { session, query: { event_type: 'REGISTER_PLAYER', limit: '50', other: 'x' } });
  await call('GET', '/rr/roster', { session, query: { include_id: 'true', event_id: '7' } });
  assert.deepEqual(fake.requests.map((r) => r.url), [
    '/rr/registration-audit?event_type=REGISTER_PLAYER&limit=50', '/rr/roster?include_id=true&event_id=7'
  ]);
});

test('the old default password does not work, and missing settings refuse sign-in', async () => {
  const oldDefault = { username: 'admin', password: 'bttc2024' };
  assert.equal((await login(oldDefault)).statusCode, 401);
  for (const key of Object.keys(ADMIN_ENV)) {
    const response = await login(oldDefault, { [key]: '' });
    assert.equal(response.statusCode, 503, key);
    assert.equal(response.headers['Set-Cookie'], undefined);
  }
  assert.equal((await login({ username: 'test-admin', password: 'test-password' }, { ADMIN_SESSION_SECRET: 'short' })).statusCode, 503);
});

test('the session cookie is hidden from scripts and never returned in the body', async () => {
  const response = await login({ username: 'test-admin', password: 'test-password' });
  assert.match(response.headers['Set-Cookie'], /HttpOnly; Secure; SameSite=Strict/);
  const cookieKey = response.headers['Set-Cookie'].split(/[=;]/)[1];
  assert.ok(cookieKey.length > 40 && !response.body.includes(cookieKey));
});

test('a sign-in request that is damaged or incomplete is refused at once', async () => {
  const handler = loadFunction('admin-login', env);
  const send = (body) => handler({ ...request('POST', LOGIN), body });
  for (const [body, message] of [
    ['{"username":', 'Invalid request.'], [null, 'Username and password are required.'], ['null', 'Username and password are required.'],
    ['{"username":"test-admin"}', 'Username and password are required.'], ['{"password":"test-password"}', 'Username and password are required.']
  ]) {
    const response = await send(body);
    assert.equal(response.statusCode, 400, body);
    assert.deepEqual(JSON.parse(response.body), { success: false, message });
    assert.equal(response.headers['Set-Cookie'], undefined);
  }
  const response = await handler(request('GET', LOGIN));
  assert.equal(response.statusCode, 405);
  assert.equal(response.headers['Set-Cookie'], undefined);
});

test('a key that is signed but holds no session is refused', async () => {
  const { createHmac } = require('node:crypto');
  const session = await signIn();
  const payload = Buffer.from('not a session').toString('base64url');
  const key = `${payload}.${createHmac('sha256', ADMIN_ENV.ADMIN_SESSION_SECRET).update(payload).digest('base64url')}`;
  const response = await call('GET', '/rr/registration-audit', { session: { ...session, 'x-admin-session': key } });
  assert.equal(response.statusCode, 401);
  assert.equal(fake.requests.length, 0);
});

test('the cookie needs HTTPS everywhere but on this machine', async () => {
  const cookieFor = async (host) => (await loadFunction('admin-login', env)(
    request('POST', LOGIN, { body: { username: 'test-admin', password: 'test-password' }, headers: { host } }))).headers['Set-Cookie'];
  for (const host of ['localhost:8888', '127.0.0.1:8888']) assert.doesNotMatch(await cookieFor(host), /Secure/);
  for (const host of ['example.test', 'localhost.example.test', undefined]) assert.match(await cookieFor(host), /; Secure;/);
});
