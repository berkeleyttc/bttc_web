/**
 * `score-entry.js` -- the score-pair rule against the Python oracle, and the group rules
 * the Scores tab decides with.
 *
 * **Why this file exists (F41).** `3`/`3` was asserted twice, in two languages, and
 * neither copy was pinned: on 2026-09-11 the remedy sweep deleted `!hasInvalid(...)`
 * from BOTH write paths of `tabs/scores.js` -- auto-submit and the button -- and
 * `node --test` stayed at 294 green. It could not have gone red: `hasInvalid` lived
 * inside `setup()`, and `test/README.md` draws its line at the tab modules, which read
 * `window.Vue` at module top. The rules were lifted out so that this file can reach
 * them, the same move `member-form.js` made for the PIN rule.
 *
 * The fixture is emitted by `bttc_api/tests/oracles/oracle_pairs.py` from
 * `roundrobin.scores.is_valid_pair` -- ticket 05: *"Python stays the definition of
 * correct; JS is the thing under test."* Every row is asserted, the 25 alphabet pairs and
 * the probes outside the alphabet alike. A mismatch here is a port bug, never a design
 * difference.
 *
 * Cells below are the tab's own shape: `{ '1_2': { a, b }, ... }`, keyed by seed pair.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  ALPHABET, pairProblem, isEntered, entered, invalidKeys, hasInvalid, groupState,
  dirty, savedComplete, submitProblem, autoSubmitDue,
  pairsIn, totalPairs, clearGroupPrompt, clearAllPrompt,
  shadowFromSession, reseedDrafts, unsentGroups, unsentDraft, cellsToSend, takeWaiting,
  mergeLanded, unsentProblem, unsentNotice, seatsOf, droppedNotice, clashedNotice,
} from '../score-entry.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const fixture = JSON.parse(readFileSync(here('./fixtures/pairs.json'), 'utf8'));

const live = { readOnly: false, busy: false };

/** A full three-player group: three pairs, every one entered and valid. */
const complete = () => ({ '1_2': { a: '3', b: '1' }, '1_3': { a: '0', b: '3' }, '2_3': { a: 'D', b: '2' } });

describe('pairProblem -- the oracle, every row', () => {
  it('replays every pair the oracle emitted', () => {
    assert.equal(fixture.symbols.length, 12, 'five alphabet symbols and seven probes');
    assert.equal(fixture.pairs.length, 144, 'twelve symbols squared');
    for (const { a, b, valid } of fixture.pairs) {
      assert.equal(pairProblem(a, b) === null, valid,
        JSON.stringify(a) + ' / ' + JSON.stringify(b) + ' must be ' + (valid ? 'accepted' : 'refused'));
    }
  });

  it('carries the alphabet the oracle carries, in order', () => {
    assert.deepEqual(fixture.symbols.slice(0, 5), ALPHABET);
  });

  it('refuses exactly one pair inside the alphabet, and says which', () => {
    const refused = [];
    for (const a of ALPHABET) for (const b of ALPHABET) if (pairProblem(a, b)) refused.push(a + '/' + b);
    assert.deepEqual(refused, ['3/3']);
    // The sentence is the one the tab used to keep in `submitReason`; it renders under
    // the Submit button, so it names the rule the operator can act on.
    assert.match(pairProblem('3', '3'), /3 \/ 3/);
  });

  it('reports the alphabet before the pair, so a bad symbol is named as such', () => {
    assert.match(pairProblem('4', '3'), /0 1 2 3 D/);
    assert.doesNotMatch(pairProblem('', ''), /3 \/ 3/);
  });
});

describe('the group rules -- what the tab decides with', () => {
  it('a half-entered cell is not yet entered and never invalid', () => {
    // Blank means NOT YET ENTERED (ticket 19 Q4). A `3` typed into one box while the
    // other is still empty must not light the halo, or every cell would flash red for a
    // keystroke. Only a PAIR can be wrong.
    const cells = { '1_2': { a: '3', b: '' }, '1_3': { a: '3', b: '3' } };
    assert.equal(isEntered(cells['1_2']), false);
    assert.equal(entered(cells), 1);
    assert.deepEqual(invalidKeys(cells), ['1_3']);
    assert.equal(hasInvalid(cells), true);
    assert.equal(hasInvalid({ '1_2': { a: '3', b: '' } }), false);
    assert.equal(hasInvalid(undefined), false);
  });

  it('groupState is none / partial / done against the pair count', () => {
    assert.equal(groupState({}, 3), 'none');
    assert.equal(groupState(undefined, 3), 'none');
    assert.equal(groupState({ '1_2': { a: '3', b: '1' } }, 3), 'partial');
    assert.equal(groupState(complete(), 3), 'done');
  });

  it('dirty is a structural diff against the server shadow, not a flag', () => {
    const a = complete();
    const b = { '2_3': { a: 'D', b: '2' }, '1_2': { a: '3', b: '1' }, '1_3': { a: '0', b: '3' } };
    assert.equal(dirty(a, b), false, 'key order is not a difference');
    assert.equal(dirty(a, undefined), true);
    assert.equal(dirty(undefined, undefined), false);
    b['1_2'].b = '2';
    assert.equal(dirty(a, b), true);
  });

  it('savedComplete is the latch: the SERVER holds every pair', () => {
    assert.equal(savedComplete(complete(), 3), true);
    assert.equal(savedComplete({ '1_2': { a: '3', b: '1' } }, 3), false);
    assert.equal(savedComplete(undefined, 3), false);
  });

  it('submitProblem gives the reasons in the order the operator needs to hear them', () => {
    const cells = complete();
    assert.equal(submitProblem(cells, undefined, live), null, 'a dirty, valid group can be sent');
    assert.match(submitProblem(cells, undefined, { readOnly: true, busy: true }), /lease/);
    assert.match(submitProblem(cells, undefined, { readOnly: false, busy: true }), /saving/);
    const bad = complete(); bad['2_3'] = { a: '3', b: '3' };
    assert.match(submitProblem(bad, undefined, live), /3 \/ 3/);
    assert.match(submitProblem({}, undefined, live), /nothing entered/);
    assert.match(submitProblem(undefined, undefined, live), /nothing entered/);
    assert.match(submitProblem(cells, complete(), live), /nothing to save/);
  });

  it('a partial group can be sent by the button, though never by auto-submit', () => {
    // canSubmit needs entered > 0; auto-submit needs entered === pairs.
    const partial = { '1_2': { a: '3', b: '1' } };
    assert.equal(submitProblem(partial, undefined, live), null);
    assert.equal(autoSubmitDue(partial, undefined, 3), false);
  });
});

describe('autoSubmitDue -- the incomplete → complete edge, and the test that was missing', () => {
  it('fires for a complete, valid group the server does not hold', () => {
    assert.equal(autoSubmitDue(complete(), undefined, 3), true);
    assert.equal(autoSubmitDue(complete(), { '1_2': { a: '3', b: '1' } }, 3), true,
      'a partial server copy is still short of the latch');
  });

  it('does NOT fire when a cell reads 3 / 3', () => {
    // THE MUTATION THIS PINS. On 2026-09-11 the `!hasInvalid(g)` term was deleted from
    // maybeAuto and canSubmit both, and the suite stayed green at 294. Delete the
    // hasInvalid term from autoSubmitDue now and this goes red.
    const bad = complete(); bad['1_3'] = { a: '3', b: '3' };
    assert.equal(entered(bad), 3, 'the group is complete -- only validity should stop it');
    assert.equal(autoSubmitDue(bad, undefined, 3), false);
  });

  it('does NOT fire once the server holds a full group (every later edit is a correction)', () => {
    const edited = complete(); edited['1_2'].b = '2';
    assert.equal(dirty(edited, complete()), true);
    assert.equal(autoSubmitDue(edited, complete(), 3), false);
  });

  it('does NOT fire when nothing differs from the shadow, or while a pair is still blank', () => {
    const partial = complete(); partial['2_3'] = { a: 'D', b: '' };
    assert.equal(autoSubmitDue(complete(), complete(), 3), false);
    assert.equal(autoSubmitDue(partial, undefined, 3), false);
  });
});

describe('the Clear controls -- ticket 19 Q11, the count is computed, never transcribed', () => {
  // The reference session: ten groups, `[6,6,6,6,6,7,7,7,7,7]`. Legacy's confirm said
  // "335 matches", a number that is none of its measures (180 pairs, 178 played, 360
  // cells, 356 deltas) and divides into none of them. These are the sentences the tab
  // puts in `window.confirm`; the confirm and the POST that follows stay I/O in the tab.
  const reference = [6, 6, 6, 6, 6, 7, 7, 7, 7, 7]
    .map((n, i) => ({ ordinal: i + 1, players: Array.from({ length: n }, (_, k) => ({ seed: k + 1 })) }));

  it('counts the pairs in a group by the closed form, and never below zero', () => {
    assert.equal(pairsIn(0), 0);
    assert.equal(pairsIn(1), 0);
    assert.equal(pairsIn(2), 1);
    assert.equal(pairsIn(6), 15);
    assert.equal(pairsIn(7), 21);
  });

  it('sums the evening to 180 for the reference session, and 0 for none', () => {
    assert.equal(totalPairs(reference), 180);
    assert.equal(totalPairs([]), 0);
  });

  // Both confirms carry ticket 19's own sentences about the cost. The dialog exists
  // BECAUSE there is no undo (see the note on the two functions), so the operator has to
  // be told that much: Clear DELETEs saved rows from the server.
  it('words the per-group confirm with its own pair count, and names the cost', () => {
    assert.equal(clearGroupPrompt(3, 15),
      'Clear all 15 results for group 3? This deletes them from the server. '
      + 'There is no undo.');
    assert.equal(clearGroupPrompt(10, 21),
      'Clear all 21 results for group 10? This deletes them from the server. '
      + 'There is no undo.');
  });

  it('words the all-groups confirm from the computed total, not from docs/00:34', () => {
    const text = clearAllPrompt(reference);
    assert.equal(text, 'Clear results for ALL 10 groups? 180 matches. There is no undo.');
    assert.doesNotMatch(text, /335/);
  });
});

describe('the drafts against the server copy', () => {
  // Seeds run against user_id order here on purpose: seed 1 is the HIGHER id.
  const groups = [
    { ordinal: 1, players: [{ user_id: 30, seed: 1 }, { user_id: 20, seed: 2 }, { user_id: 10, seed: 3 }] },
    { ordinal: 2, players: [{ user_id: 40, seed: 1 }, { user_id: 50, seed: 2 }] },
  ];
  const matches = [
    { user_a: 20, user_b: 30, games_a: '1', games_b: '3' },
    { user_a: 40, user_b: 50, games_a: 'D', games_b: '0' },
  ];
  const shadow = () => shadowFromSession(groups, matches);
  const seats = seatsOf(groups);
  /** The drafts after a read that brought the same seating. */
  const reseed = (args) => reseedDrafts({
    draft: {}, saved: {}, shadow: shadow(), was: seats, now: seats, ...args,
  }).scores;

  it('turns each match to face its seeds, taking the games with it', () => {
    assert.deepEqual(shadow(), {
      1: { '1_2': { a: '3', b: '1' } },
      2: { '1_2': { a: 'D', b: '0' } },
    });
    assert.deepEqual(shadowFromSession(groups, []), { 1: {}, 2: {} });
  });

  it('counts a group as unsent only when it differs from the server', () => {
    assert.deepEqual(unsentGroups(shadow(), shadow()), [], 'a fully saved night has no draft');
    const edited = shadow(); edited[2]['1_2'].b = '1';
    assert.deepEqual(unsentGroups(edited, shadow()), [2]);
    assert.deepEqual(unsentDraft(edited, shadow()), { 2: { '1_2': { a: 'D', b: '1' } } });
    assert.deepEqual(unsentGroups({ ...shadow(), 1: {} }, shadow()), [1], 'cleared, not sent');
    assert.deepEqual(unsentGroups({}, shadow()), [], 'a group never opened is not a clear');
  });

  it('takes another desk’s scores, except over a cell the operator changed', () => {
    const draft = shadow(); draft[1]['1_3'] = { a: '3', b: '0' };
    const now = shadow();
    now[1]['1_2'].b = '2'; now[1]['2_3'] = { a: '0', b: '3' }; now[2]['1_2'].b = '3';
    const got = reseedDrafts({ draft, saved: shadow(), shadow: now, was: seats, now: seats });
    assert.deepEqual(got.scores, { ...now, 1: { ...now[1], '1_3': { a: '3', b: '0' } } });
    assert.deepEqual(got.clashed, {});
    got.scores[1]['1_2'].a = '0';
    assert.equal(now[1]['1_2'].a, '3', 'the draft must not share cells with the shadow');
  });

  it('a cell both changed keeps the operator’s value, and is counted', () => {
    const draft = shadow(); draft[1]['1_2'].b = '0'; draft[2] = {};
    const now = shadow(); now[1]['1_2'].b = '2'; now[2]['1_2'].b = '3';
    const got = reseedDrafts({ draft, saved: shadow(), shadow: now, was: seats, now: seats });
    assert.deepEqual(got.scores, { 1: { '1_2': { a: '3', b: '0' } }, 2: {} });
    assert.deepEqual(got.clashed, { 1: 1, 2: 1 });
    // Once read, the new copy is the one the operator is looking at.
    assert.deepEqual(reseedDrafts({
      draft: got.scores, saved: now, shadow: now, was: seats, now: seats,
    }).clashed, {});
  });

  it('a cell both changed to the same score is simply saved', () => {
    const draft = shadow(); draft[1]['1_2'].b = '2';
    const now = shadow(); now[1]['1_2'].b = '2';
    const got = reseedDrafts({ draft, saved: shadow(), shadow: now, was: seats, now: seats });
    assert.deepEqual(got.scores, now);
    assert.deepEqual(got.clashed, {});
  });

  it('a draft that was stored does not bring back what another desk has cleared', () => {
    const draft = shadow(); draft[1]['1_3'] = { a: '3', b: '0' };
    assert.deepEqual(reseed({ draft, saved: shadow(), shadow: { 1: {}, 2: {} } }),
      { 1: { '1_3': { a: '3', b: '0' } }, 2: {} });
  });

  it('keeps a clear that was not sent', () => {
    const draft = { ...shadow(), 1: {} };
    assert.deepEqual(reseed({ draft, saved: shadow() })[1], {});
  });

  it('drops every draft, and says nothing, when the draw is gone', () => {
    const draft = { ...shadow(), 1: { '1_2': { a: '0', b: '3' } } };
    assert.deepEqual(reseedDrafts({ draft, saved: shadow(), was: seats, shadow: {}, now: {} }),
      { scores: {}, reseated: ['1', '2'], dropped: {}, clashed: {} });
  });

  it('an empty group the page merely rendered is not a clear', () => {
    const next = reseed({ draft: { 1: {} } });
    assert.deepEqual(next, shadow());
  });
});

describe('typed scores follow their two players when the seating changes', () => {
  const draw = (...groups) => groups.map((ids, i) => ({
    ordinal: i + 1, players: ids.map((user_id, k) => ({ user_id, seed: k + 1 })),
  }));
  const cell = (a, b) => ({ a, b });
  const row = (user_a, user_b, games_a, games_b) => ({ user_a, user_b, games_a, games_b });

  /** Typed over `before` with `matches` saved, then a read brings `after` with `nowSaved`. */
  function read({ before, after, typed, matches = [], nowSaved = matches }) {
    const saved = shadowFromSession(before, matches);
    return reseedDrafts({
      draft: { ...JSON.parse(JSON.stringify(saved)), ...typed },
      saved, was: seatsOf(before), now: seatsOf(after),
      shadow: shadowFromSession(after, nowSaved),
    });
  }
  const before = draw([11, 12, 13], [21, 22, 23]);

  it('two seeds swapped: the score turns round, and the others move with their player', () => {
    const got = read({
      before, after: draw([12, 11, 13], [21, 22, 23]),
      typed: { 1: { '1_2': cell('3', '0'), '1_3': cell('3', '1'), '2_3': cell('D', '2') } },
    });
    assert.deepEqual(got.scores, {
      1: { '1_2': cell('0', '3'), '2_3': cell('3', '1'), '1_3': cell('D', '2') }, 2: {},
    });
    assert.deepEqual(got.reseated, ['1']);
    assert.deepEqual(got.dropped, {});
  });

  it('a half-typed cell turns round too', () => {
    const got = read({ before, after: draw([12, 11, 13], [21, 22, 23]),
      typed: { 1: { '1_2': cell('3', '') } } });
    assert.deepEqual(got.scores[1], { '1_2': cell('', '3') });
  });

  it('two players moved together take their score to the new group, over its own rows', () => {
    const got = read({
      before, after: draw([11, 21, 22], [13, 23, 12]),
      typed: { 1: { '2_3': cell('3', '1') }, 2: { '1_2': cell('2', '3') } },
      nowSaved: [row(12, 23, '0', '3')],
    });
    assert.deepEqual(got.scores, {
      1: { '2_3': cell('2', '3') },
      2: { '1_3': cell('1', '3'), '2_3': cell('3', '0') },
    });
    assert.deepEqual(got.dropped, {});
  });

  it('two players parted: the score goes, and is counted under the group it was typed in', () => {
    const got = read({
      before, after: draw([11, 12, 23], [21, 22, 13]),
      typed: { 1: { '1_2': cell('3', '0'), '1_3': cell('3', '1'), '2_3': cell('3', '') } },
    });
    assert.deepEqual(got.scores, { 1: { '1_2': cell('3', '0') }, 2: {} });
    assert.deepEqual(got.dropped, { 1: 2 });
  });

  it('a player who left the draw takes their scores with them', () => {
    const got = read({ before, after: draw([11, 12], [21, 22, 23]),
      typed: { 1: { '1_2': cell('3', '0'), '1_3': cell('3', '1') } } });
    assert.deepEqual(got.scores[1], { '1_2': cell('3', '0') });
    assert.deepEqual(got.dropped, { 1: 1 });
  });

  it('a group the draw no longer has gives its scores to where its players went', () => {
    const got = read({ before, after: draw([11, 21, 22, 13]), typed: { 2: { '1_2': cell('3', '0') } } });
    assert.deepEqual(got.scores, { 1: { '2_3': cell('3', '0') } });
  });

  it('a saved score that was not touched is the server’s, moved, changed or gone', () => {
    // Only 1 v 2 was corrected. 1 v 3 was saved, and the server has since changed it.
    const got = read({
      before, after: draw([13, 12, 11], [21, 22, 23]),
      matches: [row(11, 12, '3', '0'), row(11, 13, '3', '1')],
      nowSaved: [row(11, 12, '3', '0'), row(11, 13, '0', '3')],
      typed: { 1: { '1_2': cell('3', '2'), '1_3': cell('3', '1') } },
    });
    assert.deepEqual(got.scores[1], { '2_3': cell('2', '3'), '1_3': cell('3', '0') });
  });

  it('a clear that was not sent is still one', () => {
    const got = read({ before, after: draw([12, 11, 13], [21, 22, 23]),
      matches: [row(11, 12, '3', '0')], typed: { 1: {} } });
    assert.deepEqual(got.scores[1], {});
  });

  it('a group with nothing unsent takes the server’s copy', () => {
    const after = draw([12, 11, 13], [21, 22, 23]);
    const matches = [row(11, 12, '3', '0')];
    const got = read({ before, after, matches });
    assert.deepEqual(got.scores, shadowFromSession(after, matches));
    assert.deepEqual(got.reseated, ['1']);
  });

  it('a group beside a re-seated one keeps its draft as it is', () => {
    const got = read({ before, after: draw([12, 11, 13], [21, 22, 23]),
      typed: { 2: { '1_2': cell('3', '0') } } });
    assert.deepEqual(got.scores[2], { '1_2': cell('3', '0') });
  });

  it('a restored draft moves by the seats stored with it, and stays put without them', () => {
    const now = draw([12, 11, 13], [21, 22, 23]);
    const restored = (was, saved) => reseedDrafts({
      draft: { 1: { '1_2': cell('3', '0') } }, was, saved,
      shadow: shadowFromSession(now, []), now: seatsOf(now),
    });
    const stored = JSON.parse(JSON.stringify(seatsOf(before)));
    assert.deepEqual(restored(stored, { 1: {} }).scores[1], { '1_2': cell('0', '3') });
    assert.deepEqual(restored(stored, { 1: {} }).reseated, ['1']);
    assert.deepEqual(restored({}, {}).scores[1], { '1_2': cell('3', '0') });
  });

  it('says how many were dropped, and from which groups', () => {
    assert.equal(droppedNotice({}), null);
    assert.equal(droppedNotice({ 3: 1 }), 'The draw’s seating changed. 1 score typed for Group 3 '
      + 'had not been saved and was dropped, because the players are no longer in the same group.');
    assert.match(droppedNotice({ 10: 2, 2: 1 }),
      /3 scores typed for Groups 2 and 10 had not been saved and were dropped/);
  });
});

describe('the drafts after a read, against a model that knows only people', () => {
  // Three copies of the scores by pair of people: what the operator was looking at, what they
  // typed, and what the server now has. The rule is one line per pair here, with no seeds, no
  // groups to follow and nothing to turn round.
  let state = 7;
  const below = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 65536) % n; };
  const score = () => ['0', '1', '2', '3', 'D'][below(5)];
  const shuffled = (ids) => ids.map((id) => [below(1000), id]).sort((x, y) => x[0] - y[0] || x[1] - y[1])
    .map(([, id]) => id);
  const drawOf = (ids, n) => Array.from({ length: n }, (_, i) => ({
    ordinal: i + 1,
    players: ids.filter((_id, k) => k % n === i).map((user_id, k) => ({ user_id, seed: k + 1 })),
  }));
  const pairs = (groups) => groups.flatMap((g) => g.players.flatMap((p, i) => g.players.slice(i + 1)
    .map((q) => [p.user_id, q.user_id].sort((x, y) => x - y).join())));
  const changed = (scores, of, odds) => {
    const next = new Map(scores);
    for (const pair of of) {
      if (below(odds)) continue;
      if (below(4)) next.set(pair, score() + score()); else next.delete(pair);
    }
    return next;
  };
  const only = (scores, of) => new Map([...scores].filter(([pair]) => of.includes(pair)));
  const inSeats = (groups, scores) => shadowFromSession(groups, [...scores].map(([pair, games]) => {
    const [user_a, user_b] = pair.split(',').map(Number);
    return { user_a, user_b, games_a: games[0], games_b: games[1] };
  }));
  const sum = (tally) => Object.values(tally).reduce((x, y) => x + y, 0);

  it('agrees over 4,000 random evenings', () => {
    const seen = { dropped: 0, clashed: 0, kept: 0, still: 0 };
    for (let round = 0; round < 4000; round += 1) {
      const ids = Array.from({ length: 6 + below(8) }, (_, i) => i + 5);
      const before = drawOf(shuffled(ids), 1 + below(3));
      const after = below(2) ? before : drawOf(shuffled(ids.slice(below(2))), 1 + below(3));
      if (after === before) seen.still += 1;
      const was = pairs(before); const now = pairs(after);
      const saved = changed(new Map(), was, 1 + below(3));
      const typed = changed(saved, was, 1 + below(6));
      const server = changed(only(saved, now), now, 1 + below(6));

      const want = new Map(server); let dropped = 0; let clashed = 0;
      for (const pair of was) {
        const [old, mine, theirs] = [saved, typed, server].map((m) => m.get(pair));
        if (mine === old) continue;
        if (!now.includes(pair)) { if (mine) dropped += 1; continue; }
        if (theirs !== old && theirs !== mine) clashed += 1;
        if (mine) want.set(pair, mine); else want.delete(pair);
        seen.kept += 1;
      }

      const got = reseedDrafts({
        draft: inSeats(before, typed), saved: inSeats(before, saved), was: seatsOf(before),
        shadow: inSeats(after, server), now: seatsOf(after),
      });
      assert.deepEqual(got.scores, inSeats(after, want), 'round ' + round);
      assert.deepEqual([sum(got.dropped), sum(got.clashed)], [dropped, clashed], 'round ' + round);
      seen.dropped += dropped; seen.clashed += clashed;
    }
    for (const [what, n] of Object.entries(seen)) assert.ok(n > 500, what + ' was hardly tried: ' + n);
  });

  it('says which groups changed underneath the operator', () => {
    assert.equal(clashedNotice({}), null);
    assert.equal(clashedNotice({ 2: 1 }), 'The saved scores of Group 2 changed while you had '
      + 'changes there that were not submitted. 1 score differs. Yours is on screen and not '
      + 'saved. Check the score sheet, then submit.');
    assert.match(clashedNotice({ 10: 2, 2: 1 }), /of Groups 2 and 10 .* 3 scores differ\. Yours are on/);
  });
});

describe('what a save sends, and what waits behind it', () => {
  const players = [{ user_id: 30, seed: 1 }, { user_id: 20, seed: 2 }, { user_id: 10, seed: 3 }];

  it('names both users per cell and leaves out a half-typed pair', () => {
    const payload = cellsToSend({ '1_2': { a: '3', b: '0' }, '1_3': { a: '3', b: '' } }, players);
    assert.deepEqual(payload, [{ user_a: 30, user_b: 20, games_a: '3', games_b: '0' }]);
    assert.deepEqual(cellsToSend(undefined, players), []);
  });

  it('a score corrected while the group is saving still counts as unsent', () => {
    // The server was sent 3/0. Copying the draft when the reply lands would call the
    // 3/2 saved, and nothing on screen would ever say otherwise.
    const draft = { '1_2': { a: '3', b: '0' } };
    const payload = cellsToSend(draft, players);
    draft['1_2'].b = '2';
    const saved = shadowFromSession([{ ordinal: 1, players }], mergeLanded([], players, payload, []));
    assert.deepEqual(unsentGroups({ 1: draft }, saved), [1]);
  });

  it('hands back every group that waited, once', () => {
    const waiting = new Set([4, 2]);
    assert.deepEqual(takeWaiting(waiting, null), [4, 2]);
    assert.equal(waiting.size, 0);
  });

  it('never re-sends the group that just failed (ticket 19 Q10)', () => {
    assert.deepEqual(takeWaiting(new Set([4, 2]), 4), [2]);
  });
});

describe('a landed save updates the loaded evening', () => {
  const groups = [
    { ordinal: 1, players: [{ user_id: 30, seed: 1 }, { user_id: 20, seed: 2 }] },
    { ordinal: 2, players: [{ user_id: 40, seed: 1 }, { user_id: 50, seed: 2 }] },
  ];
  const other = { user_a: 40, user_b: 50, games_a: '3', games_b: '0', delta_a: 8, delta_b: -8 };
  const stale = { user_a: 20, user_b: 30, games_a: '0', games_b: '3', delta_a: -1, delta_b: 1 };
  const deltas = [{ user_a: 20, user_b: 30, delta_a: -6.5, delta_b: 7.25 }];

  it('replaces the group’s rows, lower user_id first, with the returned deltas', () => {
    const payload = cellsToSend({ '1_2': { a: 'D', b: '1' } }, groups[0].players);
    const matches = mergeLanded([stale, other], groups[0].players, payload, deltas);
    assert.deepEqual(matches, [other,
      { user_a: 20, user_b: 30, games_a: '1', games_b: 'D', delta_a: -6.5, delta_b: 7.25 }]);
    // Leaving the tab and coming back reads the evening again. It must say what was sent.
    assert.deepEqual(shadowFromSession(groups, matches)[1], { '1_2': { a: 'D', b: '1' } });
  });

  it('a clear removes the rows, and clearing every group leaves none', () => {
    const one = mergeLanded([stale, other], groups[0].players, [], []);
    assert.deepEqual(one, [other], 'the deleted scores cannot come back as saved');
    // Draw List disables Re-draw while any row exists; Clear all is the way out of that.
    assert.deepEqual(mergeLanded(one, groups[1].players, [], []), []);
  });

  it('shows no delta rather than a wrong one when the reply carries none', () => {
    const payload = cellsToSend({ '1_2': { a: '3', b: '1' } }, groups[0].players);
    const [row] = mergeLanded([], groups[0].players, payload, undefined);
    assert.equal(row.delta_a, null);
  });
});

describe('a re-draw waits for unsent scores', () => {
  const saved = { 3: {}, 5: {}, 10: {} };
  const cell = { '1_2': { a: '3', b: '' } };

  it('one unsent cell blocks and names the group', () => {
    // Drafts are keyed by group and seed, so after a re-draw they would show, and be
    // auto-sent, against whoever holds those seeds now. The server cannot refuse: it
    // only knows the scores it was sent.
    assert.equal(unsentProblem({ ...saved, 3: cell }, saved),
      'Group 3 has scores that were not submitted.');
  });

  it('names every group, in order', () => {
    assert.match(unsentProblem({ 10: cell, 5: cell, 3: {} }, saved), /^Groups 5 and 10 have /);
    assert.match(unsentProblem({ 3: cell, 5: cell, 10: cell }, saved), /^Groups 3, 5 and 10 have /);
  });

  it('clearing it unblocks, and a first commit is never blocked', () => {
    assert.equal(unsentProblem({ ...saved, 3: {} }, saved), null);
    assert.equal(unsentProblem({}, {}), null);
  });
});

describe('the cells of a saved group that were not submitted', () => {
  const saved = complete();
  const with_ = (k, cell) => ({ ...complete(), [k]: cell });

  it('lists a changed pair by player numbers, saved and now', () => {
    assert.equal(unsentNotice(with_('1_2', { a: '1', b: '1' }), saved),
      'Not submitted: 1 v 2 — saved 3–1, now 1–1.');
  });

  it('says blank for an erased pair or half of one, and keeps D and 0', () => {
    const cells = with_('1_2', { a: '3', b: '' });
    delete cells['1_3'];
    cells['2_3'] = { a: '', b: '0' };
    assert.equal(unsentNotice(cells, saved), 'Not submitted: 1 v 2 — saved 3–1, now 3–blank; '
      + '1 v 3 — saved 0–3, now blank; 2 v 3 — saved D–2, now blank–0.');
  });

  it('lists a new pair after the saved ones', () => {
    assert.equal(unsentNotice({ '1_2': { a: '0', b: '0' }, '1_3': { a: '3', b: '' } },
      { '1_3': { a: '3', b: '1' } }),
    'Not submitted: 1 v 3 — saved 3–1, now 3–blank; 1 v 2 — was blank, now 0–0.');
  });

  it('lists five, in grid order, and counts the rest', () => {
    const keys = ['1_10', '1_2', '2_3', '1_3', '1_4', '1_5', '1_6'];
    const all = Object.fromEntries(keys.map((k) => [k, { a: '3', b: '0' }]));
    const text = unsentNotice({}, all);
    assert.deepEqual(text.match(/\d+ v \d+/g), ['1 v 2', '1 v 3', '1 v 4', '1 v 5', '1 v 6']);
    assert.match(text, /; and 2 more\.$/);
  });

  it('has nothing to say of an unchanged group, or one never saved', () => {
    assert.equal(unsentNotice(complete(), saved), null);
    assert.equal(unsentNotice(complete(), {}), null);
    assert.equal(unsentNotice(complete(), undefined), null);
  });

  it('an erased group is sent to Clear this group', () => {
    assert.match(submitProblem({}, saved, live), /use Clear this group/);
    assert.equal(submitProblem({ '1_2': { a: '3', b: '' } }, saved, live), 'nothing entered yet');
  });
});

describe('the parts a payload can leave out', () => {
  it('a box that is not there is not a score', () => {
    assert.match(pairProblem(undefined, '3'), /one of 0 1 2 3 D/);
    assert.match(pairProblem('3', null), /one of 0 1 2 3 D/);
  });

  it('compares a group with nothing typed at all', () => {
    assert.equal(unsentNotice(undefined, { '1_2': { a: '3', b: '0' } }),
      'Not submitted: 1 v 2 — saved 3–0, now blank.');
  });

  it('drops a stored draft for a group the draw never had', () => {
    const now = { 1: { 1: 10, 2: 20 } };
    const out = reseedDrafts({ draft: { 4: { '1_2': { a: '3', b: '0' } } }, saved: {}, was: {},
      shadow: { 1: {} }, now });
    assert.deepEqual(out.scores, { 1: {} });
    assert.deepEqual(out.dropped, { 4: 1 });
  });

  it('files a score typed by the higher id under the lower one, with the games turned', () => {
    // Seed 1 can have the higher id. The server stores the lower id first and sends it so.
    const players = [{ user_id: 20 }, { user_id: 10 }];
    const [row] = mergeLanded([], players,
      [{ user_a: 20, user_b: 10, games_a: '3', games_b: '1' }],
      [{ user_a: 10, user_b: 20, delta_a: -8, delta_b: 8 }]);
    assert.deepEqual(row,
      { user_a: 10, user_b: 20, games_a: '1', games_b: '3', delta_a: -8, delta_b: 8 });
    const [same] = mergeLanded([], players,
      [{ user_a: 10, user_b: 20, games_a: '1', games_b: '3' }], []);
    assert.deepEqual([same.user_a, same.games_a, same.games_b, same.delta_a], [10, '1', '3', null]);
  });
});
