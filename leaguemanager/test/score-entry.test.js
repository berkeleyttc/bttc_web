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
  mergeLanded, unsentProblem,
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

  it('words the per-group confirm with its own pair count', () => {
    assert.equal(clearGroupPrompt(3, 15), 'Clear all 15 results for group 3?');
    assert.equal(clearGroupPrompt(10, 21), 'Clear all 21 results for group 10?');
  });

  it('words the all-groups confirm from the computed total, not from docs/00:34', () => {
    const text = clearAllPrompt(reference);
    assert.equal(text, 'Clear results for ALL 10 groups? 180 matches.');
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

  it('a clean group takes another operator’s correction; a dirty one keeps its draft', () => {
    const draft = shadow(); draft[2]['1_2'].b = '1';
    const now = shadow(); now[1]['1_2'].b = '2'; now[2]['1_2'].b = '3';
    const next = reseedDrafts({ draft, saved: shadow(), shadow: now });
    assert.deepEqual(next, { 1: { '1_2': { a: '3', b: '2' } }, 2: { '1_2': { a: 'D', b: '1' } } });
    next[1]['1_2'].a = '0';
    assert.equal(now[1]['1_2'].a, '3', 'the draft must not share cells with the shadow');
  });

  it('keeps a clear that was not sent', () => {
    const draft = { ...shadow(), 1: {} };
    assert.deepEqual(reseedDrafts({ draft, saved: shadow(), shadow: shadow() })[1], {});
  });

  it('drops a draft whose group the draw no longer has', () => {
    const draft = { ...shadow(), 9: { '1_2': { a: '3', b: '0' } } };
    assert.deepEqual(Object.keys(reseedDrafts({ draft, saved: shadow(), shadow: shadow() })), ['1', '2']);
  });

  it('on a reload a stored group wins by being stored, an empty one included', () => {
    // There is no old shadow after a reload, so `{}` against nothing would read as clean
    // and the unsent clear would be lost.
    const restored = { 1: {} };
    const next = reseedDrafts({ draft: {}, saved: {}, shadow: shadow(), restored });
    assert.deepEqual(next, { 1: {}, 2: shadow()[2] });
    assert.deepEqual(unsentGroups(next, shadow()), [1]);
  });

  it('an empty group the page merely rendered is not a clear', () => {
    const next = reseedDrafts({ draft: { 1: {} }, saved: {}, shadow: shadow() });
    assert.deepEqual(next, shadow());
  });

  it('restored drafts replace the live ones, which belong to another event', () => {
    const draft = { 2: { '1_2': { a: '0', b: '3' } } };
    assert.deepEqual(reseedDrafts({ draft, saved: {}, shadow: shadow(), restored: {} }), shadow());
  });
});

describe('what a save sent, and what waits behind it', () => {
  const players = [{ user_id: 30, seed: 1 }, { user_id: 20, seed: 2 }, { user_id: 10, seed: 3 }];

  it('names both users per cell and leaves out a half-typed pair', () => {
    const { payload, sent } = cellsToSend({ '1_2': { a: '3', b: '0' }, '1_3': { a: '3', b: '' } }, players);
    assert.deepEqual(payload, [{ user_a: 30, user_b: 20, games_a: '3', games_b: '0' }]);
    assert.deepEqual(sent, { '1_2': { a: '3', b: '0' } });
    assert.deepEqual(cellsToSend(undefined, players), { payload: [], sent: {} });
  });

  it('a score corrected while the group is saving still counts as unsent', () => {
    // The server was sent 3/0. Copying the draft when the reply lands would call the
    // 3/2 saved, and nothing on screen would ever say otherwise.
    const draft = { '1_2': { a: '3', b: '0' } };
    const { sent } = cellsToSend(draft, players);
    draft['1_2'].b = '2';
    assert.deepEqual(unsentGroups({ 1: draft }, { 1: sent }), [1]);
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
    const { payload, sent } = cellsToSend({ '1_2': { a: 'D', b: '1' } }, groups[0].players);
    const matches = mergeLanded([stale, other], groups[0].players, payload, deltas);
    assert.deepEqual(matches, [other,
      { user_a: 20, user_b: 30, games_a: '1', games_b: 'D', delta_a: -6.5, delta_b: 7.25 }]);
    // Leaving the tab and coming back reads the evening again. It must say what was sent.
    assert.deepEqual(shadowFromSession(groups, matches)[1], sent);
  });

  it('a clear removes the rows, and clearing every group leaves none', () => {
    const one = mergeLanded([stale, other], groups[0].players, [], []);
    assert.deepEqual(one, [other], 'the deleted scores cannot come back as saved');
    // Draw List disables Re-draw while any row exists; Clear all is the way out of that.
    assert.deepEqual(mergeLanded(one, groups[1].players, [], []), []);
  });

  it('shows no delta rather than a wrong one when the reply carries none', () => {
    const { payload } = cellsToSend({ '1_2': { a: '3', b: '1' } }, groups[0].players);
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
      'Group 3 has scores that were not submitted. Submit or clear them first.');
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
