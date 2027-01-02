/**
 * The proxy as League Manager meets it: what it passes on, whom it lets through, and what
 * the browser gets when `bttc_api` cannot be reached.
 *
 * `netlify/functions/api.js` serves every app on the site; tests/admin-access.test.js and
 * tests/proxy-failure.test.js cover the others. The calls here are made by the real client
 * in `leaguemanager/api.js`, so a parameter it starts to send and the proxy drops shows up.
 */
const test = require('node:test');
const assert = require('node:assert');
const { ADMIN_ENV, startFakeApi, loadFunction, request } = require('../../tests/helpers.js');

const TOKEN = 'payload.signature';
const load = (fake) => loadFunction('api', { ...ADMIN_ENV, BTTC_API_URL: fake.url, BTTC_API_KEY: 'test-key' });

// The real client, with the proxy function in the place of the network
const connect = async (handler, { token = TOKEN, onAuthExpired } = {}) => {
  const { createClient } = await import('../api.js');
  return createClient({
    getToken: () => token, getSessionId: () => 'tab 1', onAuthExpired,
    fetchImpl: async (url, init) => {
      const { pathname, searchParams } = new URL(url, 'https://example.test');
      const headers = Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v]));
      const res = await handler({ httpMethod: init.method, path: pathname, headers,
        queryStringParameters: Object.fromEntries(searchParams), body: init.body ?? null });
      return new Response(res.body, { status: res.statusCode, headers: res.headers });
    },
  });
};

const withFake = async (run) => {
  const fake = await startFakeApi();
  fake.answer.body = '{"groups":[],"deltas":[]}';
  try { await run(fake, load(fake)); } finally { fake.close(); }
};

test('every call League Manager makes reaches the API whole', () => withFake(async (fake, handler) => {
  const client = await connect(handler);
  const lease = '?session_id=tab+1';
  const calls = {
    login: [() => client.login('5105550111', '482913'), 'POST /rr/login'],
    getSession: [() => client.getSession(7), 'GET /rr/session?event_id=7'],
    getMembers: [() => client.getMembers(), 'GET /rr/members'],
    getLock: [() => client.getLock(7), 'GET /rr/lock?event_id=7'],
    previewResultsPage: [() => client.previewResultsPage(7), 'GET /rr/publish/preview?event_id=7'],
    acquireLock: [() => client.acquireLock(7), 'POST /rr/lock'],
    takeoverLock: [() => client.takeoverLock(7), 'POST /rr/lock/takeover'],
    createMember: [() => client.createMember({ first_name: 'Ann' }), 'POST /rr/member'],
    commitDraw: [() => client.commitDraw([], {}, 7), `POST /rr/draw${lease}`],
    submitScores: [() => client.submitScores(12, [], 7), `POST /rr/groups/12/scores${lease}`],
    generateResults: [() => client.generateResults(7), `POST /rr/results${lease}`],
    updateRosterRow: [() => client.updateRosterRow({ user_id: 1 }, 7), `POST /rr/roster/update${lease}`],
    addToRoster: [() => client.addToRoster(1, null, null, 7), `POST /rr/roster/add${lease}`],
    removeFromRoster: [() => client.removeFromRoster(1, 7), `POST /rr/roster/remove${lease}`],
    promoteFromWaitlist: [() => client.promoteFromWaitlist(1, 7), `POST /rr/roster/promote${lease}`],
    publish: [() => client.publish('results', { eventId: 7 }), `POST /rr/publish${lease}`],
    setMaxCapacity: [() => client.setMaxCapacity(7, 60), 'POST /events/update'],
    updateMember: [() => client.updateMember(812, { firstName: 'Ann' }), 'PUT /player/812'],
    undeleteMember: [() => client.undeleteMember(812), 'PUT /player/812'],
  };
  assert.deepStrictEqual(Object.keys(client).filter((name) => !calls[name]), ['_describeRelease'],
    'a call was added to leaguemanager/api.js: add it here and to the proxy');

  for (const [name, [call, expected]] of Object.entries(calls)) {
    fake.requests.length = 0;
    await call();
    const { method, url, headers, body } = fake.requests.at(-1);
    assert.strictEqual(`${method} ${url}`, expected, name);
    assert.strictEqual(headers['x-user-auth'], name === 'login' ? undefined : TOKEN, name);
    assert.strictEqual(headers['x-api-key'], 'test-key');
    if (method !== 'GET') assert.ok(Object.keys(JSON.parse(body)), name);
  }

  const release = client._describeRelease(7);
  await handler({ httpMethod: 'POST', path: release.url, headers: release.headers, body: release.body });
  assert.strictEqual(fake.requests.at(-1).url, '/rr/lock/release');
  assert.strictEqual(fake.requests.at(-1).body, release.body);
}));

const P = '/.netlify/functions/api';
// The two the API itself would accept from anyone with the key, which the proxy adds
const CHECKED = [['PUT', '/player/1'], ['POST', '/events/update']];

test('a member or the event is changed only after the API accepts the operator', () => withFake(async (fake, handler) => {
  for (const [method, route] of CHECKED) {
    const send = (headers) => handler(request(method, P + route, { headers, body: { a: 1 } }));

    fake.requests.length = 0;
    for (const headers of [{}, { 'x-user-auth': '' }]) {
      const none = await send(headers);
      assert.strictEqual(none.statusCode, 401);
      assert.strictEqual(JSON.parse(none.body).code, 'TOKEN_INVALID');
    }
    assert.strictEqual(fake.requests.length, 0, 'nothing is sent without a token');

    // Forged or expired, the API down, or an answer that settles nothing
    for (const [status, body] of [[401, '{"detail":"no","code":"TOKEN_INVALID"}'], [503, '{"code":"SIGNING_SECRET_MISSING"}'],
                                  [500, '{"code":"INTERNAL"}'], [404, '{"detail":"Not Found"}']]) {
      fake.requests.length = 0;
      Object.assign(fake.answer, { status, body });
      const res = await send({ 'x-user-auth': 'forged' });
      assert.strictEqual(res.statusCode, status);
      assert.strictEqual(res.body, body);
      assert.deepStrictEqual(fake.requests.map((r) => `${r.method} ${r.url}`), ['GET /rr/lock'], 'only the check was sent');
    }

    fake.requests.length = 0;
    Object.assign(fake.answer, { status: 200, body: '{}' });
    assert.strictEqual((await send({ 'x-user-auth': TOKEN })).statusCode, 200);
    assert.deepStrictEqual(fake.requests.map((r) => `${r.method} ${r.url}`), ['GET /rr/lock', `${method} ${route}`]);
  }
}));

test('members can be edited before the club has any event', () => withFake(async (fake, handler) => {
  Object.assign(fake.answer, { status: 404, body: '{"detail":"There is no round robin event to work with.","code":"NO_OPEN_EVENT"}' });
  await handler(request('PUT', `${P}/player/1`, { headers: { 'x-user-auth': TOKEN }, body: {} }));
  assert.deepStrictEqual(fake.requests.map((r) => r.method), ['GET', 'PUT']);
}));

test('an expired login on those two opens the sign-in window', () => withFake(async (fake, handler) => {
  let opened = 0;
  const client = await connect(handler, { token: null, onAuthExpired: () => { opened += 1; } });
  await assert.rejects(client.setMaxCapacity(7, 60));
  await assert.rejects(client.undeleteMember(1));
  assert.strictEqual(opened, 2);
}));

test('an operator token opens no admin route, and goes nowhere else', () => withFake(async (fake, handler) => {
  const headers = { 'x-user-auth': TOKEN };
  for (const [method, route, query] of [['GET', '/rr/roster', { include_id: 'true' }], ['GET', '/rr/registration-audit'],
    ['POST', '/rr/registration/confirm'], ['POST', '/rr/waitlist/promote'], ['POST', '/events/all'],
    ['POST', '/events/open'], ['POST', '/events/close']]) {
    const res = await handler(request(method, P + route, { headers, query }));
    assert.strictEqual(JSON.parse(res.body).code, 'ADMIN_LOGIN_REQUIRED', route);
  }
  assert.strictEqual(fake.requests.length, 0);
  await handler(request('GET', `${P}/rr/roster`, { headers }));
  assert.strictEqual(fake.requests[0].headers['x-user-auth'], undefined);
}));

test('an unreachable API answers 502 PROXY_ERROR, not a crash', async (t) => {
  t.mock.method(console, 'error', () => {});
  const handler = load({ url: 'http://127.0.0.1:9' });
  const res = await handler(request('GET', `${P}/rr/session`, { headers: { 'x-user-auth': TOKEN } }));
  assert.strictEqual(res.statusCode, 502);
  const body = JSON.parse(res.body);
  assert.strictEqual(body.code, 'PROXY_ERROR');
  assert.strictEqual(body.detail, body.error);
  const client = await connect(handler);
  await assert.rejects(client.updateMember(1, { firstName: 'Ann' }), /may not have been saved/);
});

test('a path that cannot be read is refused, and nothing is sent', () => withFake(async (fake, handler) => {
  for (const path of [`${P}/rr/roster%`, `${P}/rr%5Croster`, `${P}/rr/roster%00`, `${P}/%2e%2e/users/export`, undefined]) {
    const res = await handler({ ...request('GET', ''), path });
    assert.strictEqual(res.statusCode, 404, path);
    assert.strictEqual(JSON.parse(res.body).code, 'ROUTE_NOT_ALLOWED', path);
  }
  assert.strictEqual(fake.requests.length, 0);
}));

test('the proxy does not start without the address and the key of the API', () => {
  assert.throws(() => loadFunction('api', { BTTC_API_KEY: 'test-key' }), /Missing required environment variable: BTTC_API\w*_URL/);
  assert.throws(() => loadFunction('api', { BTTC_API_URL: 'http://127.0.0.1:9' }), /Missing required environment variable: BTTC_\w*API_KEY/);
});
