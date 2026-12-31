/**
 * `member-form.js` -- the member record's two form shapes, and the PIN rule.
 *
 * **Why this is not inside `tabs/roster.js`.** The tab reads `window.Vue` at module top,
 * which puts it on the far side of `test/README.md:46`'s line -- `node --test` cannot
 * load it. `publish.js` hit this first and answered it the same way: extract the part
 * that is a *decision* rather than a rendering, and the extraction is what makes it
 * testable. Everything here is pure, and `test/member-form.test.js` reaches all of it.
 *
 * The form has always been one shape for two modes (ticket 30 Q13). Building both shapes
 * here, rather than from a literal at each call site, is what stops a PIN typed for one
 * member reaching another -- see `editFormFor`.
 */

/**
 * The PIN every member carries who never chose one.
 *
 * `bttc_api/helpers/auth_helper.py:180` `UNSET_TOKEN`, enforced at `:306`: `POST /rr/login`
 * refuses it outright. It is written by **both** creation paths --
 * `new_player_signup_service.py:418` for a public signup, `rr_session_service.py:1173` for
 * a walk-in the desk creates -- so it is the value most members hold, and the reason a
 * member promoted to director cannot sign in.
 *
 * **This literal is duplicated across the two repos and nothing enforces the agreement.**
 * Refusing it server-side in `UpdatePlayerRequest.validate_token` was offered and declined
 * (F30, 2026-09-10), so the file and line above are the only thread between them. If that
 * validator ever grows the rule, delete this comment, not the check -- the client still
 * owes the operator a message that says why.
 */
export const UNSET_PIN = '123456';

/**
 * The three brackets, and the `<select>`'s options (ticket 30 Q13).
 *
 * Exported so the tab renders exactly the list `editFormFor` falls back against. Two
 * copies would let the control offer a value the form silently rewrites to `adult`.
 */
export const AGE_OPTIONS = ['youth', 'adult', 'senior'];

/** The create form. Every key the edit form has, so the two cannot diverge. */
export function blankForm() {
  return {
    first_name: '', last_name: '', phone_number: '', email: '',
    latest_rating: '', age_status: 'adult', token: '',
  };
}

/**
 * The edit form, filled from a cached member row.
 *
 * **`token` is always `''`, and that is the point.** Ticket 13 dropped `token` from
 * `PlayerDbSearchResponse` and from `to_dict`'s `'all'` list, so no row in `members.all`
 * carries one and the field could not display a value even if it wanted to. The risk is
 * the other direction: this used to be a partial object literal inside `startEdit`, and a
 * partial literal assigned over a reactive form leaves whatever the *previous* member's
 * edit left behind. A PIN typed, abandoned, and saved onto someone else is a silent
 * lockout of two people at once. Returning a total shape is the fix; it is not a
 * convention anyone has to remember.
 *
 * `email === 'NA'` is blanked because that is what the server stores for "none", and an
 * unknown `age_status` falls back to `adult` because the control is a three-option
 * `<select>` (ticket 30 Q13).
 */
export function editFormFor(member) {
  const m = member || {};
  return {
    first_name: m.first_name ?? '',
    last_name: m.last_name ?? '',
    phone_number: m.phone_number ?? '',
    email: m.email === 'NA' ? '' : (m.email ?? ''),
    latest_rating: m.latest_rating ?? '',
    age_status: AGE_OPTIONS.includes(m.age_status) ? m.age_status : 'adult',
    token: '',
  };
}

/**
 * What is wrong with the PIN the operator typed, or `null` if nothing is.
 *
 * Returns a sentence rather than a code: this renders under the field, and every arm
 * names a rule the operator can act on. Three refusals, in the order the operator needs
 * to hear them:
 *
 * - **Not six digits.** `UpdatePlayerRequest.validate_token` requires `^\d{6}$`
 *   (`new_player_signup_service.py:176-180`). Checked first, so a short PIN is reported as
 *   short rather than as something more exotic.
 * - **A leading zero.** The field is `Optional[int]` and coerced *before* validation
 *   (`:161-168`), so `012345` reaches the validator as `12345` and 422s. Nothing in either
 *   repo can mint a leading-zero PIN -- signup coerces the same way -- so refusing them
 *   here excludes nobody who exists. `LoginRequest.token` is a `str` and would accept one,
 *   which is the asymmetry; widening the write side was offered and declined (F30).
 * - **The unset default.** See `UNSET_PIN`. Setting it looks like a PIN change and is a
 *   lockout, which is precisely the state this field was built to end.
 *
 * Blank is **not** a problem: it means unchanged.
 */
export function pinProblem(raw) {
  const pin = String(raw ?? '').trim();
  if (pin === '') return null;
  if (!/^\d{6}$/.test(pin)) {
    return 'A PIN is exactly six digits.';
  }
  if (pin[0] === '0') {
    return 'A PIN cannot start with 0 — the server stores it as a number and would drop the zero.';
  }
  if (pin === UNSET_PIN) {
    return 'That is the default PIN, and sign-in refuses it. Choose another.';
  }
  return null;
}

/**
 * The rating to show for a member, and whether it is only the sign-up one, which was typed
 * then or worked out from the survey. A `latest_rating` of 0 is empty, as for `draw_rating`.
 *
 * For display. `initial_rating` never goes into the form, the save or `latest_rating`: free
 * play reads `latest_rating`, and saving one writes a rating-history row.
 */
export function shownRating(member) {
  const m = member || {};
  if (m.latest_rating) return { rating: m.latest_rating, fromSignUp: false };
  return { rating: m.initial_rating || null, fromSignUp: !!m.initial_rating };
}

/**
 * The member list is loaded once, so a session read can know a rating it does not. Takes each
 * one from the roster rows, and never a null.
 */
export function copyRatings(members, rows) {
  const rated = new Map(rows.filter((r) => r.latest_rating != null)
    .map((r) => [r.user_id, r.latest_rating]));
  for (const m of members) {
    if (rated.has(m.user_id)) m.latest_rating = rated.get(m.user_id);
  }
}

/** What is wrong with the rating as typed, or `null`. The server refuses these with a 422. */
export function ratingProblem(raw) {
  const typed = String(raw ?? '').trim();
  if (typed === '') return null;                   // unrated, or unchanged on an edit
  if (!/^\d+$/.test(typed)) return 'A rating is a whole number.';
  return Number(typed) < 100 ? 'Ratings start at 100.' : null;
}

/**
 * A phone number as `POST /rr/login` compares it: ten digits. The rest of the site puts the
 * dashes in by itself, so people type them here, or a +1.
 */
export function signInPhone(raw) {
  return String(raw ?? '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
}

/** An edit whose phone box holds what the member has. The server keeps a phone it is not sent. */
const samePhone = (raw, member) => !!member
  && String(raw ?? '').trim() === String(member.phone_number ?? '').trim();

/**
 * What is wrong with the phone number as typed, or `null`. `member` is the one being edited,
 * and `null` for a new one. A stored number that breaks the rule is no problem until it is
 * changed, so that the rest of the record can still be saved.
 *
 * `UpdatePlayerRequest.validate_phone` turns the digits into a number first, so a leading
 * zero is lost and refused, as for the PIN.
 */
export function phoneProblem(raw, member) {
  if (samePhone(raw, member)) return null;
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length !== 10) return 'A phone number is exactly ten digits.';
  return digits[0] === '0' ? 'A phone number cannot start with 0.' : null;
}

/**
 * The edit form, as what to send and what to show once it lands.
 *
 * **Blank means unchanged**, for the email and the rating as for the PIN: the server keeps
 * a field it was not sent, and this app has no way to clear one. So `cached`, the patch for
 * the member row on screen, leaves out whatever `fields` did. So does a phone number that is
 * still `member`'s: see `phoneProblem`.
 */
export function memberUpdate(form, member) {
  const phoneNumber = samePhone(form.phone_number, member) ? null : form.phone_number;
  const email = form.email.trim() || null;
  const typed = String(form.latest_rating).trim();
  const rating = typed === '' ? null : Number(typed);
  const fields = {
    firstName: form.first_name.trim(),
    lastName: form.last_name.trim(),
    phoneNumber,
    email,
    latestRating: rating,
    ageStatus: form.age_status,
    token: form.token.trim() || null,
  };
  const cached = {
    first_name: fields.firstName,
    last_name: fields.lastName,
    age_status: form.age_status,
  };
  if (phoneNumber !== null) cached.phone_number = phoneNumber.replace(/\D/g, '');
  if (email !== null) cached.email = email;
  if (rating !== null) cached.latest_rating = rating;
  return { fields, cached };
}

/** Which blanked fields have a value the save will keep. Shown beside each. */
export function leftUnchanged(form, member) {
  const had = editFormFor(member);
  return {
    email: had.email !== '' && form.email.trim() === '',
    rating: had.latest_rating !== '' && String(form.latest_rating).trim() === '',
  };
}
