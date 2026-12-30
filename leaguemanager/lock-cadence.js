/**
 * `lock-cadence.js` -- when to poll `GET /rr/lock`, and when to stop.
 *
 * **Why this file exists at all: every poll is a Netlify function invocation.**
 * `api.js:31` points the whole client at `/.netlify/functions/api`, because the club's
 * `X-API-Key` is attached server-side by the proxy and must never reach a browser
 * (`netlify/functions/api.js:200`). So the transport for this app's ambient poll is a
 * metered serverless function on a 100,000/month plan, and ticket 14 Q5's flat
 * five-second interval spends 720 of them per hour per open tab, forever, for the life
 * of the mounted app.
 *
 * Nobody had costed that. Ticket 14 Q5 asked whether the poll was a *load* problem and
 * correctly answered no -- *"a 5-second poll from one or two tabs is not a load problem
 * on an always-on machine"* -- but the Fly machine is not what meters it. The measured
 * shape of the bill:
 *
 * - A real Friday evening is four hours, one operator tab, ~2,880 polls. Against
 *   ~4.3 sessions a month that is ~12,400 invocations, and everything else the app does
 *   all evening -- login, ~65 payment toggles, ~10 score submits, the draw, the
 *   publishes -- totals ~130. **The poll is ~95% of the bill.**
 * - A tab left open costs 17,280 a day. `operating-runbook.md:60` explicitly blesses
 *   this: *"a tab left open overnight still holds the lease until someone takes it."*
 *   One tab forgotten over a weekend is ~42,000 invocations, 2.5x a normal month; one
 *   forgotten for a month is ~518,000, five times the entire plan.
 *
 * The budget is therefore a function of **open-tab hours, not session hours**, and the
 * lease deliberately has no TTL and no heartbeat (ticket 14 Q4), so nothing on the
 * server side will ever stop an abandoned tab. It has to stop itself.
 *
 * **What this does NOT change.** No endpoint, no field, no precondition token; ticket
 * 12's *"no `state_version`, no `row_version`, no precondition field on any endpoint"*
 * is untouched, and so is the lease's `{user_id, session_id}` key. This is a client-side
 * decision about *when to ask*, plus one server constant (`GRACE_SECONDS`) raised to
 * keep the one invariant that constant exists to protect.
 *
 * **The invariant, preserved exactly.** Ticket 14 Q5 chose five seconds so that *"5
 * seconds sees a takeover request with 15 of the 20-second window still left to flush
 * in."* The number that matters is the **15 seconds of margin**, not the 5. At a
 * thirty-second idle poll the same margin needs a forty-five-second window, which is
 * why `rr_lock_service.py` now reads `GRACE_SECONDS = 45`. Change one of those two
 * numbers and you must change the other.
 *
 * **Why pausing outright is safe, and is not a new failure mode.** A paused tab is
 * indistinguishable from a tab whose laptop has been shut -- which is not an edge case
 * here, it is the case the grace window was designed around. `rr_lock_service.py:30-35`:
 * *"on a Friday night at a gym desk a laptop that has been shut, slept or carried away
 * is the normal case. So a grace window is unavoidable whichever way the question
 * goes."* A challenger meeting a paused incumbent waits out the window with no release
 * and the grant completes, exactly as it does today for a dead one. On resume the tab
 * polls once immediately, `app.js` synthesises `LEASE_LOST`, and the draft survives
 * read-only in `sessionStorage` -- all already-documented behaviour, reached by an
 * already-existing path.
 *
 * **Why this is a separate module rather than three constants in `app.js`.** Same
 * reason as `persist.js`: `pollLock` and its timer live inside the Vue `setup()`
 * closure, are not exported, and cannot be imported under `node --test`. The half that
 * has to be *correct* is a pure function of observable state, so it lives here where
 * `test/lock-cadence.test.js` can exhaust it, and `app.js` keeps only the plumbing.
 */

/** Contention is live. Ticket 14 Q5's original interval, unchanged. */
export const LOCK_POLL_FAST_MS = 5000;

/**
 * Holding it, and nobody is asking. Paired with `GRACE_SECONDS = 45` to preserve
 * ticket 14 Q5's fifteen seconds of flush margin. Raising this without raising
 * `GRACE_SECONDS` silently deletes that margin.
 */
export const LOCK_POLL_IDLE_MS = 30000;

/**
 * How long a tab keeps polling with nobody touching it.
 *
 * Not a lease timeout -- the lease still has none, and this tab still holds it after
 * the poll stops. It bounds only the *spend*: a forgotten tab now costs ~30 invocations
 * once and then nothing, instead of 17,280 a day.
 *
 * Fifteen minutes is chosen against the evening it has to survive: the desk is idle
 * between the draw finishing (~7pm) and the first scores coming back, and an operator
 * who has walked away for a quarter of an hour is not about to flush a draft.
 */
export const IDLE_PAUSE_MS = 15 * 60 * 1000;

/**
 * How long past `grant_after` a tab keeps polling for its OWN pending takeover.
 *
 * **This cap is load-bearing, not a tidy-up.** `awaitingOwnGrant` is the one state that
 * outranks the hidden and idle pauses on evidence from the *server* rather than from an
 * in-flight request of our own, so without a bound a run of failing GETs -- which never
 * clear `takeoverRequestedBy` -- would pin a hidden tab at the five-second cadence
 * forever. That is exactly the unbounded spend this module exists to remove.
 *
 * Sixty seconds is twelve polls at `LOCK_POLL_FAST_MS`, which is ample for the re-POST
 * to land, and it sits well inside the window in which the request is still alive at
 * all: the API drops a stamped request after `STALE_REQUEST_SECONDS` (300) and stamps
 * `grant_after` at request time plus `GRACE_SECONDS` (45), so the request dies ~255s
 * after `grant_after` regardless. Past this cap the operator clicks again, which is the
 * honest outcome -- a request that old is about to be refused anyway.
 */
export const AWAIT_GRANT_CAP_MS = 60000;

/** An ISO stamp as epoch ms, or `null` if it is missing or unparseable. */
function atMs(iso) {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isFinite(at) ? at : null;
}

/**
 * Whole seconds until an ISO deadline, floored at zero; `null` if there is no deadline
 * or it does not parse.
 *
 * `app.js` had this arithmetic written twice -- once to decide whether a challenger's
 * grace window had elapsed, once to render the countdown -- and they are the SAME rule,
 * because `max(0, ceil((at - now) / 1000)) === 0` exactly when `now >= at`. Neither copy
 * was reachable from `node --test`, both being inside the Vue `setup()` closure, so
 * flipping a `>=` in the first left the suite green while deciding when a takeover
 * auto-completes. Same reasoning as the rest of this module: the half that has to be
 * correct is a pure function of observable state, so it lives here.
 */
export function secondsUntil(iso, nowMs) {
  const at = atMs(iso);
  if (at === null) return null;
  return Math.max(0, Math.ceil((at - nowMs) / 1000));
}

/**
 * Is this tab waiting on a takeover **it** asked for, that has not been granted yet?
 *
 * `takingOver` covers only the POST's own round trip: `app.js`'s `takeover()` clears the
 * flag in its `finally`, BEFORE `schedulePoll()`, so a challenger who switches tabs
 * while the grace window runs falls straight through to the hidden pause and stops
 * polling. The comment at `nextPollDelay` below has always promised the takeover
 * "must complete even if the operator switches tabs to wait it out"; this is what makes
 * that true of the WAIT and not just of the request.
 *
 * Without it the challenger gets nothing until they look back (`onVisibility` ->
 * `wakePoll` -> `pollLock` re-POSTs and the grant lands at once), and if they look back
 * later than the API's `STALE_REQUEST_SECONDS` the request is gone and they need a
 * second click plus a fresh grace window. Meanwhile an incumbent with a draft reads
 * "taking over ... now" with nothing happening.
 *
 * **Best-effort on a phone.** Mobile browsers freeze background tabs outright, so no
 * timer of ours runs there whatever this returns. Say so rather than promise more than
 * the platform allows.
 */
export function awaitingOwnGrant(lock, me, nowMs) {
  if (!lock || !me) return false;
  if (!sameTab(lock.takeoverRequestedBy, me)) return false;
  if (sameTab(lock.holder, me)) return false;          // already granted; nothing to wait for
  const at = atMs(lock.grantAfter);
  if (at === null) return false;
  return nowMs < at + AWAIT_GRANT_CAP_MS;
}

/**
 * Is something happening that the next poll needs to see quickly?
 *
 * Every case here is **transient** -- it resolves within a tick or two -- which is what
 * makes it safe to burn the fast interval on. That is the whole test, and it is why
 * `lock.lost` is deliberately NOT in this list despite being the most contention-shaped
 * flag on the object: `app.js` recomputes it every poll as `holder && !mine && heldOnce`,
 * so it stays true for as long as somebody else holds the lease. Treating it as
 * contention would pin an evicted tab at five seconds indefinitely, which is precisely
 * the unbounded spend this module exists to remove.
 */
export function isContended(lock, takingOver = false) {
  if (takingOver) return true;
  if (!lock) return true;
  // Somebody is asking for it: either we are the incumbent who must flush inside the
  // grace window, or we are the challenger watching for `grant_after`.
  if (lock.takeoverRequestedBy) return true;
  // Vacant. `pollLock` acquires on the next tick and a 409 LEASE_HELD resolves it the
  // tick after; either way this is over almost immediately.
  if (!lock.holder) return true;
  // We released early for a waiting challenger and are watching for them to pick it up.
  if (lock.yielded) return true;
  return false;
}

/**
 * Milliseconds until the next `GET /rr/lock`, or **`null` to stop polling entirely**.
 *
 * Pure by construction: the caller reads the clock, the DOM and the store, and this
 * decides. `msSinceInteraction` is time since the last `pointerdown`/`keydown`.
 *
 * Order is load-bearing:
 *
 * 1. `reauth` first, ahead of everything. A tab whose token expired polls a 401 every
 *    five seconds behind an overlay nobody is looking at -- 720 failing invocations an
 *    hour, indefinitely -- and no state below can excuse that.
 * 2. `takingOver` next, exempt from both pauses. An in-flight takeover is
 *    user-initiated and bounded by `GRACE_SECONDS`, so it must complete even if the
 *    operator switches tabs to wait it out. Without this exemption a challenger who
 *    looks away never self-completes, and we are back to the second click on
 *    *Complete takeover* that `pollLock` exists to have removed.
 *
 *    `app.js` passes `takingOver.value || awaitingOwnGrant(...)` here, because the flag
 *    alone covers only the POST's round trip and not the wait that follows it. See
 *    `awaitingOwnGrant` above, and `AWAIT_GRANT_CAP_MS` for why the wait is bounded.
 * 3. Then the two pauses, then the cadence.
 */
export function nextPollDelay({
  lock,
  takingOver = false,
  reauth = false,
  hidden = false,
  msSinceInteraction = 0,
} = {}) {
  if (reauth) return null;
  if (takingOver) return LOCK_POLL_FAST_MS;
  if (hidden) return null;
  if (msSinceInteraction >= IDLE_PAUSE_MS) return null;
  return isContended(lock, takingOver) ? LOCK_POLL_FAST_MS : LOCK_POLL_IDLE_MS;
}

/** Is `who` the tab `me`? The lease is keyed by the PAIR, so a second tab is a rival. */
export function sameTab(who, me) {
  return !!(who && who.user_id === me.user_id && who.session_id === me.session_id);
}

export function becameHolder(prev, next, me) {
  return !sameTab(prev, me) && sameTab(next, me);
}

/**
 * Apply a lock reply, re-reading the evening first if it makes this tab the holder.
 *
 * Until then another operator could have committed a draw or scored a group, and a tab
 * editable on its old copy would overwrite that. A failed read leaves the tab read-only
 * with no holder recorded, so the next poll sees the same change and tries again.
 *
 * Returns false only for that failed read.
 */
export async function settleLease({ prev, payload, me, reload, apply }) {
  if (becameHolder(prev, payload.holder, me) && !(await reload())) {
    apply({ ...payload, holder: null });
    return false;
  }
  apply(payload);
  return true;
}

/**
 * A `POST /rr/lock/takeover` reply as a lock payload. The reply does not say who asked,
 * and a request nobody is recorded as making shows no countdown and polls slowly.
 */
export function takeoverReply(body, me) {
  return {
    holder: body.holder,
    grant_after: body.grant_after,
    takeover_requested_by: body.granted ? null : me,
  };
}

/** Who is asking for the lease. `takeoverReply` records this tab by its ids alone, with no name. */
export function requesterLabel(who, me) {
  return sameTab(who, me) ? 'This tab' : who.first_name;
}
