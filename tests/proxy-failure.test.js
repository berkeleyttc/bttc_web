const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadFunction, request } = require('./helpers');

// The error handler used to crash on a variable it could not see, so visitors got no answer
for (const [when, env] of [
  ['the API is unreachable', { BTTC_API_URL: 'http://127.0.0.1:9', BTTC_API_KEY: 'test-key' }],
  ['the API address is not valid', { BTTC_API_URL: 'not a url', BTTC_API_KEY: 'test-key' }]
]) {
  test(`the proxy answers with an error when ${when}`, async () => {
    const handler = loadFunction('api', env);
    const response = await handler(request('GET', '/.netlify/functions/api/rr/roster'));
    assert.ok(response.statusCode >= 500);
    const body = JSON.parse(response.body);
    assert.ok(body.error);
    assert.ok(!response.body.includes('test-key') && !response.body.includes('127.0.0.1'));
  });
}
