/**
 * The Roster tab -- three panes, and the most inherited spec of the seven.
 *
 * Ticket 30 is its surface, ticket 21 its search, ticket 22 its money and ticket 23 Q6
 * its `isReadOnly` gate. Left: client-side search over the cached 1,143. Centre: the
 * member record, the create form and the per-player payment block. Right: tonight's
 * roster, **newest-first by default and sortable by rating or name**, with a
 * **Waitlist (N)** segment beneath it that is **hidden entirely when empty**.
 *
 * **What is NOT here, and where it went.**
 *
 * - **The four-section payments screen** (ticket 22 Q12 -- Online / Cash / No fee due /
 *   Unpaid, with *expected* totals) does not ship in this session. No ticket ever
 *   assigned it a tab: ticket 18 made it screen-only, ticket 22 settled its shape, and
 *   ticket 23's seven tabs have no Payments tab. Deferred deliberately rather than
 *   guessed at. **The per-player block below is not that screen** -- it is ticket 22
 *   Q4d/Q10's settle control, which has always lived on this row, and without it the
 *   desk cannot mark anyone paid.
 * - **Demotion** (roster -> waitlist) does not ship: ticket 30 Q5. `/rr/roster/update`
 *   409s `WAITLIST_TRANSITION` on any attempt, totally and permanently.
 * - **`alwaysAddToHead`** does not ship at all (ticket 30 Q12). The rail DEFAULTS to
 *   newest-first, which is legacy's checked default -- `Form1.cs:63` and
 *   `Form1.Designer.cs:1180-1181` both set it checked, so the club has never run the
 *   other branch. What goes with the flag is `AddToRosterEndSection`
 *   (`RRPrepCode.cs:1278-1305`), which floated unrated-or-unpaid players to the head
 *   and then sorted the rest by last name through a `CompareTo(...) == -1` test that is
 *   correct only because .NET's ordinal comparison happens to return exactly `-1`. A
 *   latent bug the port declines to transcribe.
 * - ~~**A PIN field** on the edit form: ticket 30 Q16.~~ **Shipped 2026-09-10 as F30**,
 *   because the gap was not cosmetic: `POST /rr/login` refuses the `123456` every member
 *   starts with, so a member promoted to director after cutover could not sign in at all.
 *   Edit-only, write-only, blank means unchanged. The rule and both form shapes live in
 *   `member-form.js` -- this file cannot be reached by `node --test`, and they can.
 * - **`age_status` on the roster row.** Ticket 22 Q11 offered a desk-side correction
 *   and declined it, so a mis-bracketed Youth costs **$5 through `fee_waived`, not
 *   $3**. The bracket is edited on the member record, which reprices the evening on
 *   the next read -- see the note on `fee` below.
 */
const { ref, reactive, computed } = window.Vue;

import { api } from '../client.js';
import { errorOf, rereadAfterSave } from '../api.js';
import { session, members, appendMember, applyRosterWrite, applySession, isReadOnly, eventId, ui,
  rosterRowWritten, rosterNotice, inPlay } from '../store.js';
import { filterMembers, possibleDuplicates, RESULT_CAP } from '../search.js';
import { nameKey, compareNameKeys } from '../draw.js';
// Both form shapes and the PIN rule live outside this file so `node --test` can reach
// them -- this module imports `window.Vue` and cannot be loaded there. See member-form.js.
import {
  AGE_OPTIONS, blankForm, editFormFor, pinProblem, memberUpdate, leftUnchanged, ratingProblem,
  phoneProblem,
  shownRating,
} from '../member-form.js';
import { owesFee } from '../print.js';

const PAYMENT_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'zelle_venmo', label: 'Venmo, Zelle, etc.' },
];

/** The Add dropdown. The button says what it will record, and '' records no payment. */
const ADD_CHOICES = [
  { value: 'zelle_venmo', label: 'Venmo/Zelle', button: 'Add as paid, Venmo/Zelle' },
  { value: 'cash', label: 'Cash', button: 'Add as paid, cash' },
  { value: '', label: 'Unpaid', button: 'Add as unpaid' },
];

/**
 * The rail's three sort modes.
 *
 * **Three, not four.** A first-name ordering would be a SECOND name collation, and this
 * codebase has exactly one: `nameKey`/`compareNameKeys` in `draw.js`, ordinal on
 * `(last, first, users.id)`, mirrored server-side in `roundrobin/placement.py` and
 * bound across that seam by `oracle_partition.py`. `name` below is that comparator,
 * imported. Nothing here reimplements it.
 *
 * **`added` is the array as the server returned it** -- `created_at DESC, id DESC`
 * (`rr_session_service.py:371-384`), which is legacy's checked `alwaysAddToHead` and
 * the reason the player you just walked through the door is at eye level. `asc`
 * reverses; no date is parsed in the browser, because the server's order is the answer
 * and `registered_at` is a string on the wire.
 *
 * **`rating` is `draw_rating`, not `latest_rating`.** The two disagree on purpose:
 * `latest_rating` is NULL for every online signup, while `draw_rating` falls back to
 * `details.initial_rating` and is what `POST /rr/draw` actually seeds on. Sorting the
 * rail by anything else would let the rail and the bracket tell different stories about
 * the same player. `0` means unrated and sorts as `0` -- the honest alternative
 * (pinning unrated to the bottom in both directions) was weighed and declined, so `↑`
 * puts them first.
 */
const SORT_MODES = [
  { value: 'added', label: 'Added' },
  { value: 'rating', label: 'Rating' },
  { value: 'name', label: 'Name' },
];

export const RosterTab = {
  setup() {
    const query = ref('');
    const selectedId = ref(null);
    const mode = ref('view');            // 'view' | 'edit' | 'create'
    const form = reactive(blankForm());
    const banner = ref(null);
    const busy = ref(false);
    const capDraft = ref(null);

    // ---------------------------------------------------------------- search

    const found = computed(() => filterMembers(members.all, query.value));

    const searchNote = computed(() => {
      const r = found.value;
      if (r.parsed.kind === 'empty') return members.all.length + ' members loaded.';
      if (!r.total) return 'No match.';
      // Measured: a bare "an" matches 373 of 1,143 and "o" matches 494. The count is
      // what tells the operator the query is too broad; the cap keeps the DOM small.
      return r.capped
        ? r.total + ' matches — showing the first ' + RESULT_CAP + '. Keep typing to narrow.'
        : r.total + (r.total === 1 ? ' match.' : ' matches.');
    });

    // ---------------------------------------------------------------- selection

    const rosterById = computed(() => {
      const m = new Map();
      for (const r of session.roster) m.set(r.user_id, r);
      return m;
    });

    const waitlistById = computed(() => {
      const m = new Map();
      for (const r of session.waitlist) m.set(r.user_id, r);
      return m;
    });

    const selectedMember = computed(() => (selectedId.value == null ? null
      : members.all.find((m) => m.user_id === selectedId.value) || null));

    /** The roster row carries the money; the member row carries the identity. */
    const selectedRosterRow = computed(() => (selectedId.value == null ? null
      : rosterById.value.get(selectedId.value) || null));

    const selectedWaitlistRow = computed(() => (selectedId.value == null ? null
      : waitlistById.value.get(selectedId.value) || null));

    /** Where a member already is tonight, or null. The class tints, the label says it. */
    function tonight(userId) {
      if (rosterById.value.has(userId)) return { row: 'lm-onroster-row', label: 'on roster' };
      const w = waitlistById.value.get(userId);
      return w ? { row: 'lm-waiting-row', label: 'waitlist #' + w.position } : null;
    }

    /** A member's rating as text, with `from` after one that is only from sign-up. */
    function ratingText(member, from = 'sign-up', none = '—') {
      const { rating, fromSignUp } = shownRating(member);
      if (fromSignUp) return rating + ' ' + from;
      return rating ?? none;
    }

    /** The search results, each with its mark. */
    const results = computed(() => found.value.rows.map((m) => ({ m, mark: tonight(m.user_id) })));

    function select(userId) {
      selectedId.value = userId;
      mode.value = 'view';
      banner.value = null;
    }

    /** Counts the forms opened, so a save that lands late can tell its own from a newer one. */
    let formsOpened = 0;

    function startCreate() {
      formsOpened += 1;
      Object.assign(form, blankForm());
      selectedId.value = null;
      mode.value = 'create';
      banner.value = null;
    }

    function startEdit() {
      const m = selectedMember.value;
      if (!m) return;
      // A TOTAL shape, from one place. This used to be a partial literal, which is safe
      // only while every field is refilled from the member -- and the PIN never can be
      // (there is nothing to read it from). A partial assign would leave a PIN typed for
      // the previous member sitting in the form. See member-form.js's `editFormFor`.
      formsOpened += 1;
      Object.assign(form, editFormFor(m));
      mode.value = 'edit';
      banner.value = null;
    }

    // ---------------------------------------------------------------- the duplicate warning

    /**
     * Client-side and pre-commit (ticket 21 Q7) -- the only moment a warning can still
     * change the outcome, and what legacy actually did. Silent until BOTH fields are
     * non-empty (`Form1.cs:2226`), and **the create button is never disabled**:
     * `GenerateNewPlayer` never consulted the panel either, and `POST /rr/member`
     * never 409s on a name.
     */
    const duplicates = computed(() => (mode.value === 'create'
      ? possibleDuplicates(members.all, form.first_name, form.last_name)
      : []));

    // ---------------------------------------------------------------- writes

    async function run(fn) {
      busy.value = true;
      banner.value = null;
      try {
        return await fn();
      } catch (err) {
        // No silent retry, ever (ticket 19 Q10): the state is safe, so retrying is a
        // choice. A masked retry loop on a gym network is `#45`'s dead button rebuilt.
        banner.value = errorOf(err);
        return null;
      } finally {
        busy.value = false;
      }
    }

    async function createMember() {
      // Read once, before the request: the operator can open another form while it is out.
      const opened = formsOpened;
      const sent = {
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim(),
        phone_number: form.phone_number.replace(/\D/g, ''),
        email: form.email.trim() || null,
        latest_rating: form.latest_rating.trim() === '' ? null : Number(form.latest_rating),
        age_status: form.age_status,
      };
      const body = await run(() => api.createMember(sent));
      if (!body) return;
      // THE CACHE IS APPENDED TO, NEVER REFETCHED (ticket 21 Q5). The response is
      // {user_id} and nothing else, so the row we push is the one that
      // was sent. Ticket 14's single-editor lease is what makes that safe: nothing else
      // creates members during an evening.
      appendMember({
        ...sent,
        user_id: body.user_id,
        email: sent.email || 'NA',
        bttc_id: '',
        role: 'player',
        is_active: true,
      });
      if (formsOpened === opened && selectedId.value === null) select(body.user_id);
      else {
        banner.value = {
          text: sent.first_name + ' ' + sent.last_name + ' was created.', remedy: null, code: null,
        };
      }
    }

    /**
     * What is wrong with the PIN as typed, or null. Rendered under the field and used to
     * disable Save -- `api.js` refuses the same values independently, so a mistake here
     * costs a banner rather than a lockout.
     */
    const pinHint = computed(() => pinProblem(form.token));

    const ratingHint = computed(() => ratingProblem(form.latest_rating));

    const phoneHint = computed(() => phoneProblem(form.phone_number,
      mode.value === 'edit' ? selectedMember.value : null));

    /** The sign-up rating the empty Rating box stands for, or null. */
    const signUpRating = computed(() => {
      if (mode.value !== 'edit') return null;
      const { rating, fromSignUp } = shownRating(selectedMember.value);
      return fromSignUp ? rating : null;
    });

    const unchanged = computed(() => (mode.value === 'edit'
      ? leftUnchanged(form, selectedMember.value) : {}));

    async function saveMember() {
      const id = selectedId.value;
      const opened = formsOpened;
      const { fields, cached } = memberUpdate(form, selectedMember.value);
      const ok = await run(() => api.updateMember(id, fields));
      if (!ok) return;
      // The endpoint returns {success, message, bttc_id, internal_user_id} and not the
      // row, so patch the cached copy rather than refetch 1,143 members for one edit.
      // By id: the operator may have clicked another member while the save was out.
      const m = members.all.find((x) => x.user_id === id);
      if (m) Object.assign(m, cached);
      // A form opened since is left alone. Otherwise the PIN is cleared too, so that it
      // never outlives the save that wrote it.
      if (formsOpened === opened) {
        form.token = '';
        mode.value = 'view';
      }
      // The bracket and the rating are money inputs, and `GET /rr/session` recomputes
      // `fee` and `expected_purse` on every read (session 4 dropped the frozen
      // `registrations.age_status`). Re-read so the roster row shows the new fee
      // rather than a stale one.
      const note = await rereadAfterSave(() => api.getSession(eventId.value), applySession);
      if (note) banner.value = { text: 'Saved.', remedy: note, code: null };
    }

    async function undelete() {
      const m = selectedMember.value;
      if (await run(() => api.undeleteMember(m.user_id))) m.is_active = true;
    }

    /** Someone registered online while this was open. Unsaved work elsewhere is kept. */
    async function refreshRoster() {
      const s = await run(() => api.getSession(eventId.value));
      if (s) applySession(s);
    }

    const addMethod = ref(ADD_CHOICES[0].value);
    const addButton = computed(() => ADD_CHOICES.find((c) => c.value === addMethod.value).button);

    async function addToRoster(userId) {
      // A method chosen here is a receipt: the player joins settled. A refused add keeps
      // the choice, to try again.
      const body = await run(() => api.addToRoster(userId, addMethod.value, null, eventId.value));
      if (!body) return;
      applyRosterWrite(body);
      addMethod.value = ADD_CHOICES[0].value;
    }

    async function removeFromRoster(userId) {
      // 409 RR_STARTED at the first score (ticket 22 Q7b): nobody leaves once the
      // round robin has started, the seat and the fee stay, and the operator records
      // the missing matches as D or 0/0. Removal-as-refund does not exist.
      const body = await run(() => api.removeFromRoster(userId, eventId.value));
      if (!body) return;
      applyRosterWrite(body);
      // Invalidation is REPORTED, never silent (ticket 15). The client does not act on
      // `remedy: "default"` -- ticket 19 Q13 overrode the withdrawn-seat `D` pre-fill,
      // because "unplayed" is not knowable from a grid whose paper lags the floor.
      // The server says `redraw` for any removal once there is a draw, seated or not.
      const seated = session.groups.some((g) => g.players.some((p) => p.user_id === userId));
      if (body.remedy && seated) {
        // Once play has started there is no re-draw to send them to.
        const stays = session.resultsApplied
          ? 'Results have been applied, so the draw cannot be re-run.'
          : 'Play has started, so the draw stays as it is.';
        banner.value = { text: 'The draw no longer matches the roster.', ...(inPlay.value
          ? { remedy: stays + ' Add the player back.', code: null }
          : { remedy: 'Re-run the draw on the Draw List tab.', code: body.remedy }) };
      }
    }

    async function promote(userId) {
      const body = await run(() => api.promoteFromWaitlist(userId, eventId.value));
      if (body) applyRosterWrite(body);
    }

    /**
     * Settling: **one call, not two.** `POST /rr/roster/update` sets the method and
     * confirms in the same transaction (ticket 22 Q4d) -- the existing
     * `POST /registration/confirm` is one-way, which is why this endpoint exists.
     *
     * **Clicking the already-chosen method again un-settles**, back to `pending` with
     * `payment_method` cleared server-side. That is the undo for a mis-click, and it
     * is the whole reason the two buttons are toggles rather than a radio group.
     */
    async function settle(row, method) {
      const already = row.status === 'confirmed' && row.payment_method === method;
      const patch = already
        ? { user_id: row.user_id, status: 'pending' }
        : { user_id: row.user_id, status: 'confirmed', payment_method: method };
      const body = await run(() => api.updateRosterRow(patch, eventId.value));
      if (body && body.row) writeRow(body);
    }

    /** By id: a session read while the save was out replaces the row that was clicked. */
    function writeRow(body) {
      const current = session.roster.find((r) => r.user_id === body.row.user_id);
      if (current) Object.assign(current, body.row);
      if (body.expected_purse != null) session.expectedPurse = body.expected_purse;
      rosterRowWritten();
    }

    /**
     * A click ticks the box before anything is saved. A failed save leaves the bound value
     * as it was, so Vue patches nothing, and the box is set back by hand.
     */
    async function toggleFlag(row, field, box) {
      const body = await run(() => api.updateRosterRow(
        { user_id: row.user_id, [field]: !row[field] }, eventId.value));
      if (body && body.row) {
        writeRow(body);
      } else {
        const stored = rosterById.value.get(row.user_id);
        box.checked = !!(stored && stored[field]);
      }
    }

    /**
     * The roster counter is an editable field (`58 / [ 60 ]`), ticket 30 Q2.
     *
     * Editable because **promotion and walk-in both refuse at capacity, and the
     * refusal has to be actionable where it happens.** `POST /events/update` now 409s
     * `ROSTER_FULL` rather than lowering the cap below the people already seated --
     * the port's ninth modification to existing behaviour, and the one nobody had
     * counted. See `api.js`'s `setMaxCapacity` for the two fields it must and must not
     * send.
     */
    async function saveCap() {
      const next = Number(capDraft.value);
      capDraft.value = null;
      if (!Number.isInteger(next) || next <= 0) return;
      if (!session.event || next === session.event.max_capacity) return;
      const body = await run(() => api.setMaxCapacity(session.event.id, next));
      if (!body) return;
      session.event.max_capacity = body.max_capacity;
      if (session.capacity) {
        session.capacity.max_capacity = body.max_capacity;
        session.capacity.spots_available = Math.max(0, body.max_capacity - session.roster.length);
      }
    }

    // ---------------------------------------------------------------- display helpers

    const feeLabel = (row) => {
      // NO MONEY IS COMPUTED IN THE BROWSER (ticket 22). `GET /rr/session` returns
      // `fee` in INTEGER DOLLARS along with the reason it is what it is. The client
      // renders and sums nothing.
      if (row.fee === 0) {
        if (row.fee_waived) return 'no fee — waived';
        if (row.free_reason === 'director') return 'no fee — director';
        if (row.free_reason === 'high_rating') return 'no fee — rating';
        return 'no fee';
      }
      return '$' + row.fee + (row.renting ? ' (incl. $2 rental)' : '');
    };

    const statusLabel = (row) => {
      if (row.status !== 'confirmed') return 'unpaid';
      const method = { cash: 'cash', zelle_venmo: 'online' }[row.payment_method];
      return method ? 'settled · ' + method : 'settled';
    };

    /** The fee and whether it is paid. With no fee there is nothing to pay or to say. */
    const moneyLine = (row) => (row.fee === 0
      ? feeLabel(row) : feeLabel(row) + ' · ' + statusLabel(row));

    /**
     * The rail's order. A COMPUTED, never a mutation.
     *
     * `session.roster` is replaced wholesale on every write -- `store.js`'s two
     * assignment sites both rebind the array rather than splice it, because the server
     * re-derives the order on each roster change. Sorting in place would be overwritten
     * by the next `add`/`remove`/`settle` and, worse, would put a client-side order
     * where `tabs/draw.js` reads `session.roster` directly. The draw seeds off
     * `drawRoster()`, which sorts what it is given, so this cannot perturb a bracket --
     * and it stays that way only as long as the sorting lives here and not in the store.
     *
     * `.slice()` before `.sort()` for the same reason: `Array.prototype.sort` mutates.
     */
    const sortedRoster = computed(() => {
      const rows = session.roster.slice();
      const dir = ui.rosterSortDir === 'asc' ? -1 : 1;
      if (ui.rosterSort === 'added') {
        // The server's order IS `added` descending; `asc` is that reversed.
        return dir === 1 ? rows : rows.reverse();
      }
      const byName = (a, b) => compareNameKeys(
        nameKey(a.last_name, a.first_name, a.user_id),
        nameKey(b.last_name, b.first_name, b.user_id));
      if (ui.rosterSort === 'name') return rows.sort((a, b) => dir * byName(a, b));
      // `rating`: `draw_rating` descending, then the collation -- `drawRoster`'s own
      // rule. The name tiebreak is NOT reversed with the rating, so two players on the
      // same rating hold their relative order in both directions.
      return rows.sort((a, b) => {
        const ra = a.draw_rating || 0;
        const rb = b.draw_rating || 0;
        if (ra !== rb) return dir * (rb - ra);
        return byName(a, b);
      });
    });

    function toggleSortDir() {
      ui.rosterSortDir = ui.rosterSortDir === 'desc' ? 'asc' : 'desc';
    }

    return {
      ui, SORT_MODES, sortedRoster, toggleSortDir,
      query, results, searchNote, RESULT_CAP,
      session, members, isReadOnly, busy, banner,
      selectedId, selectedMember, selectedRosterRow, selectedWaitlistRow,
      mode, form, duplicates, pinHint, ratingHint, phoneHint, signUpRating, unchanged,
      AGE_OPTIONS, PAYMENT_METHODS,
      ADD_CHOICES, addMethod, addButton,
      capDraft,
      select, startCreate, startEdit, createMember, saveMember, undelete,
      addToRoster, removeFromRoster, promote, settle, toggleFlag, saveCap,
      ratingText, moneyLine, owesFee, rosterNotice, refreshRoster,
    };
  },

  template: `
  <div class="lm-roster">

    <!-- ══ LEFT: the client-side search over all 1,143 ══════════════════════ -->
    <div class="lm-rail">
      <div class="lm-rail-head">
        <label class="text-muted" for="lm-search">Search members</label>
        <input id="lm-search" class="input" type="search" v-model="query"
               placeholder="name, ID or phone" autocomplete="off" />
      </div>
      <p class="lm-count">{{ searchNote }}</p>
      <button v-for="{ m, mark } in results" :key="m.user_id" type="button" class="lm-rail-row"
              :class="[mark && mark.row, { 'lm-deleted-row': m.is_active === false }]"
              :aria-current="m.user_id === selectedId" @click="select(m.user_id)">
        <span class="lm-grow">{{ m.last_name }}, {{ m.first_name }}</span>
        <span v-if="mark" class="lm-mark">{{ mark.label }}</span>
        <span class="lm-num">{{ ratingText(m) }}</span>
      </button>
      <div class="lm-rail-head" style="border-top:2px solid var(--color-divider);border-bottom:0">
        <button class="btn btn-secondary btn-block" type="button"
                :disabled="isReadOnly" @click="startCreate">New member »</button>
      </div>
    </div>

    <!-- ══ CENTRE: the record, the forms, and the payment block ═════════════ -->
    <div class="lm-centre"
         :class="{ 'lm-paid': selectedRosterRow && selectedRosterRow.status === 'confirmed',
                   'lm-unpaid': owesFee(selectedRosterRow) }">

      <div v-if="rosterNotice" class="lm-banner">
        <span class="lm-who">{{ rosterNotice }}</span>
        <button class="btn btn-secondary" type="button" :disabled="busy"
                @click="refreshRoster">Refresh</button>
      </div>

      <div v-if="banner" class="lm-banner">
        <span class="lm-who">
          {{ banner.text }}
          <span v-if="banner.remedy"><br />{{ banner.remedy }}</span>
        </span>
        <span v-if="banner.code" class="lm-code">{{ banner.code }}</span>
      </div>

      <p v-if="!selectedMember && mode !== 'create'" class="lm-empty">
        Search on the left, or add a new member.
      </p>

      <!-- The per-player payment block. 'League Manager.dc.html:210-232', minus the
           'Paid ($ __ )' number input, which ticket 22 Q6 removed: no amount is
           recorded anywhere, so the fee IS the amount. -->
      <div v-if="selectedRosterRow" style="margin-bottom:20px;padding-bottom:16px;
           border-bottom:2px solid var(--color-divider)">
        <div class="card-title">{{ selectedRosterRow.first_name }} {{ selectedRosterRow.last_name }}</div>
        <p class="text-muted">{{ moneyLine(selectedRosterRow) }}</p>
        <div class="lm-row2" style="margin:10px 0">
          <button v-for="p in PAYMENT_METHODS" :key="p.value" type="button"
                  class="btn btn-secondary" :disabled="isReadOnly || busy"
                  @click="settle(selectedRosterRow, p.value)">
            {{ p.label }} »
            <span v-if="selectedRosterRow.status === 'confirmed'
                        && selectedRosterRow.payment_method === p.value">✓</span>
          </button>
        </div>
        <!-- Keyed by player, so a box clicked for one is never reused to show another. -->
        <div class="lm-row2" :key="selectedRosterRow.user_id">
          <label><input type="checkbox" :disabled="isReadOnly || busy"
                        :checked="selectedRosterRow.fee_waived"
                        @change="toggleFlag(selectedRosterRow, 'fee_waived', $event.target)" /> Fee waived</label>
          <label><input type="checkbox" :disabled="isReadOnly || busy"
                        :checked="selectedRosterRow.renting"
                        @change="toggleFlag(selectedRosterRow, 'renting', $event.target)" /> Renting a paddle</label>
          <label><input type="checkbox" :disabled="isReadOnly || busy"
                        :checked="selectedRosterRow.to_be_promoted"
                        @change="toggleFlag(selectedRosterRow, 'to_be_promoted', $event.target)" /> To be promoted</label>
        </div>
        <button class="btn btn-ghost" type="button" style="margin-top:12px"
                :disabled="isReadOnly || busy"
                @click="removeFromRoster(selectedRosterRow.user_id)">« Remove from roster</button>
      </div>

      <!-- The waitlist record, opened in this pane by a click in the right rail --
           the same click target and the same pane the member list already uses
           (ticket 30 Q11). -->
      <div v-if="selectedWaitlistRow" style="margin-bottom:20px">
        <div class="card-title">
          #{{ selectedWaitlistRow.position }}
          {{ selectedWaitlistRow.first_name }} {{ selectedWaitlistRow.last_name }}
        </div>
        <!-- Nothing notifies a promoted player: GoogleVoice.cs is an empty stub whose
             own comment reads "Not needed for the time being", and with F17 deferred
             there is one device, so promotion happens at the laptop and the person is
             told there. The phone number is here for the case where they wandered off. -->
        <p class="text-muted">
          {{ selectedWaitlistRow.phone_number || 'no phone on file' }} ·
          rating {{ selectedWaitlistRow.draw_rating }} ·
          waiting since {{ selectedWaitlistRow.registered_at }}
        </p>
        <button class="btn btn-primary" type="button" :disabled="isReadOnly || busy"
                @click="promote(selectedWaitlistRow.user_id)">Promote to roster ↑</button>
      </div>

      <!-- The member record, and the walk-in path onto tonight's roster. -->
      <div v-if="selectedMember && mode === 'view'">
        <div class="card-kicker">Member details</div>
        <div class="card-title">{{ selectedMember.first_name }} {{ selectedMember.last_name }}</div>
        <p class="text-muted">
          rating {{ ratingText(selectedMember, 'from sign-up') }} ·
          {{ selectedMember.age_status || 'adult' }} ·
          {{ selectedMember.phone_number || 'no phone' }}
          <span v-if="selectedMember.is_active === false"> · deleted</span>
        </p>
        <div class="lm-row2 lm-member-actions" style="margin-top:12px">
          <!-- Only an explicit false is deleted. Null means active. -->
          <button v-if="selectedMember.is_active === false" class="btn btn-secondary"
                  type="button" :disabled="isReadOnly || busy" @click="undelete">Undelete</button>
          <button class="btn btn-ghost" type="button" :disabled="isReadOnly || busy" @click="startEdit">
            Edit details
          </button>
          <template v-if="!selectedRosterRow && !selectedWaitlistRow">
            <select class="input" v-model="addMethod" :disabled="isReadOnly || busy">
              <option v-for="c in ADD_CHOICES" :key="c.value" :value="c.value">{{ c.label }}</option>
            </select>
            <button class="btn btn-primary" type="button" :disabled="isReadOnly || busy"
                    @click="addToRoster(selectedMember.user_id)">{{ addButton }}</button>
          </template>
        </div>
      </div>

      <!-- One form shape for create and edit. AGE STATUS IS A <select> ON BOTH
           (ticket 30 Q13): the design's create-form radio group at
           'League Manager.dc.html:189-192' becomes the '<select>' the edit form
           already used at ':252-253'. THE PIN FIELD IS EDIT-ONLY (F30): 'POST /rr/member'
           declares no 'model_config', so pydantic's default 'extra=ignore' would swallow
           a PIN sent at creation and the control would look like it worked. Create, then
           edit. -->
      <div v-if="mode === 'edit' || mode === 'create'">
        <div class="card-kicker">{{ mode === 'create' ? 'New member' : 'Edit details' }}</div>
        <div class="lm-row2">
          <div class="field"><label for="lm-first">First name</label>
            <input id="lm-first" class="input" v-model="form.first_name" /></div>
          <div class="field"><label for="lm-last">Last name</label>
            <input id="lm-last" class="input" v-model="form.last_name" /></div>
        </div>
        <div class="lm-row2">
          <div class="field"><label for="lm-member-phone">Phone</label>
            <input id="lm-member-phone" class="input" v-model="form.phone_number" inputmode="tel" />
            <p v-if="phoneHint" class="text-muted">{{ phoneHint }}</p></div>
          <div class="field"><label for="lm-rating">Rating</label>
            <input id="lm-rating" class="input" v-model="form.latest_rating" inputmode="numeric" />
            <p v-if="ratingHint" class="text-muted">{{ ratingHint }}</p>
            <p v-if="signUpRating" class="text-muted">Rated {{ signUpRating }} at sign-up.
              Leave blank to keep that; a rating typed here replaces it.</p>
            <p v-if="unchanged.rating" class="text-muted">Left unchanged — blank does not clear it.</p></div>
        </div>
        <div class="field"><label for="lm-email">Email</label>
          <input id="lm-email" class="input" v-model="form.email" type="email" />
          <p v-if="unchanged.email" class="text-muted">Left unchanged — blank does not clear it.</p></div>
        <div class="field"><label for="lm-age">Age status</label>
          <select id="lm-age" class="input" v-model="form.age_status">
            <option v-for="a in AGE_OPTIONS" :key="a" :value="a">{{ a }}</option>
          </select>
        </div>

        <!-- F30. WRITE-ONLY, AND IT NEVER SHOWS THE CURRENT VALUE: ticket 13 dropped
             'token' from PlayerDbSearchResponse, so no cached member row carries one.
             Blank means unchanged. This exists because 'POST /rr/login' refuses the
             '123456' every member starts with, so without it a member promoted to
             director cannot sign in and the desk cannot fix it. -->
        <div v-if="mode === 'edit'" class="field">
          <label for="lm-pin">Sign-in PIN</label>
          <input id="lm-pin" class="input" v-model="form.token" inputmode="numeric"
                 maxlength="6" autocomplete="off" :disabled="isReadOnly"
                 placeholder="leave blank to keep the current PIN" />
          <p class="text-muted" v-if="!pinHint">
            Six digits, and never shown back — write it down and hand it to them.
            Only needed for a director or admin; a player never signs in.
          </p>
          <p class="text-muted" v-else>{{ pinHint }}</p>
        </div>

        <!-- Advisory only, and the create button below is NEVER disabled. -->
        <div v-if="duplicates.length" class="lm-dupes">
          {{ duplicates.length }} member{{ duplicates.length === 1 ? '' : 's' }} already
          match this name:
          <span v-for="d in duplicates" :key="d.user_id">
            {{ d.first_name }} {{ d.last_name }} ({{ ratingText(d, 'sign-up', 'unrated') }});
          </span>
        </div>

        <div class="lm-row2" style="margin-top:12px">
          <!-- Save is blocked while the PIN, the rating or the phone is unusable. The duplicate warning above
               never blocks anything (ticket 21 Q7) and this does, because a bad name is
               a judgement call and a bad PIN is a lockout with no error to read. -->
          <button class="btn btn-primary" type="button"
                  :disabled="isReadOnly || busy || !!pinHint || !!ratingHint || !!phoneHint"
                  @click="mode === 'create' ? createMember() : saveMember()">
            {{ mode === 'create' ? 'Create member' : 'Save' }}
          </button>
          <button class="btn btn-ghost" type="button" @click="mode = 'view'">Cancel</button>
        </div>
      </div>
    </div>

    <!-- ══ RIGHT: tonight's roster, sortable, and the waitlist segment ═══════ -->
    <div class="lm-rail">
      <div class="lm-rail-head">
        <div class="lm-cap">
          <strong>Roster</strong>
          <span class="lm-grow"></span>
          <span>{{ session.roster.length }} /</span>
          <!-- The editable cap. 'capDraft' holds the in-flight value so a partly typed
               number never reaches the server. -->
          <input class="input" inputmode="numeric" :disabled="isReadOnly"
                 :value="capDraft ?? (session.event ? session.event.max_capacity : '')"
                 @input="capDraft = $event.target.value"
                 @change="saveCap" @blur="saveCap" />
        </div>
        <!-- The sort. A dropdown rather than clickable column headers because 'Added'
             is not a column you can click, and a header row costs a line of a rail that
             already scrolls at 64. -->
        <div class="lm-sort">
          <label class="lm-sort-label" for="lm-roster-sort">Sort</label>
          <select id="lm-roster-sort" class="input" v-model="ui.rosterSort">
            <option v-for="m in SORT_MODES" :key="m.value" :value="m.value">{{ m.label }}</option>
          </select>
          <button type="button" class="btn btn-ghost lm-sort-dir" @click="toggleSortDir"
                  :aria-label="ui.rosterSortDir === 'desc' ? 'Descending' : 'Ascending'"
                  :title="ui.rosterSortDir === 'desc' ? 'Descending' : 'Ascending'">
            {{ ui.rosterSortDir === 'desc' ? '↓' : '↑' }}
          </button>
        </div>
      </div>
      <!-- The row carries NO money column. A tint says they owe instead: pending with a fee
           above $0, the server's fee. Green is not mirrored here. The centre
           pane already tints on lm-paid when you click through, and tinting all 64 rows
           would leave the amber reading as wallpaper rather than as an alert. -->
      <button v-for="r in sortedRoster" :key="r.user_id" type="button" class="lm-rail-row"
              :class="{ 'lm-unpaid-row': owesFee(r) }"
              :aria-current="r.user_id === selectedId" @click="select(r.user_id)">
        <span class="lm-grow">{{ r.first_name }} {{ r.last_name }}</span>
        <span class="lm-num">{{ r.draw_rating || '—' }}</span>
      </button>

      <!-- HIDDEN ENTIRELY WHEN EMPTY (ticket 30 Q11). A segment, not a mode: no
           trigger, no vocabulary, no toggle. This is the shape the public roster/ app
           already ships at 'roster.js:871-890', and what legacy did on reload, where
           'LoadRosterFile' called 'ActivateWaitlist()' when the restored list was
           non-empty. -->
      <template v-if="session.waitlist.length">
        <div class="lm-waitlist-head">Waitlist ({{ session.waitlist.length }})</div>
        <button v-for="w in session.waitlist" :key="w.user_id" type="button" class="lm-rail-row"
                :aria-current="w.user_id === selectedId" @click="select(w.user_id)">
          <span class="lm-pos">#{{ w.position }}</span>
          <span class="lm-grow">{{ w.first_name }} {{ w.last_name }}</span>
          <!-- Rating is not decoration: promoting a 1900 rather than a 1400 changes
               the draw. -->
          <span class="lm-num">{{ w.draw_rating }}</span>
        </button>
      </template>
    </div>
  </div>
  `,
};
