/**
 * `score-entry.js` -- the score-pair rule and the per-group rules the Scores tab
 * decides with. Pure functions over the two objects the tab keeps per group.
 *
 * **Why this is not inside `tabs/scores.js`.** The same reason `member-form.js` is not
 * inside `tabs/roster.js`: the tab reads `window.Vue` at module top, which puts it on
 * the far side of `test/README.md`'s line, and a rule that cannot be imported cannot be
 * tested. This one was *measured* untested (F41, 2026-09-11): deleting `!hasInvalid(...)`
 * from both of the tab's write paths left `node --test` green at 294. Everything here
 * is reached by `test/score-entry.test.js`, and the pair rule is held to a fixture the
 * Python emits.
 *
 * **Two objects per group**, both keyed by seed pair `'<lo>_<hi>'` with `{ a, b }` cells:
 * `cells` is the operator's draft, `saved` is the shadow of what the server holds. A
 * blank half means NOT YET ENTERED (ticket 19 Q4); a match that did not happen is typed
 * `0/0` or `D`. Only a fully entered pair can be wrong.
 *
 * **The Clear controls' count and wording are here too** (2026-09-12), the piece F41 named
 * untested and left. What stays in the tab is I/O -- the `confirm`, the wipe, the POST --
 * and the read-only guard in front of them, which protects the DRAFT rather than the
 * POST (`post` has its own guard): an evicted tab keeps its draft, read-only rather than
 * discarded. That guard is on the tab side of the line and is untested by construction.
 */

/** Ticket 19 Q5. `D` is a real forfeit; the `-99` sentinel died with ticket 11. */
export const ALPHABET = ['0', '1', '2', '3', 'D'];

/**
 * What is wrong with a pair of game counts, or `null` if nothing is.
 *
 * **Mirrors `bttc_api` `roundrobin/scores.py` `is_valid_pair` exactly**, and
 * `test/fixtures/pairs.json` is that function's answer for every pair over the alphabet
 * and seven symbols outside it. Two halves, in the Python's order:
 *
 * - **outside the alphabet.** Upper-cased first, as the Python is, so a lowercase `d`
 *   passes here as it does there. The tab's keystroke filter upper-cases before a value
 *   is stored, so no box can hold one; the half exists so that this rule stands alone
 *   and the fixture can be exhaustive rather than trusting the filter.
 * - **`3`/`3`**, the one impossible result. `2/1 1/2 2/2 D/1 D/0 0/0` are all accepted
 *   *and rated* -- the narrow-validation trap ticket 19 Q6 named.
 *
 * Returns a sentence rather than a code: it renders under the Submit button.
 */
export function pairProblem(a, b) {
  const A = String(a ?? '').toUpperCase();
  const B = String(b ?? '').toUpperCase();
  if (!ALPHABET.includes(A) || !ALPHABET.includes(B)) {
    return 'a score is one of 0 1 2 3 D';
  }
  if (A === '3' && B === '3') {
    return 'a cell reads 3 / 3 — one side wins 3';
  }
  return null;
}

/** Both halves typed. Blank is NOT YET ENTERED, never a value. */
export function isEntered(c) {
  return !!c && c.a !== '' && c.b !== '' && c.a != null && c.b != null;
}

export function entered(cells) {
  return Object.values(cells || {}).filter(isEntered).length;
}

/** The keys whose ENTERED pair is wrong -- the halo and the message under the grid. */
export function invalidKeys(cells) {
  return Object.keys(cells || {})
    .filter((k) => isEntered(cells[k]) && pairProblem(cells[k].a, cells[k].b) !== null);
}

export function hasInvalid(cells) {
  return invalidKeys(cells).length > 0;
}

/** The pill's fill channel: nothing, some, or every pair entered. */
export function groupState(cells, pairs) {
  const e = entered(cells);
  if (e === 0) return 'none';
  return e === pairs ? 'done' : 'partial';
}

const normalise = (o) => JSON.stringify(
  Object.keys(o || {}).sort().map((k) => [k, o[k].a, o[k].b]));

/** The pill's corner dot: the draft differs from the server shadow. A diff, not a flag. */
export function dirty(cells, saved) {
  return normalise(cells) !== normalise(saved);
}

/** The latch: once the SERVER holds a full group, every later edit is a correction. */
export function savedComplete(saved, pairs) {
  return Object.values(saved || {}).filter((c) => c.a && c.b).length === pairs;
}

/**
 * Why the Submit button is disabled, or `null` if it is not. `canSubmit` is `=== null`.
 *
 * The reasons in the order the operator needs to hear them: the lease, a save in
 * flight, a wrong cell (its own sentence), an empty grid, nothing changed. A PARTIAL
 * group can be sent this way -- the button needs one entered pair, where auto-submit
 * needs all of them.
 */
export function submitProblem(cells, saved, { readOnly, busy }) {
  if (readOnly) return 'another operator holds the editor lease';
  if (busy) return 'saving…';
  const bad = invalidKeys(cells);
  if (bad.length) return pairProblem(cells[bad[0]].a, cells[bad[0]].b);
  if (entered(cells) === 0) {
    // Erased cells are deleted by clearing, not by submitting.
    return Object.keys(saved || {}).length && !Object.keys(cells).length
      ? 'the grid is empty — use Clear this group to delete the saved scores'
      : 'nothing entered yet';
  }
  if (!dirty(cells, saved)) return 'nothing to save';
  return null;
}

/**
 * Auto-submit is the incomplete → complete **EDGE**, not the standing predicate
 * (ticket 19 Q6, forced by ticket 20 Q1): every pair entered, every pair valid, the
 * draft differing from the shadow, and the server NOT already holding a full group.
 * The lease and the in-flight POST are the tab's to check; they are I/O state, not a
 * rule about the group.
 */
export function autoSubmitDue(cells, saved, pairs) {
  if (savedComplete(saved, pairs)) return false;
  return entered(cells) === pairs && !hasInvalid(cells) && dirty(cells, saved);
}

/** How many differences `unsentNotice` lists before it only counts them. */
const UNSENT_LISTED = 5;

/** A pair as the grid shows it, the lower seed's box first. */
const shown = (c) => (c?.a || c?.b ? (c.a || 'blank') + '–' + (c.b || 'blank') : 'blank');

/**
 * Which cells of a saved group differ from the server's copy, or `null`. A full grid gives no
 * other sign of the one a stray key changed. A group with no saved score has nothing to compare
 * with. Saved scores come first, so the cap never hides a changed one behind new ones.
 */
export function unsentNotice(cells, saved) {
  if (!Object.keys(saved || {}).length) return null;
  const keys = [...new Set([...Object.keys(saved), ...Object.keys(cells || {})])]
    .filter((k) => !sameCell((cells || {})[k], saved[k]))
    .sort((x, y) => !saved[x] - !saved[y] || x.localeCompare(y, 'en', { numeric: true }));
  if (!keys.length) return null;
  const list = keys.slice(0, UNSENT_LISTED).map((k) => k.replace('_', ' v ') + ' — '
    + (saved[k] ? 'saved ' + shown(saved[k]) : 'was blank') + ', now ' + shown((cells || {})[k]));
  if (keys.length > UNSENT_LISTED) list.push('and ' + (keys.length - UNSENT_LISTED) + ' more');
  return 'Not submitted: ' + list.join('; ') + '.';
}

/** Pairs in a group of `n`: the closed form `docs/10` section 2.2 draws its rows from. */
export function pairsIn(n) {
  return n > 1 ? (n * (n - 1)) / 2 : 0;
}

/**
 * Pairs across the evening. The reference session's `[6,6,6,6,6,7,7,7,7,7]` is **180** --
 * not `docs/00:34`'s "335 matches", which counts nothing (ticket 19 Q11): the session has
 * 180 pairs, 178 played, 360 cells and 356 stored deltas, and 335 is none of those.
 */
export function totalPairs(groups) {
  return groups.reduce((sum, g) => sum + pairsIn(g.players.length), 0);
}

/**
 * The two Clear confirms (ticket 19 Q11): both controls ship behind one, the per-group
 * one gaining a dialog legacy never had because the port DELETEs rows with no undo. The
 * count is COMPUTED, never transcribed -- 335 had already propagated into Q11's own
 * verbatim string before it was measured.
 */
export function clearGroupPrompt(g, pairs) {
  return 'Clear all ' + pairs + ' results for group ' + g
    + '? This deletes them from the server. There is no undo.';
}

export function clearAllPrompt(groups) {
  return 'Clear results for ALL ' + groups.length + ' groups? ' + totalPairs(groups)
    + ' matches. There is no undo.';
}

const copy = (o) => JSON.parse(JSON.stringify(o));

/**
 * What the server holds, in the drafts' shape: `{ <ordinal>: { '<lo>_<hi>': {a, b} } }`.
 *
 * `matches` is flat and **always lower `user_id` first** -- CHECK-enforced server-side.
 * The grid is keyed by SEED pair, so every match has to be re-oriented on the way in,
 * taking its games with it. Getting that flip wrong would silently transpose every score
 * in the group, which is the one bug here that would look plausible on screen.
 */
export function shadowFromSession(groups, matches) {
  const out = {};
  for (const g of groups) {
    const seedById = new Map(g.players.map((p) => [p.user_id, p.seed]));
    const cells = {};
    for (const m of matches) {
      const sa = seedById.get(m.user_a);
      const sb = seedById.get(m.user_b);
      if (sa == null || sb == null) continue;
      const flip = sa > sb;
      cells[flip ? sb + '_' + sa : sa + '_' + sb] = {
        a: flip ? m.games_b : m.games_a,
        b: flip ? m.games_a : m.games_b,
      };
    }
    out[g.ordinal] = cells;
  }
  return out;
}

/** "Group 3", or "Groups 3, 5 and 10". */
function groupsNamed(g) {
  return g.length === 1 ? 'Group ' + g[0]
    : 'Groups ' + g.slice(0, -1).join(', ') + ' and ' + g[g.length - 1];
}

/** Groups whose draft differs from the server's copy, a cleared one included. */
export function unsentGroups(draft, saved) {
  return Object.keys(draft).filter((g) => dirty(draft[g], saved[g]))
    .map(Number).sort((a, b) => a - b);
}

/** Only those groups: this is what goes to `sessionStorage`. */
export function unsentDraft(draft, saved) {
  return Object.fromEntries(unsentGroups(draft, saved).map((g) => [g, draft[g]]));
}

/** Who sits where: `{ <ordinal>: { <seed>: user_id } }`. */
export function seatsOf(groups) {
  return Object.fromEntries(groups.map((g) => [g.ordinal,
    Object.fromEntries(g.players.map((p) => [p.seed, p.user_id]))]));
}

const sameCell = (x, y) => x === y || (!!x && !!y && x.a === y.a && x.b === y.b);

/**
 * The drafts after a session read: the server's copy, with what the operator changed on top.
 *
 * A cell was changed if it differs from `saved`, the server's copy the operator was looking
 * at, a cell they erased included. Only those win. Every other cell is the server's, so what
 * another desk has saved or cleared since shows, and a submit cannot undo it.
 *
 * Cells are keyed by seed, but a score belongs to two people. So a changed cell follows its
 * two players from `was` to their seeds in `now`, and to their new group if they moved
 * together. If they are no longer in one group it is dropped. With no draw at all, the drafts
 * go and nothing is counted.
 *
 * A stored draft can lack `was` and `saved` for a group: it is then taken as seated as it is
 * now, and every cell in it as typed.
 *
 * Returns `{ scores, reseated, dropped, clashed }`: the groups whose seating changed; how many
 * cells were dropped, by the group they were typed in; and how many the server changed too, to
 * something else, by the group they are in now.
 */
export function reseedDrafts({ draft, saved, was, shadow, now }) {
  const reseated = Object.keys(was)
    .filter((g) => JSON.stringify(was[g]) !== JSON.stringify(now[g]));
  const place = new Map();                     // user_id -> [group, seed]
  for (const [g, seats] of Object.entries(now)) {
    for (const [seed, id] of Object.entries(seats)) place.set(id, [g, Number(seed)]);
  }

  const scores = copy(shadow);
  const dropped = {};
  const clashed = {};
  const count = (tally, g) => { tally[g] = (tally[g] || 0) + 1; };
  for (const [g, cells] of Object.entries(draft)) {
    const old = saved[g] || {};
    const seats = was[g] || now[g] || {};
    for (const k of new Set([...Object.keys(cells), ...Object.keys(old)])) {
      if (sameCell(cells[k], old[k])) continue;
      const [lo, hi] = k.split('_').map((seed) => place.get(seats[seed]));
      if (!lo || !hi || lo[0] !== hi[0]) {
        if (cells[k] && place.size) count(dropped, g);
        continue;
      }
      const flip = lo[1] > hi[1];
      const turn = (c) => c && (flip ? { a: c.b, b: c.a } : { a: c.a, b: c.b });
      const key = flip ? hi[1] + '_' + lo[1] : lo[1] + '_' + hi[1];
      const mine = turn(cells[k]);
      const theirs = shadow[lo[0]][key];
      if (saved[g] && !sameCell(theirs, turn(old[k])) && !sameCell(theirs, mine)) {
        count(clashed, lo[0]);
      }
      if (mine) scores[lo[0]][key] = mine;
      else delete scores[lo[0]][key];
    }
  }
  return { scores, reseated, dropped, clashed };
}

/** The groups a tally names, in order, and its sum. */
function tallied(tally) {
  const groups = Object.keys(tally).map(Number).sort((a, b) => a - b);
  return { groups, n: groups.reduce((sum, g) => sum + tally[g], 0) };
}

/** What to tell the operator about `reseedDrafts`' `dropped`, or `null`. */
export function droppedNotice(dropped) {
  const { groups, n } = tallied(dropped);
  if (!n) return null;
  return 'The draw’s seating changed. ' + n + (n === 1 ? ' score' : ' scores') + ' typed for '
    + groupsNamed(groups) + ' had not been saved and ' + (n === 1 ? 'was' : 'were')
    + ' dropped, because the players are no longer in the same group.';
}

/** What to tell the operator about `reseedDrafts`' `clashed`, or `null`. */
export function clashedNotice(clashed) {
  const { groups, n } = tallied(clashed);
  if (!n) return null;
  return 'The saved scores of ' + groupsNamed(groups) + ' changed while you had changes there '
    + 'that were not submitted. ' + (n === 1 ? '1 score differs. Yours is' : n
    + ' scores differ. Yours are') + ' on screen and not saved. Check the score sheet, then submit.';
}

/**
 * The cells of one group's save, for the POST. Taken BEFORE the request, because the operator
 * keeps typing while it is out. A half-typed pair is not in it, so it still counts as unsent.
 */
export function cellsToSend(cells, players) {
  const idBySeed = new Map(players.map((p) => [p.seed, p.user_id]));
  const payload = [];
  for (const [k, c] of Object.entries(cells || {})) {
    const [ua, ub] = k.split('_').map((seed) => idBySeed.get(Number(seed)));
    if (!isEntered(c) || ua == null || ub == null) continue;
    payload.push({ user_a: ua, user_b: ub, games_a: c.a, games_b: c.b });
  }
  return payload;
}

/**
 * Empty the set of groups that filled up during a save, returning the ones to try now. The
 * group whose save just failed is not one of them: nothing retries itself (ticket 19 Q10).
 */
export function takeWaiting(waiting, failed) {
  const due = [...waiting].filter((g) => g !== failed);
  waiting.clear();
  return due;
}

/**
 * `session.matches` after a group's save landed: its old rows out, the cells sent in, with
 * the server's deltas. Same shape as the cold load, lower `user_id` first.
 */
export function mergeLanded(matches, players, payload, deltas) {
  const ids = new Set(players.map((p) => p.user_id));
  const byPair = new Map((deltas || []).map((d) => [d.user_a + '_' + d.user_b, d]));
  const rows = payload.map((c) => {
    const flip = c.user_a > c.user_b;
    const [ua, ub] = flip ? [c.user_b, c.user_a] : [c.user_a, c.user_b];
    const d = byPair.get(ua + '_' + ub) || {};
    return {
      user_a: ua,
      user_b: ub,
      games_a: flip ? c.games_b : c.games_a,
      games_b: flip ? c.games_a : c.games_b,
      delta_a: d.delta_a ?? null,
      delta_b: d.delta_b ?? null,
    };
  });
  return matches.filter((m) => !(ids.has(m.user_a) && ids.has(m.user_b))).concat(rows);
}

/**
 * Why the draw cannot be re-run, or `null`. Drafts are keyed by group and seed, so after a
 * re-draw they would attach to different players; the server refuses only for scores it
 * was sent, so this half of the rule is the client's.
 */
export function unsentProblem(draft, saved) {
  const g = unsentGroups(draft, saved);
  if (!g.length) return null;
  return groupsNamed(g) + (g.length === 1 ? ' has' : ' have') + ' scores that were not submitted.';
}
