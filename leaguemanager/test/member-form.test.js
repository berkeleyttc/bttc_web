/**
 * `member-form.js` -- the member edit form's two shapes, and the one rule about a PIN.
 *
 * These live outside `tabs/roster.js` for the same reason `publish.js` exists: the tab
 * imports `window.Vue`, which is the line `test/README.md:46` draws around `node --test`.
 * Extracting them is what makes them testable, and the PIN rule is the first thing on
 * that form that can be *wrong* rather than merely typed -- `POST /rr/login` refuses two
 * of the values an operator could plausibly enter.
 *
 * **The key-set test is the important one.** A PIN field on a form whose edit shape is
 * built from a partial literal is a carry-over waiting to happen: type a PIN for one
 * member, abandon it, edit another, save. `blankForm()` and `editFormFor()` returning the
 * same keys -- `token` always among them, always `''` -- is what makes that impossible
 * rather than merely unlikely.
 *
 * **The name below is invented, and the first one was not.** This file's first draft used a
 * surname that belongs to a real member, and `bttc_api`'s
 * `test_oracles.py::test_no_real_member_name_reaches_the_public_repo` caught it before the
 * commit -- the same guard, and the same mistake, as the seventh session's `search.test.js`.
 * This repository is public. Run that test before adding a name to any file under
 * `leaguemanager/`.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  UNSET_PIN, blankForm, editFormFor, pinProblem, memberUpdate, leftUnchanged, ratingProblem,
  phoneProblem, shownRating, copyRatings, signInPhone,
} from '../member-form.js';

describe('pinProblem -- what the desk may set as a PIN', () => {
  it('passes a plain six-digit PIN', () => {
    assert.equal(pinProblem('481902'), null);
  });

  it('treats blank as no change, not as an error', () => {
    // The field can NEVER display the current value: ticket 13 dropped `token` from
    // PlayerDbSearchResponse and from to_dict's 'all' list. Blank therefore has to mean
    // "leave it alone", and an empty form must not be an error the operator has to clear
    // before saving a name.
    assert.equal(pinProblem(''), null);
    assert.equal(pinProblem('   '), null);
    assert.equal(pinProblem(null), null);
    assert.equal(pinProblem(undefined), null);
  });

  it('refuses anything that is not exactly six digits', () => {
    for (const bad of ['12345', '1234567', '12 34 56', 'abcdef', '1234a6', '-12345']) {
      assert.ok(pinProblem(bad), bad + ' must be refused');
      assert.match(pinProblem(bad), /six digits/, bad + ' must say six digits');
    }
  });

  it('refuses a leading zero, which the server cannot store', () => {
    // `UpdatePlayerRequest.token` is Optional[int] and coerces before validating
    // (new_player_signup_service.py:161-180), so "012345" arrives as 12345, fails the
    // six-digit regex and 422s. Refusing it here buys a sentence the operator can act on
    // instead of a validation error from a field they filled in correctly.
    assert.ok(pinProblem('012345'));
    assert.match(pinProblem('012345'), /cannot start with/);
  });

  it('refuses the unset default, which is the whole reason this field exists', () => {
    // bttc_api/helpers/auth_helper.py:180 UNSET_TOKEN, enforced at :306. Setting it
    // writes a PIN that provably cannot sign in -- the exact state F30 was filed to fix.
    assert.equal(UNSET_PIN, '123456');
    assert.ok(pinProblem(UNSET_PIN));
    assert.match(pinProblem(UNSET_PIN), /sign in|sign-in/);
  });

  it('reports the six-digit rule before the more specific ones', () => {
    // Ordering matters only for the message. "12345" is short AND starts with a 1; the
    // operator needs to hear the rule they actually broke.
    assert.match(pinProblem('12345'), /six digits/);
    assert.match(pinProblem('0123456'), /six digits/);
  });
});

describe('the two form shapes -- carry-over is impossible by construction', () => {
  it('blankForm and editFormFor agree on every key', () => {
    const member = {
      user_id: 812, first_name: 'Ada', last_name: 'Brightwater', phone_number: '5105550100',
      email: 'ada@example.com', latest_rating: 1740, age_status: 'senior',
    };
    assert.deepEqual(Object.keys(blankForm()).sort(), Object.keys(editFormFor(member)).sort());
  });

  it('both carry token, and both carry it blank', () => {
    assert.equal(blankForm().token, '');
    assert.equal(editFormFor({ first_name: 'Ada', token: '481902' }).token, '');
  });

  it('editFormFor never reads a token off the member, because none is ever there', () => {
    // PlayerDbSearchResponse has no `token`, so `members.all` rows never carry one. The
    // assertion is against a row that does anyway: nothing may plumb it to the form.
    const form = editFormFor({ first_name: 'Ada', last_name: 'Brightwater', token: '999999' });
    assert.equal(form.token, '');
    assert.equal(JSON.stringify(form).includes('999999'), false);
  });

  it('editFormFor keeps the six fields the form has always edited', () => {
    const form = editFormFor({
      first_name: 'Ada', last_name: 'Brightwater', phone_number: '5105550100',
      email: 'ada@example.com', latest_rating: 1740, age_status: 'senior',
    });
    assert.equal(form.first_name, 'Ada');
    assert.equal(form.last_name, 'Brightwater');
    assert.equal(form.phone_number, '5105550100');
    assert.equal(form.email, 'ada@example.com');
    assert.equal(form.latest_rating, 1740);
    assert.equal(form.age_status, 'senior');
  });

  it('blanks NA and falls back to adult, exactly as the form did before', () => {
    // Both rules are transcribed from tabs/roster.js:149-154 and must not drift: the
    // server stores 'NA' for a missing email, and age_status is a <select> with three
    // options that must not be handed a fourth.
    assert.equal(editFormFor({ email: 'NA' }).email, '');
    assert.equal(editFormFor({ age_status: 'grandmaster' }).age_status, 'adult');
    assert.equal(editFormFor({}).age_status, 'adult');
    assert.equal(editFormFor({}).latest_rating, '');
    assert.equal(editFormFor({}).first_name, '');
  });
});

describe('blank means unchanged, and the screen agrees', () => {
  const row = {
    user_id: 8, first_name: 'Ada', last_name: 'Brightwater', phone_number: '5105550100',
    email: 'ada@example.com', latest_rating: 1740, age_status: 'senior',
  };

  it('blanking both and saving leaves the cached row its values', () => {
    // The server keeps a field it was not sent. The tab used to show both as cleared until
    // the next reload.
    const form = { ...editFormFor(row), email: ' ', latest_rating: '' };
    const { fields, cached } = memberUpdate(form);
    assert.equal(fields.email, null);
    assert.equal(fields.latestRating, null);
    const after = { ...row, ...cached };
    assert.equal(after.email, 'ada@example.com');
    assert.equal(after.latest_rating, 1740);
  });

  it('sends and caches what was typed', () => {
    const form = { ...editFormFor(row), first_name: ' Ida ', phone_number: '(510) 555-0199',
                   email: 'ida@example.com', latest_rating: '1800', token: '481902' };
    const { fields, cached } = memberUpdate(form);
    assert.deepEqual(fields, { firstName: 'Ida', lastName: 'Brightwater',
      phoneNumber: '(510) 555-0199', email: 'ida@example.com', latestRating: 1800,
      ageStatus: 'senior', token: '481902' });
    assert.deepEqual(cached, { first_name: 'Ida', last_name: 'Brightwater',
      phone_number: '5105550199', email: 'ida@example.com', latest_rating: 1800,
      age_status: 'senior' }, 'and the PIN is never cached');
  });

  it('names the blanked fields that had something to keep', () => {
    const blanked = { ...editFormFor(row), email: '', latest_rating: '' };
    assert.deepEqual(leftUnchanged(blanked, row), { email: true, rating: true });
    assert.deepEqual(leftUnchanged(editFormFor(row), row), { email: false, rating: false });
    const none = { ...row, email: 'NA', latest_rating: null };
    assert.deepEqual(leftUnchanged(editFormFor(none), none), { email: false, rating: false });
  });
});

describe('the phone number the desk may type', () => {
  const stored = (phone_number) => ({ ...editFormFor({}), user_id: 8, phone_number });

  it('is ten digits, however they are written', () => {
    for (const good of ['5105550199', '(510) 555-0199', ' 510.555.0199 ']) {
      assert.equal(phoneProblem(good, null), null, good);
    }
    for (const bad of ['', '555', '510555019', '1-510-555-0199', 'none', null, undefined]) {
      assert.match(phoneProblem(bad, null), /exactly ten digits/, String(bad));
      assert.match(phoneProblem(bad, stored('5105550199')), /exactly ten digits/, String(bad));
    }
  });

  it('cannot start with 0, which the server drops before it counts', () => {
    assert.match(phoneProblem('0510555019', null), /cannot start with 0/);
  });

  it('is not judged or sent while it is what the member already has', () => {
    for (const odd of ['', null, '555', '+1 (510) 555-0142']) {
      const member = stored(odd);
      const form = editFormFor(member);
      assert.equal(phoneProblem(form.phone_number, member), null, String(odd));
      const { fields, cached } = memberUpdate(form, member);
      assert.equal(fields.phoneNumber, null);
      assert.equal('phone_number' in cached, false);
    }
    assert.match(phoneProblem('5551', stored('555')), /exactly ten digits/);
    const { fields, cached } = memberUpdate(
      { ...editFormFor(stored('555')), phone_number: '(510) 555-0199' }, stored('555'));
    assert.equal(fields.phoneNumber, '(510) 555-0199');
    assert.equal(cached.phone_number, '5105550199');
  });
});

describe('the rating the desk may type', () => {
  it('starts at 100, which is where the server refuses below', () => {
    assert.match(ratingProblem('99'), /start at 100/);
    assert.match(ratingProblem(0), /start at 100/, 'a stored 0 fills the edit form as a number');
    assert.equal(ratingProblem('100'), null);
    assert.equal(ratingProblem(1740), null);
  });

  it('is blank for an unrated player', () => {
    assert.equal(ratingProblem(''), null);
    assert.equal(ratingProblem('  '), null);
  });

  it('is a whole number', () => {
    assert.match(ratingProblem('17x0'), /whole number/);
    assert.match(ratingProblem('1740.5'), /whole number/);
  });
});

describe('the rating a member is shown with', () => {
  const signUp = {
    first_name: 'Ada', last_name: 'Brightwater', phone_number: '5105550100', email: 'NA',
    latest_rating: null, initial_rating: 1480, age_status: 'adult',
  };

  it('is the sign-up one, marked as such, only while there is no latest rating', () => {
    assert.deepEqual(shownRating(signUp), { rating: 1480, fromSignUp: true });
    assert.deepEqual(shownRating({ ...signUp, latest_rating: 1740 }),
      { rating: 1740, fromSignUp: false });
  });

  it('counts a latest rating of 0 as empty', () => {
    assert.deepEqual(shownRating({ ...signUp, latest_rating: 0 }),
      { rating: 1480, fromSignUp: true });
    assert.deepEqual(shownRating({ latest_rating: 0 }), { rating: null, fromSignUp: false });
  });

  it('is nothing when there is neither', () => {
    for (const member of [{ latest_rating: null, initial_rating: null }, {}, null]) {
      assert.deepEqual(shownRating(member), { rating: null, fromSignUp: false });
    }
  });

  it('never puts the sign-up rating in the form, the save or the cached row', () => {
    const form = editFormFor(signUp);
    assert.equal(form.latest_rating, '');
    const { fields, cached } = memberUpdate(form);
    assert.equal(fields.latestRating, null);
    assert.equal('latest_rating' in cached, false);
    assert.equal(JSON.stringify([form, fields, cached]).includes('1480'), false);
    assert.equal(leftUnchanged(form, signUp).rating, false);
  });

  it('loses the mark once a rating is saved', () => {
    const { cached } = memberUpdate({ ...editFormFor(signUp), latest_rating: '1600' });
    assert.deepEqual(shownRating({ ...signUp, ...cached }), { rating: 1600, fromSignUp: false });
  });
});

describe('the member list takes the ratings a session read knows', () => {
  it('copies latest_rating and nothing else, and never a null', () => {
    const cached = [
      { user_id: 1, latest_rating: null, initial_rating: 1480, first_name: 'Ada' },
      { user_id: 2, latest_rating: 1500, first_name: 'Ida' },
      { user_id: 3, latest_rating: 1600, first_name: 'Una' },
    ];
    copyRatings(cached, [
      { user_id: 1, latest_rating: 1520, first_name: 'Other' },
      { user_id: 2, latest_rating: null },
      { user_id: 4, latest_rating: 1900 },
    ]);
    assert.deepEqual(cached, [
      { user_id: 1, latest_rating: 1520, initial_rating: 1480, first_name: 'Ada' },
      { user_id: 2, latest_rating: 1500, first_name: 'Ida' },
      { user_id: 3, latest_rating: 1600, first_name: 'Una' },
    ]);
  });
});

describe('a value that is not there', () => {
  it('gives an empty form for no member, as for a new one', () => {
    assert.deepEqual(editFormFor(null), blankForm());
  });

  it('is no problem as a rating: unrated, or unchanged', () => {
    assert.equal(ratingProblem(null), null);
    assert.equal(ratingProblem(undefined), null);
  });
});

describe('signInPhone -- the phone number as the server compares it', () => {
  it('takes it however it is typed', () => {
    for (const typed of ['5105550101', '510-555-0101', '(510) 555-0101', ' 510 555 0101 ',
      '+1 510 555 0101', '1-510-555-0101']) assert.equal(signInPhone(typed), '5105550101', typed);
  });

  it('drops a leading 1 only from eleven digits', () => {
    assert.equal(signInPhone('1510555010'), '1510555010');
    assert.equal(signInPhone('151055501011'), '151055501011');
  });

  it('is empty for nothing', () => {
    assert.equal(signInPhone(''), '');
    assert.equal(signInPhone(null), '');
  });
});
