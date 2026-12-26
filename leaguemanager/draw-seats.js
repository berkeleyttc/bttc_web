/**
 * `draw-seats.js` -- does the committed draw still seat tonight's roster?
 *
 * The people are compared, not the head counts: one player leaving as a walk-in joins
 * keeps the count the same, and the sheets would still print the one who left.
 *
 * The draw is never re-run once play has started, so a difference found then is a notice
 * and blocks nothing. The block and the notice are two functions, so that a caller testing
 * for the block cannot pick up the notice. Both take `session`, or anything shaped like it.
 */

/** A score on the server, or an applied night, whose scores may since have been cleared. */
const playStarted = ({ matches, resultsApplied }) => matches.length > 0 || resultsApplied;

const seatsOf = (groups) => new Set(groups.flatMap((g) => g.players.map((p) => p.user_id)));

/** False before there is a draw. */
function differs(seated, roster) {
  return seated.size > 0
    && (seated.size !== roster.length || !roster.every((r) => seated.has(r.user_id)));
}

/** The block: why the draw must be re-run before it is printed or published, or `null`. */
export function drawOutOfDate(session) {
  const { groups, roster } = session;
  const seated = seatsOf(groups);
  if (playStarted(session) || !differs(seated, roster)) return null;
  if (seated.size !== roster.length) {
    return 'The draw is out of date — the roster has ' + roster.length + ' players and the draw seats '
      + seated.size + '. Printing is unavailable until it is re-run.';
  }
  return 'The draw is out of date — it seats someone who is no longer on the roster and leaves '
    + 'out someone who is. Printing is unavailable until it is re-run.';
}

/** The notice: the same difference once play has started, or `null`. */
export function rosterChangedInPlay(session) {
  return playStarted(session) && differs(seatsOf(session.groups), session.roster)
    ? 'The roster has changed since the draw. Play has started, so the draw stays as it is.'
    : null;
}
