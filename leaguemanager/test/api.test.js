/**
 * `api.js` -- the eight gated mutations, the thirty-five-code mirror, and the NO_CHANGES trap.
 *
 * These are the assertions ticket 23 Q14 and ticket 28 turned into requirements, and
 * they are checkable here only because `createClient` takes its `fetch` as an argument.
 * A module that reached for `window.fetch` and `sessionStorage` at load time would have
 * left "every gated mutation sends ?session_id=" as a claim to be verified by reading
 * the file -- which is exactly how the count drifted from eight to seven in the first
 * place.
 *
 *   node --test 'leaguemanager/test/*.test.js'
 *
 * Quote the glob. Node 24 resolves a bare directory argument as a module path.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createClient, WIRE_CODES, CLIENT_CODES, GATED_MUTATIONS, AUTH_HEADER,
  ApiError, isNoChanges, isAuthExpired, remedyFor, LEASE_LOST, leaseLostText, errorOf,
  rereadAfterSave, PROXY_ERROR, outcomeUnknown, READ_TIMEOUT_MS, signInError,
} from '../api.js';

const SESSION_ID = 'tab-7f3a9c';
const TOKEN = 'eyJhbGciOiJmYWtlIn0.c2ln';

/** Records every call and replies with whatever the test queued. */
function harness(reply = { status: 200, body: { groups: [], deltas: [] } }) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined });
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      text: async () => (reply.raw !== undefined ? reply.raw : JSON.stringify(reply.body)),
    };
  };
  const client = createClient({
    fetchImpl,
    baseUrl: '/.netlify/functions/api',
    getToken: () => TOKEN,
    getSessionId: () => SESSION_ID,
  });
  return { calls, client };
}

/** Drive every gated mutation once, in the order GATED_MUTATIONS declares them. */
function callEveryGatedMutation(client) {
  return [
    ['/rr/draw', () => client.commitDraw([], { table_count: 20, promotion_gap: 150 })],
    ['/rr/groups/{n}/scores', () => client.submitScores(6, [])],
    ['/rr/results', () => client.generateResults()],
    ['/rr/roster/update', () => client.updateRosterRow({ user_id: 1, status: 'confirmed' })],
    ['/rr/roster/add', () => client.addToRoster(1, 'cash')],
    ['/rr/roster/remove', () => client.removeFromRoster(1)],
    ['/rr/roster/promote', () => client.promoteFromWaitlist(1)],
    ['/rr/publish', () => client.publish('results')],
  ];
}

describe('adding to the roster says whether the player has paid', () => {
  const sent = async (method) => {
    const { calls, client } = harness();
    await client.addToRoster(7, method, null, 9);
    return calls[0].body;
  };

  for (const method of ['cash', 'zelle_venmo']) {
    it('a method is a payment: ' + method, async () => {
      assert.deepEqual(await sent(method),
                       { event_id: 9, user_id: 7, settled: true, payment_method: method, notes: null });
    });
  }

  it('with no method the player is unpaid and none is sent', async () => {
    const body = await sent(null);
    assert.equal(body.settled, false);
    assert.ok(!('payment_method' in body));
  });
});

describe('the lease rides as ?session_id= on the gated mutations', () => {
  it('names exactly eight of them, and publish is the eighth', () => {
    // Session 4 built seven; ticket 16's publish is the eighth. Ticket 23 Q14's list
    // predates both and is not the authority here.
    assert.equal(GATED_MUTATIONS.length, 8);
    assert.ok(GATED_MUTATIONS.includes('/rr/publish'));
  });

  it('sends it on every one of the eight', async () => {
    // Driven one call at a time so each recorded URL is unambiguous.
    const missing = [];
    for (const entry of GATED_MUTATIONS) {
      const { calls, client } = harness();
      const runner = callEveryGatedMutation(client).find(([n]) => n === entry);
      assert.ok(runner, 'no runner for ' + entry);
      await runner[1]();
      assert.equal(calls.length, 1, entry + ' made ' + calls.length + ' calls');
      if (!calls[0].url.includes('?session_id=' + SESSION_ID)) missing.push(entry);
    }
    assert.deepEqual(missing, [], 'these gated mutations sent no session_id');
  });

  it('gates the publish DRY RUN too — it creates real Git objects', async () => {
    const { calls, client } = harness();
    await client.publish('brackets', { dryRun: true });
    assert.ok(calls[0].url.includes('?session_id=' + SESSION_ID));
    assert.equal(calls[0].body.dry_run, true);
  });

  it('refuses to make a gated call with no session_id rather than sending a bare URL', async () => {
    const client = createClient({
      fetchImpl: async () => { throw new Error('should never be reached'); },
      getToken: () => TOKEN,
      getSessionId: () => null,
    });
    await assert.rejects(() => client.generateResults(), /no session_id/);
  });
});

describe('the three lock mutations use the BODY, not the query string', () => {
  // They are how the lease is acquired, so they cannot be gated on holding it.
  // Two transports, one id -- the easiest thing in this file to get backwards.
  const locks = [
    ['/rr/lock', (c) => c.acquireLock()],
    ['/rr/lock/takeover', (c) => c.takeoverLock()],
  ];

  for (const [path, call] of locks) {
    it(path + ': session_id in the body and not in the URL', async () => {
      const { calls, client } = harness();
      await call(client);
      assert.equal(calls[0].url, '/.netlify/functions/api' + path);
      assert.ok(!calls[0].url.includes('session_id'), 'session_id leaked into the query');
      assert.equal(calls[0].body.session_id, SESSION_ID);
    });
  }

  it('/rr/lock/release: the same, for the request the app sends as the page closes', () => {
    const { client } = harness();
    const r = client._describeRelease();
    assert.equal(r.url, '/.netlify/functions/api/rr/lock/release');
    assert.equal(JSON.parse(r.body).session_id, SESSION_ID);
  });

  it('none of the three is listed as a gated mutation', () => {
    for (const path of ['/rr/lock', '/rr/lock/takeover', '/rr/lock/release']) {
      assert.ok(!GATED_MUTATIONS.includes(path));
    }
  });
});

describe('the thirty-five-code mirror of helpers/errors.py', () => {
  it('holds exactly thirty-five wire codes', () => {
    // errors.py's REGISTRY is pinned at thirty-five by tests/test_errors_registry.py.
    // Any later ticket that coins a code adds it to BOTH in the same change.
    assert.equal(Object.keys(WIRE_CODES).length, 35);
  });

  it('matches the registry’s status breakdown', () => {
    // Ticket 28 registered thirty, nineteen of them 409s. RESULTS_APPLIED and
    // GROUP_TABLES_INVALID came from the League Manager review, PHONE_MISMATCH and
    // WAIVER_REQUIRED from merging `main`. TOO_MANY_PINS is the 429.
    const tally = {};
    for (const entry of Object.values(WIRE_CODES)) {
      tally[entry.status] = (tally[entry.status] || 0) + 1;
    }
    assert.deepEqual(tally, { 409: 22, 404: 3, 401: 4, 403: 1, 429: 1, 503: 2, 500: 1, 200: 1 });
  });

  it('gives every code an operator remedy that never offers a phone number', () => {
    // Ticket 23 Q14's substantive reason for not extending js/bttc-utils.js:
    // getErrorMessage() appends "contact BTTC support at 510-926-6913 (TEXT ONLY)" to
    // every branch, and the operator IS the person you would be calling.
    for (const [code, entry] of Object.entries(WIRE_CODES)) {
      assert.ok(entry.remedy && entry.remedy.length > 10, code + ' has no remedy');
      assert.ok(!/926-6913|BTTC support/.test(entry.remedy),
        code + ' offers the operator the support phone number');
    }
  });

  it('keeps LEASE_LOST out of the wire vocabulary and reachable as a client one', () => {
    // It is produced by no endpoint anywhere: app.js synthesises it when the 5s
    // GET /rr/lock poll returns a holder who is not us (ticket 28 Corrections 6).
    // Folding it in would put this mirror one code ahead of errors.py.
    assert.equal(WIRE_CODES[LEASE_LOST], undefined);
    assert.ok(CLIENT_CODES[LEASE_LOST]);
    assert.ok(remedyFor(LEASE_LOST));
    assert.equal(CLIENT_CODES[LEASE_LOST].status, null, 'a synthesised code has no HTTP status');
  });

  it('mentions unsaved work after a lost lease only when there is some', () => {
    assert.equal(leaseLostText(false, true), remedyFor(LEASE_LOST));
    assert.equal(leaseLostText(false, false),
      'Another operator took over tonight’s session. This tab is read-only.');
    assert.equal(leaseLostText(true, true),
      'You took the session over in another tab. This tab is read-only and anything unsaved here is still here.');
    assert.equal(leaseLostText(true, false),
      'You took the session over in another tab. This tab is read-only.');
  });

  it('mirrors the five ticket 28 Q2 codes that nothing this app calls raises', () => {
    // Ticket 28 Q2's conversion is cutover work and rewrites TWO apps -- registration/
    // and signup/ -- not this one. (`roster/` reads `success` zero times, so it is not
    // in the conversion at all.) These five are mirrored so the vocabulary agrees before
    // either side speaks it.
    //
    // Q2's list reads as six. It is five: `PLAYER_NOT_FOUND` is left out on purpose,
    // because `/rr/roster/update`, `/add` and `/remove` DO raise it, so it fails the
    // "nothing this app calls raises it" test the other five pass. `WIRE_CODES` carries
    // no raised-by data, so that property is not expressible here as an assertion --
    // this checks only that each of the five is present in the mirror.
    //
    // Do NOT add `PHONE_MISMATCH` or `WAIVER_REQUIRED` to reach six: they arrived by
    // merging `main`, not from Q2.
    for (const code of ['ALREADY_REGISTERED', 'EVENT_CLOSED', 'NOT_REGISTERED',
                        'INVALID_PIN', 'ALREADY_SIGNED_UP']) {
      assert.ok(WIRE_CODES[code], code + ' is missing from the mirror');
    }
  });
});

describe('a sign-in refused after too many wrong PINs', () => {
  const detail = 'Too many wrong PINs. Try again in 15 minutes.';
  const refusedSignIn = () => harness({
    status: 429, body: { code: 'TOO_MANY_PINS', detail, retry_after: 900 },
  }).client.login('5105550100', '000000').catch((e) => e);

  it('shows the API’s sentence with the time, not the remedy', async () => {
    assert.equal(signInError(await refusedSignIn()), detail);
  });

  it('is not an expired login', async () => {
    const err = await refusedSignIn();
    assert.ok(!isAuthExpired(err));
    assert.equal(err.extras.retry_after, 900);
  });

  it('still shows the remedy for other refusals', () => {
    const err = new ApiError({ status: 401, code: 'BAD_CREDENTIALS', detail: 'no' });
    assert.equal(signInError(err), remedyFor('BAD_CREDENTIALS'));
  });
});

describe('NO_CHANGES is a 200 and a success', () => {
  it('resolves rather than throwing', async () => {
    // An api.js that treats a `code` field as failure renders the idempotent publish
    // as an error, and Finalize prints a Failed row for a publish that did exactly the
    // right thing. The discriminator is response.ok FIRST, then code.
    const { client } = harness({
      status: 200,
      body: { code: 'NO_CHANGES', scope: 'sleep', dry_run: false,
              commit_sha: null, base_commit_sha: 'abc123', files_written: [], files_deleted: [] },
    });
    const result = await client.publish('sleep');
    assert.equal(result.code, 'NO_CHANGES');
    assert.ok(isNoChanges(result));
  });

  it('is the only registered code carrying a 200', () => {
    const twoHundreds = Object.entries(WIRE_CODES)
      .filter(([, e]) => e.status === 200).map(([c]) => c);
    assert.deepEqual(twoHundreds, ['NO_CHANGES']);
  });

  it('does not mistake a real publish (code: null) for it', async () => {
    const { client } = harness({
      status: 200,
      body: { code: null, scope: 'results', commit_sha: 'def456', files_written: ['a'] },
    });
    const result = await client.publish('results');
    assert.equal(isNoChanges(result), false);
  });
});

describe('the operator token', () => {
  it('rides on x-user-auth, which the proxy already forwards', async () => {
    const { calls, client } = harness();
    await client.getSession();
    assert.equal(calls[0].init.headers[AUTH_HEADER], TOKEN);
  });

  it('is NOT sent on POST /rr/login — that is the call that issues one', async () => {
    const { calls, client } = harness({ status: 200, body: { token: 'x' } });
    await client.login('4085551212', '482913');
    assert.equal(calls[0].init.headers[AUTH_HEADER], undefined);
  });
});

describe('the error body shapes, including the three that carry no code', () => {
  it('maps a flat {detail, code, ...extras} onto a remedy', async () => {
    const { client } = harness({
      status: 409,
      body: { detail: 'Another operator is running tonight’s session.', code: 'LEASE_HELD',
              holder: { user_id: 7, first_name: 'Jane', last_name: 'Doe' } },
    });
    const err = await client.acquireLock().then(() => null, (e) => e);
    assert.ok(err instanceof ApiError);
    assert.equal(err.code, 'LEASE_HELD');
    assert.equal(err.extras.holder.first_name, 'Jane');
    assert.ok(err.remedy.includes('Take over'));
  });

  it('raises the re-auth overlay on TOKEN_INVALID and NOT on a bad API key', async () => {
    // A bad X-API-Key is the proxy's own credential, not the operator's, and comes
    // back as a plain 401 with no code. Signing in again cannot fix it, so it must
    // not raise the overlay.
    const expired = harness({ status: 401, body: { detail: 'x', code: 'TOKEN_INVALID' } });
    const badKey = harness({ status: 401, body: { detail: 'Invalid api key' } });
    const a = await expired.client.getSession().then(() => null, (e) => e);
    const b = await badKey.client.getSession().then(() => null, (e) => e);
    assert.ok(isAuthExpired(a));
    assert.equal(isAuthExpired(b), false);
    assert.equal(b.code, null);
    assert.equal(b.detail, 'Invalid api key');
  });

  it('handles a 422, whose detail is an ARRAY and which carries no code', async () => {
    const { client } = harness({
      status: 422,
      body: { detail: [{ loc: ['body', 'scope'], msg: 'unexpected value', type: 'value_error' }] },
    });
    const err = await client.publish('nonsense').then(() => null, (e) => e);
    assert.equal(err.code, null);
    assert.ok(Array.isArray(err.extras.validation));
    assert.ok(!/\[object Object\]/.test(err.message));
  });

  it('handles a legacy string detail with no code', async () => {
    const { client } = harness({
      status: 409, body: { detail: 'An OPEN event for this type and date already exists.' },
    });
    const err = await client.setMaxCapacity(41, 60).then(() => null, (e) => e);
    assert.equal(err.code, null);
    assert.equal(err.detail, 'An OPEN event for this type and date already exists.');
  });

  it('does not mislabel a non-JSON error page as a network failure', async () => {
    // prototype 20 does exactly this at :401 -- await r.json() throws on an HTML
    // proxy error and the catch reports it as NETWORK.
    const { client } = harness({ status: 502, raw: '<html>Bad Gateway</html>' });
    const err = await client.getSession().then(() => null, (e) => e);
    assert.equal(err.status, 502);
    assert.doesNotMatch(err.message, /Bad Gateway|<html|no connection/);
  });

  it('reports a genuine transport failure as status 0', async () => {
    const client = createClient({
      fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
      getToken: () => TOKEN, getSessionId: () => SESSION_ID,
    });
    const err = await client.getSession().then(() => null, (e) => e);
    assert.equal(err.status, 0);
    assert.ok(err.detail.includes('no connection'));
  });

  it('says only what a dropped connection proves', async () => {
    const client = createClient({
      fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
      getToken: () => TOKEN, getSessionId: () => SESSION_ID,
    });
    const said = async (call) => (await call.then(() => null, (e) => e)).detail;
    // A read saves nothing, so "Not saved" was noise. A write may have landed before the
    // reply was lost, so "Not saved" was a claim nobody could check.
    assert.equal(await said(client.getSession()), 'Could not load — no connection to the server.');
    assert.equal(await said(client.submitScores(3, [])),
      'No connection — this may not have been saved.');
    assert.equal(await said(client.updateMember(8, { firstName: 'J' })),
      'No connection — this may not have been saved.');
    assert.equal(await said(client.login('4085551212', '482913')), 'No connection to the server.');
  });
});

describe('PUT /player/{id} — the member edit form', () => {
  it('never sends role or is_active', async () => {
    // UpdatePlayerRequest accepts both and the proxy allowlists the route. `role` is what
    // ticket 13 Q2b's three-request bypass writes; `is_active` is ticket 31's soft delete,
    // which `undeleteMember` alone writes. **`token` used to be on this list** and came off when F30
    // shipped the PIN field — see the three cases below, which are what replaced it.
    const { calls, client } = harness();
    await client.updateMember(812, {
      firstName: 'Jane', lastName: 'Doe', phoneNumber: '(510) 555-1212',
      email: 'j@x.com', latestRating: 1740, ageStatus: 'senior',
    });
    for (const forbidden of ['role', 'is_active']) {
      assert.equal(forbidden in calls[0].body, false, forbidden + ' must never be sent');
    }
  });

  it('undeleteMember sends is_active and nothing else', async () => {
    const { calls, client } = harness();
    await client.undeleteMember(812);
    assert.equal(calls[0].init.method, 'PUT');
    assert.equal(calls[0].url, '/.netlify/functions/api/player/812');
    assert.deepEqual(calls[0].body, { is_active: true });
  });

  it('omits token entirely when the PIN field was left blank — blank means unchanged', async () => {
    // The field can never show the current PIN (ticket 13 dropped `token` from
    // PlayerDbSearchResponse), so sending '' would blank a credential the operator never
    // saw. The `!= null` idiom the other five fields use would do exactly that.
    const { calls, client } = harness();
    await client.updateMember(812, { firstName: 'Jane', token: '' });
    assert.equal('token' in calls[0].body, false);
    await client.updateMember(812, { firstName: 'Jane', token: '   ' });
    assert.equal('token' in calls[1].body, false);
    await client.updateMember(812, { firstName: 'Jane', token: null });
    assert.equal('token' in calls[2].body, false);
  });

  it('sends token when the desk sets one — F30, the only way to unlock a new director', async () => {
    // POST /rr/login refuses the "123456" default every member carries, so without this
    // a member promoted to director after cutover cannot sign in at all.
    const { calls, client } = harness();
    await client.updateMember(812, { token: '481902' });
    assert.deepEqual(Object.keys(calls[0].body), ['token']);
    assert.equal(calls[0].body.token, '481902');
  });

  it('refuses an unusable PIN before the request leaves, never at the server', async () => {
    // The form disables Save on the same rule, so this arm is the second lock: a bug in
    // the tab must not be able to write a PIN that provably cannot sign in. Defects #10,
    // #19 and #20 were all a state whose remedy could not reach it — this is that shape
    // caught on the way in.
    for (const [bad, expected] of [
      ['12345', /six digits/],
      ['012345', /cannot start with/],
      ['123456', /sign-in refuses it|sign in/],
    ]) {
      const { calls, client } = harness();
      const err = await client.updateMember(812, { token: bad }).then(() => null, (e) => e);
      assert.ok(err instanceof ApiError, bad + ' must throw');
      assert.equal(err.status, 0, bad + ' never reached the network');
      assert.match(err.detail, expected);
      assert.equal(calls.length, 0, bad + ' must send nothing at all');
    }
  });

  it('strips non-digits from the phone number, which the server requires as 10 digits', () => {
    const { calls, client } = harness();
    return client.updateMember(812, { phoneNumber: '(510) 555-1212' }).then(() => {
      assert.equal(calls[0].body.phone_number, '5105551212');
    });
  });

  it('sends age_status inside details, which the server shallow-merges', async () => {
    // Session 4 put it on users.details["age_status"] rather than on a column, so the
    // edit form needs no server change. The merge is what keeps initial_rating and
    // rating_survey, which already live there.
    const { calls, client } = harness();
    await client.updateMember(812, { ageStatus: 'youth' });
    assert.deepEqual(calls[0].body.details, { age_status: 'youth' });
  });

  it('omits every field the caller did not supply — extra is forbidden server-side', async () => {
    const { calls, client } = harness();
    await client.updateMember(812, { latestRating: 1800 });
    assert.deepEqual(Object.keys(calls[0].body), ['latest_rating']);
  });
});

describe('POST /events/update — the editable roster counter', () => {
  it('always sends announcement_notes: null, or it blanks the club’s notes', async () => {
    // UpdateEventRequest declares it Optional[str] = '' (not None), and
    // event_service.py:225-226 writes it whenever it `is not None`. No endpoint
    // returns the current value -- /events/all responds with OpenEventResponse, which
    // omits the field -- so the client cannot round-trip it. An explicit null makes
    // `is not None` false and leaves the column alone.
    const { calls, client } = harness();
    await client.setMaxCapacity(41, 62);
    assert.ok('announcement_notes' in calls[0].body, 'the field must be present');
    assert.equal(calls[0].body.announcement_notes, null);
  });

  it('never sends status — that would reopen a CLOSED event', async () => {
    // UpdateEventRequest accepts it, and POST /rr/draw closing the event IS ticket
    // 15's "Lock Out Changes". Surfacing it here would hand the client the undo.
    const { calls, client } = harness();
    await client.setMaxCapacity(41, 62);
    assert.equal('status' in calls[0].body, false);
  });

  it('is not a gated mutation — it predates the lease and takes no session_id', async () => {
    const { calls, client } = harness();
    await client.setMaxCapacity(41, 62);
    assert.ok(!calls[0].url.includes('session_id'));
  });
});

describe('an expired login is handled once, for every call', () => {
  function expiring(body, status = 401) {
    let raised = 0;
    const client = createClient({
      fetchImpl: async () => ({ ok: false, status, text: async () => JSON.stringify(body) }),
      getToken: () => TOKEN, getSessionId: () => SESSION_ID,
      onAuthExpired: () => { raised += 1; },
    });
    return { client, raised: () => raised };
  }

  it('raises it on a score save, and still throws so the caller keeps its draft', async () => {
    const { client, raised } = expiring({ code: 'TOKEN_INVALID', detail: 'x' });
    await assert.rejects(client.submitScores(3, []), (e) => isAuthExpired(e));
    assert.equal(raised(), 1);
  });

  it('not on the sign-in itself, a bad API key or any other refusal', async () => {
    const login = expiring({ code: 'TOKEN_INVALID', detail: 'x' });
    await assert.rejects(login.client.login('4085551212', '482913'));
    assert.equal(login.raised(), 0);
    for (const other of [expiring({ detail: 'Invalid api key' }),
                         expiring({ code: 'LEASE_REQUIRED', detail: 'x' }, 409)]) {
      await assert.rejects(other.client.getSession());
      assert.equal(other.raised(), 0);
    }
  });
});

describe('PROXY_ERROR -- the site is reached and the server is not', () => {
  const down = () => harness({ status: 500, body: {
    error: 'Service temporarily unavailable', code: 'PROXY_ERROR',
    message: 'connect ECONNREFUSED 10.0.0.7:8080' } });

  const said = async (call) => {
    let out;
    await assert.rejects(call(down().client), (e) => { out = e; return true; });
    assert.equal(out.code, PROXY_ERROR);
    assert.equal(out.status, 500);
    assert.doesNotMatch(JSON.stringify([out.message, errorOf(out), out.extras]), /ECONNREFUSED|10\.0/);
    assert.equal(out.remedy, null, 'the sentence depends on the call, so it is the detail');
    return out.message;
  };

  it('is not one of the codes mirrored from errors.py', () => {
    assert.equal(WIRE_CODES[PROXY_ERROR], undefined);
  });

  it('a sign-in says the server is not answering', async () => {
    assert.equal(await said((c) => c.login('4085551212', '482913')),
      'The server is not answering. Try again in a moment.');
  });

  it('a read says it could not load', async () => {
    assert.equal(await said((c) => c.getSession()),
      'Could not load — the server is not answering. Try again in a moment.');
  });

  it('a write says only that it may not have been saved', async () => {
    for (const call of [(c) => c.submitScores(3, []), (c) => c.createMember({})]) {
      assert.equal(await said(call),
        'The server is not answering — this may not have been saved. Try again in a moment.');
    }
  });
});

describe('a 5xx that no server code or sentence explains', () => {
  const SIGN_IN = 'The server is not answering. Try again in a moment.';
  const READ = 'Could not load — the server is not answering. Try again in a moment.';
  const WRITE = 'The server is not answering — this may not have been saved. Try again in a moment.';
  const thrown = async (reply, call) => call(harness(reply).client).then(() => null, (e) => e);
  const calls = [
    [SIGN_IN, (c) => c.login('4085551212', '482913')],
    [READ, (c) => c.getSession()],
    [WRITE, (c) => c.submitScores(3, [])],
  ];
  const bodies = {
    empty: '',
    'plain text': 'upstream timed out at 10.0.0.7',
    HTML: '<html>502 Bad Gateway 10.0.0.7</html>',
    'JSON with no detail': '{"errorType":"Error","errorMessage":"10.0.0.7 timed out"}',
    'a gateway\'s numeric code': '{"code":502,"message":"10.0.0.7 timed out"}',
    'a gateway\'s own code': '{"code":"BAD_GATEWAY","message":"10.0.0.7 timed out"}',
  };

  for (const status of [500, 502, 503, 504]) {
    for (const [kind, raw] of Object.entries(bodies)) {
      it(status + ' with ' + kind + ' says the server is not answering', async () => {
        for (const [sentence, call] of calls) {
          const err = await thrown({ status, raw }, call);
          assert.equal(err.message, sentence);
          assert.equal(err.code, null);
          assert.equal(err.remedy, null);
          assert.doesNotMatch(JSON.stringify([errorOf(err), err.extras]), /10\.0|<html|HTTP /);
          assert.equal(outcomeUnknown(err), true);
        }
      });
    }
  }

  it('keeps a legacy endpoint\'s own sentence, and still does not call a write refused', async () => {
    const err = await thrown({ status: 500, body: { detail: 'Failed to update the event.' } },
      (c) => c.setMaxCapacity(41, 60));
    assert.equal(err.message, 'Failed to update the event.');
    assert.equal(outcomeUnknown(err), true);
  });

  it('leaves a registered 503 its own remedy', async () => {
    for (const code of ['DB_BUSY', 'SIGNING_SECRET_MISSING']) {
      const err = await thrown({ status: 503, body: { detail: 'x', code } },
        (c) => c.submitScores(3, []));
      assert.equal(err.remedy, WIRE_CODES[code].remedy);
      assert.equal(err.detail, 'x');
      assert.equal(outcomeUnknown(err), false);
    }
  });

  it('shows no page text for a refusal below 500 either', async () => {
    const err = await thrown({ status: 404, raw: '<html>Page not found</html>' },
      (c) => c.getSession());
    assert.equal(err.message, 'HTTP 404');
  });
});

describe('a success that is not the API answering', () => {
  const thrown = async (reply, call) => call(harness(reply).client).then(() => null, (e) => e);
  const calls = [
    ['The server is not answering. Try again in a moment.', (c) => c.login('4085551212', '482913')],
    ['Could not load — the server is not answering. Try again in a moment.', (c) => c.getSession()],
    ['The server is not answering — this may not have been saved. Try again in a moment.',
      (c) => c.submitScores(3, [])],
  ];
  const bodies = {
    'an HTML page': '<html>Welcome to the gym wifi 10.0.0.7</html>',
    empty: '',
    'a JSON null': 'null',
    'a JSON string': '"OK"',
  };

  for (const [kind, raw] of Object.entries(bodies)) {
    it('a 200 with ' + kind + ' throws, and a write may not have been saved', async () => {
      for (const [sentence, call] of calls) {
        const err = await thrown({ status: 200, raw }, call);
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, 0);
        assert.equal(err.message, sentence);
        assert.doesNotMatch(JSON.stringify([errorOf(err), err.extras]), /10\.0|<html/);
        assert.equal(outcomeUnknown(err), true);
      }
    });
  }

  it('a session without its groups, or a save without its deltas, is not an answer', async () => {
    for (const body of [{}, { groups: null }, { groups: {}, deltas: {} }, []]) {
      for (const call of [(c) => c.getSession(), (c) => c.submitScores(3, []),
        (c) => c.commitDraw([], {})]) {
        const err = await thrown({ status: 200, body }, call);
        assert.match(err.message, /The server is not answering|the server is not answering/);
        assert.equal(outcomeUnknown(err), true);
      }
    }
  });

  it('a 204 has no body and still succeeds', async () => {
    const { client } = harness({ status: 204, raw: '' });
    assert.equal(await client.undeleteMember(812), null);
  });

  it('a reply that breaks while its body is read is a lost connection', async () => {
    for (const status of [200, 500]) {
      const client = createClient({
        fetchImpl: async () => ({
          ok: status === 200, status,
          text: async () => { throw new TypeError('network error'); },
        }),
        getToken: () => TOKEN, getSessionId: () => SESSION_ID,
      });
      const err = await client.submitScores(3, []).then(() => null, (e) => e);
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 0);
      assert.equal(err.message, 'No connection — this may not have been saved.');
    }
  });
});

describe('taking the lease saves nothing, and its failure says so', () => {
  const calls = [(c) => c.acquireLock(9), (c) => c.takeoverLock(9)];
  const said = (client, call) => call(client).then(() => null, (e) => e.message);

  it('when the server is not answering', async () => {
    const proxy = { status: 500, body: { code: PROXY_ERROR, message: 'x' } };
    for (const reply of [proxy, { status: 502, raw: '<html>' }, { status: 200, raw: '<html>' }]) {
      for (const call of calls) {
        assert.equal(await said(harness(reply).client, call),
          'The server is not answering, so the lease was not confirmed. Try again in a moment.');
      }
    }
  });

  it('when the connection drops', async () => {
    const client = createClient({
      fetchImpl: async () => { throw new TypeError('Failed to fetch'); },
      getToken: () => TOKEN, getSessionId: () => SESSION_ID,
    });
    for (const call of calls) {
      assert.equal(await said(client, call),
        'No connection to the server, so the lease was not confirmed. Try again in a moment.');
    }
  });
});

/** Every request waits until the test answers it. */
function heldHarness() {
  const calls = [];
  const client = createClient({
    fetchImpl: (url, init) => new Promise((resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(init.signal.reason));
      calls.push({
        method: init.method,
        signal: init.signal,
        answer: (body) => resolve({ ok: true, status: 200, text: async () => JSON.stringify(body) }),
        lose: () => reject(new TypeError('Failed to fetch')),
      });
    }),
    getToken: () => TOKEN, getSessionId: () => SESSION_ID,
  });
  return { calls, client };
}

const settle = () => new Promise((done) => { setImmediate(done); });

describe('a session read is never older than a write that was answered during it', () => {
  const evening = (n) => ({ groups: [], n });

  it('reads once when nothing was written', async () => {
    const { calls, client } = heldHarness();
    const read = client.getSession(9);
    calls[0].answer(evening(1));
    assert.equal((await read).n, 1);
    assert.equal(calls.length, 1);
  });

  for (const [name, writeFirst] of [['began before the read', true], ['began during it', false]]) {
    for (const end of ['answer', 'lose']) {
      it('reads again when a write ' + name + ' and then: ' + end, async () => {
        const { calls, client } = heldHarness();
        const write = () => client.submitScores(1, []).catch(() => {});
        if (writeFirst) write();
        const read = client.getSession(9);
        if (!writeFirst) write();
        calls.find((c) => c.method === 'POST')[end]({ deltas: [] });
        await settle();
        const gets = () => calls.filter((c) => c.method === 'GET');
        gets()[0].answer(evening(1));
        await settle();
        assert.equal(gets().length, 2);
        gets()[1].answer(evening(2));
        assert.equal((await read).n, 2);
      });
    }
  }

  it('does not wait for a write that is still out', async () => {
    const { calls, client } = heldHarness();
    client.submitScores(1, []).catch(() => {});
    const read = client.getSession(9);
    calls[1].answer(evening(1));
    assert.equal((await read).n, 1);
  });

  it('gives up in the end, and says so, rather than returning an old one', async () => {
    let reads = 0;
    const client = createClient({
      fetchImpl: async (url, init) => {
        if (init.method === 'GET') { reads += 1; await client.submitScores(1, []); }
        return { ok: true, status: 200, text: async () => '{"groups":[],"deltas":[]}' };
      },
      getToken: () => TOKEN, getSessionId: () => SESSION_ID,
    });
    const err = await client.getSession(9).then(() => null, (e) => e);
    assert.equal(err.message,
      'Could not load — changes were still being saved. Try again in a moment.');
    assert.equal(reads, 10);
  });
});

describe('a read that never answers', () => {
  it('ends after the limit and says so; a write is left alone', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { calls, client } = heldHarness();
    const read = client.getSession(9).then(() => null, (e) => e);
    client.submitScores(1, []).catch(() => {});
    t.mock.timers.tick(READ_TIMEOUT_MS - 1);
    assert.equal(calls[0].signal.aborted, false);
    t.mock.timers.tick(1);
    const err = await read;
    assert.equal(err.message,
      'Could not load — the server is taking too long to answer. Try again in a moment.');
    assert.equal(outcomeUnknown(err), true);
    assert.equal(calls[1].signal, undefined);
  });
});

describe('outcomeUnknown -- whether a failed write may have landed anyway', () => {
  const failed = (status, code = null) => outcomeUnknown(new ApiError({ status, code }));

  it('unknown: no reply, the proxy giving up, a gateway, a reply broken while read', () => {
    assert.equal(failed(0), true);
    assert.equal(failed(500, PROXY_ERROR), true);
    assert.equal(failed(502), true);
    assert.equal(failed(504), true);
    assert.equal(outcomeUnknown(new TypeError('terminated')), true);
  });

  it('unknown: a 5xx with a code that is not one of the API\'s', () => {
    assert.equal(failed(502, 'BAD_GATEWAY'), true);
    assert.equal(failed(500, 'constructor'), true);
  });

  it('unknown: INTERNAL, which can follow a commit', () => {
    assert.equal(failed(500, 'INTERNAL'), true);
    assert.match(remedyFor('INTERNAL'), /may not have been saved/);
    assert.doesNotMatch(remedyFor('INTERNAL'), /nothing was saved/i);
  });

  it('known: the server answered and refused', () => {
    assert.equal(failed(503, 'DB_BUSY'), false);
    assert.equal(failed(409, 'LEASE_REQUIRED'), false);
    assert.equal(failed(401), false, 'a bad API key');
    assert.equal(failed(422), false);
  });
});

describe('errorOf -- a Failed row says what the screen and the runbook both say', () => {
  it('carries detail, remedy and code off an ApiError', () => {
    const err = new ApiError({ status: 409, code: 'DRAW_MISSING', detail: 'No draw yet.' });
    const out = errorOf(err);
    assert.equal(out.text, 'No draw yet.');
    assert.equal(out.code, 'DRAW_MISSING');
    assert.ok(out.remedy, 'DRAW_MISSING has a remedy in the registry');
  });

  it('surfaces GitHub own words on REF_CONFLICT -- the only place that failure speaks', () => {
    const err = new ApiError({
      status: 409, code: 'REF_CONFLICT', detail: 'refused',
      extras: { github_message: 'required status check is expected' },
    });
    assert.equal(errorOf(err).github, 'required status check is expected');
  });

  it('degrades a non-ApiError throw to its string, with nothing invented around it', () => {
    const out = errorOf(new TypeError('fetch failed'));
    assert.match(out.text, /fetch failed/);
    assert.equal(out.code, null);
    assert.equal(out.remedy, null);
    assert.equal(out.github, null);
  });
});

describe('re-reading the evening after a save that worked', () => {
  it('applies it and adds nothing when the read works', async () => {
    const got = [];
    assert.equal(await rereadAfterSave(async () => 'evening', (s) => got.push(s)), null);
    assert.deepEqual(got, ['evening']);
  });

  it('a failed read is a note beside the success, never a failure of the save', async () => {
    // Ratings applied for 64 players, the re-read dropped, and the screen said "Not saved".
    const note = await rereadAfterSave(async () => { throw new Error('dropped'); }, () => {
      assert.fail('nothing to apply');
    });
    assert.match(note, /out of date/);
    assert.doesNotMatch(note, /not saved/i);
  });
});

describe('the optional halves of the client', () => {
  it('will not be built without a fetch, rather than fail at the first call', () => {
    assert.throws(() => createClient({ getToken: () => TOKEN, getSessionId: () => SESSION_ID }),
      /needs a fetch/);
  });

  it('asks for the evening, the lock and the preview with no event before one is known', async () => {
    const { calls, client } = harness();
    await client.getSession(null);
    await client.getLock(null);
    await client.getLock(9);
    await client.previewResultsPage(null);
    await client.previewResultsPage(9);
    assert.deepEqual(calls.map((c) => c.url.replace('/.netlify/functions/api', '')),
      ['/rr/session', '/rr/lock', '/rr/lock?event_id=9', '/rr/publish/preview', '/rr/publish/preview?event_id=9']);
  });

  it('describes the release with an empty login once the login has expired', () => {
    // The page is leaving, so there is nobody to ask: the server refuses it, and takeover
    // recovers the lease. A header reading "null" would look like a token.
    const client = createClient({
      fetchImpl: async () => assert.fail('it only describes the call'),
      baseUrl: '/api', getToken: () => null, getSessionId: () => SESSION_ID,
    });
    const release = client._describeRelease(9);
    assert.equal(release.url, '/api/rr/lock/release');
    assert.equal(release.headers[AUTH_HEADER], '');
    assert.deepEqual(JSON.parse(release.body), { event_id: 9, session_id: SESSION_ID });
  });

  it('shows an error the server gave no detail for by its message', () => {
    const err = new ApiError({ status: 418, code: null, detail: null });
    assert.ok(err.message);
    assert.equal(errorOf(err).text, err.message);
  });
});
