/**
 * `app.js` -- the shell: the login gate, the tab strip, hash routing, the member load
 * and the editor lease.
 *
 * Ticket 23 Q2 put seven `v-if` tabs on one page rather than seven pages, and three
 * resolved tickets are what make seven pages actively wrong rather than merely
 * inconvenient: ticket 21 loads all 1,143 members **once at mount** (seven pages means
 * seven loads); ticket 14 acquires the lease **explicitly at mount** and polls it for
 * the app's lifetime; ticket 19 Q15 has two banners that must follow the operator
 * **out of** the Scores view. So the shell owns the member list, the lease and the
 * banners, and the tabs are panels beneath them -- `admin/shell.js:210-212`'s shape,
 * extended from three to seven.
 *
 * **This file copies `admin/shell.js`'s SHAPE and not its AUTH, and the difference is
 * not cosmetic.** `netlify/functions/admin-login.js` signs a session with a Netlify
 * secret, for one shared admin account, and the proxy checks it. `POST /rr/login` is signed
 * with a Fly secret, for one named operator, and the API checks it on every `/rr/` route
 * here (ticket 13). `admin/` is not
 * migrated (13 Q8, F16), so the site ships two login systems on one origin, and a
 * reader comparing the two files would otherwise assume one of them is wrong.
 *
 * Ticket 13 Q2b and Q5 record a three-request bypass (F15): `db/search?role=director`,
 * then `PUT /player/{id}` with a known `token`, then `login` gave an operator session with
 * no credential. The proxy no longer passes on `db/search`, and passes on the `PUT` only
 * after the API has accepted the caller's operator token.
 */
const { createApp, ref, computed, watch, nextTick, onMounted, onUnmounted } = window.Vue;

import {
  isAuthExpired, leaseLostText, ApiError, outcomeUnknown, signInError,
} from './api.js';
import { api, claimTab, unclaimTab } from './client.js';
import {
  readAuth, writeAuth, clearAuth, writeDraft, drawDraftIsLive, drawDraftHasWork, clearDraw, draftsToRestore,
  operatorFromToken, hasStoredScores,
} from './persist.js';
import {
  session, applySession, members, lock, applyLock, isHolder, drafts, ui,
  isReadOnly, drawCommitted, eventId, staleBanner, redrawBanner, rosterChangedNotice,
} from './store.js';
import {
  nextPollDelay, settleLease, takeoverReply, awaitingOwnGrant, secondsUntil,
} from './lock-cadence.js';
import { unsentGroups, unsentDraft, seatsOf } from './score-entry.js';
import { signInPhone } from './member-form.js';

import { RosterTab } from './tabs/roster.js';
import { DrawTab } from './tabs/draw.js';
import { PrintingTab } from './tabs/printing.js';
import { ScoresTab } from './tabs/scores.js';
import { FinalizeTab } from './tabs/finalize.js';
import { ResultsTab } from './tabs/results.js';
import { SettingsTab } from './tabs/settings.js';

/**
 * Ticket 23 Q19: the design's labels and order, with the keys renamed.
 *
 * The inversion is retired. `League Manager.dc.html:1285-1293` has `finalize` labelled
 * *Printing* and `push` labelled *Finalize* -- a fossil of the v2->v3 rename, where the
 * tab was called *Finalize* when the key was written and was then relabelled without
 * renaming the key. The design's own help text already refers to it by label (`:536`),
 * so the code was the only thing still inverted.
 *
 * **The order is kept, including Finalize sitting before Results.** It is the real
 * Friday-night sequence -- sheets are printed before anything is scored, and results
 * are generated on Finalize before the Results tab has anything to display.
 */
const TABS = [
  { key: 'roster', label: 'Roster', component: RosterTab },
  { key: 'draw', label: 'Draw List', component: DrawTab },
  { key: 'printing', label: 'Printing', component: PrintingTab },
  { key: 'scores', label: 'Scores', component: ScoresTab },
  { key: 'finalize', label: 'Finalize', component: FinalizeTab },
  { key: 'results', label: 'Results', component: ResultsTab },
  { key: 'settings', label: 'Settings / Info', component: SettingsTab },
];

const TAB_KEYS = TABS.map((t) => t.key);
// The poll cadence lives in `lock-cadence.js`, and it is no longer one number. Ticket
// 14 Q5's five seconds is now the CONTENDED interval only: an uncontested hold polls
// every thirty seconds, and a hidden, idle or re-authenticating tab does not poll at
// all. Read that file before changing any of it -- the intervals are paired with
// `GRACE_SECONDS`, and moving one without the other deletes the flush margin.

// The countdown ticks faster than the poll on purpose. `grant_after` is an absolute
// deadline, so counting down to it needs no server round trip -- and a number that
// only moved every five seconds would read as frozen.
const TICK_MS = 1000;

const Shell = {
  components: Object.fromEntries(TABS.map((t) => ['tab-' + t.key, t.component])),

  setup() {
    // `booted` latches TRUE on first successful login and never goes back.
    // That is the whole mechanism behind ticket 23 Q15: the cold gate is a
    // pre-mount surface, and a 401 afterwards raises an OVERLAY over the
    // still-mounted app rather than swapping the app for a form. `admin/shell.js`
    // cannot do this -- `isAuthenticated` false destroys everything mounted, and
    // here the draw and the score draft are client-side and uncommitted.
    const booted = ref(!!readAuth(window.sessionStorage));
    const phone = ref('');
    const pin = ref('');
    const signingIn = ref(false);
    const operator = ref(null);
    const fatal = ref('');

    // One pending `setTimeout`, never a `setInterval`. A granted takeover used to re-run
    // `boot()`, which reassigned the interval handle without clearing it -- "five
    // takeovers, five polls, forever", seen in the 2026-08-24 replay log as five
    // GET /rr/lock inside 900ms from one connection. A self-rescheduling timeout cannot
    // leak that way: there is only ever one in flight, and `schedulePoll` clears before
    // it arms. `null` here is a real state and not merely "not started yet" -- it is how
    // a paused tab looks, and `wakePoll` is the only thing that ends it.
    let pollTimer = null;
    // Separate from `pollTimer` on purpose. The timer handle is null for two very
    // different reasons -- the loop has stopped, and a poll is in flight between two
    // timers -- and `onInteraction` must not mistake the second for the first, or a
    // click landing mid-poll fires a duplicate request.
    let pollInFlight = false;
    let lastInteractionAt = Date.now();

    // ---------------------------------------------------------------- auth

    // Template refs on the re-auth overlay's two fields, for the focus move above.
    const reauthPhone = ref(null);
    const reauthPin = ref(null);

    async function signIn() {
      ui.gateError = '';
      signingIn.value = true;
      try {
        const body = await api.login(signInPhone(phone.value), pin.value.trim());
        writeAuth(window.sessionStorage, body.token, body.expires_at);
        operator.value = body.operator;
        lock.userId = body.operator.id;
        pin.value = '';
        if (!booted.value) {
          booted.value = true;
          await boot();
        } else {
          // A re-auth. Nothing is reloaded and nothing is discarded: the drafts,
          // the member list and the selected tab are all exactly where they were.
          ui.reauth = false;
          // The poll disarmed itself when the token expired (see `schedulePoll`), so
          // this has to start it again -- nothing else will.
          await pollLock();
          schedulePoll();
        }
      } catch (err) {
        ui.gateError = signInError(err);
      } finally {
        signingIn.value = false;
      }
    }

    let leaving = false;               // Sign out has asked, so the browser need not

    function signOut() {
      // Before anything is given up. The browser's own question would come at the reload,
      // and staying then would leave a page with no lease and no sign-in.
      if (leavingLosesWork() && !window.confirm(
        'You have unsaved work. Sign out anyway? It is kept only in this tab.')) return;
      leaving = true;
      // Release the lease first, while the token is still valid to send.
      releaseLease();
      clearAuth(window.sessionStorage);
      // A full reload IS right here, and only here: the operator is leaving.
      window.location.reload();
    }

    /**
     * For the shell's own calls: an expired login is `null` here rather than a throw,
     * because `client.js` has already raised the overlay and there is nothing to add.
     */
    async function guard(fn) {
      try {
        return await fn();
      } catch (err) {
        if (isAuthExpired(err)) return null;
        throw err;
      }
    }

    // ---------------------------------------------------------------- the lease

    const thisTab = () => ({ user_id: lock.userId, session_id: lock.sessionId });

    /** The lease was granted, but not the evening to edit. The next poll reads it again. */
    const eveningUnread = ref(false);

    /**
     * Every lock reply comes through here. See `settleLease`. `fresh` says the evening was
     * read a moment ago, so it is not read again.
     */
    async function settleLock(payload, fresh = false) {
      const settled = await settleLease({
        prev: lock.holder,
        payload,
        me: thisTab(),
        reload: async () => {
          try { return fresh || await loadEvening(); } catch (err) { return false; }
        },
        apply: applyLock,
      });
      eveningUnread.value = !settled;
      if (!settled) leaseError.value = '';     // whatever it said, the lease was granted
      return settled;
    }

    /**
     * Why the last attempt at the lease failed, shown in the lease banner until a later
     * attempt or poll succeeds. An expired login is not one: the sign-in window is up.
     */
    const leaseError = ref('');

    function leaseFailed(err) {
      if (isAuthExpired(err)) return;
      leaseError.value = err instanceof ApiError ? (err.remedy || err.message) : String(err);
    }

    /**
     * Acquired **explicitly** at mount, not on the first mutation.
     *
     * Auto-acquire is friendlier -- an operator working alone would never see a lock
     * UI -- and ticket 14 Q8 rejected it anyway, because it puts the discovery of
     * contention at the worst possible moment: ticket 05 put the whole draw
     * client-side, so the operator would build an entire draw in the browser and find
     * out someone else holds the lease at `POST /rr/draw`, after all the work rather
     * than before it.
     */
    async function acquireLease(fresh = false) {
      try {
        lock.yielded = false;
        await settleLock(await api.acquireLock(eventId.value), fresh);
        leaseError.value = '';
      } catch (err) {
        // Who holds it is painted here; what else to say about the refusal is the caller's.
        if (err instanceof ApiError && err.extras.holder) applyLock({ holder: err.extras.holder });
        throw err;
      }
    }

    /**
     * The ambient poll, doing two jobs (ticket 14 Q5).
     *
     * Polling is not optional: the 45-second grace window only works if the
     * incumbent's tab LEARNS of a takeover request, and requests are stateless with no
     * push channel. It carries the roster's shape for nothing besides, because there
     * is a second writer the lease provably cannot hold -- public online registration
     * keeps running through the 6:00-7:30 window while the desk holds a roster it read
     * at 6:05.
     *
     * `roster_count` and `roster_updated_at` are **observables the UI displays**. They
     * are never sent back on a mutation, so ticket 12's "no `state_version`, no
     * precondition field on any endpoint" stands unchanged.
     */
    async function pollLock() {
      // The first load failed. Whoever holds the lease, there is nothing on screen without it.
      const missing = !session.loaded || !members.loaded;
      if (missing && !(await firstLoad())) return;
      let body;
      try {
        body = await api.getLock(eventId.value);
        if (!(await settleLock(body, missing))) return;
      } catch (err) {
        // Left silent on purpose (an expired login has already raised the overlay): a
        // dropped poll on gym wifi is not news, and another is already scheduled. Ticket
        // 19 Q10's "no silent retry" is about MUTATIONS -- this is a read that repeats by
        // construction.
        return;
      }

      // LEASE_LOST is SYNTHESISED HERE and nowhere else. It is not a server code and
      // must never enter helpers/errors.py -- no endpoint raises it. See api.js's
      // CLIENT_CODES, which is deliberately a separate table.
      //
      // `heldOnce` is what makes it mean something. It used to read `holder && !mine`,
      // which is `isReadOnly && lock.holder` spelled differently -- so the banner hung
      // *"-- your unsaved work is still here."* on a tab that had never held the lease
      // and had no work to preserve.
      const mine = isHolder(body.holder);
      lock.lost = !!body.holder && !mine && lock.heldOnce;
      // Somebody else now holds it, so whatever we yielded has been collected and this
      // tab is free to compete for the lease again the next time it falls vacant.
      if (body.holder && !mine) lock.yielded = false;

      // ---- nobody holds it: just take it. -------------------------------------
      // Ticket 14 Q8's "the operator decides before they start" is about deciding
      // whether to take the lease FROM SOMEONE. There is nobody to decide about here,
      // and leaving the app read-only behind a *Take the lease* button for a lease
      // nobody holds is a click that asks a question with one answer. A race loser
      // gets 409 LEASE_HELD: `acquireLease` shows who holds it, and the throw is dropped.
      //
      // **`yielded` is what stops this eating the handover it just performed.** When we
      // release early for a waiting challenger the lease is briefly unheld, and without
      // the guard this branch would grab it back before the challenger's next poll --
      // an unbounded loop between two tabs, each politely taking turns stealing.
      if (!body.holder && booted.value && !takingOver.value && !lock.yielded) {
        // Silent like the read above: the next poll tries again.
        await acquireLease(missing).catch(() => {});
        return;
      }
      leaseError.value = '';

      const pending = body.takeover_requested_by;

      // ---- we hold it, and someone is asking for it. ---------------------------
      // **This is the half ticket 14 Q2 specified and nobody built.** `takeoverRequestedBy`
      // had two readers in the whole frontend and both sat behind `isReadOnly`, i.e. in
      // the CHALLENGER's tab -- the holding tab was never told, never flushed and never
      // released early. So the grace window it justified was dead time in every
      // takeover the app has ever performed, and `operating-runbook.md:54-57` promised
      // operators a warning that no code emitted.
      if (mine && pending && !isHolder(pending)) {
        if (hasDraft()) {
          // Something is unsaved. Say so, and leave it to the operator: auto-POSTing a
          // draw or a score grid nobody clicked Commit on is a mutation this app does
          // not make on its own, and ticket 19 Q10 bans silent writes.
          return;
        }
        // Nothing to flush, so the window is protecting nothing. Hand over now and
        // collapse the whole grace window into one poll interval.
        lock.yielded = true;
        await releaseLease();
        lock.holder = null;
        return;
      }

      // ---- we are the challenger, and it is ours to complete. -------------------
      // `POST /rr/lock/takeover` is idempotent and self-completing (ticket 14 Q8): the
      // deadline is evaluated on the NEXT REQUEST, because with stateless requests and
      // no scheduler there is nothing on the server counting. Something has to make
      // that next request. It was a human clicking *Complete takeover* a second time,
      // which is not a protocol -- it is a nag.
      if (!mine && isHolder(pending)
          && (!body.holder || deadlinePassed(body.grant_after))) {
        await takeover({ quiet: true });
      }
    }

    /**
     * Arm the next poll, or deliberately leave the tab quiet.
     *
     * `nextPollDelay` (`lock-cadence.js`) owns the decision and the reasoning behind it;
     * this owns only the timer. A `null` delay means **stop**: no timer is armed, and
     * nothing re-arms it until `wakePoll` runs. That is the point -- every poll is a
     * metered Netlify function invocation, and a tab nobody is looking at was spending
     * 17,280 of them a day for the life of the tab.
     */
    function schedulePoll() {
      if (pollTimer) { window.clearTimeout(pollTimer); pollTimer = null; }
      if (!booted.value) return;
      const delay = nextPollDelay({
        lock,
        // `takingOver` is cleared in `takeover()`'s finally, which runs BEFORE this --
        // so the flag alone exempts the POST and never the wait that follows it.
        // `awaitingOwnGrant` covers the wait, bounded by `AWAIT_GRANT_CAP_MS`.
        takingOver: takingOver.value || awaitingOwnGrant(lock, thisTab(), Date.now()),
        reauth: ui.reauth,
        hidden: !!document.hidden,
        msSinceInteraction: Date.now() - lastInteractionAt,
      });
      if (delay === null) return;
      pollTimer = window.setTimeout(async () => {
        pollInFlight = true;
        try {
          await pollLock();
        } finally {
          pollInFlight = false;
          schedulePoll();
        }
      }, delay);
    }

    /**
     * The operator came back. Poll once **immediately** rather than waiting out an
     * interval: the lease may have moved while this tab was quiet, and `pollLock`
     * synthesises `LEASE_LOST` for precisely that case -- the draft survives read-only
     * and is still committable if the lease is taken back.
     */
    async function wakePoll() {
      lastInteractionAt = Date.now();
      if (!booted.value || ui.reauth) return;
      if (pollTimer || pollInFlight) return;   // already ticking; the loop recomputes
      pollInFlight = true;                     // taking the lease re-reads the evening, so
      try {                                    // this can outlast several more clicks
        await pollLock();
      } finally {
        pollInFlight = false;
        schedulePoll();
      }
    }

    // Cheap by design: while the loop is running this only stamps a timestamp, and it
    // is the *paused* case that costs a request. `passive` because neither handler
    // touches the event.
    function onInteraction() {
      const wasPaused = pollTimer === null && !pollInFlight;
      lastInteractionAt = Date.now();
      if (wasPaused) wakePoll();
    }

    /**
     * Backgrounding a tab stops the poll outright, which is safe for the same reason a
     * shut laptop is: `rr_lock_service.py:30-35` calls that "the normal case" and the
     * grace window exists to handle it. The lease is NOT released -- takeover is still
     * the recovery path, exactly as `operating-runbook.md:59-60` describes.
     */
    function onVisibility() {
      if (document.hidden) schedulePoll();   // resolves to null, which disarms
      else wakePoll();
    }

    /**
     * Is there anything in this tab that a commit would save?
     *
     * Deliberately structural rather than a flag. A score group counts only while it
     * differs from what the server holds, so a night that is fully saved hands over at once.
     */
    function hasDraft() {
      return drawDraftIsLive(drafts.draw, session.drawCommitted)
        || unsentGroups(drafts.scores, drafts.savedScores).length > 0;
    }

    /** What the operator would miss: a draft the Draw List wrote just by being opened is not work. */
    function hasUnsavedWork() {
      return drawDraftHasWork(drafts.draw, session.drawCommitted, session.settings)
        || unsentGroups(drafts.scores, drafts.savedScores).length > 0;
    }

    /**
     * Would leaving lose anything? Until an evening is loaded, unsent scores are only in this
     * tab's storage. After that storage is not asked: it may hold a draft of an earlier event.
     */
    function leavingLosesWork() {
      return session.loaded ? hasUnsavedWork() : hasStoredScores(window.sessionStorage);
    }

    /** The browser's own "Leave site?" question. It chooses the words. */
    function onBeforeUnload(e) {
      if (leaving || !leavingLosesWork()) return;
      e.preventDefault();
      e.returnValue = true;            // what older browsers go by
    }

    // One rule, one place: `secondsUntil(...) === 0` is exactly `now >= at`, and the
    // countdown below reads the same function.
    function deadlinePassed(grantAfter) {
      return secondsUntil(grantAfter, Date.now()) === 0;
    }

    /**
     * Best-effort release on tab close. If it does not land, takeover recovers -- the
     * abandoned and the sleeping incumbent are the same case, handled the same way.
     *
     * **`navigator.sendBeacon` cannot do this, and ticket 14 named it before the
     * transport was decided.** `POST /rr/lock/release` sits behind `verify_operator`
     * and needs the `x-user-auth` header; `sendBeacon` cannot set headers, so a beacon
     * would 401 silently forever -- dead code that looks like a safety net. A
     * `keepalive` fetch survives unload AND carries headers. Nothing depends on the
     * release landing, so this is a mechanism correction, not a decision reopened.
     */
    /**
     * `pagehide` fires when the tab is merely backgrounded into the bfcache, not only
     * when it is closed -- and the old listener called this unconditionally. So
     * switching away from the desk tab DROPPED the lease, the tab you switched to
     * polled, saw `holder: null`, and offered a Take over that the server grants
     * instantly (rr_lock_service.py:290 -- an unheld lease has no grace window). That
     * is the takeover/acquire storm in the 2026-08-24 log, and it was one operator
     * alternating two tabs, not two operators contending.
     *
     * `persisted` is the distinction: true means the page is going into the bfcache
     * and is coming back, false means it is really going away.
     */
    function onPageHide(e) {
      unclaimTab();
      if (e && e.persisted) return;      // backgrounded, not closed -- keep the lease
      releaseLease();
    }

    /** Restored from the bfcache: take the lease back if it is still free. */
    async function onPageShow(e) {
      if (!e || !e.persisted || !booted.value) return;
      // Anything could have happened while the page was frozen, so this tab no longer
      // counts as holding it -- which is what makes taking it back re-read the evening.
      lock.holder = null;
      lock.sessionId = null;                      // nor is its id its own until claimed again
      lock.sessionId = await claimTab();
      await acquireLease().catch(() => {});       // the poll below tries again
      await pollLock();
      schedulePoll();
    }

    function releaseLease() {
      // Not claimed yet: the id may be the one of the tab this was duplicated from.
      if (!lock.sessionId) return Promise.resolve();
      try {
        const r = api._describeRelease(eventId.value);
        // Returned, not awaited here: `onPageHide` and `signOut` are both leaving and
        // have nothing to wait for. `pollLock`'s early handover DOES await it, so the
        // challenger's next poll cannot arrive before the release has landed.
        return window.fetch(r.url,
          { method: 'POST', headers: r.headers, body: r.body, keepalive: true })
          .catch(() => { /* takeover is the recovery path */ });
      } catch (e) { /* the page is going away; takeover is the recovery path */ }
      return Promise.resolve();
    }

    // ---------------------------------------------------------------- hash routing

    /**
     * The active tab is in the URL hash, not a fifth `sessionStorage` key.
     *
     * Ticket 04 found the repo has **no routing of any kind** -- no `vue-router`, no
     * History API, nothing reading `location.hash` -- so this is the first, and it is
     * deliberately the smallest possible form: read on mount, write on switch, no
     * router, no history entries to trap the back button. What it buys is that an
     * accidental F5 at 8pm returns the operator to the tab they were on rather than to
     * Roster.
     */
    function readHash() {
      const key = (window.location.hash || '').replace(/^#/, '');
      if (TAB_KEYS.includes(key)) ui.tab = key;
    }

    function selectTab(key) {
      ui.tab = key;
      // `replaceState`, not a hash assignment: an assignment pushes a history entry
      // per tab switch, and ten switches an evening would bury the back button.
      window.history.replaceState(null, '', '#' + key);
    }

    // ---------------------------------------------------------------- cold load

    /**
     * The evening and the member list. Unsaved drafts survive it: `applySession` keeps
     * every score group that differs from the server, and `draftsToRestore` leaves the
     * live drafts alone unless this is the first read of the event.
     *
     * False when the login has expired, with the overlay already up.
     */
    async function loadEvening() {
      const s = await guard(() => api.getSession(eventId.value));
      if (!s) return false;
      const restored = draftsToRestore(window.sessionStorage,
        { loaded: session.loaded, eventId: eventId.value }, s.event ? s.event.id : null);
      if (restored) drafts.draw = restored.draw;
      applySession(s, restored);

      // All 1,143, in one read. 52 KB raw / 14 KB gzipped, measured. In memory only --
      // never persisted (Q18), because persisting it would recreate the exact
      // failure ticket 04 found in `bttc_roster_cache`.
      const m = await guard(() => api.getMembers());
      if (!m) return false;
      members.all = m.members || [];
      members.loaded = true;
      fatal.value = '';
      return true;
    }

    /**
     * `loadEvening` for a page that has none yet. A failure is shown, and the next poll tries
     * again: false.
     */
    async function firstLoad() {
      try {
        return await loadEvening();
      } catch (err) {
        const text = err instanceof ApiError ? (err.remedy || err.message) : String(err);
        fatal.value = outcomeUnknown(err)
          ? text.replace(/ Try again in a moment\.$/, '') + ' Trying again…' : text;
        return false;
      }
    }

    async function boot() {
      pollInFlight = true;                     // a click now must not start a poll beside this
      try {
        // **Recover WHO WE ARE before anything consults the lease.**
        //
        // `lock.userId` was written in exactly one place -- `signIn()` -- and a warm boot
        // never calls it: `booted` latches straight off `sessionStorage`. So every reload
        // left `userId` null, `isHolder()` compared each holder against null, and the app
        // was read-only for the life of the tab while holding the lease server-side. The
        // operator saw his own name in the lease banner and a Take over button that took
        // the lease from himself and changed nothing. See `operatorFromToken`.
        const claims = operatorFromToken((readAuth(window.sessionStorage) || {}).token);
        if (claims) lock.userId = claims.user_id;
        lock.sessionId = await claimTab();
        if (!(await firstLoad())) return;

        // A holder is no news: the banner names them. Anything else is said there, and the
        // poll tries again.
        await acquireLease(true)
          .catch((err) => { if (!err.extras?.holder) leaseFailed(err); });
        await pollLock();
      } finally {
        pollInFlight = false;
        schedulePoll();
      }
    }

    // The unsent scores, mirrored to storage on every keystroke (ticket 19 Q9). In the
    // shell and not in the Scores tab, because a POST can land, or a session read reseed
    // the drafts, while another tab is open.
    watch([() => drafts.scores, () => drafts.savedScores], () => {
      if (eventId.value == null) return;
      writeDraft(window.sessionStorage, eventId.value,
        unsentDraft(drafts.scores, drafts.savedScores),
        { seats: seatsOf(session.groups), saved: drafts.savedScores });
    }, { deep: true });

    // Results are rated once, so a re-draw draft can never be committed after them. Here
    // and not only in Draw List, which may not be open: the draft counts as unsaved work.
    watch(() => session.resultsApplied && !!drafts.draw, (dead) => {
      if (!dead) return;
      if (eventId.value != null) clearDraw(window.sessionStorage, eventId.value);
      drafts.draw = null;
    });

    // When the overlay opens, focus must LEAVE the app behind it. Without this the
    // operator keeps typing into a score box they cannot see: the boxes are `readonly`
    // but carry a `@keydown`, so `key()` still edits the local draft and `maybeAuto()`
    // can even fire a save on the dead token. `:inert` on the app below is the half that
    // guarantees it; this focus call is the half that puts the keystrokes somewhere
    // useful. `signIn` clears only `pin`, so `phone` usually survives the expiry --
    // focus the field that is actually empty.
    watch(() => ui.reauth, (open) => {
      if (!open) return;
      nextTick(() => {
        const el = phone.value.trim() ? reauthPin.value : reauthPhone.value;
        if (el) el.focus();
      });
    });

    // The one place this app touches an element outside its own render tree, and it
    // is the shell that does it. `print.css:131` puts the preview opt-in on
    // `#lm-app` itself, which `createApp().mount('#lm-app')` renders INTO rather than
    // renders AS -- so no `:class` binding can reach it.
    watch(() => ui.printPreview, (on) => {
      const root = document.getElementById('lm-app');
      if (root) root.classList.toggle('lm-print-preview', !!on);
    });

    onMounted(() => {
      readHash();
      window.addEventListener('hashchange', readHash);
      window.addEventListener('beforeunload', onBeforeUnload);
      window.addEventListener('pagehide', onPageHide);
      window.addEventListener('pageshow', onPageShow);
      document.addEventListener('visibilitychange', onVisibility);
      document.addEventListener('pointerdown', onInteraction, { passive: true });
      document.addEventListener('keydown', onInteraction, { passive: true });
      if (booted.value) boot();
    });

    onUnmounted(() => {
      if (pollTimer) window.clearTimeout(pollTimer);
      if (tickTimer) window.clearInterval(tickTimer);
      window.removeEventListener('hashchange', readHash);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('pointerdown', onInteraction);
      document.removeEventListener('keydown', onInteraction);
    });

    const holderName = computed(() => nameOf(lock.holder));

    /**
     * The status bar's name, which a reload also used to lose.
     *
     * `POST /rr/login` is the only thing that returns `first_name`/`last_name`, and the
     * token carries only `{user_id, role, exp}` -- so on a warm boot there is nobody to
     * name. Except there is: when we hold the lease, the holder the server reports **is**
     * the operator, under the name the server itself put on it.
     */
    const operatorName = computed(() => {
      if (operator.value) {
        return ((operator.value.first_name || '') + ' '
              + (operator.value.last_name || '')).trim();
      }
      return holderIsMe.value ? holderName.value : null;
    });

    function nameOf(who) {
      return who ? ((who.first_name || '') + ' ' + (who.last_name || '')).trim() : null;
    }

    /** The holder is the signed-in operator, in one of their other tabs. */
    const holderIsMe = computed(() => !!lock.holder && lock.holder.user_id === lock.userId);

    const leaseBanner = computed(() => {
      if (!isReadOnly.value) return null;
      if (!lock.holder) {
        if (eveningUnread.value) {
          return 'The editor lease is yours, but the evening could not be loaded. Trying again…';
        }
        return lock.yielded
          ? 'You handed the session over. This tab is read-only until you take it back.'
          : 'You do not hold the editor lease. Take it to make changes.';
      }

      // **Your own name is not a rival.** The lease is keyed `{user_id, session_id}` so a
      // second tab is a genuine challenger -- correct, and it is what stops two tabs
      // clobbering each other with no precondition token anywhere to catch it. But the
      // banner rendered that as *"<the operator's own name> is running tonight’s
      // session"* to that same operator, which reads as a stranger holding the desk
      // rather than as the tab behind this one.
      if (holderIsMe.value) {
        return lock.lost
          ? leaseLostText(true, hasUnsavedWork())
          : 'You are running tonight’s session in another tab.';
      }

      // `lost` now means what it says (`store.js`): this tab HELD the lease and was
      // evicted. That is the one case that may have work to reassure anybody about, and
      // it is the case `CLIENT_CODES.LEASE_LOST` was written for -- a string that has been
      // unreachable since it was added, because nothing in the template referenced it
      // and `remedyFor`/`LEASE_LOST` were returned from `setup()` into a void. They are
      // no longer returned, nor imported: `leaseLostText` is the only one of the three
      // this file uses, and `test/api.test.js` imports the other two from `api.js`.
      if (lock.lost) return leaseLostText(false, hasUnsavedWork());
      return holderName.value + ' is running tonight’s session.';
    });

    /**
     * The incumbent-side notice: **the half of ticket 14 Q2 that was never built.**
     *
     * The grace window is justified entirely by the incumbent flushing their draft before
     * releasing, and until now the holding tab was never told a takeover had been
     * requested -- `takeoverRequestedBy` had two readers and both sat behind `isReadOnly`.
     * `operating-runbook.md:54-57` promises operators *"a 45-second warning naming the
     * person and the time"*. This is that warning.
     *
     * It only ever renders when there is something unsaved: with nothing to flush,
     * `pollLock` hands the lease over immediately instead of showing anybody a countdown
     * they have no reason to read.
     */
    const handoverBanner = computed(() => {
      const who = lock.takeoverRequestedBy;
      if (isReadOnly.value || !who || isHolder(who)) return null;
      const secs = secondsLeft.value;
      return nameOf(who) + ' is taking over on another device'
        + (secs === null ? '' : (secs > 0 ? ' in ' + secs + 's' : ' now'))
        + '. Commit anything unsaved on this tab — it does not travel with the lease.';
    });

    /**
     * A countdown is only news to the two tabs in the handover: the incumbent watching
     * theirs run out, and the challenger waiting on it. A tab that has already YIELDED is
     * neither -- it left the protocol -- and leaving the clock ticking beside *"You handed
     * the session over"* counts down to nothing it is waiting for.
     */
    const takeoverPending = computed(() =>
      !!lock.grantAfter && !!lock.takeoverRequestedBy && !lock.yielded);
    const takingOver = ref(false);

    // ------------------------------------------------------------------ the countdown
    /**
     * `grant_after` used to be interpolated **raw** -- `granted after
     * 2026-08-24T19:51:01.541059Z`, UTC, to the microsecond, in `lm-sha`, which is the
     * monospace **id chip** used for SHAs and session ids. A deadline rendered as a hash.
     *
     * It is an absolute instant, so counting down to it costs no request. The ticker runs
     * only while something is pending; there is nothing to animate the rest of the night.
     */
    const nowMs = ref(Date.now());
    let tickTimer = null;

    // Both reads stay INSIDE the computed so it keeps ticking with `nowMs`.
    const secondsLeft = computed(() => secondsUntil(lock.grantAfter, nowMs.value));

    const countdown = computed(() => {
      const secs = secondsLeft.value;
      if (secs === null) return '';
      return secs > 0 ? 'handing over in ' + secs + 's…' : 'taking over…';
    });

    watch(() => !!lock.grantAfter && !!lock.takeoverRequestedBy, (pending) => {
      if (tickTimer) { window.clearInterval(tickTimer); tickTimer = null; }
      if (!pending) return;
      nowMs.value = Date.now();
      tickTimer = window.setInterval(() => { nowMs.value = Date.now(); }, TICK_MS);
    }, { immediate: true });

    /**
     * Nobody holds it -- so the honest verb is ACQUIRE, not takeover.
     *
     * `isReadOnly` is true for an unheld lease too (store.js), which is deliberate:
     * ticket 14 Q8 wants the operator to decide before they start, not on their first
     * mutation. But offering *takeover* for a lease with no holder is wrong in a way
     * that costs someone else: `rr_lock_service.py:290-295` grants it outright AND
     * silently clears any rival's pending `takeover_requested_by`, restarting their
     * grace window at zero. Acquire does the same job and takes nothing.
     */
    const leaseUnheld = computed(() => !lock.holder);

    /** `quiet` is the poll completing a takeover: it says nothing and tries again. */
    async function takeover({ quiet = false } = {}) {
      // Idempotent and self-completing (ticket 14 Q8). The first call stamps the
      // request and returns 202 with the deadline; a later call is granted once the
      // incumbent has released OR the grace window has elapsed. There is no server-side
      // timer and nothing to poll on this endpoint -- the deadline is evaluated on the
      // next request, which is the only thing that works with stateless requests and
      // no scheduler. So we re-POST rather than wait for a push.
      // The button carried no in-flight guard and no :disabled, unlike every other
      // mutating control in the app (finalize.js:218, scores.js:290). N impatient
      // clicks were N round trips, each one re-stamping the lease record.
      if (takingOver.value) return;
      takingOver.value = true;
      try {
        lock.yielded = false;
        if (leaseUnheld.value) {
          await acquireLease();
          await pollLock();
          return;
        }
        const body = await api.takeoverLock(eventId.value);
        leaseError.value = '';
        const settled = await settleLock(takeoverReply(body, thisTab()));
        if (body.granted && settled) lock.lost = false;
        // NOT granted: the request is stamped and the deadline is running. Nobody has to
        // come back and click again -- `pollLock` re-POSTs once `grant_after` passes or
        // the incumbent releases. That is what makes the endpoint's "idempotent and
        // self-completing" true of the SYSTEM rather than only of the server.
      } catch (err) {
        if (!quiet) leaseFailed(err);
      } finally {
        takingOver.value = false;
        schedulePoll();            // the timer already armed is the slow one
      }
    }

    return {
      TABS, booted, phone, pin, signingIn, operator, fatal,
      operatorName,
      ui, session, lock, isReadOnly, drawCommitted, takingOver, leaseUnheld,
      staleBanner, redrawBanner, rosterChangedNotice, leaseBanner, handoverBanner, holderName,
      holderIsMe, takeoverPending, countdown, leaseError,
      signIn, signOut, selectTab, takeover,
      reauthPhone, reauthPin,
    };
  },

  template: `
    <!-- THE COLD GATE, admin/shell.js:149-186's shape. Shown once, before first
         login; a later 401 raises the overlay below instead. -->
    <div v-if="!booted" class="lm-gate">
      <h2>League Manager</h2>
      <p class="text-muted">Sign in with your phone number and your six-digit BTTC PIN.</p>
      <p v-if="ui.gateError" class="lm-error">{{ ui.gateError }}</p>
      <div class="field">
        <label for="lm-phone">Phone number</label>
        <input id="lm-phone" class="input" type="tel" autocomplete="username"
               v-model="phone" @keyup.enter="signIn" />
      </div>
      <div class="field">
        <label for="lm-pin">PIN</label>
        <input id="lm-pin" class="input" type="password" autocomplete="current-password"
               v-model="pin" @keyup.enter="signIn" />
      </div>
      <button class="btn btn-primary btn-block" :disabled="signingIn" @click="signIn">
        {{ signingIn ? 'Signing in…' : 'Sign in' }}
      </button>
    </div>

    <!-- ':inert' is NOT one of Vue's special boolean attributes, so a plain false would
         be written as the string inert="false" if Vue ever fell back to the attribute
         path -- and any inert attribute at all, whatever its value, disables the subtree.
         '|| null' makes removal unconditional. A stuck inert is a dead app. -->
    <div v-else :inert="ui.reauth || null">
      <p v-if="fatal" class="lm-banner">{{ fatal }}</p>

      <!-- THE TWO APP-LEVEL BANNERS, above the tab switcher. Ticket 19 Q15: the
           forgetting they guard against happens BETWEEN screens, so an explanation
           that vanishes on tab switch is missing from the one place the stale state
           does damage. Ticket 28 Q10 declined a third. -->
      <div class="lm-banners">
        <div v-if="staleBanner" class="lm-banner">
          <span class="lm-who">{{ staleBanner }}</span>
          <button class="btn btn-secondary" @click="selectTab('finalize')">Go to Finalize</button>
        </div>
        <div v-if="redrawBanner" class="lm-banner">
          <span class="lm-who">{{ redrawBanner }}</span>
          <button class="btn btn-secondary" @click="selectTab('draw')">Go to Draw List</button>
        </div>
        <!-- No button: there is nothing to do on Draw List once play has started. -->
        <div v-if="rosterChangedNotice" class="lm-banner">
          <span class="lm-who">{{ rosterChangedNotice }}</span>
        </div>
        <div v-if="ui.scoreNotices.length" class="lm-banner">
          <span class="lm-who">{{ ui.scoreNotices.join(' ') }}</span>
          <button class="btn btn-secondary" @click="ui.scoreNotices = []">OK</button>
        </div>
        <!-- The INCUMBENT side, and it is a fourth banner. 'store.js' and 'app.css'
             both record ticket 28 Q10 declining a third; this reopens that knowingly,
             because ticket 14 Q2 justified the whole grace window on the
             incumbent being warned and no code has ever warned them. It shows only when
             this tab has something unsaved -- with nothing to flush, 'pollLock' hands
             the lease over at once rather than making anyone watch a clock. -->
        <div v-if="handoverBanner" class="lm-banner lm-banner-lease">
          <span class="lm-who">{{ handoverBanner }}</span>
        </div>
        <div v-if="leaseBanner" class="lm-banner lm-banner-lease">
          <span class="lm-who">{{ leaseBanner }}<span v-if="leaseError"><br />{{ leaseError }}</span></span>
          <!-- A COUNTDOWN, not an ISO string, and no 'lm-sha': that class is the
               monospace id chip, so the deadline used to render as though it were a
               hash. And no *Complete takeover* button -- the poll completes it. -->
          <span v-if="takeoverPending" class="lm-note">{{ countdown }}</span>
          <button v-if="!takeoverPending" class="btn btn-secondary"
                  @click="takeover" :disabled="takingOver">
            {{ leaseUnheld ? 'Take the lease'
                           : (holderIsMe ? 'Continue in this tab' : 'Take over') }}
          </button>
        </div>
      </div>

      <nav class="lm-tabs">
        <button v-for="t in TABS" :key="t.key" class="lm-tab" type="button"
                :aria-selected="ui.tab === t.key" @click="selectTab(t.key)">{{ t.label }}</button>
        <span class="lm-sp"></span>
        <button class="lm-tab" type="button" @click="signOut">Sign out</button>
      </nav>

      <!-- v-if, not v-show, and no <KeepAlive> -- admin/shell.js:210-212's shape.
           Everything that must survive a tab switch is in store.js or sessionStorage
           BY CONSTRUCTION: the member list, the lease, both drafts, both banners. So
           teardown forces the survival list to be an explicit decision rather than an
           accident of DOM retention. What is deliberately allowed to die: scroll
           position, the Roster search box, the selected player, the selected group. -->
      <tab-roster v-if="ui.tab === 'roster'"></tab-roster>
      <tab-draw v-if="ui.tab === 'draw'"></tab-draw>
      <tab-printing v-if="ui.tab === 'printing'"></tab-printing>
      <tab-scores v-if="ui.tab === 'scores'"></tab-scores>
      <tab-finalize v-if="ui.tab === 'finalize'"></tab-finalize>
      <tab-results v-if="ui.tab === 'results'"></tab-results>
      <tab-settings v-if="ui.tab === 'settings'"></tab-settings>

      <div class="lm-statusbar">
        <span v-if="operatorName">{{ operatorName }}</span>
        <span v-if="session.event">{{ session.event.event_date }} · {{ session.event.status }}</span>
        <span v-if="lock.roster.count !== null">{{ lock.roster.count }} registered</span>
        <span class="lm-sp"></span>
        <span v-if="isReadOnly" class="lm-code">read-only</span>
      </div>
    </div>

    <!-- THE RE-AUTH OVERLAY, over the still-mounted app. The tab strip, both drafts
         and every scroll position are still behind it. This is what makes ticket
         13's "without discarding unsaved client state" true rather than
         aspirational.

         It is a THIRD ROOT NODE rather than a child of the app above, because the app
         above carries ':inert' while this is open and a descendant cannot opt back out
         of an inert subtree. 'inert' is what stops keystrokes reaching the score boxes
         behind -- they are readonly but their '@keydown' still edits the draft. Verify
         it is gone again after sign-in: a stuck 'inert' is a dead app.

         There is deliberately no Escape and no close button. The session has expired,
         so dismissing this would leave the operator in an app that can do nothing --
         which is also why '<dialog>.showModal()' is not used here. -->
    <div v-if="booted && ui.reauth" class="lm-overlay" role="dialog" aria-modal="true"
         aria-labelledby="lm-reauth-title">
      <div class="lm-overlay-panel">
        <h3 id="lm-reauth-title">Sign in again</h3>
        <p class="text-muted">Your operator session expired. Nothing you have typed is lost.</p>
        <p v-if="ui.gateError" class="lm-error">{{ ui.gateError }}</p>
        <div class="field">
          <label for="lm-phone2">Phone number</label>
          <input id="lm-phone2" ref="reauthPhone" class="input" type="tel"
                 v-model="phone" @keyup.enter="signIn" />
        </div>
        <div class="field">
          <label for="lm-pin2">PIN</label>
          <input id="lm-pin2" ref="reauthPin" class="input" type="password"
                 v-model="pin" @keyup.enter="signIn" />
        </div>
        <button class="btn btn-primary btn-block" :disabled="signingIn" @click="signIn">
          {{ signingIn ? 'Signing in…' : 'Sign in' }}
        </button>
      </div>
    </div>
  `,
};

createApp(Shell).mount('#lm-app');
