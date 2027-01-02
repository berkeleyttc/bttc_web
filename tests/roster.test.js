const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./page');

const PLAYERS = [{ full_name: 'Ann Able', rating: 1500, status: 'pending', registered_at: '2026-12-25T06:00:00Z' }];
const capacity = (fields) => ({
  confirmed_count: 1, player_cap: 66, spots_available: 65, event_open: true, event_date: '2026-12-25', event_type: 'rr',
  registration_opens_at: '2026-12-24T21:00:00-08:00', registration_closes_at: '2026-12-25T18:00:00-08:00', ...fields
});
const openRoster = (respond, options = {}) =>
  loadPage(['env.js', 'js/bttc-utils.js', 'roster/roster.js'], {
    now: () => Date.parse('2026-12-29T03:00:00-08:00'),  // the device's clock is wrong
    fetch: respond,
    ...options
  }).setup('RosterApp');

for (const [when, time, open, shown] of [
  ['before opening', '2026-12-24T20:59:00-08:00', false, false],
  ['while open', '2026-12-25T12:00:00-08:00', true, true],
  ['later on closing day', '2026-12-25T23:30:00-08:00', false, true],
  ['the day after', '2026-12-26T00:01:00-08:00', false, false]
]) {
  test(`the roster is ${shown ? 'shown' : 'hidden'} ${when}, by the server's clock`, async () => {
    const roster = await openRoster(() => ({ body: { roster: PLAYERS, capacity: capacity({ server_time: time, registration_open: open }) } }));
    assert.equal(roster.shouldShowClosedMessage.value, !shown);
    assert.equal(roster.isRegistrationOpen.value, open);
  });
}

test('a server problem shows an error, not that registration is closed', async () => {
  const roster = await openRoster(() => ({ status: 502, body: { error: 'unavailable' } }));
  assert.equal(roster.shouldShowClosedMessage.value, false);
  assert.match(roster.error.value, /Server error/);
});

test('no event yet means closed', async () => {
  const roster = await openRoster(() => ({ status: 404, body: { detail: 'Event does not exist' } }));
  assert.equal(roster.shouldShowClosedMessage.value, true);
});

// Opens the roster with a server that can change its answer
const liveRoster = async (first, options = {}) => {
  const live = { body: first };
  live.page = loadPage(['env.js', 'js/bttc-utils.js', 'roster/roster.js'], {
    now: () => Date.parse('2026-12-25T12:00:00-08:00'),  // fixed, so that delays are exact
    fetch: () => (live.hangs ? new Promise(() => {}) : live.body ? { body: live.body } : { status: 502, body: {} }),
    ...options
  });
  live.app = await live.page.setup('RosterApp');
  live.next = () => live.page.timers.filter((timer) => timer && !timer.repeat).at(-1);
  return live;
};
const list = (names, time, open = true) => ({
  roster: names.map((full_name) => ({ full_name, rating: 1500, status: 'pending' })),
  capacity: capacity({ server_time: time, registration_open: open })
});
const NOON = '2026-12-25T12:00:00-08:00';

test('an open roster page shows new players without a reload, and survives a failed update', async () => {
  const live = await liveRoster(list(['Ann'], NOON));
  assert.equal(live.next().delay, 60 * 1000);
  live.body = list(['Ann', 'Bob'], NOON);
  await live.next().run();
  assert.equal(live.app.players.value.length, 2);

  live.body = null;
  await live.next().run();
  assert.equal(live.app.players.value.length, 2, 'the list stays on screen');
  assert.equal(live.app.error.value, '');
  assert.match(live.app.nextUpdateText.value, /Could not update/);
  assert.equal(live.next().delay, 15 * 1000);

  live.body = list(['Ann', 'Bob', 'Cara'], NOON);
  live.page.context.document.dispatchEvent({ type: 'visibilitychange' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(live.app.players.value.length, 3, 'returning to the tab updates it at once');
});

test('the roster appears at the opening time without a reload', async () => {
  const live = await liveRoster(list([], '2026-12-24T20:59:50-08:00', false));
  assert.equal(live.app.shouldShowClosedMessage.value, true);
  assert.equal(live.next().delay, 10 * 1000);
  live.body = list(['Ann'], '2026-12-24T21:00:00-08:00');
  await live.next().run();
  assert.equal(live.app.shouldShowClosedMessage.value, false);
});

test('no page keeps the roster in the browser, so a reload shows the latest', async () => {
  const live = await liveRoster(list(['Ann'], NOON));
  await live.app.fetchRoster();
  assert.equal(live.page.requests.length, 2);
  assert.equal(live.page.context.sessionStorage.getItem('bttc_roster_cache'), null);
});

test('an update that never ends is given up, and coming back to the tab replaces it', async () => {
  const live = await liveRoster(list(['Ann'], NOON));
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  live.hangs = true;
  live.next().run();
  assert.equal(live.next().delay, 15 * 1000);
  live.next().run();
  await settle();
  assert.equal(live.app.players.value.length, 1);
  assert.match(live.app.nextUpdateText.value, /Could not update/);

  live.next().run();
  live.hangs = false;
  live.body = list(['Ann', 'Bob'], NOON);
  live.page.context.document.dispatchEvent({ type: 'visibilitychange' });
  await settle();
  assert.equal(live.app.players.value.length, 2);
});

test('the waitlist is shown, and an update keeps the order the visitor chose', async () => {
  const people = [{ full_name: 'Ann', rating: 1200 }, { full_name: 'Bob', rating: 1800 }];
  const live = await liveRoster({ ...list([], NOON), roster: people, waitlist: [{ full_name: 'Cara' }] });
  const names = () => Array.from(live.app.players.value, (player) => player.full_name).join();
  assert.equal(live.app.waitlist.value.length, 1);
  assert.equal(names(), 'Bob,Ann');
  live.app.sortBy('full_name');
  const chosen = names();
  assert.equal(chosen, 'Ann,Bob');
  await live.next().run();
  assert.equal(names(), chosen);
});

test('REGISTRATION_CLOSED hides the roster without asking the API', async () => {
  const live = await liveRoster(list(['Ann'], NOON), { env: { REGISTRATION_CLOSED: true } });
  assert.equal(live.app.players.value.length, 0);
  assert.equal(live.page.requests.length, 0);
});

test('the countdown is in words, for a long refresh time too', async () => {
  const at = async (seconds) => (await openRoster(() => ({ body: list(['Ann'], NOON) }), { env: { ROSTER_REFRESH_SECONDS: seconds } })).nextUpdateText.value;
  assert.equal(await at(1), 'Next update in 1 second');
  assert.equal(await at(45), 'Next update in 45 seconds');
  assert.equal(await at(60), 'Next update in 1 minute');
  assert.equal(await at(120), 'Next update in 2 minutes');
  assert.equal(await at(150), 'Next update in 2m 30s');
});

test('a time that is missing or cannot be read does not break the table', async () => {
  const roster = await openRoster(() => ({ body: list(['Ann'], NOON) }));
  assert.equal(roster.formatDatePST('2026-12-25T06:00:00Z'), 'Dec 24, 2026, 10:00:00 PM PST');
  assert.equal(roster.formatDatePST(null), '');
  assert.equal(roster.formatDatePST('yesterday'), 'yesterday');
  for (const event_date of [null, 'soon']) {
    const page = await openRoster(() => ({ body: { roster: PLAYERS, capacity: capacity({ event_date, server_time: NOON }) } }));
    assert.equal(page.formattedEventDate.value + page.eventDayOfWeek.value, '');
  }
});

test('players without a rating are listed after those with one', async () => {
  const roster = await openRoster(() => ({ body: { ...list([], NOON), roster: [{ full_name: 'Ann', rating: null }, { full_name: 'Bob', rating: 900 }, { full_name: 'Cara' }] } }));
  assert.equal(Array.from(roster.players.value, (player) => player.full_name).join(), 'Bob,Ann,Cara');
});

test('an answer that is not a list of players is an error, not an empty roster', async () => {
  const roster = await openRoster(() => ({ body: { roster: 'none' } }));
  assert.match(roster.error.value, /Invalid roster data format/);
});

test('an older API that sends only the players is still shown', async () => {
  const roster = await openRoster(() => ({ body: PLAYERS }));
  assert.equal(roster.players.value.length, 1);
  assert.equal(roster.shouldShowClosedMessage.value, false);
  assert.equal(roster.isRegistrationOpen.value, true);
});

test('an older roster does not replace a newer one', async () => {
  const live = await liveRoster(list(['Ann'], NOON));
  const answer = (names) => ({ ok: true, status: 200, json: async () => list(names, NOON) });
  let finishFirst;
  live.page.context.fetch = () => new Promise((resolve) => { finishFirst = resolve; });
  const first = live.app.fetchRoster();
  live.page.context.fetch = async () => answer(['Ann', 'Bob', 'Cara']);
  await live.app.fetchRoster();
  finishFirst(answer([]));  // it was already on its way when the page stopped waiting for it
  await first;
  assert.equal(live.app.players.value.length, 3);
});

test('without env.js the page says that it cannot connect, and whom to contact', async () => {
  const roster = await openRoster(() => { throw new TypeError('Failed to fetch'); }, { env: null });
  assert.match(roster.error.value, /Unable to connect.*contact BTTC support at [\d-]{12} \(TEXT ONLY\)/);
  assert.match(roster.supportPhone, /^[\d-]{12}$/);
  assert.equal(roster.shouldShowClosedMessage.value, false);
});
