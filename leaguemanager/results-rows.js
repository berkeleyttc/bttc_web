/**
 * `results-rows.js` -- what the Results tab prints for each player, as a pure function.
 *
 * **No rating is worked out here** (ticket 19 Q8: no second rating chain). The change, the
 * bonus and the new rating arrive on each standings row, from the module that applies
 * them; a missing one prints as a dash. The one sum below is change plus bonus, two whole
 * numbers the server already rounded.
 */
import { MAX_PLAYERS_PER_GROUP } from './draw.js';

/** Opponent columns: the largest group, less the player. */
export const OPPONENT_SLOTS = MAX_PLAYERS_PER_GROUP - 1;

const DASH = '—';
const signed = (n, text = n) => (n > 0 ? '+' : '') + text;

/**
 * One row per standing, with the matches laid out in **opponent-seed order** -- the order
 * the rating chain accumulates in, and the order the printed sheet's staircase row reads.
 */
export function resultRows(group, standings, matches) {
  const opponents = group.players.slice().sort((a, b) => a.seed - b.seed);

  return standings.map((st) => {
    const games = [];
    const versus = [];
    for (const opp of opponents) {
      if (opp.user_id === st.user_id) continue;
      const m = matches.find((x) =>
        (x.user_a === st.user_id && x.user_b === opp.user_id)
        || (x.user_b === st.user_id && x.user_a === opp.user_id));
      if (!m) { games.push(null); versus.push(null); continue; }
      const mine = m.user_a === st.user_id;
      const my = mine ? m.games_a : m.games_b;
      const theirs = mine ? m.games_b : m.games_a;
      const delta = (mine ? m.delta_a : m.delta_b) ?? 0;
      games.push({
        label: my + '-' + theirs,
        // A push (0-0, D-D and the two mixed spellings) is neither a win nor a
        // loss. Ticket 19 Q4: row presence means ENTERED, not PLAYED.
        cls: my === theirs ? '' : (my === '3' ? 'score-win' : 'score-loss'),
      });
      versus.push({
        opponent: opp.first_name + ' ' + opp.last_name[0] + '(' + opp.seed + ')',
        label: signed(delta, delta.toFixed(1)),
      });
    }
    while (games.length < OPPONENT_SLOTS) { games.push(null); versus.push(null); }

    const change = st.session_change ?? null;
    const bonus = st.session_bonus ?? null;
    const name = st.first_name + ' ' + st.last_name;
    return {
      place: st.place,
      userId: st.user_id,
      name,
      displayName: name.slice(0, 20),
      ratingPre: st.rating_at_draw ?? '',
      ratingPost: st.new_rating ?? DASH,
      games,
      versus,
      matchesWon: st.matches_won,
      gamesWon: st.games_won,
      change: change === null ? DASH : signed(change),
      bonus: bonus === null ? DASH : (bonus ? signed(bonus) : ''),
      totalChange: change === null || bonus === null ? DASH : signed(change + bonus),
      up: change !== null && change >= 0,
    };
  });
}
