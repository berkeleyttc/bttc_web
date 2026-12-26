/**
 * `roster-drift.js` -- has the roster moved since this tab read it?
 *
 * Public registration keeps writing while the desk works, and the lease cannot hold it, so
 * the lock poll carries `roster_count` and `roster_updated_at` for the desk to compare.
 * The count is the main signal: like `session.roster`, it leaves the waitlist out. The time
 * catches a change the count hides, one player leaving as another joins.
 *
 * The session read carries no time, so the first poll after a read or one of our own
 * writes sets the one to compare with.
 */

/** The state after reading the whole roster, or after a write that returned it. */
export function afterRosterRead(length) {
  return { count: length, updatedAt: null, seenAt: null };
}

/**
 * The state after a write that returned one row, such as a fee or flag toggle. The rest of
 * the roster was not re-read, so a change already seen still stands. Otherwise the next
 * poll sets the time to compare with, because our write moved it.
 */
export function afterRowWrite(state) {
  if (state.updatedAt !== state.seenAt) return state;
  return { count: state.count, updatedAt: null, seenAt: null };
}

/** The state after a lock reply. The acquire and takeover replies carry no roster. */
export function observeRoster(state, { roster_count: count, roster_updated_at: at }) {
  return {
    count: count ?? state.count,
    updatedAt: at ?? state.updatedAt,
    seenAt: state.seenAt ?? at ?? null,
  };
}

/** The sentence to show, or `null`. `loaded` is how many the roster on screen has. */
export function rosterDrift(state, loaded) {
  const more = state.count - loaded;
  if (more > 0) {
    return more + (more === 1 ? ' player' : ' players') + ' registered since you loaded.';
  }
  if (more < 0 || state.updatedAt !== state.seenAt) return 'The roster changed since you loaded.';
  return null;
}
