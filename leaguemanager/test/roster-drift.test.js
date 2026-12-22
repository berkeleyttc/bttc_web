/**
 * `roster-drift.js` -- "2 players registered since you loaded" (ticket 14 Q5).
 *
 * Public registration writes to the roster while the desk holds the copy it read, and the
 * lease cannot stop it. Without the notice the operator meets it at the commit, as a
 * refusal whose advice (re-run the draw) uses the same old roster and fails again.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { afterRosterRead, observeRoster, rosterDrift } from '../roster-drift.js';

const T1 = '2026-08-24T18:05:00', T2 = '2026-08-24T18:20:00';

/** A desk that read `loaded` players and has polled once, seeing the same roster. */
const settled = (loaded) => observeRoster(afterRosterRead(loaded),
  { roster_count: loaded, roster_updated_at: T1 });

const text = (state, loaded, count, at) =>
  rosterDrift(observeRoster(state, { roster_count: count, roster_updated_at: at }), loaded);

describe('the roster moved under the desk', () => {
  it('says nothing while nothing has moved, or before the first poll', () => {
    assert.equal(rosterDrift(afterRosterRead(60), 60), null);
    assert.equal(text(settled(60), 60, 60, T1), null);
  });

  it('counts the players who registered', () => {
    assert.equal(text(settled(60), 60, 62, T2), '2 players registered since you loaded.');
    assert.equal(text(settled(60), 60, 61, T2), '1 player registered since you loaded.');
  });

  it('sees one who registered before the first poll', () => {
    assert.match(text(afterRosterRead(60), 60, 61, T2), /^1 player/);
  });

  it('claims no count when the roster shrank or only the time moved', () => {
    const changed = 'The roster changed since you loaded.';
    assert.equal(text(settled(60), 60, 59, T2), changed);
    assert.equal(text(settled(60), 60, 60, T2), changed, 'one left and one joined');
  });

  it('stays up until the roster is read again', () => {
    const moved = observeRoster(settled(60), { roster_count: 61, roster_updated_at: T2 });
    assert.match(text(moved, 60, 61, T2), /^1 player/);
    assert.equal(text(afterRosterRead(61), 61, 61, T2), null);
  });

  it('says nothing about the desk’s own write', () => {
    // The write moves the server's timestamp too, and up to 30 seconds pass before a poll.
    const own = afterRosterRead(61);
    assert.equal(rosterDrift(own, 61), null);
    assert.equal(text(own, 61, 61, T2), null);
  });

  it('ignores a lock reply that carries no roster (an acquire, a takeover)', () => {
    const s = settled(60);
    assert.deepEqual(observeRoster(s, { holder: null }), s);
  });
});
