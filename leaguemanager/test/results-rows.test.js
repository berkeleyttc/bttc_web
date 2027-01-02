/**
 * `results-rows.js` -- the Results tab's rows, printed from the server's numbers.
 *
 * The tab used to add up the deltas, take the bonus from the unrounded sum and round last.
 * The server rounds first, then takes the bonus, then applies the floor of 100, so the
 * number the operator checked before publishing could differ from the one published.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { resultRows } from '../results-rows.js';

const seat = (user_id, seed, rating_at_draw) =>
  ({ user_id, seed, rating_at_draw, first_name: 'P' + seed, last_name: 'Test' });

const group = { ordinal: 1, players: [seat(20, 1, 1500), seat(10, 2, 104)] };
const matches = [{ user_a: 10, user_b: 20, games_a: '1', games_b: '3', delta_a: -8, delta_b: 0.5 }];

const standing = (s, place, over) => ({
  user_id: s.user_id, first_name: s.first_name, last_name: s.last_name, place,
  rating_at_draw: s.rating_at_draw, matches_won: 1, games_won: 3, ...over });

const [one, two] = group.players;

describe('the ratings are the server’s', () => {
  it('prints 1500 for 1500 and +0.5, as the server stores it, not 1501', () => {
    const [r] = resultRows(group, [standing(one, 1,
      { session_change: 0, session_bonus: 0, new_rating: 1500 })], matches);
    assert.equal(r.ratingPost, 1500);
    assert.equal(r.change, '0');
    assert.equal(r.totalChange, '0');
  });

  it('prints the floor of 100 for 104 and -8, not 96', () => {
    const [r] = resultRows(group, [standing(two, 2,
      { session_change: -8, session_bonus: 0, new_rating: 100 })], matches);
    assert.equal(r.ratingPost, 100);
    assert.equal(r.change, '-8');
    assert.equal(r.up, false);
  });

  it('shows the bonus beside the change it doubles', () => {
    const [r] = resultRows(group, [standing(one, 1,
      { session_change: 30, session_bonus: 6, new_rating: 1536 })], matches);
    assert.deepEqual([r.change, r.bonus, r.totalChange], ['+30', '+6', '+36']);
  });

  it('shows a dash when the server sent no number', () => {
    for (const over of [{}, { session_change: null, session_bonus: null, new_rating: null }]) {
      const [r] = resultRows(group, [standing(one, 1, over)], matches);
      assert.deepEqual([r.ratingPost, r.change, r.bonus, r.totalChange], ['—', '—', '—', '—']);
    }
  });
});

describe('the match columns', () => {
  it('reads each match from the player’s own side, one decimal per delta', () => {
    const [a, b] = resultRows(group, [standing(one, 1, {}), standing(two, 2, {})], matches);
    assert.deepEqual(a.games[0], { label: '3-1', cls: 'score-win' });
    assert.deepEqual(b.games[0], { label: '1-3', cls: 'score-loss' });
    assert.deepEqual(a.versus[0], { opponent: 'P2 T(2)', label: '+0.5' });
  });

  it('pads a short group to the six opponent columns', () => {
    const [a] = resultRows(group, [standing(one, 1, {})], []);
    assert.equal(a.games.length, 6);
    assert.equal(a.versus.length, 6);
    assert.ok(a.games.every((g) => g === null));
  });
});

describe('what is missing or level', () => {
  const played = (over) => [{ user_a: 10, user_b: 20, games_a: '1', games_b: '3', ...over }];

  it('colours a level score as neither a win nor a loss', () => {
    const [r] = resultRows(group, [standing(one, 1, {})], played({ games_a: 'D', games_b: 'D' }));
    assert.deepEqual(r.games[0], { label: 'D-D', cls: '' });
  });

  it('shows no change for a match the server has not rated', () => {
    const [r] = resultRows(group, [standing(one, 1, {})], played({ delta_a: null, delta_b: null }));
    assert.equal(r.versus[0].label, '0.0');
  });

  it('leaves the rating of an unrated player empty', () => {
    const [r] = resultRows(group, [standing(one, 1, { rating_at_draw: null })], []);
    assert.equal(r.ratingPre, '');
  });
});
