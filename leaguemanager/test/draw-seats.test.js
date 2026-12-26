/** `draw-seats.js` -- when a committed draw no longer seats tonight's roster. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { drawOutOfDate } from '../draw-seats.js';

const groups = (...ids) => ids.map((g) => ({ players: g.map((id) => ({ user_id: id })) }));
const roster = (...ids) => ids.map((id) => ({ user_id: id }));

describe('the draw against the roster', () => {
  it('says nothing before there is a draw', () => {
    assert.equal(drawOutOfDate([], roster(1, 2)), null);
  });

  it('says nothing while the same people are seated, in any order', () => {
    assert.equal(drawOutOfDate(groups([1, 2], [3]), roster(3, 1, 2)), null);
  });

  it('gives both counts when they differ', () => {
    assert.match(drawOutOfDate(groups([1, 2]), roster(1, 2, 3)),
      /^The draw is out of date — the roster has 3 players and the draw seats 2\./);
    assert.match(drawOutOfDate(groups([1, 2]), roster(1)),
      /the roster has 1 players and the draw seats 2/);
  });

  it('sees one player leaving as another joins', () => {
    const text = drawOutOfDate(groups([1, 2], [3]), roster(1, 2, 4));
    assert.match(text, /^The draw is out of date — it seats someone who is no longer on the roster/);
    assert.match(text, /Printing is unavailable until it is re-run\.$/);
  });
});
