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
  return response.headers['Set-Cookie'].split(';')[0];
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
  const cookie = await signIn();
  for (const [method, route, options] of ADMIN_CALLS) {
    const response = await call(method, route, { ...options, cookie });
    assert.equal(response.statusCode, 200, `${method} ${route}`);
  }
  assert.equal(fake.requests.length, ADMIN_CALLS.length);
  assert.equal(fake.requests[0].url, '/rr/roster?include_id=true');
  assert.equal(fake.requests[0].headers['x-api-key'], 'fake-key');
});

test('routes the site does not use are refused, even for an admin', async () => {
  const cookie = await signIn();
  const calls = [
    ['GET', '/player/db/search'], ['PUT', '/player/1'], ['DELETE', '/player/1'],
    ['POST', '/users/export'], ['POST', '/users/bulk-update'], ['GET', '/refresh/all'],
    ['GET', '/openapi.json'], ['GET', '/rr/search/../../player/db/search'],
    ['GET', '//player/db/search'], ['GET', '/rr/%2e%2e/player/db/search'], ['GET', '/constructor'], ['GET', '']
  ];
  for (const [method, route] of calls) {
    const response = await call(method, route, { cookie });
    assert.equal(response.statusCode, 404, `${method} ${route}`);
  }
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
  const good = (await signIn()).split('=')[1];
  const expired = createSession(getAdminConfig(), Date.now() - 13 * 60 * 60 * 1000).token;
  const [payload, signature] = good.split('.');
  const longer = Buffer.from(JSON.stringify({ u: 'test-admin', exp: Date.now() * 2 })).toString('base64url');
  for (const token of ['', 'x', 'a.b', payload, `${longer}.${signature}`, `${good}x`, `${good}.x`, expired]) {
    const response = await call('GET', '/rr/registration-audit', { cookie: `bttc_admin_session=${token}` });
    assert.equal(response.statusCode, 401, token);
  }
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
  assert.equal(JSON.parse(response.body).token, undefined);
});
