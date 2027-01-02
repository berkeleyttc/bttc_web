const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./page');

const SCRIPTS = ['env.js', 'js/bttc-utils.js', 'signup/signup.js'];

// The dialog can't be closed while a signup is being sent, so it must always end
for (const [when, answer] of [
  ['worked', { body: { success: true } }],
  ['worked, in the words of the newer API', { body: { message: 'ok' } }],
  ['was refused', { status: 409, body: { detail: 'Already signed up', code: 'ALREADY_SIGNED_UP' } }],
  ['was refused in a 200, as the older API does', { body: { success: false, message: 'Already signed up' } }],
  ['failed', { status: 500, body: {} }]
]) {
  test(`the forms can be used again after a signup ${when}`, async () => {
    const page = loadPage(SCRIPTS, { fetch: () => answer });
    const app = await page.setup('PlayerSignupApp');
    const submitting = [];
    const form = { phoneNumber: '510-555-0111', email: '', setSubmitting: (value) => submitting.push(value) };
    app.handlePlayerSelected({ bttc_id: 1, first_name: 'Ann', last_name: 'Able' });
    await app.handleDialogSubmit(form);
    await app.handleNewPlayerSubmit({ ...form, firstName: 'Ann', lastName: 'Able', rating: 100 });
    assert.deepEqual(submitting, [false, false]);
    assert.equal(page.requests.filter((r) => r.url.endsWith('/player/signup')).length, 2);
    for (const [success, error] of [[app.dialogSuccessMessage, app.dialogErrorMessage], [app.successMessage, app.error]]) {
      assert.equal(!!success.value, when.startsWith('worked'));
      assert.equal(!!error.value, !when.startsWith('worked'));
    }
  });
}

for (const [when, answer] of [['never gets an answer', () => new Promise(() => {})], ['loses the connection', () => { throw new TypeError('Failed to fetch'); }]]) {
  test(`a signup that ${when} ends, and says it may have gone through`, async () => {
    const page = loadPage(SCRIPTS, { fetch: answer });
    const app = await page.setup('PlayerSignupApp');
    let shown = 0;
    page.context.document.querySelector = (selector) => selector === '.result .error' ? { scrollIntoView: () => { shown += 1; } } : null;
    const submitting = [];
    const form = { phoneNumber: '510-555-0111', email: '', setSubmitting: (value) => submitting.push(value) };
    app.handlePlayerSelected({ bttc_id: 1, first_name: 'Ann', last_name: 'Able' });
    const sending = [app.handleDialogSubmit(form), app.handleNewPlayerSubmit({ ...form, firstName: 'Ann', lastName: 'Able', rating: 100 })];
    await new Promise((resolve) => setImmediate(resolve));
    page.timers.filter((timer) => timer?.delay === 15000).forEach((timer) => timer.run());
    await Promise.all(sending);
    assert.deepEqual(submitting, [false, false]);
    assert.equal(shown, 1, 'the error below the new player form is scrolled into view');
    for (const message of [app.dialogErrorMessage, app.error]) {
      assert.match(message.value, /Your signup may have gone through.*look up your phone number on the Round Robin Registration page/);
    }
  });
}

test('signup errors are shown right above the buttons', () => {
  const { template } = loadPage(SCRIPTS).component('PlayerDialog');
  const error = template.indexOf('v-if="errorMessage"');
  assert.ok(error > template.indexOf('id="email"') && error < template.indexOf('class="dialog-buttons"'));
});

test('without env.js a search says that it cannot connect, or whom to contact when nobody is found', async () => {
  let answer = () => { throw new TypeError('Failed to fetch'); };
  const page = loadPage(SCRIPTS, { env: null, fetch: () => answer() });
  const app = await page.setup('PlayerSignupApp');
  const search = await page.setup('PlayerSearch', {}, (name, data) => (name === 'players-found' ? app.handlePlayersFound(data) : app.handleSearchError(data)));
  search.searchInput.value = 'Able';
  await search.handleSubmit({ preventDefault() {} });
  assert.match(app.error.value, /Unable to connect/);
  answer = () => ({ body: { players: [], total_found: 0, available_for_signup: 0 } });
  await search.handleSubmit({ preventDefault() {} });
  assert.match(app.error.value, /No players found.*contact BTTC support at [\d-]{12} \(TEXT ONLY\)/);
});
