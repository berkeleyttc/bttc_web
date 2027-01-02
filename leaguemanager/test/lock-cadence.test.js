/**
 * The poll cadence -- the test that keeps a Netlify bill from coming back.
 *
 * `GET /rr/lock` is ~95% of this app's Netlify function invocations, and before
 * `lock-cadence.js` it ran flat out at five seconds for the entire life of a mounted
 * tab, held or not, watched or not. A tab left open over a weekend cost ~42,000
 * invocations against a 100,000/month plan.
 *
 * Two properties have to survive every future edit, and they pull against each other:
 *
 *   1. **A tab nobody is using must go quiet.** Otherwise the spend is unbounded, since
 *      the lease deliberately has no TTL and no heartbeat and nothing server-side will
 *      ever stop an abandoned tab.
 *   2. **A tab that is being taken over must not.** Ticket 14 Q5's fifteen seconds of
 *      flush margin is the whole justification for the grace window existing.
 *
 * The interesting case is the one in `regressions` at the bottom: `lock.lost` looks
 * exactly like contention and is not, and treating it as such quietly restores the
 * unbounded spend for any tab that has ever been evicted.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  nextPollDelay, isContended, awaitingOwnGrant, secondsUntil,
  LOCK_POLL_FAST_MS, LOCK_POLL_IDLE_MS, IDLE_PAUSE_MS, AWAIT_GRANT_CAP_MS,
  sameTab, becameHolder, settleLease, takeoverReply, requesterLabel,
} from '../lock-cadence.js';

/** A lease this tab holds, uncontested -- the state a whole evening is spent in. */
function holding(over = {}) {
  return {
    holder: { user_id: 7, session_id: 'tab-a' },
    takeoverRequestedBy: null,
    grantAfter: null,
    yielded: false,
    lost: false,
    heldOnce: true,
    ...over,
  };
}

describe('the two intervals', () => {
  it('polls every 30s while holding it with nobody asking', () => {
    assert.equal(nextPollDelay({ lock: holding() }), LOCK_POLL_IDLE_MS);
  });

  it('drops to 5s the moment somebody asks for it', () => {
    const lock = holding({ takeoverRequestedBy: { user_id: 9 } });
    assert.equal(nextPollDelay({ lock }), LOCK_POLL_FAST_MS);
  });

  it('is fast while the lease is vacant, because that resolves in a tick', () => {
    assert.equal(nextPollDelay({ lock: holding({ holder: null }) }), LOCK_POLL_FAST_MS);
  });

  it('is fast while we have yielded and are waiting for the pickup', () => {
    assert.equal(nextPollDelay({ lock: holding({ yielded: true }) }), LOCK_POLL_FAST_MS);
  });

  it('preserves ticket 14 Q5 margin: idle interval + 15s == GRACE_SECONDS', () => {
    // If this fails, `rr_lock_service.py`'s GRACE_SECONDS must move with it.
    assert.equal(LOCK_POLL_IDLE_MS / 1000 + 15, 45);
  });
});

describe('going quiet', () => {
  it('stops entirely when the tab is hidden', () => {
    assert.equal(nextPollDelay({ lock: holding(), hidden: true }), null);
  });

  it('stops entirely after the idle window with nobody touching it', () => {
    const lock = holding();
    assert.equal(nextPollDelay({ lock, msSinceInteraction: IDLE_PAUSE_MS }), null);
    assert.equal(nextPollDelay({ lock, msSinceInteraction: IDLE_PAUSE_MS + 1 }), null);
  });

  it('keeps polling right up to the idle threshold', () => {
    const lock = holding();
    assert.equal(
      nextPollDelay({ lock, msSinceInteraction: IDLE_PAUSE_MS - 1 }), LOCK_POLL_IDLE_MS);
  });

  it('stops behind the re-auth overlay, ahead of every other consideration', () => {
    // The bug this pins: a tab whose 12h token expired kept polling a 401 every five
    // seconds behind an overlay nobody was looking at -- 720 failing invocations an
    // hour, for as long as the tab stayed open.
    const contended = holding({ takeoverRequestedBy: { user_id: 9 } });
    assert.equal(nextPollDelay({ lock: contended, reauth: true }), null);
    assert.equal(nextPollDelay({ lock: contended, reauth: true, takingOver: true }), null);
  });
});

describe('an in-flight takeover outranks both pauses', () => {
  // Bounded by GRACE_SECONDS and started by a human, so it must complete even if the
  // operator switches tabs to wait it out. Without this, a challenger who looks away
  // never self-completes and we are back to a second click on *Complete takeover*.
  //
  // **These two cases pin the PARAMETER, not the app's own state.** `app.js`'s
  // `takeover()` clears `takingOver` in its `finally`, which runs before `schedulePoll`,
  // so a bare `takingOver: true` is a state the app never holds at the moment it asks
  // for a delay. `app.js` passes `takingOver.value || awaitingOwnGrant(...)`, and the
  // block below covers the half that actually reaches here while the operator waits.
  it('keeps polling while hidden', () => {
    assert.equal(
      nextPollDelay({ lock: holding(), takingOver: true, hidden: true }), LOCK_POLL_FAST_MS);
  });

  it('keeps polling past the idle window', () => {
    assert.equal(
      nextPollDelay({ lock: holding(), takingOver: true, msSinceInteraction: IDLE_PAUSE_MS * 4 }),
      LOCK_POLL_FAST_MS);
  });
});

describe('awaitingOwnGrant -- the WAIT, not just the POST', () => {
  const me = { user_id: 7, session_id: 'tab-a' };
  const rival = { user_id: 9, session_id: 'tab-b' };
  const NOW = Date.parse('2027-01-01T19:30:00Z');
  const iso = (ms) => new Date(ms).toISOString();

  /** A lease the RIVAL holds, with this tab's takeover stamped and running. */
  const waiting = (over = {}) => ({
    holder: rival,
    takeoverRequestedBy: me,
    grantAfter: iso(NOW + 30000),
    yielded: false,
    lost: true,
    heldOnce: true,
    ...over,
  });

  it('is true while this tab waits out its own grace window', () => {
    assert.equal(awaitingOwnGrant(waiting(), me, NOW), true);
  });

  it('stays true just past grant_after, so the re-POST gets a chance to land', () => {
    assert.equal(awaitingOwnGrant(waiting(), me, NOW + 35000), true);
  });

  it('is false for a request somebody ELSE made', () => {
    assert.equal(awaitingOwnGrant(waiting({ takeoverRequestedBy: rival }), me, NOW), false);
  });

  it('is false once the grant has landed and this tab holds it', () => {
    assert.equal(awaitingOwnGrant(waiting({ holder: me }), me, NOW), false);
  });

  it('is false with no request stamped at all', () => {
    assert.equal(awaitingOwnGrant(holding(), me, NOW), false);
  });

  it('is false with no grant_after, and on an unparseable one', () => {
    assert.equal(awaitingOwnGrant(waiting({ grantAfter: null }), me, NOW), false);
    assert.equal(awaitingOwnGrant(waiting({ grantAfter: 'soon' }), me, NOW), false);
  });

  it('is false on a missing lock or a missing me', () => {
    assert.equal(awaitingOwnGrant(null, me, NOW), false);
    assert.equal(awaitingOwnGrant(waiting(), null, NOW), false);
  });

  /**
   * THE CAP IS THE POINT. A run of failing GETs never clears `takeoverRequestedBy`, so
   * without a bound this would pin a hidden tab at five seconds forever -- the exact
   * unbounded spend `lock-cadence.js` exists to remove.
   */
  it('gives up once the cap has elapsed, rather than polling forever', () => {
    const at = NOW + 30000;
    assert.equal(awaitingOwnGrant(waiting(), me, at + AWAIT_GRANT_CAP_MS - 1), true);
    assert.equal(awaitingOwnGrant(waiting(), me, at + AWAIT_GRANT_CAP_MS), false);
    assert.equal(awaitingOwnGrant(waiting(), me, at + AWAIT_GRANT_CAP_MS * 10), false);
  });

  it('is what keeps a hidden challenger polling, where the bare flag does not', () => {
    const lock = waiting();
    // What `app.js` used to pass once `takeover()`'s finally had run: nothing.
    assert.equal(nextPollDelay({ lock, takingOver: false, hidden: true }), null);
    // What it passes now.
    assert.equal(
      nextPollDelay({ lock, takingOver: awaitingOwnGrant(lock, me, NOW), hidden: true }),
      LOCK_POLL_FAST_MS);
  });

  it('still yields to reauth, which outranks everything', () => {
    const lock = waiting();
    assert.equal(
      nextPollDelay({ lock, takingOver: awaitingOwnGrant(lock, me, NOW), reauth: true }), null);
  });
});

describe('secondsUntil -- one deadline rule, reachable at last', () => {
  const NOW = Date.parse('2027-01-01T19:30:00Z');
  const iso = (ms) => new Date(ms).toISOString();

  it('is null with no deadline', () => {
    assert.equal(secondsUntil(null, NOW), null);
    assert.equal(secondsUntil(undefined, NOW), null);
    assert.equal(secondsUntil('', NOW), null);
  });

  it('is null on a stamp that does not parse', () => {
    assert.equal(secondsUntil('soon', NOW), null);
    assert.equal(secondsUntil('2027-13-45T99:99:99Z', NOW), null);
  });

  it('rounds a future deadline UP to the next whole second', () => {
    assert.equal(secondsUntil(iso(NOW + 45000), NOW), 45);
    assert.equal(secondsUntil(iso(NOW + 1), NOW), 1);
    assert.equal(secondsUntil(iso(NOW + 1500), NOW), 2);
  });

  it('is 0 exactly at the deadline', () => {
    assert.equal(secondsUntil(iso(NOW), NOW), 0);
  });

  /**
   * THE RULE `app.js` DEPENDS ON. `deadlinePassed` is `secondsUntil(...) === 0`, so the
   * floor at zero is what makes "the grace window has elapsed" true, and it has to stay
   * true however far past the deadline the tab was asleep.
   */
  it('floors at 0 past the deadline, never going negative', () => {
    assert.equal(secondsUntil(iso(NOW - 1), NOW), 0);
    assert.equal(secondsUntil(iso(NOW - 600000), NOW), 0);
  });

  it('is null, not 0, with no deadline — so deadlinePassed stays false', () => {
    // `null === 0` is false, which is how `app.js` keeps a missing `grant_after` from
    // reading as "the window has elapsed".
    assert.notEqual(secondsUntil(null, NOW), 0);
  });
});

describe('regressions', () => {
  it('does NOT treat lock.lost as contention', () => {
    // `app.js` recomputes `lost` on every poll as `holder && !mine && heldOnce`, so it
    // stays true for as long as somebody else holds the lease -- it is a steady state,
    // not a transient one. Calling it contention pins an evicted tab at five seconds
    // indefinitely, which is the exact unbounded spend this module exists to remove.
    const evicted = holding({
      holder: { user_id: 9, session_id: 'tab-b' }, lost: true, heldOnce: true,
    });
    assert.equal(isContended(evicted), false);
    assert.equal(nextPollDelay({ lock: evicted }), LOCK_POLL_IDLE_MS);
  });

  it('does not put a plain read-only tab on the fast interval', () => {
    const watching = holding({
      holder: { user_id: 9, session_id: 'tab-b' }, heldOnce: false,
    });
    assert.equal(nextPollDelay({ lock: watching }), LOCK_POLL_IDLE_MS);
  });

  it('treats a missing lock as contended rather than as a reason to stop', () => {
    assert.equal(isContended(null), true);
    assert.equal(nextPollDelay({}), LOCK_POLL_FAST_MS);
  });
});

describe('taking the lease re-reads the evening first', () => {
  const me = { user_id: 7, session_id: 'tab-a' };
  const mine = { ...me, first_name: 'A' };
  const rival = { user_id: 9, session_id: 'tab-z' };

  /** Runs a settle and records the order of what it did. */
  async function settle(prev, payload, loads = true) {
    const log = [];
    const held = await settleLease({
      prev, payload, me,
      reload: async () => { log.push('reload'); return loads; },
      apply: (p) => { log.push('apply:' + (p.holder ? p.holder.session_id : null)); },
    });
    return { held, log };
  }

  it('knows a tab by the pair, so your own second tab is a rival', () => {
    assert.equal(sameTab(mine, me), true);
    assert.equal(sameTab({ ...mine, session_id: 'tab-b' }, me), false);
    assert.equal(sameTab(null, me), false);
  });

  it('is a change only from not holding to holding', () => {
    assert.equal(becameHolder(null, mine, me), true);
    assert.equal(becameHolder(rival, mine, me), true);
    assert.equal(becameHolder(mine, mine, me), false);
    assert.equal(becameHolder(mine, rival, me), false);
    assert.equal(becameHolder(null, null, me), false);
  });

  it('loads BEFORE the tab becomes editable, whoever held it last', async () => {
    // B loads at 6:00, A commits a hand-moved draw and signs out, B gets the free lease.
    // Editable on the 6:00 copy, B still sees "no draw" and a commit replaces A's.
    for (const prev of [null, rival]) {
      assert.deepEqual(await settle(prev, { holder: mine }),
        { held: true, log: ['reload', 'apply:tab-a'] });
    }
  });

  it('stays read-only when the load fails, so the next poll tries again', async () => {
    const { held, log } = await settle(rival, { holder: mine }, false);
    assert.equal(held, false);
    assert.deepEqual(log, ['reload', 'apply:null']);
  });

  it('does not reload on every poll of a lease it already holds, or one it lost', async () => {
    assert.deepEqual((await settle(mine, { holder: mine })).log, ['apply:tab-a']);
    assert.deepEqual((await settle(mine, { holder: rival })).log, ['apply:tab-z']);
  });
});

describe('a takeover request shows at once, not at the next poll', () => {
  const me = { user_id: 7, session_id: 'tab-a' };
  const holder = { user_id: 9, session_id: 'tab-z' };

  it('records this tab as the one asking', () => {
    // The reply does not say who asked, and the countdown needs both halves.
    const p = takeoverReply({ granted: false, holder, grant_after: '2026-08-24T19:51:01Z' }, me);
    assert.deepEqual(p.takeover_requested_by, me);
    assert.equal(p.grant_after, '2026-08-24T19:51:01Z');
    const lock = { holder, takeoverRequestedBy: p.takeover_requested_by };
    assert.equal(nextPollDelay({ lock }), LOCK_POLL_FAST_MS);
  });

  it('names this tab before any poll has said who the operator is', () => {
    // A tab knows its own ids but not always its operator's name (a reload forgets it).
    const p = takeoverReply({ granted: false, holder }, me);
    assert.equal(requesterLabel(p.takeover_requested_by, me), 'This tab');
    assert.equal(requesterLabel({ ...me, first_name: 'Ada', last_name: 'Example' }, me), 'This tab');
  });

  it('names anybody else, the same operator’s other tab included', () => {
    const other = { user_id: 7, session_id: 'tab-b', first_name: 'Ada', last_name: 'Example' };
    assert.equal(requesterLabel(other, me), 'Ada');
  });

  it('leaves no request standing once it is granted', () => {
    assert.equal(takeoverReply({ granted: true, holder: me }, me).takeover_requested_by, null);
  });
});

describe('before the first lock reply', () => {
  it('checks soon while a takeover is out or nothing is known yet', () => {
    assert.equal(isContended(holding(), true), true);
    assert.equal(isContended(null), true);
    assert.equal(isContended(holding()), false);
  });
});
