/**
 * The Netlify proxy's path allowlist.  Ticket 13 Q2.
 *
 * This file exists because the change it guards is the one thing in the League Manager
 * port that can break the club's LIVE PUBLIC SITE. Before it there was no allowlist at
 * all -- `netlify/functions/api.js` stripped the function prefix with a bare
 * `String.replace` and forwarded whatever was left -- so this is a new function body on a
 * file serving four existing apps, not an edit to an existing list. Ticket 13 handed the
 * "must be tested against registration/, roster/, signup/ and admin/" property to ticket
 * 25; this is that test, run early rather than at cutover.
 *
 * Every "in use today" case below was MEASURED off the four apps by sweeping for paths
 * that follow a template interpolation, not remembered. That mattered: `admin/events.js`
 * builds its URLs with `${getApiUrl()}` while the other three use `${apiUrl}`, so a sweep
 * keyed on the variable name missed the whole Events panel -- three endpoints that open
 * and close the club's Friday event.
 *
 * Run: node --test 'leaguemanager/test/*.test.js'   (quote the glob; Node 24 resolves a
 * bare directory as a module path).
 */
const test = require('node:test');
const assert = require('node:assert');

// The proxy validates its env at import time and throws without these. Both pairs, because
// USE_DEV_API decides which one it reads, and this must run on a branch under test too.
for (const [name, value] of [['BTTC_API_URL', 'http://api.invalid'], ['BTTC_API_KEY', 'k'],
                             ['BTTC_API_DEV_URL', 'http://dev.invalid'], ['BTTC_DEV_API_KEY', 'k']]) {
  process.env[name] = process.env[name] || value;
}

const { PUBLIC_ROUTES, ADMIN_ROUTES, LEAGUE_MANAGER_ROUTES, OPERATOR_CHECKED_HERE,
        normalisePath, findLeagueManagerRoute } = require('../../netlify/functions/api.js');

// Whether anyone at all may reach the route. Who may is in proxy.test.js and in
// tests/admin-access.test.js.
const isAllowed = (method, path) => Object.hasOwn(PUBLIC_ROUTES, `${method} ${path}`)
  || Object.hasOwn(ADMIN_ROUTES, `${method} ${path}`) || !!findLeagueManagerRoute(method, path);

const P = '/.netlify/functions/api';

function allowed(method, rawPath) {
  const path = normalisePath(rawPath);
  return path !== null && isAllowed(method, path);
}

// --------------------------------------------------------------- what must keep working
const IN_USE_TODAY = [
  // roster/roster.js, admin/admin.js
  ['GET', `${P}/rr/roster`],
  // registration/registration.js
  ['GET', `${P}/rr/search`],
  ['POST', `${P}/rr/capacity`],
  ['POST', `${P}/rr/register`],
  ['POST', `${P}/rr/unregister`],
  // admin/admin.js, admin/audit.js
  ['POST', `${P}/rr/registration/confirm`],
  ['GET', `${P}/rr/registration-audit`],
  ['POST', `${P}/rr/waitlist/promote`],
  // admin/events.js -- the panel that opens and closes the Friday event
  ['POST', `${P}/events/all`],
  ['POST', `${P}/events/open`],
  ['POST', `${P}/events/close`],
  // the League Manager's roster cap
  ['POST', `${P}/events/update`],
  // signup/signup.js
  ['GET', `${P}/player/search`],
  ['POST', `${P}/player/signup`],
];

test('every path the four live apps call is permitted', () => {
  for (const [method, path] of IN_USE_TODAY) {
    assert.ok(allowed(method, path),
      `${method} ${path} is used by a live app and would now 404 at the proxy`);
  }
});

const LEAGUE_MANAGER = [
  ['POST', `${P}/rr/login`],            // must work with no operator token at all
  ['GET', `${P}/rr/session`],
  ['POST', `${P}/rr/draw`],
  ['POST', `${P}/rr/groups/1/scores`],
  ['POST', `${P}/rr/groups/10/scores`],
  ['POST', `${P}/rr/results`],
  ['POST', `${P}/rr/roster/update`],
];

test('the League Manager router is reachable, login included', () => {
  for (const [method, path] of LEAGUE_MANAGER) {
    assert.ok(allowed(method, path), `${method} ${path} must reach the API`);
  }
});

const RESERVED = [
  ['GET', `${P}/rr/lock`], ['POST', `${P}/rr/lock`],
  ['POST', `${P}/rr/lock/takeover`], ['POST', `${P}/rr/lock/release`],
  ['POST', `${P}/rr/publish`],
  ['GET', `${P}/rr/members`], ['POST', `${P}/rr/member`],
  ['POST', `${P}/rr/roster/add`], ['POST', `${P}/rr/roster/remove`],
  ['POST', `${P}/rr/roster/promote`],
];

test('the reserved slots are listed, so landing one is not also a proxy bug', () => {
  for (const [method, path] of RESERVED) {
    assert.ok(allowed(method, path), `${method} ${path}`);
  }
});

// The ninth slot, and the endpoint it is NOT. Asserted here rather than folded into the
// list above because the pair is the documentation: preview says "these are the bytes",
// which the server has just rendered; status would have said "the site is live", which
// nothing in the port can support. Ticket 26 removed status; ticket 33 added preview.
test('the preview is reachable and the status endpoint is still not', () => {
  assert.ok(allowed('GET', `${P}/rr/publish/preview`),
    'GET /rr/publish/preview must reach the API or the Finalize tab cannot show the page');
  assert.ok(!allowed('GET', `${P}/rr/publish/status`),
    'ticket 26 removed the status endpoint from the surface; it is not deferred');
  // Preview is a read. Nothing may reach it as a write.
  assert.ok(!allowed('POST', `${P}/rr/publish/preview`));
});

// ------------------------------------------------------------- what ticket 13 closed
test('the four leaked routes are gone from the public internet', () => {
  const closed = [
    ['POST', `${P}/users/export`],
    ['POST', `${P}/users/import`],
    ['POST', `${P}/users/bulk-update`],
    ['POST', `${P}/users/bulk-update/file`],
    ['GET', `${P}/refresh/all`],
  ];
  for (const [method, path] of closed) {
    assert.ok(!allowed(method, path),
      `${method} ${path} is still reachable; ticket 13 Q2 closed it`);
  }
});

// ----------------------------------------- what ticket 13 kept open, and main then closed
test('the member routes League Manager does not call are closed; the one it calls is checked', () => {
  // Ticket 13 Q2b kept three routes open, and with them F15: db/search?role=director, then
  // PUT a known PIN, then login gave an operator session with no credential. `main` closed
  // all three. Only PUT is called by leaguemanager/api.js (it is how a PIN is changed), so
  // only PUT is open again, and only to a signed-in operator.
  assert.ok(!allowed('GET', `${P}/player/db/search`));
  assert.ok(!allowed('DELETE', `${P}/player/1001`));
  assert.ok(allowed('PUT', `${P}/player/1001`));
  assert.ok(OPERATOR_CHECKED_HERE.includes('PUT /player/:n'));
});

// ------------------------------------------------------------------ the matcher itself
test('traversal is refused rather than resolved', () => {
  // The old handler used a bare String.replace, so this would have been forwarded
  // verbatim. An allowlist that matches an un-normalised path is not an allowlist.
  const attacks = [
    `${P}/player/db/search/../../users/export`,
    `${P}/rr/roster/../../users/export`,
    `${P}/../users/export`,
    `${P}/rr/%2e%2e/%2e%2e/users/export`,
  ];
  for (const path of attacks) {
    assert.strictEqual(normalisePath(path), null, `traversal not refused: ${path}`);
  }
});

test('normalisation collapses empty segments and dots without changing meaning', () => {
  assert.strictEqual(normalisePath(`${P}//rr//roster/`), '/rr/roster');
  assert.strictEqual(normalisePath(`${P}/rr/./roster`), '/rr/roster');
  assert.strictEqual(normalisePath(`${P}`), '/');
  assert.strictEqual(normalisePath(`${P}/`), '/');
});

test('a permitted path on the wrong method is not permitted', () => {
  assert.ok(!allowed('POST', `${P}/rr/roster`));   // GET only; POST /rr/roster is not a route
  assert.ok(!allowed('GET', `${P}/rr/draw`));      // POST only
  assert.ok(!allowed('DELETE', `${P}/rr/session`));
});

test('a single-segment wildcard does not swallow extra segments', () => {
  assert.ok(allowed('PUT', `${P}/player/1001`));
  assert.ok(!allowed('PUT', `${P}/player/1001/token`));
  assert.ok(!allowed('PUT', `${P}/player`));
  // It is a number, so nothing else can stand in for one
  assert.ok(!allowed('PUT', `${P}/player/signup`));
  assert.ok(!allowed('POST', `${P}/rr/groups/x/scores`));
  assert.ok(!allowed('PUT', `${P}/player/%2531`));
});

test('nothing unlisted gets through, including plausible near-misses', () => {
  const notRoutes = [
    ['GET', `${P}/`],
    ['GET', `${P}/health`],
    ['GET', `${P}/metrics`],
    ['GET', `${P}/openapi.json`],
    ['GET', `${P}/docs`],
    ['POST', `${P}/rr/finalize`],       // dropped by ticket 15 Q5
    ['GET', `${P}/rr/publish/status`],  // removed by ticket 26, not deferred
  ];
  for (const [method, path] of notRoutes) {
    assert.ok(!allowed(method, path), `${method} ${path} should not be proxied`);
  }
});

// Each has a test of its own above.
const TESTED_ALONE = [
  ['PUT', `${P}/player/1001`],
  ['GET', `${P}/rr/publish/preview`],
];

test('every entry on the list is reached by a path tested here', () => {
  // Removing an entry must turn something red. `/events/update` was on no list, so deleting
  // it would have broken the roster cap with every test green.
  const paths = [...IN_USE_TODAY, ...LEAGUE_MANAGER, ...RESERVED, ...TESTED_ALONE];
  const tested = new Set(paths.flatMap(([method, raw]) => {
    const path = normalisePath(raw);
    return [`${method} ${path}`, findLeagueManagerRoute(method, path)];
  }));
  const untested = [PUBLIC_ROUTES, ADMIN_ROUTES, LEAGUE_MANAGER_ROUTES].flatMap(Object.keys)
    .filter((route) => !tested.has(route));
  assert.deepStrictEqual(untested, []);
});

test('the lists are well formed', () => {
  for (const routes of [PUBLIC_ROUTES, ADMIN_ROUTES, LEAGUE_MANAGER_ROUTES]) {
    for (const [route, queryNames] of Object.entries(routes)) {
      const [method, pattern, ...rest] = route.split(' ');
      assert.deepStrictEqual(rest, []);
      assert.ok(['GET', 'POST', 'PUT', 'DELETE'].includes(method), method);
      assert.ok(pattern.startsWith('/'), pattern);
      assert.ok(!pattern.endsWith('/'), pattern);
      assert.ok(Array.isArray(queryNames), route);
    }
  }
  for (const route of OPERATOR_CHECKED_HERE) assert.ok(Object.hasOwn(LEAGUE_MANAGER_ROUTES, route), route);
});
