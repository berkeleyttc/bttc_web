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

test('the registration window is titled "Join Waitlist" only for the waitlist', () => {
  const FULL = { isAtCapacity: true, joinsWaitlist: true };
  const FREE = { isAtCapacity: false, joinsWaitlist: false };
  const SEAT_FOR_SOMEONE_WAITING = { isAtCapacity: false, joinsWaitlist: true };
  const titled = (props) => loadPage(SCRIPTS).component('RegistrationDialog').setup({ show: true, successMessage: '', registeredStatus: '', ...props }, { emit() {} }).title.value;
  assert.equal(titled({ capacity: FREE }), 'Complete Registration');
  assert.equal(titled({ capacity: FULL }), 'Join Waitlist');
  assert.equal(titled({ capacity: SEAT_FOR_SOMEONE_WAITING }), 'Join Waitlist');
  // Taking the last spot fills the event
  for (const registeredStatus of ['pending', 'confirmed']) {
    assert.equal(titled({ capacity: FULL, successMessage: 'ok', registeredStatus }), 'Complete Registration');
  }
  assert.equal(titled({ capacity: FULL, successMessage: 'ok', registeredStatus: 'waitlist' }), 'Join Waitlist');
  // The template must show it
  assert.match(loadPage(SCRIPTS).component('RegistrationDialog').template, /id="registration-dialog-title"[^>]*>\{\{ title \}\}</);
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

test('an error about what was typed is shown in words, without repeating what was typed', async () => {
  const detail = [
    { type: 'missing', loc: ['body', 'first_name'], msg: 'Field required', input: { phone_number: '5105550111' } },
    { type: 'value_error', loc: ['body', 'token'], msg: 'Value error, Token must be exactly 6 digits', input: 4321, ctx: { error: {} } }
  ];
  const handle = loadPage(SCRIPTS).component('handleApiResponse');
  await assert.rejects(handle({ ok: false, status: 422, json: async () => ({ detail }) }),
    { message: 'first name: Field required. Token must be exactly 6 digits' });
  await assert.rejects(handle({ ok: false, status: 404, json: async () => ({ detail: 'Event does not exist' }) }), { message: 'Event does not exist' });
});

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

test('a status check that never ends is given up, and coming back to the tab replaces it', async () => {
  let answer = () => ({ body: BEFORE_OPENING });
  const page = loadPage(SCRIPTS, { now: () => Date.parse('2026-12-24T20:58:00-08:00'), fetch: () => answer() });
  const app = await page.setup('RegistrationApp');
  const lastTimer = () => page.timers.filter(Boolean).at(-1);
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  answer = () => new Promise(() => {});  // as when a phone changes network
  lastTimer().run();
  assert.equal(lastTimer().delay, 15 * 1000);
  lastTimer().run();
  await settle();
  assert.match(app.statusError.value, /Unable to connect/);
  assert.equal(app.isLoadingStatus.value, false);

  lastTimer().run();  // the next one hangs too, and the visitor returns
  answer = () => ({ body: { ...OPEN_CAPACITY, server_time: '2026-12-24T21:00:00-08:00' } });
  page.context.document.dispatchEvent({ type: 'visibilitychange' });
  await settle();
  assert.equal(app.registrationOpen.value, true);
  assert.equal(app.statusError.value, '');
  assert.equal(page.timers.filter(Boolean).length, 1, 'only one check is waiting');
});

test('an open page checks again at closing time, but never in a tight loop', async () => {
  const delayAt = async (server_time) => {
    const { page } = await openPage({ server_time }, { now: () => Date.parse(server_time) });
    return page.timers.filter(Boolean).at(-1).delay;
  };
  assert.equal(await delayAt('2026-12-25T17:58:00-08:00'), 2 * 60 * 1000);
  assert.equal(await delayAt('2026-12-25T17:59:59.990-08:00'), 1000);
});

test('an event that was called off is not announced as the next opening', async () => {
  const calledOff = { registration_open: false, event_open: false, server_time: '2026-12-23T12:00:00-08:00' };
  assert.equal((await openPage(calledOff)).app.nextOpening.value, 'Thursday, December 31, 2026 at 9:00 PM PST');
});

test('"Updated ... ago" keeps counting, from the latest numbers', () => {
  const page = loadPage(SCRIPTS);
  const { formatLastUpdated } = page.component('CapacityBanner').methods;
  assert.equal(formatLastUpdated.call({ now: 100_000 }, 100_000), 'just now');
  assert.equal(formatLastUpdated.call({ now: 340_000 }, 100_000), '4 minutes ago');
  assert.equal(formatLastUpdated.call({ now: 90_000 }, 100_000), 'just now', 'newer than the last tick');
  const list = page.component('PlayerList').setup({ capacityLastUpdated: 1, capacity: {} }, { emit() {} });
  assert.equal(list.capacityLastUpdated, undefined, 'a copy made here would hide later updates');
});

for (const [action, open, message] of [
  ['register', 'handleRegisterPlayer', 'registration'], ['unregister', 'handleUnregisterPlayer', 'unregistration']
]) {
  const confirm = `confirm${message[0].toUpperCase()}${message.slice(1)}`;
  test(`a refused or failed ${action} request is shown as an error, not as done`, async () => {
    let answer = { body: { success: false, message: 'Registration has closed', capacity: OPEN_CAPACITY } };
    const { app } = await signedIn({ [`/rr/${action}`]: () => answer });
    const registeredBefore = app.players.value[0].is_registered = action === 'unregister';
    app[open](0);
    await app[confirm]({ comments: '' });
    assert.equal(app[`${message}ErrorMessage`].value, 'Registration has closed');
    assert.equal(app[`${message}SuccessMessage`].value, '');

    answer = { status: 500, body: {} };
    await app[confirm]({ comments: '' });
    assert.match(app[`${message}ErrorMessage`].value, /did not get an answer.*may have gone through/);
    assert.equal(app.players.value[0].is_registered, registeredBefore);
    assert.equal(app.isSubmitting.value, false);
  });
}

for (const how of ['typed', 'remembered']) {
  test(`the phone number reaches the page when it is ${how}`, async () => {
    const page = loadPage(SCRIPTS, { fetch: () => ({ body: { players: [PLAYER], capacity: OPEN_CAPACITY } }) });
    if (how === 'remembered') page.context.document.cookie = 'bttc_signed_in_phone=5105550111';
    const events = [];
    const lookup = await page.setup('PlayerLookup', { registrationOpen: true }, (...event) => events.push(event));
    if (how === 'typed') {
      lookup.phoneInput.value = '510-555-0111';
      await lookup.handleSubmit({ preventDefault() {} });
    }
    assert.equal(events.length, 1);
    assert.equal(events[0][0], 'player-found');
    assert.equal(events[0][2], '5105550111');
  });
}

test('closing a dialog returns the keyboard to the player it was about', async () => {
  const { page, app } = await signedIn();
  let focused = 0;
  page.context.document.querySelectorAll = () => [{ querySelector: () => ({ focus: () => { focused += 1; } }) }];
  app.handleRegisterPlayer(0);
  assert.equal(app.showRegistrationDialog.value, true);
  await app.closeDialogs();
  assert.equal(app.showRegistrationDialog.value, false);
  assert.equal(focused, 1);
});

// ---- A registration or unregistration that gets no answer, or is refused ----
const never = () => new Promise(() => {});
const settle = () => new Promise((resolve) => setImmediate(resolve));
const found = (state) => () => ({ body: { players: [{ ...PLAYER, is_on_waitlist: false, waitlist_position: null, status: null, ...state }], capacity: OPEN_CAPACITY } });
const PENDING = { is_registered: true, status: 'pending' };
const lookups = (page) => page.requests.filter((r) => r.url.includes('/rr/search?phone=5105550111'));

// Runs the 15 second limits of the requests that are waiting now
const passTime = async (page) => {
  page.timers.filter((timer) => timer?.delay === 15000).forEach((timer) => timer.run());
  await settle();
};
const register = async (app) => { app.handleRegisterPlayer(0); await app.confirmRegistration({ paymentMethod: 'zelle_venmo', comments: '' }); };
const unregister = async (app) => { app.handleUnregisterPlayer(0); await app.confirmUnregistration({ comments: '' }); };

for (const [name, route, send, message] of [
  ['registration', '/rr/register', register, 'registrationErrorMessage'],
  ['unregistration', '/rr/unregister', unregister, 'unregistrationErrorMessage']
]) {
  test(`a ${name} that never gets an answer ends, and says it may have gone through`, async () => {
    const { page, app } = await signedIn({ [route]: never, '/rr/search': never });
    const sending = send(app);
    await settle();
    assert.equal(app.isSubmitting.value, true);
    await passTime(page);
    assert.equal(lookups(page).length, 1, 'the player is looked up again');
    assert.equal(app.isSubmitting.value, true);
    await passTime(page);  // the lookup has a limit too
    await sending;
    assert.equal(app.isSubmitting.value, false);
    assert.match(app[message].value, new RegExp(`Your ${name} may have gone through`));
  });

  for (const [when, answer] of [['the connection is lost', () => { throw new TypeError('Failed to fetch'); }], ['the server fails', () => ({ status: 502, body: { error: 'unavailable' } })]]) {
    test(`a ${name} says it may have gone through when ${when}`, async () => {
      const { app } = await signedIn({ [route]: answer, '/rr/search': answer });
      await send(app);
      assert.match(app[message].value, new RegExp(`Your ${name} may have gone through`));
    });
  }
}

test('a registration that went through without an answer is shown, with how to pay', async () => {
  const { page, app } = await signedIn({ '/rr/register': never, '/rr/search': found(PENDING) });
  const sending = register(app);
  await settle();
  await passTime(page);
  await sending;
  assert.equal(app.registrationErrorMessage.value, '');
  assert.match(app.registrationSuccessMessage.value, /Ann Able is registered/);
  assert.equal(app.registrationSuccessStatus.value, 'pending');  // the dialog then shows how to pay
  assert.equal(app.players.value[0].is_registered, true);
  assert.equal(app.players.value[0].status, 'pending');
});

test('a player who is already registered sees their status, not only an error', async () => {
  const refused = () => ({ body: { success: false, message: 'This player is already registered' } });
  let page = await signedIn({ '/rr/register': refused, '/rr/search': found(PENDING) });
  await register(page.app);
  assert.equal(page.app.registrationErrorMessage.value, '');
  assert.equal(page.app.registrationSuccessStatus.value, 'pending');

  page = await signedIn({ '/rr/register': refused, '/rr/search': found({ is_registered: true, is_on_waitlist: true, waitlist_position: 2, status: 'waitlist' }) });
  await register(page.app);
  assert.match(page.app.registrationSuccessMessage.value, /Ann Able is on the waitlist. Position #2/);
  assert.equal(page.app.registrationSuccessStatus.value, 'waitlist');
  assert.equal(page.app.players.value[0].waitlist_position, 2);
});

test('an unregistration that went through without an answer is shown', async () => {
  const { app } = await signedIn({ '/rr/unregister': () => ({ status: 502, body: {} }), '/rr/search': found({ is_registered: false }) });
  Object.assign(app.players.value[0], PENDING);
  await unregister(app);
  assert.equal(app.unregistrationErrorMessage.value, '');
  assert.match(app.unregistrationSuccessMessage.value, /Ann Able is not registered/);
  assert.equal(app.players.value[0].is_registered, false);
});

test('a refused registration still says why', async () => {
  for (const answer of [{ body: { success: false, message: 'Registration has closed' } }, { status: 422, body: { detail: 'Registration has closed' } }]) {
    const { app } = await signedIn({ '/rr/register': () => answer, '/rr/search': found({ is_registered: false }) });
    await register(app);
    assert.match(app.registrationErrorMessage.value, /Registration has closed/);
    assert.equal(app.registrationSuccessMessage.value, '');
    assert.equal(app.players.value[0].is_registered, false);
  }
});

test('nothing is assumed when the lookup does not say whether the player is registered', async () => {
  for (const search of [found({ is_registered: null }), () => ({ body: { players: [], capacity: OPEN_CAPACITY } })]) {
    const { app } = await signedIn({ '/rr/unregister': () => ({ status: 502, body: {} }), '/rr/search': search });
    Object.assign(app.players.value[0], PENDING);
    await unregister(app);
    assert.match(app.unregistrationErrorMessage.value, /may have gone through/);
    assert.equal(app.players.value[0].is_registered, true);
  }
});

test('errors are shown right above the buttons, where the player is looking', () => {
  const page = loadPage(SCRIPTS);
  for (const dialog of ['RegistrationDialog', 'UnregistrationDialog']) {
    const { template } = page.component(dialog);
    const [error, buttons] = [template.indexOf('v-if="errorMessage"'), template.indexOf('class="dialog-buttons"')];
    assert.ok(error > template.indexOf('comments-section') && error < buttons, dialog);
  }
});

// ---- Refusals as the API sends them since League Manager: an HTTP error with a code ----
for (const [status, code, detail, shown] of [
  [409, 'ALREADY_REGISTERED', 'This player is already registered.', /^You are already registered for this event\.$/],
  [409, 'EVENT_CLOSED', 'Registration has not opened yet', /^Registration has not opened yet$/],
  [404, 'PLAYER_NOT_FOUND', 'This player is not present in the system', /^We could not find that player/],
  [403, 'PHONE_MISMATCH', 'x', /^That phone number does not match/],
  [409, 'WAIVER_REQUIRED', 'x', /^You must accept the liability waiver/],
  [403, 'A_NEW_CODE', 'The words of the API', /The words of the API/],
  [429, 'TOO_MANY_PINS', 'Too many wrong PINs. Try again in 15 minutes.', /^Too many wrong PINs\. Try again in 15 minutes\.$/],
  [503, 'DB_BUSY', 'Busy', /temporarily busy/]
]) {
  test(`a registration refused with ${code} says why, and is not reported as maybe done`, async () => {
    const { app } = await signedIn({ '/rr/register': () => ({ status, body: { detail, code } }), '/rr/search': found({ is_registered: false }) });
    await register(app);
    assert.match(app.registrationErrorMessage.value, shown);
    assert.doesNotMatch(app.registrationErrorMessage.value, /may have gone through/);
    assert.equal(app.registrationSuccessMessage.value, '');
    assert.equal(app.isSubmitting.value, false);
  });
}

test('an unregistration refused after too many wrong PINs shows the API’s sentence', async () => {
  const detail = 'Too many wrong PINs. Try again in 15 minutes.';
  const { app } = await signedIn({ '/rr/unregister': () => ({ status: 429, body: { detail, code: 'TOO_MANY_PINS', retry_after: 900 } }), '/rr/search': found({ is_registered: true }) });
  await unregister(app);
  assert.equal(app.unregistrationErrorMessage.value, detail);
});

test('a 200 is a success, whether or not the body says so', async () => {
  const { app } = await signedIn({
    '/rr/register': () => ({ body: { message: 'ok', status: 'confirmed', capacity: OPEN_CAPACITY } }),
    '/rr/unregister': () => ({ body: { message: 'gone', capacity: OPEN_CAPACITY } })
  });
  await register(app);
  assert.equal(app.registrationSuccessStatus.value, 'confirmed');
  await unregister(app);
  assert.equal(app.unregistrationSuccessMessage.value, 'gone');
  assert.equal(app.players.value[0].is_registered, false);
});

test('an open seat that belongs to someone waiting is offered as the waitlist', async () => {
  const { app } = await openPage({ waitlist_count: 1, spots_available: 1 });
  assert.equal(app.capacity.value.isAtCapacity, false);
  assert.equal(app.capacity.value.joinsWaitlist, true);
  const { template } = loadPage(SCRIPTS).component('PlayerList');
  assert.match(template, /:aria-label="\(capacity\.joinsWaitlist \?/);
});

// ---- What the page announces, and what it copes with ----
for (const [when, now, opening] of [
  ['earlier in the week', '2026-12-21T12:00:00-08:00', 'Thursday, December 24, 2026 at 9:00 PM PST'],
  ['on the day, before the time', '2026-12-24T20:59:00-08:00', 'Thursday, December 24, 2026 at 9:00 PM PST'],
  ['on the day, from the time on', '2026-12-24T21:00:00-08:00', 'Thursday, December 31, 2026 at 9:00 PM PST'],
  ['later in the week', '2026-12-26T12:00:00-08:00', 'Thursday, December 31, 2026 at 9:00 PM PST'],
  ['in the week the clocks change', '2027-03-12T12:00:00-08:00', 'Thursday, March 18, 2027 at 9:00 PM PDT']
]) {
  test(`before the event exists, the usual opening is announced ${when}`, async () => {
    const { app } = await openPage({}, { now: () => Date.parse(now), fetch: () => ({ status: 404, body: { detail: 'Event does not exist' } }) });
    assert.equal(app.nextOpening.value, opening);
  });
}

test('the usual opening can be at half past', async () => {
  const at = async (now) => (await openPage({}, {
    now: () => Date.parse(now), fetch: () => ({ status: 404, body: {} }), env: { REGISTRATION_OPENING_HOUR: 20, REGISTRATION_OPENING_MINUTE: 30 }
  })).app.nextOpening.value;
  assert.equal(await at('2026-12-24T20:29:00-08:00'), 'Thursday, December 24, 2026 at 8:30 PM PST');
  assert.equal(await at('2026-12-24T20:30:00-08:00'), 'Thursday, December 31, 2026 at 8:30 PM PST');
});

test('a date that is missing or cannot be read is left out', async () => {
  for (const event_date of [null, 'soon']) {
    const { app } = await openPage({ event_date });
    assert.equal(app.formattedEventDate.value, '');
    assert.equal(app.eventDayOfWeek.value, '');
  }
});

test('"Updated ... ago" gives the time once the numbers are over an hour old', () => {
  const { formatLastUpdated } = loadPage(SCRIPTS).component('CapacityBanner').methods;
  const taken = Date.parse('2026-12-25T13:05:00-08:00');
  const after = (seconds) => formatLastUpdated.call({ now: taken + seconds * 1000 }, taken);
  assert.equal(after(2), '2 seconds ago');
  assert.equal(after(60), '1 minute ago');
  assert.equal(after(59 * 60 + 59), '59 minutes ago');
  assert.equal(after(60 * 60), '1:05 PM');
});

test('a browser that keeps nothing, or a damaged list of numbers, does not stop the sign-in', async () => {
  for (const localStorage of [
    { getItem: () => '{not json', setItem: () => {} },
    { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } }
  ]) {
    const page = loadPage(SCRIPTS, { fetch: () => ({ body: { players: [PLAYER], capacity: OPEN_CAPACITY } }) });
    page.context.localStorage = localStorage;
    const events = [];
    const lookup = await page.setup('PlayerLookup', { registrationOpen: true }, (name) => events.push(name));
    assert.equal(lookup.phoneHistory.value.length, 0);
    lookup.phoneInput.value = '510-555-0111';
    await lookup.handleSubmit({ preventDefault() {} });
    assert.deepEqual(events, ['player-found']);
  }
});

test('an answer without the capacity asks for another try', async () => {
  const { app } = await openPage({});
  app.handlePlayerFound([PLAYER], '5105550111');  // the form of an older API
  assert.equal(app.players.value.length, 1);
  assert.match(app.error.value, /Capacity information is missing/);
});

test('an older status answer does not replace a newer one', async () => {
  const { page, app } = await openPage({});
  const answer = (confirmed_count) => ({ ok: true, status: 200, json: async () => ({ ...OPEN_CAPACITY, confirmed_count }) });
  let finishFirst;
  page.context.fetch = () => new Promise((resolve) => { finishFirst = resolve; });
  const first = app.loadStatus();
  page.context.fetch = async () => answer(20);
  await app.loadStatus();
  finishFirst(answer(5));  // it was already on its way when the page stopped waiting for it
  await first;
  assert.equal(app.capacity.value.confirmedCount, 20);
});

test('a waitlist place without a number is still announced as the waitlist', async () => {
  let { app } = await signedIn({ '/rr/register': () => ({ body: { on_waitlist: true, capacity: OPEN_CAPACITY } }) });
  await register(app);
  assert.equal(app.registrationSuccessMessage.value, "You're on the waitlist!");
  ({ app } = await signedIn({ '/rr/register': () => ({ status: 502, body: {} }), '/rr/search': found({ is_registered: true, is_on_waitlist: true }) }));
  await register(app);
  assert.equal(app.registrationSuccessMessage.value, 'Ann Able is on the waitlist.');
});

test('a registration found without a status is shown how to pay', async () => {
  const { app } = await signedIn({ '/rr/register': () => ({ status: 502, body: {} }), '/rr/search': found({ is_registered: true, status: null }) });
  await register(app);
  assert.equal(app.registrationSuccessStatus.value, 'pending');
});

test('without env.js the page says that it cannot connect, and whom to contact', async () => {
  const page = loadPage(SCRIPTS, { env: null, fetch: () => { throw new TypeError('Failed to fetch'); } });
  const app = await page.setup('RegistrationApp');
  assert.match(app.statusError.value, /Unable to connect.*contact BTTC support at [\d-]{12} \(TEXT ONLY\)/);
  assert.equal(app.registrationOpen.value, false);
  const lookup = await page.setup('PlayerLookup', { registrationOpen: false });
  assert.match(lookup.supportPhone, /^[\d-]{12}$/);
});

test('an env.js without the two switches leaves both off', async () => {
  const { app } = await openPage({}, { env: { DEV_OVERRIDE: undefined, REGISTRATION_CLOSED: undefined } });
  assert.deepEqual([app.devOverride, app.registrationClosed, app.registrationOpen.value], [false, false, true]);
});
