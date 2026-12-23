const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./page');

const SCRIPTS = ['env.js', 'js/bttc-utils.js', 'registration/registration.js'];
const OPEN_CAPACITY = {
  roster_full: false, confirmed_count: 1, player_cap: 66, spots_available: 65, event_open: true,
  event_date: '2026-12-25', event_type: 'rr', waitlist_count: 0, registration_open: true,
  registration_opens_at: '2026-12-24T21:00:00-08:00', registration_closes_at: '2026-12-25T18:00:00-08:00',
  server_time: '2026-12-25T12:00:00-08:00'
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

const openPage = async (capacity, options = {}) => {
  const page = loadPage(SCRIPTS, { now: () => FRIDAY_NOON, fetch: () => ({ body: { ...OPEN_CAPACITY, ...capacity } }), ...options });
  return { page, app: await page.setup('RegistrationApp') };
};
const WRONG_CLOCK = Date.parse('2026-12-29T03:00:00-08:00');  // a Tuesday

test('the server decides whether registration is open, not the clock on the device', async () => {
  assert.equal((await openPage({}, { now: () => WRONG_CLOCK })).app.registrationOpen.value, true);
  assert.equal((await openPage({ registration_open: false })).app.registrationOpen.value, false);
  assert.equal((await openPage({ registration_open: false, event_open: false })).app.registrationOpen.value, false);
});

test('an API that reports no schedule falls back to the event status', async () => {
  const old = { registration_open: undefined, registration_opens_at: undefined, registration_closes_at: undefined, server_time: undefined };
  assert.equal((await openPage(old)).app.registrationOpen.value, true);
  assert.equal((await openPage({ ...old, event_open: false })).app.registrationOpen.value, false);
});

test('REGISTRATION_CLOSED still closes the page', async () => {
  const page = loadPage(SCRIPTS, { fetch: () => ({ body: OPEN_CAPACITY }), env: { REGISTRATION_CLOSED: true } });
  assert.equal((await page.setup('RegistrationApp')).registrationOpen.value, false);
});

test('the next opening comes from the event, and before one exists from the usual time', async () => {
  const wednesday = { registration_open: false, server_time: '2026-12-23T12:00:00-08:00' };
  assert.equal((await openPage(wednesday, { now: () => WRONG_CLOCK })).app.nextOpening.value, 'Thursday, December 24, 2026 at 9:00 PM PST');

  const { app } = await openPage({}, { fetch: () => ({ status: 404, body: { detail: 'Event does not exist' } }) });
  assert.equal(app.registrationOpen.value, false);
  assert.equal(app.statusError.value, '');
  assert.match(app.nextOpening.value, /^Thursday, December 31, 2026/);
});

test('a server problem is not reported as closed registration', async () => {
  const { app } = await openPage({}, { fetch: () => ({ status: 502, body: { error: 'unavailable' } }) });
  assert.equal(app.registrationOpen.value, false);
  assert.equal(app.schedule.value, null);
  assert.match(app.statusError.value, /technical difficulties/);
});

for (const [status, extra] of [['confirmed', {}], ['pending', {}], ['waitlist', { on_waitlist: true, waitlist_position: 2 }]]) {
  test(`a new registration shows the status the server gave it: ${status}`, async () => {
    const { app } = await signedIn({ '/rr/register': () => ({ body: { success: true, status, capacity: OPEN_CAPACITY, ...extra } }) });
    app.handleRegisterPlayer(0);
    await app.confirmRegistration({ paymentMethod: 'zelle_venmo', comments: '' });
    assert.equal(app.players.value[0].status, status);
    assert.equal(app.registrationSuccessStatus.value, status);
  });
}

test('a double click sends one request', async () => {
  let finish;
  const waiting = new Promise((resolve) => { finish = resolve; });
  const slow = async () => { await waiting; return { body: { success: true, capacity: OPEN_CAPACITY } }; };
  const { page, app } = await signedIn({ '/rr/register': slow, '/rr/unregister': slow });
  app.handleRegisterPlayer(0);
  const clicks = [app.confirmRegistration({}), app.confirmRegistration({})];
  finish();
  await Promise.all(clicks);
  app.handleUnregisterPlayer(0);
  await Promise.all([app.confirmUnregistration({}), app.confirmUnregistration({})]);
  assert.equal(page.requests.filter((r) => r.url.endsWith('/rr/register')).length, 1);
  assert.equal(page.requests.filter((r) => r.url.endsWith('/rr/unregister')).length, 1);
});

test('only a missing player is offered account activation', async () => {
  const { app } = await openPage({});
  app.handlePlayerFound({ players: [], capacity: OPEN_CAPACITY }, '5105550199');
  assert.equal(app.playerNotFound.value, true);
  app.handleLookupError('Server error');
  assert.equal(app.playerNotFound.value, false);
  assert.equal(app.error.value, 'Server error');
  const { template } = loadPage(SCRIPTS).component('RegistrationApp');
  assert.match(template, /v-if="playerNotFound" class="error-actions"/);
});

test('a failed automatic sign-in reports the problem and remembers the number', async () => {
  const page = loadPage(SCRIPTS, { fetch: () => ({ status: 502, body: { error: 'unavailable' } }) });
  page.context.document.cookie = 'bttc_signed_in_phone=5105550111';
  const events = [];
  await page.setup('PlayerLookup', { registrationOpen: true }, (name, data) => events.push([name, data]));
  assert.equal(events.length, 1);
  assert.equal(events[0][0], 'lookup-error');
  assert.match(events[0][1], /technical difficulties/);
  assert.match(page.context.document.cookie, /5105550111/);
});

const BEFORE_OPENING = { ...OPEN_CAPACITY, registration_open: false, server_time: '2026-12-24T20:58:00-08:00' };
const TWO_MINUTES = 2 * 60 * 1000;

test('the page opens at the opening time without a reload, by the server clock', async () => {
  let capacity = BEFORE_OPENING;
  // This visitor's clock is three hours slow
  const page = loadPage(SCRIPTS, { now: () => Date.parse('2026-12-24T17:58:00-08:00'), fetch: () => ({ body: capacity }) });
  const app = await page.setup('RegistrationApp');
  assert.equal(app.registrationOpen.value, false);
  const timer = page.timers.filter(Boolean).at(-1);
  assert.equal(timer.delay, TWO_MINUTES);

  capacity = { ...OPEN_CAPACITY, server_time: '2026-12-24T21:00:00-08:00' };
  await timer.run();
  assert.equal(app.registrationOpen.value, true);
});

test('the status is checked again every few minutes, after a failure, and on return to the tab', async () => {
  let answer = { body: { ...BEFORE_OPENING, server_time: '2026-12-23T12:00:00-08:00' } };
  const page = loadPage(SCRIPTS, { fetch: () => answer });
  const app = await page.setup('RegistrationApp');
  const lastTimer = () => page.timers.filter(Boolean).at(-1);
  assert.equal(lastTimer().delay, 5 * 60 * 1000);

  answer = { status: 503, body: {} };
  await lastTimer().run();
  assert.ok(app.statusError.value);
  assert.equal(lastTimer().delay, 15 * 1000);
  assert.equal(page.timers.filter(Boolean).length, 1, 'only one check is ever waiting');

  answer = { body: OPEN_CAPACITY };
  page.context.document.dispatchEvent({ type: 'visibilitychange' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(app.registrationOpen.value, true);
  assert.equal(app.statusError.value, '');
});
