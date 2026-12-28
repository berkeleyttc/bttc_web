const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./page');

const load = (options) => loadPage(['env.js', 'js/bttc-utils.js'], options);

test('an answer that is not JSON, such as a hosting error page, still gives a readable error', async () => {
  const handle = load().component('handleApiResponse');
  const notJson = async () => { throw new SyntaxError('Unexpected token <'); };
  await assert.rejects(handle({ ok: false, status: 504, statusText: 'Gateway Timeout', json: notJson }), { message: 'Gateway Timeout', status: 504, code: null });
  await assert.rejects(handle({ ok: false, status: 504, statusText: '', json: notJson }), { message: 'HTTP 504' });
  await assert.rejects(handle({ ok: true, status: 200, json: notJson }), { message: 'Invalid response from server. Please try again.' });
});

test('a problem that names no field is shown without one', async () => {
  const detail = [{ type: 'json_invalid', msg: 'JSON decode error' }];
  await assert.rejects(load().component('handleApiResponse')({ ok: false, status: 422, json: async () => ({ detail }) }), { message: 'JSON decode error' });
});

test('each kind of failure has its own sentence, and all say whom to contact', () => {
  const describe = load({ env: { SUPPORT_PHONE: '510-555-0199', SUPPORT_METHOD: 'TEXT ONLY' } }).component('getErrorMessage');
  const http = (status) => Object.assign(new Error('x'), { response: { status } });
  for (const [error, sentence] of [
    [new TypeError('x'), /^Unable to connect to the server/],
    [Object.assign(new Error('x'), { name: 'AbortError' }), /^Unable to connect to the server/],
    [new Error('Load failed'), /^Unable to connect to the server/],
    [http(503), /^Service unavailable: The service is temporarily busy/],
    [http(500), /^Server error/],
    [http(404), /^Service not found/],
    [new Error('Too many names'), /^An error occurred during player search: Too many names\./],
    [undefined, /^An unexpected error occurred during player search\./]
  ]) {
    const message = describe(error, 'player search');
    assert.match(message, sentence);
    assert.match(message, /510-555-0199 \(TEXT ONLY\)/);
  }
});

test('a phone number is accepted however it is written, and a wrong one says what is wrong', () => {
  const check = load().component('validatePhone');
  for (const written of ['5105550111', '510-555-0111', '(510) 555 0111', '+1 510 555 0111']) {
    assert.equal(check(written).phone, '5105550111', written);
  }
  for (const [written, message] of [
    ['', /enter a phone number/], ['abc', /enter a phone number/], ['510555011', /at least 10/], ['51055501112', /exactly 10/],
    ['0105550111', /area code/], ['5101550111', /format/]
  ]) {
    const { valid, message: shown } = check(written);
    assert.equal(valid, false, written);
    assert.match(shown, message);
  }
});

test('an email address needs a name, an @ and a dot', () => {
  const check = load().component('validateEmail');
  assert.equal(check(' ann@example.org ').valid, true);
  for (const wrong of ['ann', 'ann@example', '@example.org', 'ann able@example.org']) assert.match(check(wrong).message, /valid email/, wrong);
  for (const missing of ['', '  ', undefined]) assert.match(check(missing).message, /enter an email/);
});

test('a saved value is found among the other cookies of the site', () => {
  const page = load();
  const read = page.component('getCookie');
  page.context.document.cookie = 'other=1;   phone=5105550111; phone_old=2';
  assert.equal(read('phone'), '5105550111');
  assert.equal(read('phone_old'), '2');
  assert.equal(read('pho'), null);
});

test('an older API that refuses without a reason is still a refusal', async () => {
  const page = load({ fetch: () => ({ body: { success: false } }) });
  await assert.rejects(page.component('postChange')('/rr/register', {}), (error) => {
    const message = page.component('getChangeError')(error, 'registration', 'look');
    assert.match(message, /The register request was refused/);
    assert.doesNotMatch(message, /may have gone through/);
    return true;
  });
});

test('without env.js the forms still check numbers and use the club\'s time', () => {
  const page = load({ env: null });
  assert.equal(page.component('validatePhone')('5105550111').valid, true);
  assert.equal(page.component('validatePhone')('510555').valid, false);
  assert.equal(page.component('formatClubTime')(Date.parse('2026-12-25T05:00:00Z')), 'Thursday, December 24, 2026 at 9:00 PM PST');
});
