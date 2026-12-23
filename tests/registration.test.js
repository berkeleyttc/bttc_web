const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./page');

const SCRIPTS = ['env.js', 'js/bttc-utils.js', 'registration/registration.js'];
const OPEN_CAPACITY = {
  roster_full: false, confirmed_count: 1, player_cap: 66, spots_available: 65, event_open: true,
  event_date: '2026-12-25', event_type: 'rr', waitlist_count: 0
};
const PLAYER = { bttc_id: '9001', internal_user_id: '11', first_name: 'Ann', last_name: 'Able', is_registered: false };
const FRIDAY_NOON = Date.parse('2026-12-25T12:00:00-08:00');

// Signs in as PLAYER on an open registration page
const signedIn = async (respond = {}, options = {}) => {
  const page = loadPage(SCRIPTS, {
    now: () => FRIDAY_NOON,
    fetch: ({ url }) => {
      const route = Object.keys(respond).find((name) => url.includes(name));
      return route ? respond[route]() : { body: OPEN_CAPACITY };
    },
    ...options
  });
  const app = await page.setup('RegistrationApp');
  app.handlePlayerFound({ players: [PLAYER], capacity: OPEN_CAPACITY }, '5105550111');
  return { page, app };
};

test('registering and unregistering send the phone number the player signed in with', async () => {
  const done = () => ({ body: { success: true, message: 'ok', capacity: OPEN_CAPACITY } });
  const { page, app } = await signedIn({ '/rr/register': done, '/rr/unregister': done });
  app.handleRegisterPlayer(0);
  await app.confirmRegistration({ paymentMethod: 'zelle_venmo', comments: '' });
  app.handleUnregisterPlayer(0);
  await app.confirmUnregistration({ comments: '' });
  for (const route of ['/rr/register', '/rr/unregister']) {
    assert.equal(page.requests.find((r) => r.url.endsWith(route)).body.phone_number, '5105550111');
  }
});

test('the waiver is sent as its own fields, not inside the comments', async () => {
  const { page, app } = await signedIn({ '/rr/register': () => ({ body: { success: true, capacity: OPEN_CAPACITY } }) });
  let sent;
  const dialog = page.component('RegistrationDialog').setup({ show: true }, { emit: (name, data) => { sent = data; } });
  dialog.handleConfirm();
  assert.equal(sent, undefined, 'nothing is sent until the waiver is accepted');

  dialog.waiverAccepted.value = true;
  dialog.comments.value = 'Arriving late';
  dialog.handleConfirm();
  app.handleRegisterPlayer(0);
  await app.confirmRegistration(sent);

  const { body } = page.requests.find((r) => r.url.endsWith('/rr/register'));
  assert.equal(body.waiver_accepted, true);
  assert.match(body.waiver_version, /^liability_waiver_[\w.-]+$/);
  assert.equal(body.comments, 'Arriving late');
});

test('the waiver version the page sends is a file on the site', () => {
  const { existsSync } = require('node:fs');
  const page = loadPage(SCRIPTS);
  const dialog = page.component('RegistrationDialog').setup({ show: true }, { emit() {} });
  assert.ok(existsSync(require('node:path').join(require('./page').ROOT, 'registration', dialog.WAIVER_FILE)));
});
