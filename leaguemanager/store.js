/**
 * `store.js` -- six named reactive exports, standing in for the pattern this
 * repository does not have.
 *
 * Ticket 04's sharpest finding was an absence: *"`provide`/`inject`: zero occurrences
 * ... no Pinia, no Vuex, no hand-rolled store module ... whoever builds this is
 * inventing the pattern rather than following one."* Native ES modules (ticket 23 Q3)
 * make the invention trivial -- a module that exports `reactive()` objects is an
 * ordinary import.
 *
 * **Six named exports rather than one object, deliberately.** The line
 * `import { session, lock } from './store.js'` at the top of a tab module **states what
 * that tab touches**. A single `store` import states nothing, and would reproduce
 * exactly the undifferentiated 46-key block at `League Manager.dc.html:658-702` that
 * the design is criticised for. Props-and-emits from a god component was rejected on
 * ticket 04's own measurement: 46 keys down and ~30 emits back up.
 *
 * **The design's 46 keys are a UI inventory, not a state spec** (ticket 23 Q6). Four
 * payment maps went to the server with ticket 22; `rosterLocked` died with ticket 15,
 * which found there is no lock -- `POST /rr/draw` **is** "Lock Out Changes"; three keys
 * are read nowhere in the design itself. What is left is below.
 *
 * This module reaches `window.Vue`, so `node --test` cannot import it. That is the line
 * `test/README.md` draws, and it is why the half that has to be *correct* -- the
 * `sessionStorage` codec -- lives in `persist.js`, which is pure and is tested.
 */
const { reactive, computed } = window.Vue;

import { unsentGroups, shadowFromSession, seatsOf, reseedDrafts, droppedNotice, clashedNotice } from './score-entry.js';
import { sameTab } from './lock-cadence.js';
import { afterRosterRead, afterRowWrite, observeRoster, rosterDrift } from './roster-drift.js';
import { drawOutOfDate, rosterChangedInPlay, playStarted } from './draw-seats.js';
import { copyRatings } from './member-form.js';

/**
 * Server truth: the whole evening, from `GET /rr/session`.
 *
 * Ticket 12 Q3's composite read. Every mutation returns the state it invalidated, so
 * steady state needs no re-read and no polling on gym wifi.
 */
export const session = reactive({
  loaded: false,
  event: null,          // {id, event_type, event_date, status, max_capacity}
  settings: null,       // {table_count, group_table_counts, promotion_gap}
  roster: [],           // newest-first; money columns merged flat into each row
  waitlist: [],         // the public page's order, #1 first; a NARROWER shape -- position, no money at all
  groups: [],           // 1-based ordinal, table_count may be a half
  matches: [],          // always lower user_id first, CHECK-enforced server-side
  standings: {},        // keyed by group ordinal -- STRING keys, they came through JSON
  capacity: null,
  expectedPurse: 0,
  resultsApplied: false,
  resultsStale: false,
  rrPublish: {},        // latest record PER SCOPE; at most three. Ticket 26 Q5/Q6.
  drawCommitted: false, // server-derived: bool(rr_group_players rows exist)
  // F40. Server-derived, like `resultsStale` and NOT like anything this file computes:
  // it compares MAX(rr_group_players.created_at) against the brackets publish record's
  // `at`, and those two are written by different clocks with no offset on either
  // (`rr_session_service._brackets_state` carries the measurement). Comparing them here
  // would be wrong by the UTC offset, and on a Friday evening the sign flips.
  bracketsStale: false,
});

/**
 * Apply a `GET /rr/session` payload, or anything else shaped like one.
 *
 * The score drafts are reseeded HERE rather than in the Scores tab, so every session read
 * treats them the same whichever tab is open. `restored` is storage's copy, passed by the
 * cold load only (`persist.js` `draftsToRestore`).
 */
export function applySession(payload, restored = null) {
  if (!payload) return;
  const from = restored
    || { scores: drafts.scores, saved: drafts.savedScores, seats: seatsOf(session.groups) };
  session.event = payload.event ?? null;
  session.settings = payload.settings ?? null;
  session.roster = payload.roster ?? [];
  session.waitlist = payload.waitlist ?? [];
  session.groups = payload.groups ?? [];
  session.matches = payload.matches ?? [];
  session.standings = payload.standings ?? {};
  session.capacity = payload.capacity ?? null;
  session.expectedPurse = payload.expected_purse ?? 0;
  session.resultsApplied = !!payload.results_applied;
  session.resultsStale = !!payload.results_stale;
  session.rrPublish = payload.rr_publish ?? {};
  session.drawCommitted = !!payload.draw_committed;
  session.bracketsStale = !!payload.brackets_stale;
  const { scores, reseated, dropped, clashed } = reseedDrafts({
    draft: from.scores, saved: from.saved, was: from.seats,
    shadow: drafts.savedScores, now: seatsOf(session.groups),
  });
  drafts.scores = scores;
  // These are not as the operator last saw them, so they do not send themselves.
  for (const g of [...reseated, ...Object.keys(clashed)]) scoring.waiting.delete(Number(g));
  ui.scoreNotices.push(...[droppedNotice(dropped), clashedNotice(clashed)].filter(Boolean));
  rosterIsCurrent();
  copyRatings(members.all, session.roster);
  session.loaded = true;
}

/**
 * A roster write returns only the roster half, not the whole evening. Merging rather
 * than replacing is what keeps the draw, the matches and the standings alive across a
 * payment toggle -- ticket 12 Q3 rejected re-fetching the whole session after every
 * write on measurement: ~65 payment toggles and ~10 grid submits an evening against a
 * ~150KB payload, online-only, with no local fallback.
 */
export function applyRosterWrite(payload) {
  if (!payload) return;
  if (payload.roster) session.roster = payload.roster;
  if (payload.waitlist) session.waitlist = payload.waitlist;
  if (payload.capacity) session.capacity = payload.capacity;
  if (payload.expected_purse != null) session.expectedPurse = payload.expected_purse;
  rosterIsCurrent();
}

/**
 * The roster on screen is the server's as of now. Called after every read and after every
 * roster write that returned the whole roster.
 */
function rosterIsCurrent() {
  lock.roster = afterRosterRead(session.roster.length);
}

/** One row was written and returned; the rest of the roster was not re-read. */
export function rosterRowWritten() {
  lock.roster = afterRowWrite(lock.roster);
}

/**
 * All 1,143 members, loaded once at mount and **never persisted** (ticket 23 Q18).
 *
 * Ticket 21 Q5 moved member search from the server to the client: 52 KB raw, 14 KB
 * gzipped, measured. This IS the search index, not a lazily-populated cache -- ticket
 * 05's two-pass *"scan the cache, fall back to the API on a miss"* design is void,
 * because with everything loaded there is no miss.
 *
 * Persisting it would recreate the exact failure ticket 04 found: `bttc_roster_cache`,
 * one key, two apps, two disagreeing shapes, no invalidation, bound only by a comment
 * naming a file deleted in `ed0bbf7`. 14 KB is not worth that, and `POST /rr/member`
 * appending to a persisted copy is precisely how it would go wrong.
 */
export const members = reactive({
  all: [],
  loaded: false,
});

/**
 * Appended to, never refetched. Ticket 14's single-editor lease is what makes a
 * mount-time load safe: nothing else creates members during an evening.
 */
export function appendMember(row) {
  members.all.push(row);
}

/**
 * The two client-side drafts, both mirrored to `sessionStorage` by `persist.js`.
 *
 * `scores` is typed. `savedScores` is what the server holds, computed from the session, so
 * a save that landed shows by its rows being in `session.matches` and in no other way.
 *
 * They are **two objects per group, not one** (ticket 20). Auto
 * submit is the incomplete -> complete EDGE evaluated against what the *server* holds,
 * so the saved shadow is what makes the edge computable at all -- and it is also what
 * makes the pill's unsaved dot a structural diff rather than a flag someone has to
 * remember to clear.
 *
 * The design keys its `matchResults` `g<gi>_<idA>_<idB>`, baking the GROUP INDEX into
 * the key so a re-draw silently orphans every score. These are keyed by seed pair
 * inside a group, per ticket 19 Q9.
 *
 * Both objects are REPLACED, so read them through `drafts` every time and never hold a
 * reference to one.
 */
export const drafts = reactive({
  scores: {},        // { "<group>": { "<loSeed>_<hiSeed>": {a, b} } }  -- typed
  savedScores: computed(() => shadowFromSession(session.groups, session.matches)),
  draw: null,        // `persist.js` `readDraw`'s shape
});

/**
 * The Scores tab's requests. Here because switching tabs unmounts it while one is out, and
 * the next visit has to know.
 */
export const scoring = reactive({
  saving: false,        // a save is out. Never two: the server would keep whichever came last
  reloading: false,     // a banner's Reload session is reading
  waiting: new Set(),   // groups that filled up meanwhile, sent when it ends. No timer.
  banner: {},           // the last failure or warning, per group
  slow: null,           // the group whose save has had no answer for a while
});

/**
 * The editor lease (ticket 14), polled for as long as someone is using the tab;
 * `nextPollDelay` in `lock-cadence.js` decides how often.
 *
 * **Server-derived and must not be cached stale.** This is the clearest case in the
 * port for the shared-state pattern ticket 04 found the repo offers no example of:
 * read-only mode is app-wide, so every mutating control in all seven tabs consults one
 * piece of state.
 */
export const lock = reactive({
  sessionId: null,            // this tab's identity; persist.js generates it once
  userId: null,               // the signed-in operator, from POST /rr/login
  holder: null,               // {user_id, session_id, first_name, last_name, acquired_at}
  takeoverRequestedBy: null,
  grantAfter: null,
  // OBSERVABLES, never sent back -- ticket 12 is not reversed. See `roster-drift.js`.
  roster: { count: null, updatedAt: null, seenAt: null },
  heldOnce: false,            // has THIS tab ever held the lease? see `lost`
  lost: false,                // set only when a tab that HELD the lease was evicted
  yielded: false,             // handed over to a waiting challenger; do not race them
});

export function applyLock(payload) {
  if (!payload) return;
  lock.holder = payload.holder ?? null;
  if (isHolder(lock.holder)) lock.heldOnce = true;
  lock.takeoverRequestedBy = payload.takeover_requested_by ?? null;
  lock.grantAfter = payload.grant_after ?? null;
  lock.roster = observeRoster(lock.roster, payload);
}

/**
 * `isReadOnly` -- this tab does not hold the lease.
 *
 * The lease is keyed `{user_id, session_id}`, so **one operator's second tab is a real
 * challenger**, not the holder. If `user_id` were the whole key both tabs would believe
 * they held it, neither would ever be prompted, and they would clobber each other
 * freely -- ticket 12 left no precondition field anywhere.
 *
 * Not held yet is also read-only: the app renders with *"Jane Doe is running tonight's
 * session"* and a Take over button, and the operator decides **before** they start.
 * Ticket 14 Q8 rejected auto-acquire on the first mutation precisely because it puts
 * the discovery of contention at the worst possible moment -- after a whole draw has
 * been built client-side.
 */
export const isReadOnly = computed(() => !isHolder(lock.holder));

/**
 * Is `who` this tab? The `{user_id, session_id}` pair test, in ONE place.
 *
 * It was written out three times -- `isReadOnly`, `pollLock`'s `mine`, and `applyLock` --
 * which is how `lock.lost` came to be computed as `holder && !mine`: a form that is
 * literally `isReadOnly && lock.holder` and therefore says nothing `isReadOnly` did not
 * already say. The banner hung *"-- your unsaved work is still here."* on it, so a tab
 * that had **never held the lease** was told its work was preserved. `heldOnce` is the
 * missing half.
 */
export function isHolder(who) {
  return sameTab(who, { user_id: lock.userId, session_id: lock.sessionId });
}

/**
 * `drawCommitted` -- `POST /rr/draw` has run and closed the event.
 *
 * **A separate gate from `isReadOnly`, and the design conflates them.** Its single
 * `rosterLocked` flag gates twelve controls across four tabs, and they are different
 * conditions: scoring happens *after* the draw, so conflating the two would lock the
 * operator out of the tab they spend the evening in.
 */
export const drawCommitted = computed(() => session.drawCommitted);

/** "2 players registered since you loaded." (ticket 14 Q5), or null. */
export const rosterNotice = computed(() => (session.loaded
  ? rosterDrift(lock.roster, session.roster.length) : null));

/** Convenience for the many calls that take an optional `event_id`. */
export const eventId = computed(() => (session.event ? session.event.id : null));

/**
 * View state: the active tab, what must survive a tab switch, and the re-auth overlay.
 *
 * **The active tab lives in the URL hash** (ticket 23 Q2), not a fifth `sessionStorage`
 * key; `ui.tab` mirrors it. The repo has no routing of any kind, so this is the first,
 * and it is deliberately the smallest possible form: read on mount, write on switch, no
 * router, no history entries to trap the back button.
 *
 * **No banner for a failed write that no view claims.** Ticket 28 Q10 declined it,
 * so the consequence is named rather than papered over: with `v-if` tab teardown, a
 * write that fails in a tab the operator has already left leaves nothing visible. A failed
 * score save is the exception: Scores shows it on the next visit, from `scoring.banner`.
 */
export const ui = reactive({
  tab: 'roster',
  reauth: false,       // the overlay -- the app stays mounted behind it
  gateError: '',
  // The Printing tab's screen preview. It lives here rather than in the tab because
  // the rule in `print.css` is `#lm-app.lm-print-preview .lm-print` -- the class has to be on
  // the APP ROOT, and `#lm-app` is the element `createApp().mount()` was given, not
  // anything the root component renders. Only `app.js` can reach it, and it does so
  // once, in a watcher. A tab reaching outside its own subtree is exactly the
  // document-wide DOM access ticket 23 flagged in the prototype.
  printPreview: false,
  // The right rail's sort. Here rather than in `tabs/roster.js` because `app.js` mounts
  // the tab with `v-if`, so a `ref` in `setup()` would reset on every trip to the Draw
  // List and back. Here rather than in `persist.js` because that allowlist is frozen
  // ("Nothing else may be read or written on this origin") and an operator's sort
  // preference does not earn an amendment: an F5 lands back on `added`, which is the
  // order the server returns anyway.
  rosterSort: 'added',        // 'added' | 'rating' | 'name'
  rosterSortDir: 'desc',      // 'desc' | 'asc'
  scoreNotices: [],           // sentences, shown until the operator has read them
});

/** Ticket 19 Q15: it follows the operator OUT of the Scores view. */
export const staleBanner = computed(() => (session.resultsStale
  ? 'Scores changed after results were generated. Re-run Generate Results on the Finalize tab.'
  : null));

/** What `draw-seats.js` reads: the session, and whether this tab holds scores it has not sent. */
const night = computed(() => ({
  groups: session.groups,
  roster: session.roster,
  matches: session.matches,
  resultsApplied: session.resultsApplied,
  unsentScores: unsentGroups(drafts.scores, drafts.savedScores).length > 0,
}));

export const inPlay = computed(() => playStarted(night.value));

/**
 * Ticket 15's `remedy: "redraw"`, in the same shape. It also satisfies `#45` one level
 * up: the disabled print button says why. It is null once play has started.
 */
export const redrawBanner = computed(() => (session.drawCommitted
  ? drawOutOfDate(night.value) : null));

/** What stands in `redrawBanner`'s place once play has started. It disables nothing. */
export const rosterChangedNotice = computed(() => (session.drawCommitted
  ? rosterChangedInPlay(night.value) : null));
