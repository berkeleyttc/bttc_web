/**
 * The Draw List tab -- ticket 23 named it *"the largest un-prototyped tab"* in as many
 * words, and this session designed the screen.
 *
 * Ticket 07 fixed the algorithm and ticket 15 confirmed the Move select ships
 * client-side and pre-commit only, but no ticket designed the screen the way tickets 19
 * and 20 designed Scores. **The decision taken here is to transcribe the design's
 * two-pane shape** (`League Manager.dc.html:325-386`): a 380px left panel beside a
 * single flat table with inverted group-header rows, the Move `<select>` on each player
 * row, and the unassigned strip above the table. It is the shape the club has already
 * looked at, and it maps directly onto what `draw()` returns.
 *
 * **Two of the design's four left-panel inputs do not survive, because they drive
 * nothing.** It offers *Max / group* and *# of groups*; the algorithm takes neither.
 * `draw(players, numTables, solutionIndex)` is the whole surface: the partition comes
 * from a solution string, either the curated 31-entry table (at **exactly** 20 tables
 * and 42-72 players) or the C# enumerator everywhere else. What replaces them is the
 * club table count, the promotion gap and the solution picker -- the three numbers that
 * actually reach `POST /rr/draw`'s `settings`. Shipping inputs that change nothing would
 * be worse than dropping them.
 *
 * **Two rankings ship unreconciled, as the C# has them** (ticket 07). The enumerator
 * ranks fewest-idle-tables-first; the curated table deliberately idles 1-4 tables at
 * seven roster sizes, preferring eight groups of six to seven of sevens. ADR 0001 names
 * that curation as its worked example of behaviour that reads like a bug and is a real
 * club preference. At any table count other than 20 the curated table is abandoned, the
 * enumerator runs and **auto-select is disabled**, so the operator picks every time.
 * Making 17/18/19 first-class is F7; above 20 is F8.
 *
 * ── THE MOVE SELECT, AND THE ONE THING NO TICKET DECIDED ABOUT IT ────────────────
 *
 * Ticket 15 Q3 established that **legacy has no way to move a player between formed
 * groups at all** -- `GroupNum` is written in exactly two places, both on the
 * whole-draw-construction path -- so this is a port-side addition. Q3 says it *"edits
 * the uncommitted client-side draw, seeds recompute, and `POST /rr/draw` sends the
 * finished result"*, and says nothing about what a move does to the two groups' SIZES.
 *
 * The reading taken here is the one that invents least: **a move relocates, and the
 * sizes float.** The source group loses one and the target gains one, the sizes are
 * shown live, and Commit is gated on the server's own rule -- every group 5..7, every
 * roster member seated exactly once -- with the reason in text. That leans on the
 * structural validation ticket 05 already placed on the server rather than inventing a
 * swap rule the C# has no analogue for. Recording which seats were hand-placed was
 * rejected by ticket 15 Q3: it needs a `manual` column ticket 11 declined, and ticket 13
 * made attribution untrustworthy anyway.
 */
const { ref, computed, watch, onMounted } = window.Vue;

import { api } from '../client.js';
import { errorOf } from '../api.js';
import {
  session, drafts, applySession, isReadOnly, drawCommitted, redrawBanner, eventId, rosterNotice,
} from '../store.js';
import { writeDraw, clearDraw, drawDraftIsLive } from '../persist.js';
import { unsentProblem } from '../score-entry.js';
import {
  SCOPE_LABEL, BUTTON_LABEL, linksFor, tagClass, outcomeOf, isTakenDown,
  clearsBracketsStale, bracketsNotice, publishTime, skippedNote,
} from '../publish.js';
import {
  drawRoster, draw, enumerateSolutions, hasQuickSolutionOption, validateSpec,
  QUICK_SOLUTIONS, MAX_SOLUTIONS_LISTED, NUM_TABLES,
  promoteAllGroups, assignSeeds, resortGroup, REJECT_PROMOTION_MAX_GAP,
} from '../draw.js';

export const DrawTab = {
  setup() {
    const tableCount = ref(NUM_TABLES);
    const promotionGap = ref(REJECT_PROMOTION_MAX_GAP);
    const solutionIndex = ref(0);
    const moves = ref({});                 // userId -> target group ordinal (1-based)
    const banner = ref(null);
    const busy = ref(false);
    const refreshing = ref(false);
    const customSpec = ref(null);          // the operator's typed solution, or null
    const specText = ref('');              // what the combo currently shows
    const specError = ref(null);
    // Re-draw is an explicit gesture, as legacy's lock is a toggle rather than a
    // one-way door (`Form1.cs:1236`, `:2196`). See `frozen` below.
    const unlocked = ref(false);

    // Publishing the bracket page. Its own `busy` rather than the one above, so a publish
    // never relabels the Commit button -- and, while `unlocked`, both buttons are live at
    // the same time, so each has to be able to say which of them is in flight.
    const publishBusy = ref(false);
    const publishOutcome = ref(null);      // the last in-page result, or null
    const dryRun = ref(false);

    const norm = (t) => String(t == null ? '' : t).replace(/\s+/g, '');

    // Once, when the session is here -- which on a reload is AFTER this tab mounts. Until
    // it has run, nothing below may write a draft: it would be this tab's defaults, over
    // the very draft waiting to be restored.
    let restored = false;
    function restore() {
      if (restored || !session.loaded) return;
      restored = true;
      applySettings();
      // Ticket 23 Q17: the uncommitted draw survives an F5. Between ticket 05 (the
      // whole draw client-side) and ticket 19 (only the SCORE draft persisted), an
      // accidental F5 at 7:20pm -- after six hand-moves -- lost all of it silently.
      const saved = drafts.draw;
      if (drawDraftIsLive(saved, drawCommitted.value)) {
        if (saved.tableCount) tableCount.value = saved.tableCount;
        if (saved.promotionGap != null) promotionGap.value = saved.promotionGap;
        customSpec.value = saved.customSpec || null;
        solutionIndex.value = saved.solutionIndex || 0;
        moves.value = Object.fromEntries((saved.moves || []).map((m) => [m.userId, m.to]));
        unlocked.value = drawCommitted.value;       // back into the re-draw it was
      }
    }
    onMounted(restore);
    watch(() => session.loaded, restore);

    /** The table count and promotion gap the server holds. */
    function applySettings() {
      const st = session.settings || {};
      if (st.table_count) tableCount.value = st.table_count;
      if (st.promotion_gap != null) promotionGap.value = st.promotion_gap;
    }

    // ------------------------------------------------------------ the roster

    /**
     * The draw reads `latest_rating ?? details.initial_rating ?? 0` -- which is what
     * `GET /rr/session` already returns as `draw_rating` (ticket 29). Money and history
     * read `latest_rating` STRICTLY; the two readings are not interchangeable, and a
     * self-declared number never becomes a fee waiver.
     */
    const players = computed(() => session.roster.map((r) => ({
      userId: r.user_id,
      lastName: r.last_name,
      firstName: r.first_name,
      rating: r.draw_rating ?? 0,
      toBePromoted: !!r.to_be_promoted,
    })));

    /** A draw rating of 0 is the operator's to set BEFORE committing (ticket 29). */
    const unrated = computed(() => players.value.filter((p) => !p.rating));

    const seeded = computed(() => drawRoster(players.value));

    /**
     * `frozen` -- a committed draw the operator has not asked to re-draw.
     *
     * **Not the same as `drawCommitted`, and that is the whole fix.** Ticket 15 Q1:
     * *"re-draw allowed until the first score"*, and `POST /rr/draw` is a full idempotent
     * DELETE+INSERT that `409 SCORES_EXIST`s once an `RRMatch` row exists (and
     * `RESULTS_APPLIED`s once results are applied). The tab
     * used to disable every control on `drawCommitted`, which made that impossible from
     * the browser -- while four separate messages told the operator to do it anyway
     * (`api.js`'s RATING_MOVED and ROSTER_MISMATCH, `roster.js` after a
     * removal, and `store.js`'s `redrawBanner`, which disables PRINTING until the draw is
     * re-run, or play starts). A walk-in arriving after commit had no way out of that.
     *
     * Legacy has the affordance: `ChangesLockedOut` is a toggle, and unlocking re-enables
     * the solutions combo and Discard (`Form1.cs:979-1030`).
     */
    const frozen = computed(() => drawCommitted.value && !unlocked.value);

    /** Any score at all arms the server's `SCORES_EXIST` refusal. */
    const scoresExist = computed(() => session.matches.length > 0);

    /**
     * A night is rated once: the server refuses a re-draw after results with
     * `RESULTS_APPLIED`, even once the scores are cleared. So this outranks `scoresExist`,
     * whose advice to clear the groups would lose the scores for nothing.
     */
    const APPLIED_REASON = 'Results have been applied, so the draw cannot be re-run. '
      + 'Correct the scores on the Scores tab and run Generate Results again.';
    const appliedReason = computed(() => (session.resultsApplied ? APPLIED_REASON : null));

    /** Typed but unsent scores block it too, and only this tab knows about those. */
    const unsentScores = computed(() => unsentProblem(drafts.scores, drafts.savedScores));

    /**
     * Typed scores are play too. Starting the night over is mentioned only once the server
     * holds a score.
     */
    const startedReason = computed(() => {
      const stays = 'Play has started, so the draw stays as it is.';
      if (scoresExist.value) {
        return stays + ' Clear all scores on the Scores tab only to start the night over.';
      }
      return unsentScores.value ? stays : null;
    });

    // ------------------------------------------------------------ solutions

    const curated = computed(() =>
      hasQuickSolutionOption(players.value.length, tableCount.value));

    /**
     * The typed solution, re-checked against the CURRENT roster on every read.
     *
     * A spec is only ever stored after `validateSpec` passed, but the roster moves
     * underneath it -- a walk-in arrives and `6², (5, 5)³, 7²` no longer totals. Legacy
     * cannot hit this: `CheckForUserAddedDraw()` validates once, at the moment of typing,
     * and the whole draw is rebuilt from scratch when the roster changes. Here the spec
     * outlives the roster it was typed for, so it is re-validated rather than trusted.
     */
    const customPairs = computed(() => (customSpec.value
      ? validateSpec(customSpec.value, players.value.length).pairs
      : null));

    const enumerated = computed(() => {
      const n = players.value.length;
      if (!n) return [];
      if (curated.value) {
        return (QUICK_SOLUTIONS[n] || []).map((cfg) => ({ cfg, label: cfg }));
      }
      // Truncated to 35 -- `Declarations.cs:137`, transcribed with the enumerator.
      return enumerateSolutions(n, tableCount.value)
        .slice(0, MAX_SOLUTIONS_LISTED)
        .map((s) => ({
          cfg: s.cfg,
          label: s.cfg + '  ·  ' + s.free + ' idle, eff ' + s.eff + '%'
            + (s.shares ? ', ' + s.shares + ' shared' : ''),
        }));
    });

    /**
     * The typed solution goes in at **index 0**, which is where legacy puts it:
     * `SortedSolutions.Insert(0, tplist)` (`DrawListCode.cs:170`), labelled `(user)`
     * (`TableAssignment.cs:343`). It is prepended rather than ranked because the
     * enumerator has no score for it -- the operator's reason for typing it is not a
     * number the catalogue holds.
     */
    const solutions = computed(() => (customPairs.value
      ? [{ cfg: customSpec.value, label: customSpec.value + '  ·  (user)', user: true },
         ...enumerated.value]
      : enumerated.value));

    /** Set aside rather than silently applied. See `customPairs`. */
    const specNote = computed(() => (customSpec.value && !customPairs.value
      ? 'The typed solution no longer fits a roster of ' + players.value.length
        + ' and has been set aside.'
      : null));

    watch(solutions, () => {
      if (solutionIndex.value >= solutions.value.length) solutionIndex.value = 0;
    });

    /**
     * The combo shows the selected spec. Typing does not move it; committing to the edit
     * (`change`) does, through `onSpecChange` below.
     *
     * **While frozen it shows the COMMITTED spec**, which is the whole reason the server
     * now stores one. Falling back to `solutions[0]` there would name the top-ranked
     * partition while the table beside it renders a different, already-committed one --
     * and after a reload, with no draft to restore, that is exactly what would happen.
     */
    watch([solutions, solutionIndex, frozen, () => session.settings], () => {
      if (frozen.value) {
        const st = session.settings || {};
        // Older evenings were drawn before `spec` was persisted and have nothing to name.
        specText.value = st.spec || '';
        return;
      }
      const s = solutions.value[solutionIndex.value];
      specText.value = s ? s.cfg : '';
    }, { immediate: true, deep: true });

    /**
     * `CheckForUserAddedDraw()`, `DrawListCode.cs:157-176`.
     *
     * Legacy distinguishes typed from picked by `SelectedIndex == -1`; a `<datalist>`
     * has no such signal, so the text is matched against the list instead. Whitespace is
     * ignored on both sides because `parseSpec` strips it anyway, and the enumerator's
     * own output carries spaces the operator will not reproduce by hand.
     */
    function onSpecChange(text) {
      specError.value = null;
      const want = norm(text);
      if (!want) {                       // cleared -- fall back to the ranked list
        customSpec.value = null;
        solutionIndex.value = 0;
        return;
      }
      const i = solutions.value.findIndex((s) => norm(s.cfg) === want);
      if (i >= 0) {
        solutionIndex.value = i;
        return;
      }
      const { pairs, error } = validateSpec(text, players.value.length);
      if (!pairs) {
        // Legacy beeps (`:168`). A beep is not a port target; the reason is shown.
        specError.value = error;
        const cur = solutions.value[solutionIndex.value];
        specText.value = cur ? cur.cfg : '';
        return;
      }
      customSpec.value = String(text).trim();
      solutionIndex.value = 0;
    }

    const summary = computed(() => {
      const n = players.value.length;
      if (!n) return 'No roster yet.';
      const lines = [
        n + ' players, ' + tableCount.value + ' club tables',
        curated.value
          ? 'curated table (20 tables, 42–72 players)'
          : 'enumerator — the curated table does not apply, so nothing is auto-selected',
        solutions.value.length + ' solution' + (solutions.value.length === 1 ? '' : 's')
          + (solutions.value.length === MAX_SOLUTIONS_LISTED ? ' (truncated to 35)' : ''),
      ];
      if (!solutions.value.length) {
        // A real outcome, not an error: a roster whose every partition strands 1-4
        // players yields an empty list, and legacy's DistributeTables2() still
        // returned true.
        lines.push('');
        lines.push('No partition exists for this roster at this table count.');
      }
      return lines.join('\n');
    });

    // ------------------------------------------------------------ the draw itself

    const built = computed(() => {
      if (!players.value.length || !solutions.value.length) return null;
      // The SPEC, not the index. With a typed solution at index 0 this tab's list and
      // `draw()`'s internal enumeration no longer agree on what index *n* means, and a
      // desync there draws a different partition from the one named in the picker.
      const chosen = solutions.value[solutionIndex.value];
      const base = draw(seeded.value, tableCount.value, 0, chosen ? chosen.cfg : null);
      if (!base) return null;
      // Promotion runs on the pre-promotion partition, exactly as
      // PromotePlayersAllGroups does: index order, strongest first, group 1 promotes
      // nobody, at most three candidates per group, gap measured against the
      // SECOND-lowest because the lowest is about to be ejected.
      const after = promoteAllGroups(base.groups, players.value, promotionGap.value);
      return {
        ...base, groups: after.groups, promoted: new Set(after.promoted), notes: after.notes,
      };
    });

    /**
     * The manual moves, applied on top of the computed draw.
     *
     * **This is the one path that produces non-contiguous groups, and promotion must
     * never be re-run over its output.** `built` above computes promotion from the
     * pre-move partition and nothing feeds these groups back into it -- keep it that
     * way. Nothing in `promoteAllGroups` checks contiguity, so it would not complain;
     * it would just answer a question nobody asked. Promotion means *"lift the winner
     * into the group above and drop that group's lowest"*, and over hand-moved groups
     * neither "the group above" nor "its lowest" carries the meaning the C# gave it.
     */
    const groups = computed(() => {
      const b = built.value;
      if (!b) return [];
      const out = b.groups.map((g) => g.slice());
      for (const [idStr, target] of Object.entries(moves.value)) {
        const id = Number(idStr);
        const t = Number(target) - 1;
        if (!Number.isInteger(t) || t < 0 || t >= out.length) continue;
        const from = out.findIndex((g) => g.includes(id));
        if (from < 0 || from === t) continue;
        out[from].splice(out[from].indexOf(id), 1);
        out[t].push(id);
      }
      // Seeds recompute after every move (ticket 15 Q3), so the order has to be right.
      for (const g of out) resortGroup(g, byId.value);
      return out;
    });

    const byId = computed(() =>
      Object.fromEntries(players.value.map((p) => [p.userId, p])));

    const tablesFor = (i) => {
      const b = built.value;
      return b && b.tables ? b.tables[i] : null;
    };

    /**
     * The COMMITTED draw, read back from the server.
     *
     * Until this existed the Draw List tab was the only tab that never read
     * `session.groups` -- Scores, Printing and Results all do. It rendered `built`, a live
     * client-side recomputation, which coincides with the committed draw right up until a
     * reload: `commit()` clears the draft, so `solutionIndex` returns to 0 and every
     * hand-move is lost, and the tab then showed a DIFFERENT draw from the one the rest of
     * the app was working against, with nothing to say so.
     */
    const committedRows = computed(() => {
      const out = [];
      // The server stores only `promoted`: no reason here, and "by the draw" because the
      // operator may have moved the player up by hand.
      const ticked = new Set(session.roster.filter((r) => r.to_be_promoted).map((r) => r.user_id));
      for (const g of session.groups) {
        out.push({
          header: true, ordinal: g.ordinal, count: g.players.length,
          tables: g.table_count, key: 'h' + g.ordinal,
        });
        // Server-side these arrive seed-ordered (`_Group.players`), which is the order
        // the printed sheet uses.
        for (const p of g.players) {
          out.push({
            header: false, key: 'p' + p.user_id, userId: p.user_id, seed: p.seed,
            last: p.last_name, first: p.first_name, rating: p.rating_at_draw,
            group: g.ordinal,
            note: p.promoted ? 'promoted'
              : (ticked.has(p.user_id) ? 'not promoted by the draw' : ''),
          });
        }
      }
      return out;
    });

    function liveNote(p, i) {
      const b = built.value;
      if (b && b.promoted.has(p.userId)) return 'promoted';
      // The reason is about the computed draw: none for a player since moved by hand.
      const why = b && b.groups[i].includes(p.userId) ? b.notes[p.userId].note : '';
      return [why, p.rating ? '' : 'no rating — set it before committing']
        .filter(Boolean).join('; ');
    }

    /** Flat rows: a header row per group, then its players. The design's shape. */
    const liveRows = computed(() => {
      const out = [];
      groups.value.forEach((g, i) => {
        out.push({
          header: true, ordinal: i + 1, count: g.length, tables: tablesFor(i),
          key: 'h' + i,
        });
        g.forEach((id, seedIdx) => {
          const p = byId.value[id];
          if (!p) return;
          out.push({
            header: false, key: 'p' + id, userId: id, seed: seedIdx + 1,
            last: p.lastName, first: p.firstName, rating: p.rating,
            group: i + 1,
            note: liveNote(p, i),
          });
        });
      });
      return out;
    });

    const rows = computed(() => (frozen.value ? committedRows.value : liveRows.value));

    // Anyone the partition could not seat. Legacy's solution list simply has no entry
    // that strands players; this exists so a manual move that empties a group is
    // visible rather than silent.
    //
    // Against the COMMITTED seats once frozen, which is what makes the walk-in case
    // legible: the roster grew, the stored draw does not seat them, and they show up here
    // rather than only in `app.js`'s banner above the tabs.
    const unassigned = computed(() => {
      const seated = frozen.value
        ? new Set(session.groups.flatMap((g) => g.players.map((p) => p.user_id)))
        : new Set(groups.value.flat());
      return players.value.filter((p) => !seated.has(p.userId));
    });

    // ------------------------------------------------------------ persistence

    watch([groups, moves, solutionIndex, tableCount, customSpec, promotionGap, unlocked], () => {
      if (!restored || eventId.value == null || !built.value) return;
      // **Stop persisting once the draw is committed.** `commit()` calls `clearDraw`,
      // but `built` still computes from the roster, so without this guard the watch
      // fires immediately afterwards and writes the key straight back -- and a reload
      // would then restore a draft for a draw that is already on the server. Found by
      // driving the app rather than by reading it: the key was still in
      // `sessionStorage` after a successful commit.
      //
      // `frozen`, not `drawCommitted`: a re-draw in progress is an uncommitted draw like
      // any other, and it is exactly the work an F5 must not lose.
      if (frozen.value) return;
      const draft = {
        spec: built.value.spec,
        sizes: built.value.sizes,
        tables: built.value.tables,
        groups: groups.value,
        moves: Object.entries(moves.value).map(([userId, to]) => ({ userId: Number(userId), to })),
        solutionIndex: solutionIndex.value,
        customSpec: customSpec.value,
        tableCount: tableCount.value,
        promotionGap: promotionGap.value,
        redrawing: unlocked.value,
      };
      drafts.draw = draft;
      writeDraw(window.sessionStorage, eventId.value, draft);
    }, { deep: true });

    // ------------------------------------------------------------ commit

    /**
     * `POST /rr/draw` **is** "Lock Out Changes" (ticket 15): it stores the draw and
     * closes the event as its last step. There is no lock flag, no `ProgressMode` and
     * no `finalize`. The freeze binds the PUBLIC only -- the desk keeps working through
     * `/rr/roster/add` and `/rr/roster/remove` all evening.
     */
    const problems = computed(() => {
      const out = [];
      if (!groups.value.length) out.push({ text: 'No solution has been chosen.', blocks: true });
      if (unassigned.value.length) {
        out.push({ text: unassigned.value.length + ' player(s) are not in a group.', blocks: true });
      }
      groups.value.forEach((g, i) => {
        if (g.length < 5 || g.length > 7) {
          out.push({
            text: 'Group ' + (i + 1) + ' has ' + g.length + ' players — the server allows 5 to 7.',
            blocks: true,
          });
        }
      });
      if (unrated.value.length) {
        // `unrated` is a WARNING, not a blocker: a newcomer's 0 is the operator's to set,
        // and the draw is still legal with it (ticket 29: a server-side `RATING_MISSING`
        // was offered and declined -- a hard block at 7:25pm is a worse failure than a
        // visible list). Everything else here is a real refusal. `blocks` carries that,
        // so rewording this sentence can no longer turn the warning into a blocker.
        out.push({
          text: unrated.value.length + ' player(s) have no rating. A draw rating of 0 seeds them last.',
          blocks: false,
        });
      }
      return out;
    });

    const blocking = computed(() => problems.value.filter((p) => p.blocks));
    const warnings = computed(() => problems.value.filter((p) => !p.blocks));

    // `scoresExist` blocks committing as well as unlocking. Without it, an operator who
    // unlocked BEFORE a score was entered still has a live "Re-commit draw" button, and
    // the first they hear of the refusal is the 409. It cannot fire on a first commit:
    // match rows reference group players, so there are none until a draw exists.
    const canCommit = computed(() => !isReadOnly.value && !busy.value && !refreshing.value && !publishBusy.value
      && !frozen.value && !appliedReason.value && !scoresExist.value && !unsentScores.value
      && !blocking.value.length);

    async function commit() {
      busy.value = true;
      banner.value = null;
      try {
        const payload = groups.value.map((g, i) => ({
          ordinal: i + 1,
          table_count: tablesFor(i) ?? 0,
          players: assignSeeds(g).map(({ userId, seed }) => ({
            user_id: userId,
            seed,
            promoted: !!(built.value && built.value.promoted.has(userId)),
            // The ratings the BROWSER drew with. The server cross-checks them against
            // its own, 409s RATING_MOVED naming the player, and stores its own value --
            // which closes the one race structural validation misses (ticket 12).
            rating: byId.value[userId].rating,
          })),
        }));
        const body = await api.commitDraw(payload, {
          table_count: Number(tableCount.value),
          promotion_gap: Number(promotionGap.value),
          // The partition this draw was built from. Stored by the server and handed back
          // on the cold load, so a reload can name it instead of the tab recomputing one.
          spec: built.value ? built.value.spec : null,
        }, eventId.value);
        applySession(body);
        // Cleared on 200, and only on 200.
        if (eventId.value != null) clearDraw(window.sessionStorage, eventId.value);
        drafts.draw = null;
        // Re-freeze. A re-draw is one deliberate unlock, not a mode the tab stays in.
        unlocked.value = false;
      } catch (err) {
        banner.value = errorOf(err);
        // The server knows before this page does, and its word ends the re-draw.
        if (banner.value.code === 'RESULTS_APPLIED') session.resultsApplied = true;
      } finally {
        busy.value = false;
      }
    }

    /** The two refusals that only a newer roster can fix: the draw is built from it. */
    const STALE_ROSTER = ['ROSTER_MISMATCH', 'RATING_MOVED'];
    const bannerNeedsRefresh = computed(() => !!banner.value
      && STALE_ROSTER.includes(banner.value.code));

    /**
     * The hand-moves and the typed solution stay; the draw recomputes around them. A refusal
     * that needs this keeps its banner, and its Refresh, until a read works.
     */
    async function refreshRoster() {
      const refused = bannerNeedsRefresh.value ? banner.value : null;
      refreshing.value = true;
      if (refused) refused.note = null;
      else banner.value = null;
      try {
        applySession(await api.getSession(eventId.value));
        banner.value = null;
      } catch (err) {
        if (refused) refused.note = errorOf(err).text;
        else banner.value = errorOf(err);
      } finally {
        refreshing.value = false;
      }
    }

    function resetEdits() {
      moves.value = {};
      customSpec.value = null;
      specError.value = null;
      solutionIndex.value = 0;
    }

    function forgetDraft() {
      if (eventId.value != null) clearDraw(window.sessionStorage, eventId.value);
      drafts.draw = null;
    }

    /** Back to the committed draw, keeping nothing of the re-draw. */
    function leaveRedraw() {
      resetEdits();
      applySettings();
      forgetDraft();
      unlocked.value = false;
    }

    // A night is rated once, so a re-draw still open then can never be committed.
    watch(() => unlocked.value && session.resultsApplied, (dead) => { if (dead) leaveRedraw(); });

    /** With a draw committed this cancels the re-draw; without one it starts the draft over. */
    function discard() {
      const cancelling = drawCommitted.value;
      if (!window.confirm(cancelling
        ? 'Drop this re-draw and go back to the committed draw?'
        : 'Discard this draw and recalculate from the roster?')) return;
      banner.value = null;
      if (cancelling) {
        leaveRedraw();
        return;
      }
      resetEdits();
      forgetDraft();
    }

    /**
     * Re-draw: reopen a committed draw for editing. The server needs nothing for this --
     * `POST /rr/draw` is the same call either way -- so it is purely this tab's state.
     *
     * Seeded from what was actually committed, so the operator starts where they left
     * off. When the committed spec is no longer among the options the ranked list stands:
     * the roster having changed under it is usually the very reason for the re-draw.
     */
    function redraw() {
      if (isReadOnly.value || appliedReason.value || scoresExist.value || unsentScores.value) return;
      applySettings();
      resetEdits();
      banner.value = null;
      const want = norm((session.settings || {}).spec);
      if (want) {
        const i = solutions.value.findIndex((x) => norm(x.cfg) === want);
        if (i >= 0) solutionIndex.value = i;
      }
      unlocked.value = true;
    }

    // ------------------------------------------------------------ publish brackets

    /**
     * `Publish brackets` lives here rather than on Finalize because the server's own gate
     * for it is the DRAW, not the results: `_gate` (`rr_publish_service.py`) asks
     * only that seats exist and 409s `DRAW_MISSING` otherwise. The button now says before
     * the click what the server would have said after it.
     *
     * **The gate is `canPrint` in `tabs/printing.js`, not something new.** Printing and
     * publishing are the two ways tonight's groups reach an audience, and a draw too stale
     * to print is too stale to put on the club's website -- `redrawBanner` is the shared
     * test, and it lets both through once play has started. The
     * reason strings are shared too, so the two refusals cannot come to disagree.
     *
     * **`unlocked` is deliberately NOT in here.** A re-draw in progress is client-side
     * only: the server still holds the committed draw, and publishing that is coherent.
     * Refusing would strand an operator who opened a re-draw and then thought better of
     * it, which is the same trap `frozen` exists to undo. The card says what will go up
     * instead of disabling.
     */
    const canPublish = computed(() => !isReadOnly.value && !publishBusy.value && !busy.value
      && drawCommitted.value && !redrawBanner.value);

    /** `#45` one level up again: the disabled button says why. */
    const publishReason = computed(() => {
      if (isReadOnly.value) return 'another operator holds the editor lease';
      if (!drawCommitted.value) return 'Commit the draw first.';
      if (redrawBanner.value) return 'The draw is out of date. Re-run it before publishing.';
      return '';
    });

    /** Live, and about to publish something other than what is on screen. */
    const publishesCommitted = computed(() => canPublish.value && unlocked.value);

    /**
     * One row, derived the way the Finalize log derives its own: whatever this tab has
     * live, else what the server persisted. The second half is why the row survives an F5
     * and a trip to the Scores tab, and it needs no new `store.js` field -- `rr_publish`
     * already rides the cold-load composite read.
     */
    const publishRow = computed(() => {
      if (publishBusy.value) return { tag: 'Sending', links: [] };
      const live = publishOutcome.value;
      if (live && live.tag === 'Failed') return { tag: 'Failed', error: live.error, links: [] };
      if (live && live.tag === 'Dry run') {
        return {
          tag: 'Dry run', links: [], at: live.record.published_at,
          sha: live.record.commit_sha, compare: live.record.compare_url,
          written: live.record.files_written, deleted: live.record.files_deleted,
          skipped: skippedNote(live.record),
        };
      }
      const rec = live ? live.record : (session.rrPublish ? session.rrPublish.brackets : null);
      if (!rec) return null;
      // A NO_CHANGES publish is the one case where the page is provably up: the tree the
      // server would have written is the tree already on the site.
      const noChanges = !!(live && live.tag === 'No changes');
      const down = isTakenDown(session.rrPublish) && !noChanges;
      return {
        tag: down ? 'Taken down' : (noChanges ? 'No changes' : 'Committed'),
        // The link is dropped, not merely styled: a `sleep` or `results` publish since
        // this one deleted the page, so it would 404. The SHA and the time stay, because
        // that commit did happen.
        links: down ? [] : linksFor('brackets', rec),
        // `at` first: the PERSISTED record carries only `at`, the POST response carries
        // both. See `publish.js`'s `isTakenDown` -- reading `published_at` alone left this
        // column blank on every cold load. `finalize.js`'s `rows` reads the same pair.
        at: rec.at || rec.published_at, sha: noChanges ? null : rec.commit_sha,
        written: rec.files_written, deleted: rec.files_deleted,
        skipped: down ? null : skippedNote(rec),
      };
    });

    /**
     * Which of the two bracket-page warnings prints, or the one sentence that stands in
     * for both. The rule is in `publish.js` so `publish.test.js` can pin it; the template
     * below only switches on the word.
     */
    const notice = computed(() => bracketsNotice(session.bracketsStale, publishRow.value));

    async function publishBrackets() {
      publishBusy.value = true;
      publishOutcome.value = null;
      try {
        const body = await api.publish('brackets', { dryRun: dryRun.value, eventId: eventId.value });
        const out = outcomeOf(body, dryRun.value);
        publishOutcome.value = out;
        if (out.tag === 'Committed') {
          session.rrPublish = { ...session.rrPublish, brackets: body };
        }
        // F40. The rule lives in `publish.js` because these seven tab modules import
        // `window.Vue` and are not behaviour-testable (`test/README.md`), and this one is
        // correctness-bearing: without it the warning survives its own remedy.
        if (clearsBracketsStale(out)) session.bracketsStale = false;
      } catch (err) {
        publishOutcome.value = { tag: 'Failed', error: errorOf(err) };
      } finally {
        publishBusy.value = false;
      }
    }

    const moveOptions = computed(() => {
      // Disabled while frozen, but the options still have to exist or the select shows
      // blank instead of the group the player is actually in.
      const n = frozen.value ? session.groups.length : groups.value.length;
      return Array.from({ length: n }, (_, i) => ({ value: i + 1, label: 'Group ' + (i + 1) }));
    });

    function onMove(userId, target) {
      moves.value = { ...moves.value, [userId]: Number(target) };
    }

    return {
      session, isReadOnly, drawCommitted, busy, banner,
      tableCount, promotionGap, solutionIndex, solutions, curated, summary,
      rows, unassigned, moveOptions, onMove, problems, blocking, warnings, canCommit,
      commit, discard, players,
      frozen, scoresExist, startedReason, appliedReason, unsentScores, redraw, unlocked,
      specText, specError, specNote, onSpecChange,
      SCOPE_LABEL, BUTTON_LABEL, tagClass,
      publishBusy, dryRun, canPublish, publishReason, publishesCommitted,
      publishRow, notice, publishBrackets, publishTime, rosterNotice, bannerNeedsRefresh,
      refreshRoster, refreshing,
    };
  },

  template: `
  <div v-if="drawCommitted && !unlocked" class="lm-banner" style="margin-bottom:16px">
    <span class="lm-who">
      The draw is committed and the event is closed to public registration.
      <template v-if="appliedReason">{{ appliedReason }}</template>
      <template v-else-if="startedReason">{{ startedReason }}</template>
      <template v-else>Re-draw below to change it.</template>
    </span>
  </div>
  <div v-else-if="unlocked" class="lm-banner" style="margin-bottom:16px">
    <span class="lm-who">
      Re-drawing. Nothing changes on the server until you re-commit, and re-committing
      replaces the stored draw outright.
    </span>
  </div>

  <div class="lm-draw">
    <div>
      <div class="card" style="margin-bottom:20px">
        <div class="card-kicker">Solutions</div>
        <div class="lm-row2" style="margin:12px 0">
          <div class="field" style="width:130px">
            <label for="lm-tables">Club tables</label>
            <input id="lm-tables" class="input" type="number" min="1" v-model.number="tableCount"
                   :disabled="isReadOnly || frozen" />
          </div>
          <div class="field" style="width:130px">
            <label for="lm-gap">Promotion gap</label>
            <input id="lm-gap" class="input" type="number" min="0" v-model.number="promotionGap"
                   :disabled="isReadOnly || frozen" />
          </div>
        </div>

        <!-- An editable combo, not a picker: legacy's SolutionsComboBox sets no
             DropDownStyle ('Form1.Designer.cs:2905'), so it is a DropDown, and typing
             into it runs CheckForUserAddedDraw(). Ticket 07 kept that in scope in as many
             words: "the 9-state solution-string FSM, and the operator's ability to type a
             solution". The option VALUE is the bare spec so the input stays parseable;
             the metrics ride on 'label', which is what a datalist renders beside it. -->
        <div class="field">
          <label for="lm-sol">Selected solution</label>
          <input id="lm-sol" class="input" type="text" list="lm-sol-list"
                 placeholder="Pick one, or type e.g. 6², (5, 5)³, 7²"
                 :value="specText"
                 :disabled="isReadOnly || frozen || !solutions.length"
                 @change="onSpecChange($event.target.value)" />
          <datalist id="lm-sol-list">
            <option v-for="(s, i) in solutions" :key="i" :value="s.cfg" :label="s.label"></option>
          </datalist>
        </div>
        <p v-if="specError" class="lm-reason">{{ specError }}</p>
        <p v-if="specNote" class="lm-saved">{{ specNote }}</p>

        <div class="hr" style="margin:16px 0"></div>
        <div class="lm-solutions">{{ summary }}</div>
      </div>

      <div class="card">
        <div class="card-kicker">Draw list</div>

        <!-- Frozen: the one control is the way back out. -->
        <template v-if="frozen">
          <button class="btn btn-primary btn-block" style="margin-top:12px" type="button"
                  :disabled="isReadOnly || !!appliedReason || scoresExist || !!unsentScores" @click="redraw">
            Re-draw
          </button>
          <!-- The server's own refusal, said before it is provoked. It does not replace
               the 409: SCORES_EXIST stays the authority, and a score entered in another
               tab between this render and the click still lands there. -->
          <p v-if="appliedReason" class="lm-reason">{{ appliedReason }}</p>
          <p v-else-if="startedReason" class="lm-reason">{{ startedReason }}</p>
          <p v-if="unsentScores" class="lm-reason">{{ unsentScores }}</p>
          <span class="tag tag-accent"
                style="margin-top:12px;display:inline-block">Draw committed</span>
        </template>

        <template v-else>
          <button class="btn btn-primary btn-block" style="margin-top:12px" type="button"
                  :disabled="!canCommit" @click="commit">
            {{ busy ? 'Committing…' : (drawCommitted ? 'Re-commit draw' : 'Commit draw') }}
          </button>
          <p v-if="appliedReason" class="lm-reason">{{ appliedReason }}</p>
          <p v-else-if="startedReason" class="lm-reason">{{ startedReason }}</p>
          <p v-if="unsentScores" class="lm-reason">{{ unsentScores }}</p>
          <p v-for="p in blocking" :key="p.text" class="lm-reason">{{ p.text }}</p>
          <p v-for="p in warnings" :key="'w' + p.text" class="lm-saved">{{ p.text }}</p>
          <!-- Cancelling a re-draw changes only this tab, so it needs no lease. -->
          <button class="btn btn-secondary btn-block" style="margin-top:12px" type="button"
                  :disabled="busy || (!drawCommitted && isReadOnly)" @click="discard">
            {{ drawCommitted ? 'Cancel re-draw' : 'Discard and recalculate' }}
          </button>
        </template>
      </div>

      <!-- PUBLISH BRACKETS. Always rendered, never conditionally mounted: every other
           gated control in this app renders and explains itself ('printReason' in
           printing.js, finalize.js step 1), and a card that appears only once it is usable never
           teaches the operator that the step exists. It is a card of its own rather than
           a fourth button in the one above, because that card's frozen branch is
           deliberately single-purpose -- the one control is the way back out -- and a
           publish button one click below Re-draw invites the wrong one. -->
      <div class="card" style="margin-top:20px">
        <div class="card-kicker">Publish brackets</div>
        <p class="text-muted" style="font-size:12px;margin-top:8px">{{ SCOPE_LABEL.brackets }}</p>

        <button class="btn btn-primary btn-block" style="margin-top:12px" type="button"
                :disabled="!canPublish" @click="publishBrackets">
          {{ publishBusy ? 'Sending…' : BUTTON_LABEL.brackets }}
        </button>
        <p v-if="publishReason" class="lm-reason">{{ publishReason }}</p>
        <!-- Live during a re-draw, per the gate: the server still holds the committed
             draw and that is what goes up, not the edit beside this button. -->
        <div v-if="publishesCommitted" class="lm-banner" style="margin-top:12px">
          This publishes the committed draw, not the re-draw on screen.
        </div>
        <!-- F40. It WARNS and never disables: this button is the remedy, so gating it on
             the condition would lock the operator out of the one click that clears it.
             Yields to the 'Taken down' row below when the page is gone rather than wrong;
             that row then says both. -->
        <p v-if="notice === 'stale'" class="lm-reason">
          The draw was committed again after this page went up, so the published brackets
          show the earlier draw<template v-if="canPublish"> — publish again to update them</template>.
        </p>

        <!-- Lease-gated too, because a dry run creates real Git objects. -->
        <label style="font-size:12px;display:block;margin-top:12px">
          <input type="checkbox" v-model="dryRun" :disabled="isReadOnly" />
          dry run (no ref update)
        </label>

        <template v-if="publishRow">
          <div class="lm-actions" style="margin-top:12px">
            <span :class="tagClass(publishRow.tag)">{{ publishRow.tag }}</span>
            <span class="lm-sha">{{ publishRow.sha ? publishRow.sha.slice(0, 10) : '' }}</span>
            <span class="lm-sha">{{ publishTime(publishRow.at) }}</span>
          </div>
          <div v-if="publishRow.error" style="margin-top:4px">
            {{ publishRow.error.text }}
            <div v-if="publishRow.error.remedy" class="text-muted">{{ publishRow.error.remedy }}</div>
            <div v-if="publishRow.error.github" class="lm-code">GitHub said: {{ publishRow.error.github }}</div>
            <div v-if="publishRow.error.code" class="lm-code">{{ publishRow.error.code }}</div>
          </div>
          <div v-else class="lm-links">
            <a v-for="l in publishRow.links" :key="l.href" :href="l.href" target="_blank"
               rel="noopener">{{ l.label }}</a>
            <a v-if="publishRow.compare" :href="publishRow.compare" target="_blank"
               rel="noopener">compare</a>
            <!-- No link, because a later take-down deleted the page it pointed at. The
                 second sentence is the F40 warning above folded in: when the draw has also
                 moved, "the published brackets show the earlier draw" would be false --
                 there is no page to be wrong -- so one line carries both facts. -->
            <span v-if="notice === 'down'" class="text-muted">
              taken down since<template v-if="canPublish"> — publish again to put it back</template>
            </span>
            <span v-if="notice === 'down-and-stale'" class="text-muted">
              taken down since, and the draw has been committed again<template
                v-if="canPublish"> — publish again to put it back with the current draw</template>
            </span>
          </div>
          <p v-if="publishRow.skipped" class="lm-reason">{{ publishRow.skipped }}</p>
          <div v-if="publishRow.written && publishRow.written.length"
               class="text-muted" style="font-size:11px">
            {{ publishRow.written.length }} written<span
              v-if="publishRow.deleted && publishRow.deleted.length">,
              {{ publishRow.deleted.length }} deleted</span>
          </div>
        </template>
        <p v-else-if="drawCommitted" class="lm-empty">Not published yet.</p>
      </div>
    </div>

    <div class="card" style="padding:0;overflow:auto">
      <!-- One Refresh at a time: the refusal below carries its own. -->
      <div v-if="rosterNotice && !bannerNeedsRefresh" class="lm-banner" style="margin:16px">
        <span class="lm-who">{{ rosterNotice }}</span>
        <button class="btn btn-secondary" type="button" :disabled="refreshing"
                @click="refreshRoster">Refresh</button>
      </div>

      <div v-if="banner" class="lm-banner" style="margin:16px">
        <span class="lm-who">
          {{ banner.text }}
          <span v-if="banner.remedy"><br />{{ banner.remedy }}</span>
          <span v-if="banner.note"><br />{{ banner.note }}</span>
        </span>
        <span v-if="banner.code" class="lm-code">{{ banner.code }}</span>
        <button v-if="bannerNeedsRefresh" class="btn btn-secondary" type="button" :disabled="refreshing"
                @click="refreshRoster">Refresh</button>
      </div>

      <div v-if="unassigned.length" class="lm-unassigned">
        <div class="card-kicker" style="opacity:.6">Not assigned to a group</div>
        <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:8px">
          <span v-for="p in unassigned" :key="p.userId" class="tag tag-neutral">
            {{ p.firstName }} {{ p.lastName }} · {{ p.rating }}
          </span>
        </div>
      </div>

      <p v-if="!rows.length" class="lm-empty">
        No draw yet. Add players to the roster, then choose a solution.
      </p>

      <table v-else class="table lm-drawlist" style="width:100%">
        <thead><tr><th>Last</th><th>First</th><th>Rating</th><th>Notes</th><th>Move</th></tr></thead>
        <tbody>
          <template v-for="r in rows" :key="r.key">
            <tr v-if="r.header" class="lm-grouphead">
              <td>Group #{{ r.ordinal }}</td>
              <td>{{ r.count }} Players</td>
              <td></td>
              <td colspan="2">{{ r.tables }} Table{{ r.tables === 1 ? '' : 's' }}</td>
            </tr>
            <tr v-else class="row">
              <td>{{ r.last }}</td>
              <td>{{ r.first }}</td>
              <td class="lm-num">{{ r.rating }}</td>
              <td style="font-size:12px;color:var(--color-accent-700)">{{ r.note }}</td>
              <td>
                <!-- Client-side and PRE-COMMIT only (ticket 15 Q3). It edits the
                     uncommitted draw and seeds recompute; there is no /rr/draw/move,
                     and after commit moving is a re-draw. -->
                <select class="input lm-move" :value="r.group"
                        :disabled="isReadOnly || frozen"
                        @change="onMove(r.userId, $event.target.value)">
                  <option v-for="o in moveOptions" :key="o.value" :value="o.value">{{ o.label }}</option>
                </select>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>
  </div>
  `,
};
