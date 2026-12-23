const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startFakeApi, loadFunction, request } = require('./helpers');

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

test('the status and the answer of the API reach the page', async () => {
  const fake = await startFakeApi();
  try {
    const handler = loadFunction('api', { BTTC_API_URL: fake.url, BTTC_API_KEY: 'test-key' });
    for (const status of [400, 404, 409, 500]) {
      Object.assign(fake.answer, { status, body: `{"detail":"reason ${status}"}` });
      const response = await handler(request('GET', '/.netlify/functions/api/rr/roster'));
      assert.equal(response.statusCode, status);
      assert.equal(JSON.parse(response.body).detail, `reason ${status}`);
    }
  } finally {
    fake.close();
  }
});

test('a body that Netlify encoded is decoded', async () => {
  const fake = await startFakeApi();
  try {
    const handler = loadFunction('api', { BTTC_API_URL: fake.url, BTTC_API_KEY: 'test-key' });
    const body = '{"first_name":"Ángel"}';
    await handler({ ...request('POST', '/.netlify/functions/api/rr/register'), body: Buffer.from(body).toString('base64'), isBase64Encoded: true });
    assert.equal(fake.requests[0].body, body);
  } finally {
    fake.close();
  }
});
