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
