const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./page');

const SCRIPTS = ['env.js', 'js/bttc-utils.js', 'signup/signup.js'];

// The dialog can't be closed while a signup is being sent, so it must always end
for (const [when, answer] of [
  ['worked', { body: { success: true } }],
  ['was refused', { body: { success: false, message: 'Already signed up' } }],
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
      assert.equal(!!success.value, when === 'worked');
      assert.equal(!!error.value, when !== 'worked');
    }
  });
}
