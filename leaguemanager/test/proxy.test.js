/**
 * The proxy's own failure path: what the browser gets when `bttc_api` cannot be reached.
 *
 * `netlify/functions/api.js` serves every app on the site. Its `catch` logged `targetUrl`,
 * which was declared inside the `try`, so the handler threw a ReferenceError instead of
 * answering, and the browser got Netlify's error page in place of our JSON.
 */
const test = require('node:test');
const assert = require('node:assert');

// The proxy validates its env at import, and which pair it reads depends on USE_DEV_API.
for (const [name, value] of [['BTTC_API_URL', 'http://api.invalid'], ['BTTC_API_KEY', 'k'],
                             ['BTTC_API_DEV_URL', 'http://dev.invalid'], ['BTTC_DEV_API_KEY', 'k']]) {
  process.env[name] = process.env[name] || value;
}
const { handler } = require('../../netlify/functions/api.js');

test('an unreachable API answers 500 PROXY_ERROR, not a crash', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
  t.mock.method(console, 'error', () => {});
  const res = await handler({
    httpMethod: 'GET', path: '/.netlify/functions/api/rr/roster', headers: {},
  });
  assert.strictEqual(res.statusCode, 500);
  assert.strictEqual(JSON.parse(res.body).code, 'PROXY_ERROR');
});
