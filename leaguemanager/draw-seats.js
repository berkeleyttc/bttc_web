/**
 * `draw-seats.js` -- does the committed draw still seat tonight's roster?
 *
 * The people are compared, not the head counts: one player leaving as a walk-in joins
 * keeps the count the same, and the sheets would still print the one who left.
 */

/** The sentence to show when the draw is out of date, or `null`. */
export function drawOutOfDate(groups, roster) {
  const seated = new Set(groups.flatMap((g) => g.players.map((p) => p.user_id)));
  if (!seated.size) return null;
  if (seated.size !== roster.length) {
    return 'The draw is out of date — the roster has ' + roster.length + ' players and the draw seats '
      + seated.size + '. Printing is unavailable until it is re-run.';
  }
  if (roster.every((r) => seated.has(r.user_id))) return null;
  return 'The draw is out of date — it seats someone who is no longer on the roster and leaves '
    + 'out someone who is. Printing is unavailable until it is re-run.';
}
