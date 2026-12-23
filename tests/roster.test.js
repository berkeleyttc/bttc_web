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
const liveRoster = async (first) => {
  const live = { body: first };
  live.page = loadPage(['env.js', 'js/bttc-utils.js', 'roster/roster.js'], { fetch: () => (live.body ? { body: live.body } : { status: 502, body: {} }) });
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
