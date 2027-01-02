/** `draw-seats.js` -- when a committed draw no longer seats tonight's roster. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { drawOutOfDate, rosterChangedInPlay } from '../draw-seats.js';

const groups = (...ids) => ids.map((g) => ({ players: g.map((id) => ({ user_id: id })) }));
const roster = (...ids) => ids.map((id) => ({ user_id: id }));
const night = (drawn, onRoster, extra) => (
  { groups: drawn, roster: onRoster, matches: [], unsentScores: false, resultsApplied: false,
    ...extra });
const NOTICE = 'The roster has changed since the draw. Play has started, so the draw stays as it is.';

describe('the draw against the roster', () => {
  it('says nothing before there is a draw', () => {
    assert.equal(drawOutOfDate(night([], roster(1, 2))), null);
  });

  it('says nothing while the same people are seated, in any order', () => {
    assert.equal(drawOutOfDate(night(groups([1, 2], [3]), roster(3, 1, 2))), null);
  });

  it('gives both counts when they differ', () => {
    assert.match(drawOutOfDate(night(groups([1, 2]), roster(1, 2, 3))),
      /^The draw is out of date — the roster has 3 players and the draw seats 2\./);
    assert.match(drawOutOfDate(night(groups([1, 2]), roster(1))),
      /the roster has 1 players and the draw seats 2/);
  });

  it('sees one player leaving as another joins', () => {
    const text = drawOutOfDate(night(groups([1, 2], [3]), roster(1, 2, 4)));
    assert.match(text, /^The draw is out of date — it seats someone who is no longer on the roster/);
    assert.match(text, /Printing is unavailable until it is re-run\.$/);
  });
});

describe('the draw against the roster once play has started', () => {
  const changed = [
    ['a score on the server', { matches: [{}] }],
    ['a score typed and not sent', { unsentScores: true }],
    ['results applied and the scores cleared', { resultsApplied: true }],
  ];

  for (const [when, extra] of changed) {
    it('gives a notice and no block with ' + when, () => {
      for (const onRoster of [roster(1, 2, 3), roster(1), roster(1, 4)]) {
        const session = night(groups([1, 2]), onRoster, extra);
        assert.equal(drawOutOfDate(session), null);
        assert.equal(rosterChangedInPlay(session), NOTICE);
      }
    });
  }

  it('gives no notice before play, with no draw, or while the same people are seated', () => {
    assert.equal(rosterChangedInPlay(night(groups([1, 2]), roster(1, 2, 3))), null);
    assert.equal(rosterChangedInPlay(night([], roster(1, 2), { matches: [{}] })), null);
    assert.equal(rosterChangedInPlay(night(groups([1, 2]), roster(2, 1), { matches: [{}] })), null);
  });
});
