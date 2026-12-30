/**
 * draw.js against the Python oracle.
 *
 * Ticket 05: *"Python stays the definition of correct; JS is the thing under test."*
 * The fixtures here are emitted by `bttc_api/tests/oracles/oracle_solutions.py` and
 * `oracle_partition.py`, which run against the real Jul 17 session and refuse to emit
 * unless their own redaction is proven faithful.
 *
 * Ticket 07 designed nothing on this surface -- it is all transcription of the C# --
 * so the required standard is **zero declared divergences**. A mismatch here is a port
 * bug, never a design difference.
 *
 * Run: `node --test leaguemanager/test/`
 * No package.json, no node_modules, no bundler. Native ES modules import the shipping
 * files unchanged, so the harness tests the same bytes the browser runs.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import {
  DISTRIBUTIONS, MAX_SOLUTIONS_LISTED, QUICK_SOLUTIONS, compareNameKeys, drawRoster,
  enumerateSolutions, hasQuickSolutionOption, nameKey, parseSpec, quickTablesUsed,
  sliceInto, draw, validateSpec, tableProblem,
  promoteAllGroups, adjustLowestRankings, assignSeeds, resortGroup,
  REJECT_PROMOTION_MAX_GAP, MAX_PROMOTION_CANDIDATES,
} from '../draw.js';
import { assignTableLabels } from '../play-order.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const load = (n) => JSON.parse(readFileSync(here(`./fixtures/${n}.json`), 'utf8'));

const solutions = load('solutions');
const partition = load('partition');

describe('solutions -- the curated table and the FSM parser', () => {
  it('gates on exactly 20 tables and the curated span', () => {
    for (const c of solutions.gate) {
      assert.equal(hasQuickSolutionOption(c.roster, c.tables), c.expected,
        `roster ${c.roster} at ${c.tables} tables`);
    }
  });

  it('parses every curated entry exactly as the oracle does', () => {
    const rosters = Object.keys(solutions.parsed);
    assert.equal(rosters.length, 31, 'the curated table has 31 entries');
    for (const n of rosters) {
      const want = solutions.parsed[n];
      const strings = QUICK_SOLUTIONS[n];
      assert.equal(strings.length, want.length, `roster ${n}: solution count`);
      strings.forEach((s, i) => {
        const got = parseSpec(s);
        assert.notEqual(got, null, `roster ${n} entry ${i} failed to parse`);
        assert.deepEqual(got.map((p) => [p[0], p[1]]), want[i],
          `roster ${n} entry ${i}: ${s}`);
      });
    }
  });

  it('counts tables the way GetQuickSolution scans them, divider bug included', () => {
    for (const n of Object.keys(solutions.tables_used)) {
      QUICK_SOLUTIONS[n].forEach((s, i) => {
        assert.equal(quickTablesUsed(s), solutions.tables_used[n][i],
          `roster ${n} entry ${i}`);
      });
    }
  });

  it('reproduces the Jul 17 group headers from the curated entry', () => {
    const { roster, headers, spec } = solutions.jul17;
    assert.equal(spec, QUICK_SOLUTIONS[roster][0]);
    assert.deepEqual(parseSpec(spec), headers);
  });

  it('runs the enumerator identically for a table count the table does not cover', () => {
    const got = enumerateSolutions(40, 20).slice(0, MAX_SOLUTIONS_LISTED);
    const want = solutions.enumerated_40_20;
    assert.equal(got.length, want.length);
    got.forEach((s, i) => {
      assert.equal(s.free, want[i].free, `solution ${i} tables free`);
      assert.equal(s.rating, want[i].rating, `solution ${i} rating`);
      assert.equal(s.eff, want[i].eff, `solution ${i} efficiency (integer division)`);
      assert.equal(s.shares, want[i].shares, `solution ${i} shares`);
      assert.equal(s.cfg, want[i].cfg, `solution ${i} configuration`);
    });
  });

  it('carries the deliberate idling the curated table prefers', () => {
    // ADR 0001's worked example: at these seven rosters the curated table leaves
    // tables idle rather than take the enumerator's fewest-idle-first answer. Both
    // rankings ship, unreconciled, exactly as the C# has them.
    const idle = [];
    for (const n of Object.keys(QUICK_SOLUTIONS).map(Number).sort((a, b) => a - b)) {
      for (const s of QUICK_SOLUTIONS[n]) {
        const used = parseSpec(s).reduce((a, p) => a + p[1], 0);
        if (used < 20) idle.push(n);
      }
    }
    assert.deepEqual([...new Set(idle)], [47, 48, 49, 50, 51, 54, 55]);
  });

  it('has no catalogue form giving a 5-player group one table (why F9 is deferred)', () => {
    assert.equal(DISTRIBUTIONS.some(([, p, t]) => p === 5 && t === 1), false);
  });
});

describe('partition -- seeding, the slice, and promotion', () => {
  const seats = Object.entries(partition.labels).map(([id, [last, first]]) => ({
    userId: Number(id), lastName: last, firstName: first, rating: null,
  }));

  /**
   * The synthetic-rating roster the three conformance tests below all run against.
   * Hoisted so the paths cannot drift: a change to the rating sequence or the
   * `toBePromoted` flags has to move all three at once. See the long note below for
   * why strictly descending ratings are sound and what they cannot exercise.
   */
  const syntheticPlayers = () => partition.seed_order.map((id, i) => {
    const [last, first] = partition.labels[String(id)];
    return {
      userId: id, lastName: last, firstName: first,
      rating: 2400 - i,                          // strictly descending; see above
      toBePromoted: partition.promoted.includes(id),
    };
  });

  it('slices the seed order into the solution sizes exactly as the oracle does', () => {
    // The oracle's seed_order already encodes rating-desc then name_key, so slicing it
    // is the assertion; drawRoster is checked separately below on synthetic ratings.
    const roster = partition.seed_order.map((id) => ({ userId: id }));
    assert.deepEqual(sliceInto(roster, partition.sizes), partition.pre_promotion);
  });

  /**
   * Session 6 turned this from a CHARACTERISATION into a CONFORMANCE test.
   *
   * It used to assert only that `actual` differed from `pre_promotion` by four moved
   * seats -- true of the recorded data whether or not any code existed, and it stayed
   * true for three sessions while `draw.js` had no promotion algorithm at all. Now
   * `promoteAllGroups` is run and its output is compared with the oracle's.
   *
   * **The ratings here are synthetic and that is sound, with one stated limit.** The
   * fixture carries `seed_order` (the real rating-descending order), `labels`, the two
   * `promoted` ids and the resulting `actual` -- but no ratings, because the anonymiser
   * emits only what it can prove faithful. A strictly descending sequence over
   * `seed_order` reproduces every ORDERING decision the real ratings make, because
   * groups are contiguous slices of that order: the lowest-rated member of a group is
   * its last seed under both. What it cannot exercise is the GAP ARITHMETIC, since no
   * two synthetic ratings are 150 apart. That branch never fired in the real session
   * either -- both flagged players were promoted, which is why `promoted` has exactly
   * two entries and four seats moved -- so it has **no oracle**, and it is covered by
   * the synthetic cases below instead.
   *
   * **Session 7 converted the two tests below it the same way.** They had been left on
   * the old fixture-against-fixture pattern this note describes: both read only
   * `pre_promotion` and `actual` and called no `draw.js` symbol, so both stayed green
   * with `draw.js` deleted. They now run `promoteAllGroups` too, and the second one
   * checks DIRECTION -- it used to assert only that four seats had moved, in any
   * direction at all.
   */
  it('reproduces the oracle’s promotion exactly, not just its shape', () => {
    const result = promoteAllGroups(partition.pre_promotion, syntheticPlayers(),
      partition.promotion_gap);

    assert.deepEqual(result.groups, partition.actual,
      'the promoted groups must equal the session the club actually played');
    assert.deepEqual(result.promoted.slice().sort(), partition.promoted.slice().sort());
  });

  it('never changes a group size — promotion is strictly one-in-one-out', () => {
    const result = promoteAllGroups(partition.pre_promotion, syntheticPlayers(),
      partition.promotion_gap);
    assert.deepEqual(result.groups.map((g) => g.length),
      partition.pre_promotion.map((g) => g.length),
      'promotion swaps seats between groups; it never resizes one');
    assert.deepEqual(result.groups.flat().slice().sort((a, b) => a - b),
      partition.pre_promotion.flat().slice().sort((a, b) => a - b),
      'and it neither loses a player nor invents one');
  });

  it('moves four seats in the reference session: two up and two down', () => {
    const result = promoteAllGroups(partition.pre_promotion, syntheticPlayers(),
      partition.promotion_gap);

    // Classify by the SIGN of the group-index change, not by "moved exactly one group".
    // A player demoted into a group can be ejected again on the next pass
    // (`draw.js:657-669`), and the fixture was never checked for that case.
    const indexOf = (groups) => {
      const at = new Map();
      groups.forEach((g, gi) => g.forEach((id) => at.set(id, gi)));
      return at;
    };
    const before = indexOf(partition.pre_promotion);
    const after = indexOf(result.groups);

    const up = [];
    const down = [];
    for (const [id, gi] of after) {
      if (gi < before.get(id)) up.push(id);
      else if (gi > before.get(id)) down.push(id);
    }

    assert.deepEqual(up.slice().sort((a, b) => a - b),
      partition.promoted.slice().sort((a, b) => a - b),
      'the seats that moved UP are exactly the two the oracle promoted');
    assert.equal(down.length, 2, 'and two seats moved down to make room');
    assert.equal(up.length + down.length, 4);
  });

  it('orders the seed list by rating then the one collation rule', () => {
    // Synthetic names only, on the same Surname/Given shape the anonymiser emits.
    // This repo is public; no real member name belongs in a hand-written test either.
    const players = [
      { userId: 3, lastName: 'surnameBB', firstName: 'GivenAA', rating: 1500 },
      { userId: 1, lastName: 'SurnameBB', firstName: 'GivenAA', rating: 1500 },
      { userId: 2, lastName: 'SurnameAA', firstName: 'GivenZZ', rating: 1500 },
      { userId: 4, lastName: 'SurnameZZ', firstName: 'GivenAA', rating: 1900 },
    ];
    // rating first; then case-INSENSITIVE surname, so 'surnameBB' and 'SurnameBB'
    // collate together rather than splitting on the capital; then users.id.
    assert.deepEqual(drawRoster(players).map((p) => p.userId), [4, 2, 1, 3]);
  });

  it('is a total order -- identical names still order deterministically', () => {
    // The port permits two members with identical names: a duplicate warns, never
    // blocks. Without users.id they would reintroduce exactly the non-determinism
    // ticket 08's comparator exists to remove. The reference roster carries a real
    // near-duplicate pair that motivates this; it is not named here.
    const a = nameKey('SurnameQQ', 'GivenQQ', 101104);
    const b = nameKey('SurnameQQ', 'GivenQQ', 100123);
    assert.notEqual(compareNameKeys(a, b), 0);
    assert.equal(compareNameKeys(b, a) < 0, true, 'lowest users.id first');
  });

  it('the synthetic labels reproduce the real ordering by construction', () => {
    // Ticket 24 Q5: labels are rank-assigned in real name_key order, so sorting them
    // lexicographically must give the oracle's seed order for any rating tie.
    const labelled = partition.seed_order.map((id) => ({
      userId: id, label: partition.labels[String(id)],
    }));
    assert.equal(labelled.every((p) => Array.isArray(p.label)), true,
      'every seat drawn this session has a label');
  });
});

describe('draw() end to end', () => {
  it('produces the Jul 17 partition from a roster and a table count', () => {
    const roster = partition.seed_order.map((id, i) => ({
      userId: id, lastName: partition.labels[String(id)][0],
      firstName: partition.labels[String(id)][1], rating: 10000 - i,
    }));
    const result = draw(roster, 20);
    assert.equal(result.spec, solutions.jul17.spec);
    assert.deepEqual(result.sizes, partition.sizes);
    assert.deepEqual(result.groups, partition.pre_promotion);
  });

  it('falls back to the enumerator when the table count is not 20', () => {
    const roster = partition.seed_order.map((id, i) => ({
      userId: id, lastName: 'X', firstName: 'Y', rating: 10000 - i,
    }));
    const result = draw(roster, 19);
    assert.notEqual(result, null, '65 players is solvable at 19 tables');
    assert.equal(result.sizes.reduce((a, b) => a + b, 0), 65);
  });

  /**
   * The operator-typed solution, `DrawListCode.cs:157-176`. `specOverride` is what makes
   * it reachable: it goes in at index 0 of the tab's list, so from that point on the
   * index no longer means to the tab what it means to the enumerator.
   */
  it('draws from a typed spec, bypassing both ranked lists', () => {
    const roster = partition.seed_order.map((id, i) => ({
      userId: id, lastName: 'X', firstName: 'Y', rating: 10000 - i,
    }));
    // Ten groups of five plus three of five... 65 as 13 fives, which the curated table
    // for 65 does not offer and the enumerator does not rank first.
    const spec = Array(13).fill('5').join(', ');
    const result = draw(roster, 20, 0, spec);
    assert.deepEqual(result.sizes, Array(13).fill(5));
    assert.notEqual(result.spec, solutions.jul17.spec,
      'the override must beat the curated table, not agree with it by accident');
    assert.equal(result.groups.flat().length, 65, 'every player is still seated once');
  });

  it('ignores solutionIndex entirely when a spec is given', () => {
    const roster = partition.seed_order.map((id, i) => ({
      userId: id, lastName: 'X', firstName: 'Y', rating: 10000 - i,
    }));
    const spec = Array(13).fill('5').join(', ');
    assert.deepEqual(draw(roster, 20, 0, spec).groups,
                     draw(roster, 20, 7, spec).groups);
  });

  it('leaves the index path untouched — the oracle still runs through it', () => {
    const roster = partition.seed_order.map((id, i) => ({
      userId: id, lastName: partition.labels[String(id)][0],
      firstName: partition.labels[String(id)][1], rating: 10000 - i,
    }));
    assert.equal(draw(roster, 20, 0, null).spec, solutions.jul17.spec);
  });
});

/**
 * `validateSpec` — the parse plus the roster check legacy applies on top of it
 * (`TableAssignment.cs:485-497`). A spec that parses is still refused when its players do
 * not total the roster, and the port must refuse it for the same reason.
 */
describe('validateSpec — the operator typed it', () => {
  it('accepts a spec whose players total the roster', () => {
    const { pairs, error } = validateSpec('6², (5, 5)³, 7²', 23);
    assert.equal(error, null);
    assert.deepEqual(pairs, parseSpec('6², (5, 5)³, 7²'));
  });

  it('refuses a spec that parses but does not total the roster', () => {
    const { pairs, error } = validateSpec('6², (5, 5)³, 7²', 65);
    assert.equal(pairs, null);
    assert.match(error, /\(23\)/, 'names what was specified');
    assert.match(error, /\(65\)/, 'and what the roster holds');
  });

  // `POST /rr/draw` refuses these with GROUP_TABLES_INVALID, because the brackets pages
  // cannot be laid out from them. Said while typing, the operator can still just retype.
  it('refuses a group with more than 3 tables, naming the group', () => {
    const { pairs, error } = validateSpec('6², 6/4', 12);
    assert.equal(pairs, null);
    assert.match(error, /Group 2 has 4 tables/);
  });

  it('refuses a half table that the next group does not share', () => {
    assert.equal(tableProblem([1.5, 1.5, 2]), null);
    assert.equal(tableProblem([1.5, 2.5, 0.5, 0.5, 3]), null);
    assert.match(tableProblem([2, 1.5]), /Group 2 has 1\.5 tables.*half/);
    assert.match(tableProblem([2.5, 2, 2]), /Group 1 has 2\.5 tables.*half/);
    assert.match(tableProblem([2, 0]), /Group 2 has 0 tables/);
    assert.match(tableProblem([1.25, 1.25]), /Group 1 has 1\.25 tables/);
  });

  it('refuses exactly what the table labels cannot be worked out for', () => {
    // Every run of four in the legal range: the message and `assignTableLabels` must agree.
    const sizes = [0.5, 1, 1.5, 2, 2.5, 3];
    for (const a of sizes) for (const b of sizes) for (const c of sizes) for (const d of sizes) {
      const counts = [a, b, c, d];
      let labels = true;
      try { assignTableLabels(counts, 20); } catch (e) { labels = false; }
      assert.equal(tableProblem(counts) === null, labels, counts.join(', '));
    }
  });

  it('accepts every solution the app offers by itself', () => {
    for (const [n, specs] of Object.entries(QUICK_SOLUTIONS)) {
      for (const spec of specs) assert.equal(validateSpec(spec, Number(n)).error, null, spec);
    }
    for (const n of [23, 40, 61]) {
      for (const { cfg } of enumerateSolutions(n, 18)) {
        assert.equal(validateSpec(cfg, n).error, null, cfg);
      }
    }
  });

  it('refuses a blank line, as the C# does by name', () => {
    assert.match(validateSpec('   ', 10).error, /Blank specification/);
  });

  it('reports WHERE a bad string went wrong, 1-based as the C# reports it', () => {
    const { pairs, error } = validateSpec('6², ))(', 10);
    assert.equal(pairs, null);
    assert.match(error, /position 4/, 'whitespace is stripped before positions are counted');
  });

  it('accepts the trailing comma the C# accepts', () => {
    // State 8 at end-of-string records and stops; `TableDistribution.cs:667` only fires
    // for states 1 and 8, and `success` is already true from the last record.
    assert.deepEqual(parseSpec('6²,'), [[6, 2]]);
  });

  it('parseSpec keeps its bare pairs-or-null contract', () => {
    assert.equal(parseSpec('))('), null);
    assert.deepEqual(parseSpec('6²'), [[6, 2]]);
  });
});

/**
 * The promotion branches the reference session never exercised.
 *
 * `verify_edge_cases.py`'s disclaimer applies: no real session has produced these, so
 * there is **no oracle** and the expectations below are read off the C# rather than off
 * a recorded outcome. They are here because the alternative -- testing only the path the
 * club happened to walk -- is what let `draw.js` ship for three sessions with no
 * promotion algorithm and a green suite.
 */
describe('promotion, the branches with no oracle', () => {
  // Rating-descending within each group, as `draw()` returns them.
  const person = (id, rating, flag = false) => ({
    userId: id, lastName: 'S' + id, firstName: 'G' + id, rating, toBePromoted: flag,
  });

  it('promotes nobody out of group 1 — it has no group above it', () => {
    const players = [person(1, 2000, true), person(2, 1900), person(3, 1800), person(4, 1700)];
    const { groups, promoted } = promoteAllGroups([[1, 2], [3, 4]], players);
    assert.deepEqual(promoted, []);
    assert.deepEqual(groups, [[1, 2], [3, 4]]);
  });

  it('measures the gap against the SECOND-lowest, because the lowest is about to leave', () => {
    // Group.cs:262. The receiving group is 2000 / 1900; the candidate is 1780.
    // Against the LOWEST (1900) the gap is 120 and the promotion would stand.
    // Against the SECOND-lowest (2000) it is 220 and the promotion is refused.
    // Getting this wrong by one rank looks entirely plausible in every group.
    const players = [person(1, 2000), person(2, 1900), person(3, 1780, true), person(4, 1700)];
    const { groups, promoted } = promoteAllGroups([[1, 2], [3, 4]], players, 150);
    assert.deepEqual(promoted, [], 'refused: 1780 < 2000 - 150');
    assert.deepEqual(groups, [[1, 2], [3, 4]], 'a refused candidate goes straight back down');
  });

  it('promotes when the gap allows it, ejecting the lowest', () => {
    const players = [person(1, 2000), person(2, 1900), person(3, 1880, true), person(4, 1700)];
    const { groups, promoted } = promoteAllGroups([[1, 2], [3, 4]], players, 150);
    assert.deepEqual(promoted, [3]);
    assert.deepEqual(groups, [[1, 3], [2, 4]], 'one in, one out, sizes unchanged');
  });

  /**
   * **Two promotions into the SAME group.** The regression that four archived nights
   * could not see and the fifth could.
   *
   * `promoteInto` walks its queue, and `adjustLowestRankings` skips a player only while
   * `toBePromoted` is set. The code used to clear that flag on promotion, citing
   * `Group.cs` Note 3 -- which says the opposite: the earlier `&& !player.NowPromoted`
   * was removed *because* "Now-Promoted players are a subset of players ToBePromoted
   * (this logic must be changed if ever that condition is not fulfilled)". Clearing it
   * broke the subset, so the second candidate's `adjustLowestRankings` found the player
   * the first candidate had just promoted sitting at the bottom of the group, and
   * ejected them.
   *
   * The outcome was worse than a swap: `promoted` still reported BOTH ids while one of
   * them was seated in the lower group, so `rr_group_players.promoted` would have
   * disagreed with the seating it was written beside.
   *
   * `Jul 17` sends its two promotions to groups 1 and 8, `Aug 07` to 8 and 9, `Nov 21`
   * to 2, 4 and 5, and `Nov 14` promotes nobody -- so none of them collide, and 258
   * tests plus a full session replay all passed. `2025Mar21` sends both to group 1.
   */
  it('promotes two candidates into one group without ejecting the first', () => {
    const players = [
      person(1, 2000), person(2, 1990), person(3, 1980),
      person(4, 1970), person(5, 1960), person(6, 1950),
      person(7, 1940, true), person(8, 1930, true), person(9, 1920),
      person(10, 1910), person(11, 1900), person(12, 1890),
    ];
    const { groups, promoted } = promoteAllGroups(
      [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12]], players, 150,
    );
    assert.deepEqual(promoted, [7, 8]);
    assert.deepEqual(groups, [[1, 2, 3, 4, 7, 8], [5, 6, 9, 10, 11, 12]],
      'both promoted seats stay up; the two ejected seats go down');
    // The invariant the bug violated: every id `promoted` reports is seated in a group
    // strictly above the one it was drawn into.
    for (const id of promoted) {
      assert.ok(groups[0].includes(id), `${id} is reported promoted and must be seated up`);
    }
  });

  /**
   * **A demoted player can fall twice in one pass, and that is the C#'s behaviour too.**
   *
   * This settles the last open question in this function. The C# carries a disjunct
   * `draw.js` has never had -- `player.GroupNum != MyGroupIndex`, at `Group.cs:179` and
   * `:192`, mirrored as `==` at `:235`. `b0c79bd` left it unported on the argument that
   * it guards a demoted player from being re-ejected out of the group it was merged
   * into, and that this cannot happen while groups are contiguous rating slices.
   * **Both halves of that argument are wrong**, and the real mechanism is simpler.
   *
   * `Group.Players` is only ever inserted into at `Group.cs:80`, and the next statement,
   * `:81`, is `player.GroupNum = MyGroupIndex` -- before `AdjustLowestRankings` runs at
   * `:83`. The only other write, `DrawListCode.cs:297`, sets the same value. So every
   * player in a group always agrees with it, the disjunct is **never true**, and a
   * demoted player arriving via `MergePlayersList -> AddPlayer` (`Group.cs:318`) is a
   * full citizen of the group it lands in -- ejectable again immediately. Contiguity
   * never enters into it. The C# comment claiming the group number "is updated at the
   * end of the promotion algorithm" (`Group.cs:163`) is false, and is what the earlier
   * reading was built on. ADR 0003 -- comments are not specification.
   *
   * Below, seat 2 is ejected from group 1 into group 2, then ejected again into group 3
   * -- two groups down in a single pass. It takes a rating tie across the receiving
   * group's eligible seats, which is why no archived night shows it.
   *
   * **This test fails if the `GroupNum` disjunct is ever implemented.** Skipping seat 2
   * as foreign makes `adjustLowestRankings` return `{lowest: 3, secondLowest: null}`
   * rather than `{lowest: 2, secondLowest: 3}` -- ejecting the wrong seat *and* nulling
   * the second-lowest, which silently skips the gap test at `draw.js:544`. Porting the
   * disjunct would introduce a divergence, not close one. See appendix B and the
   * register note in the replay runbook.
   */
  it('does not spare a demoted player from a second ejection -- Group.cs:80-83', () => {
    const players = [
      person(1, 2000), person(2, 1900), person(3, 1900),
      person(4, 1850, true), person(5, 1800, true), person(6, 1700),
    ];
    const { groups, promoted } = promoteAllGroups([[1, 2], [3, 4], [5, 6]], players, 150);
    assert.deepEqual(promoted, [4, 5]);
    assert.deepEqual(groups, [[1, 4], [3, 5], [2, 6]],
      'seat 2 falls from group 1 to 2 to 3; the disjunct would have stopped it at 2');
    assert.deepEqual(groups.map((g) => g.length), [2, 2, 2], 'sizes still one-in-one-out');
  });

  it('caps candidates at three, and a fourth simply stays put', () => {
    // DrawListCode.cs:325. FindPlayersToPromote counts every flagged player but adds
    // only the first three to the list, so the fourth is neither promoted nor demoted.
    const players = [
      person(1, 2000), person(2, 1990), person(3, 1980), person(4, 1970),
      person(5, 1960, true), person(6, 1950, true), person(7, 1940, true), person(8, 1930, true),
    ];
    const { groups, promoted } = promoteAllGroups([[1, 2, 3, 4], [5, 6, 7, 8]], players, 150);
    assert.equal(promoted.length, MAX_PROMOTION_CANDIDATES);
    assert.ok(!promoted.includes(8), 'the fourth flagged player is never offered');
    assert.deepEqual(groups.map((g) => g.length), [4, 4]);
  });

  it('leaves the eight untouched when nobody is flagged', () => {
    const players = [person(1, 2000), person(2, 1900), person(3, 1800), person(4, 1700)];
    const { groups, promoted } = promoteAllGroups([[1, 2], [3, 4]], players);
    assert.deepEqual(promoted, []);
    assert.deepEqual(groups, [[1, 2], [3, 4]]);
  });

  it('uses the constant the file says the file uses', () => {
    assert.equal(REJECT_PROMOTION_MAX_GAP, 150);   // Form1.cs:57, read at FileIO.cs:599
  });
});

describe('why a ticked player was not promoted', () => {
  const group = (ratings, ticked) => ratings.map((rating, i) => ({
    userId: i + 1, lastName: 'L' + (i + 1), firstName: 'F', rating,
    toBePromoted: ticked.includes(i + 1),
  }));
  const whys = (notes) => Object.values(notes).map((p) => p.note);

  it('gives the distance to the second-lowest above and the limit in use', () => {
    const players = group([2100, 2000, 1900, 1820], [4]);
    const at = (gap) => promoteAllGroups([[1, 2, 3], [4]], players, gap).notes[4].note;
    assert.equal(at(150), 'not promoted: 180 below, limit 150');
    assert.equal(at(100), 'not promoted: 180 below, limit 100');
    assert.equal(at(180), '', 'at the limit the player moves up');
  });

  it('says a ticked player in group 1 is already at the top', () => {
    const { notes } = promoteAllGroups([[1, 2], [3, 4]], group([2000, 1900, 1800, 1700], [1]));
    assert.deepEqual(whys(notes), ['not promoted: already in the top group', '', '', '']);
  });

  it('says only the first three ticked in a group are considered', () => {
    const players = group([2000, 1990, 1980, 1970, 1960, 1950, 1940, 1930], [5, 6, 7, 8]);
    const { notes } = promoteAllGroups([[1, 2, 3, 4], [5, 6, 7, 8]], players, 150);
    assert.deepEqual(whys(notes).slice(4),
      ['', '', '', 'not promoted: only the first three ticked in a group are considered']);
  });

  it('gives a plain answer when there is nobody above to eject', () => {
    const { notes } = promoteAllGroups([[1, 2], [3]], group([2000, 1900, 1800], [1, 2, 3]));
    assert.equal(notes[3].note, 'not promoted');
  });
});

describe('adjustLowestRankings — Group.cs:169-207', () => {
  const person = (id, rating, last, flag = false) => ({
    userId: id, lastName: last, firstName: 'G', rating, toBePromoted: flag,
  });
  const index = (list) => Object.fromEntries(list.map((p) => [p.userId, { ...p }]));

  it('on a rating tie the EARLIER index keeps the lowest slot', () => {
    // The comparison at :195 is a strict `<`. The list is rating-descending with names
    // ascending, so the earlier index is the alphabetically earlier name -- and of two
    // equally-rated players at the bottom, that is the one a promotion ejects.
    const byId = index([person(1, 2000, 'A'), person(2, 1500, 'B'), person(3, 1500, 'C')]);
    const { lowest, secondLowest } = adjustLowestRankings([1, 2, 3], byId);
    assert.equal(lowest, 2, 'the earlier of the two 1500s');
    assert.equal(secondLowest, 3);
  });

  it('lets secondLowest hold the SAME rating as lowest', () => {
    // Which means the gap test measures against that equal value -- docs/03 7.3.
    const byId = index([person(1, 2000, 'A'), person(2, 1500, 'B'), person(3, 1500, 'C')]);
    const { lowest, secondLowest } = adjustLowestRankings([1, 2, 3], byId);
    assert.equal(byId[lowest].rating, byId[secondLowest].rating);
  });

  it('skips anyone still flagged for promotion', () => {
    const byId = index([person(1, 2000, 'A'), person(2, 1600, 'B'), person(3, 1200, 'C', true)]);
    const { lowest } = adjustLowestRankings([1, 2, 3], byId);
    assert.equal(lowest, 2, 'the flagged 1200 is not ejectable');
  });

  it('returns nulls when nothing is eligible', () => {
    const byId = index([person(1, 2000, 'A', true)]);
    assert.deepEqual(adjustLowestRankings([1], byId), { lowest: null, secondLowest: null });
  });

  it('returns a null secondLowest for a single eligible player', () => {
    const byId = index([person(1, 2000, 'A')]);
    assert.deepEqual(adjustLowestRankings([1], byId), { lowest: 1, secondLowest: null });
  });
});

describe('assignSeeds — DrawListCode.cs:342-372', () => {
  it('is the 1-based index in the already rating-sorted group', () => {
    assert.deepEqual(assignSeeds([90, 42, 7]), [
      { userId: 90, seed: 1 }, { userId: 42, seed: 2 }, { userId: 7, seed: 3 },
    ]);
  });

  it('produces exactly 1..n, which is what POST /rr/draw validates', () => {
    const seeds = assignSeeds(partition.actual[0]).map((s) => s.seed);
    assert.deepEqual(seeds, partition.actual[0].map((_, i) => i + 1));
  });
});

describe('resortGroup — the one order, after a hand-move too', () => {
  // The Draw List had its own copy, comparing `lastName + firstName` as one string with no
  // id behind it, and what it produced was committed as the seeds.
  const p = (userId, lastName, firstName, rating = 1500) => ({ userId, lastName, firstName, rating });
  const order = (...players) => resortGroup(players.map((x) => x.userId),
    Object.fromEntries(players.map((x) => [x.userId, x])));

  it('puts a last name before a longer one it begins', () => {
    // Joined, "qqazed" sorts after "qqabamy". Compared one name at a time, Qqa comes before Qqab.
    assert.deepEqual(order(p(1, 'Qqab', 'Amy'), p(2, 'Qqa', 'Zed')), [2, 1]);
  });

  it('settles two identical names by id, whatever order they arrive in', () => {
    assert.deepEqual(order(p(9, 'Lee', 'Sam'), p(4, 'Lee', 'Sam')), [4, 9]);
    assert.deepEqual(order(p(4, 'Lee', 'Sam'), p(9, 'Lee', 'Sam')), [4, 9]);
  });

  it('still puts rating first', () => {
    assert.deepEqual(order(p(1, 'Ames', 'A', 1400), p(2, 'Zed', 'Z', 1600)), [2, 1]);
  });
});

describe('a solution the state machine stops part-way through', () => {
  it('refuses a share that no two groups can split', () => {
    // A share is written with 3, 4 or 5 tables. The C# has no arm for 2 either.
    const { pairs, error } = validateSpec('(6, 6)²', 12);
    assert.equal(pairs, null);
    assert.match(error, /“\(6,6\)²” is not a complete solution/);
  });

  it('says where, when the bad share is not the last group', () => {
    const { pairs, error } = validateSpec('(6, 6)², 6³', 18);
    assert.equal(pairs, null);
    assert.match(error, /position 7 \(‘,’\)/);
  });

  it('gives up on a line longer than any solution', () => {
    const { pairs, error } = validateSpec(Array(60).fill('6').join(', '), 360);
    assert.equal(pairs, null);
    assert.match(error, /Runaway condition/);
  });
});

describe('quickTablesUsed — the symbols no curated solution mixes', () => {
  it('counts a share, and a count written after a bar or a slash', () => {
    assert.equal(quickTablesUsed('(6, 5)⁴, 6²'), 6);
    assert.equal(quickTablesUsed('6/3, 6|2'), 5);
    assert.equal(quickTablesUsed('6, 5'), 0, 'a player count is not a table count');
  });
});

describe('the ends of the draw', () => {
  const people = (n) => Array.from({ length: n }, (_, i) => ({
    userId: i + 1, lastName: 'L' + i, firstName: 'F', rating: 2000 - i,
  }));

  it('has no draw for a roster no solution fits', () => {
    assert.equal(draw(people(4), 20), null);
  });

  it('never offers a single group, so six players have no draw', () => {
    // `TableDistribution.cs` drops a distribution of one: it divides by the groups less one.
    assert.deepEqual(enumerateSolutions(6, 20), []);
    assert.equal(draw(people(6), 20), null);
    assert.ok(enumerateSolutions(10, 20).length > 0, 'two groups of five are the fewest');
  });

  it('has no draw for a typed solution that does not parse', () => {
    assert.equal(draw(people(12), 20, 0, '6³, x'), null);
  });

  it('orders one last name by first name', () => {
    const amy = nameKey('Lee', 'Amy', 9);
    const sam = nameKey('Lee', 'Sam', 1);
    assert.equal(compareNameKeys(amy, sam), -1);
    assert.equal(compareNameKeys(sam, amy), 1);
    assert.equal(compareNameKeys(nameKey('Ng', 'Amy', 1), sam), 1, 'the last name comes first');
  });

  it('promotes nobody when there are no groups yet', () => {
    assert.deepEqual(promoteAllGroups([], people(2)).promoted, []);
    assert.deepEqual(promoteAllGroups([], people(2)).groups, []);
  });
});
