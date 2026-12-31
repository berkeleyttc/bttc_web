/**
 * `api.js` -- the League Manager's only network module.
 *
 * `bttc_api/helpers/errors.py` says *"bttc_web/leaguemanager/api.js mirrors this
 * table"*. It said so for two sessions before this file existed: session 4 recorded
 * that the obligation was real but had nothing to update, and session 5 left it. This
 * file is what makes that sentence true, so `errors.py` needs no re-wording.
 *
 * **`js/bttc-utils.js` is neither used nor extended** (ticket 23 Q14). Its
 * `getErrorMessage()` appends *"contact BTTC support at 510-926-6913 (TEXT ONLY)"* to
 * every one of its branches. That is right for a player stuck on a registration form
 * and wrong for the operator, who **is** the person you would be calling. An operator
 * console error must name what to do -- re-run the draw, take the lease back, submit
 * the group again. The cost is named rather than hidden: **two error-mapping functions
 * on one origin.** Extending the shared file was rejected because `LEASE_LOST` means
 * nothing to the other four apps; calling its globals by bare name was rejected
 * because a module cannot `import` a bare `const` from a classic script, so the
 * dependency would be invisible to `node --test` and to any reader of this file.
 *
 * **Why a factory and not a module of bare functions.** `createClient` takes its
 * `fetch`, its base URL and its two credential readers as arguments, so this module
 * touches no `window`, no `sessionStorage` and no global `fetch` at load time. That is
 * what lets `test/api.test.js` import it under `node --test` and *prove* -- rather than
 * assert by inspection -- that all eight gated mutations carry `?session_id=`. It puts
 * `api.js` on the same side of `test/README.md`'s line as `draw.js` and
 * `play-order.js`, and leaves the seven tab modules (which need `window.Vue`) on the
 * other.
 */

// The one import this module has, and it is deliberate. `pinProblem` decides whether a
// PIN is settable at all; `updateMember` refuses to put an unsettable one on the wire.
// Keeping the rule in a pure sibling rather than inline here is what lets the Roster tab
// show the same sentence under the field without a second copy of the rule.
import { pinProblem } from './member-form.js';

/** The Netlify Functions proxy. It strips this prefix and forwards the rest. */
export const DEFAULT_BASE_URL = '/.netlify/functions/api';

/**
 * The operator token header.
 *
 * `netlify/functions/api.js` forwards it on the routes in its `LEAGUE_MANAGER_ROUTES`
 * and on no others. **A new call here needs an entry there**, with its query parameters.
 *
 * The proxy sends no CORS headers. That is not a bug to fix: this app is same-origin with
 * it, so no preflight is ever issued.
 */
export const AUTH_HEADER = 'x-user-auth';

/**
 * The eight mutations behind ticket 14's editor lease.
 *
 * Session 4 built seven; ticket 16's `publish` is the eighth, and the publish **dry
 * run** is gated too -- it creates real Git objects and is the rehearsal for a real
 * publish, so contention has to surface there rather than at the real one.
 *
 * `session_id` rides as a **query parameter**. The proxy forwards only the query
 * parameters and headers it lists for a route, and lists this one for these eight. A body field would have forced the check out of the
 * FastAPI dependency and into every handler.
 *
 * **The three lock mutations are NOT in this list**, and that is deliberate rather than
 * an omission: `/rr/lock`, `/rr/lock/takeover` and `/rr/lock/release` carry
 * `session_id` in the JSON body (`LockRequest`), because they are how the lease is
 * acquired and cannot be gated on already holding it. Two transports, one id.
 */
export const GATED_MUTATIONS = Object.freeze([
  '/rr/draw',
  '/rr/groups/{n}/scores',
  '/rr/results',
  '/rr/roster/update',
  '/rr/roster/add',
  '/rr/roster/remove',
  '/rr/roster/promote',
  '/rr/publish',
]);

/**
 * The thirty-five codes of `bttc_api/helpers/errors.py`, each with the operator's remedy.
 *
 * Ticket 23 Q14 wrote **eleven** and ticket 28 corrected it: the registry had thirty,
 * and the eleven were missing `LEASE_HELD`, `REF_CONFLICT`, `NO_CHANGES`,
 * `ROSTER_FULL`, `NOT_ON_WAITLIST`, `WAITLIST_TRANSITION`, the four auth codes, ticket
 * 28 Q2's six and `INTERNAL`/`DB_BUSY`. A registry makes drift a diff instead of a
 * discovery at 8pm on a Friday -- which is the whole reason `errors.py` exists as a
 * module rather than as literals, and the reason this mirror exists at all.
 *
 * `status` is carried so the mirror can be checked against the registry's own tally
 * (409 x22, 404 x3, 401 x4, 403 x1, 429 x1, 503 x2, 500 x1, 200 x1). Any later ticket that
 * coins a code adds it **here and in `errors.py` in the same change**.
 */
export const WIRE_CODES = Object.freeze({
  // --- ticket 12, the five designed endpoints --------------------------------
  RATING_MOVED: { status: 409, remedy:
    'A player’s rating moved since you built this draw. Refresh the roster first, then check the draw and commit again.' },
  ROSTER_MISMATCH: { status: 409, remedy:
    'The roster is not what this draw was built from. Refresh the roster first, then check the draw and commit again.' },
  SCORES_EXIST: { status: 409, remedy:
    'Play has started, so the draw stays as it is. Clear all scores on the Scores tab only to start the night over.' },
  RESULTS_APPLIED: { status: 409, remedy:
    'Results have already been applied, so the draw cannot be re-run. Correct the scores, then run Generate Results again.' },
  GROUP_TABLES_INVALID: { status: 409, remedy:
    'Nothing was saved. Choose or type another solution on the Draw List tab, then commit again.' },
  DRAW_MISSING: { status: 409, remedy:
    'There is no draw yet. Commit the draw on the Draw List tab first.' },
  PLAYER_NOT_IN_GROUP: { status: 409, remedy:
    'A cell names someone this group does not seat. Check the seat, or re-load the draw.' },
  GROUPS_INCOMPLETE: { status: 409, remedy:
    'Some groups still have cells that have not been entered. Finish them, then generate results.' },
  NO_OPEN_EVENT: { status: 404, remedy:
    'There is no round robin event to read. Open tonight’s event before starting.' },

  // --- tickets 14, 15: the lease and the correction window -------------------
  LEASE_REQUIRED: { status: 409, remedy:
    'You do not hold the editor lease, so nothing was saved. Take it over to make changes.' },
  LEASE_HELD: { status: 409, remedy:
    'Someone else is running tonight’s session. Take over to continue.' },
  NOT_LATEST_SESSION: { status: 409, remedy:
    'Only the most recent session can be re-run. Correcting an older night would drag current ratings back weeks.' },

  // --- ticket 16, publishing -------------------------------------------------
  REF_CONFLICT: { status: 409, remedy:
    'GitHub refused the ref update, so nothing was published. Try again; if it repeats, check that BTTC Publisher is still on main’s bypass list.' },
  RESULTS_NOT_APPLIED: { status: 409, remedy:
    'Generate results before publishing them — the ratings and standings do not exist yet.' },
  RESULTS_STALE: { status: 409, remedy:
    'A score changed since results were generated. Re-run Generate Results, then publish.' },
  // The only 200-carrying code. See `isNoChanges` below -- this is a SUCCESS.
  NO_CHANGES: { status: 200, remedy:
    'Nothing changed — the site already serves this content. No commit was made and no build will run.' },

  // --- tickets 22, 30: roster admin and the waitlist -------------------------
  RR_STARTED: { status: 409, remedy:
    'The round robin has started. The seat and the fee stay — record the missing matches as D or 0/0.' },
  ROSTER_FULL: { status: 409, remedy:
    'The roster is full. Raise the cap on the roster counter, then try again.' },
  NOT_ON_WAITLIST: { status: 404, remedy:
    'That player is not on the waitlist — the row is absent, or they are on the roster already.' },
  WAITLIST_TRANSITION: { status: 409, remedy:
    'Use the waitlist controls to promote a player. A waitlist row holds no money and cannot be settled.' },

  // --- ticket 13, operator identity (attribution, not access control; F15) ---
  BAD_CREDENTIALS: { status: 401, remedy:
    'That phone number and PIN do not match. The two are not distinguished, so check both.' },
  NOT_OPERATOR: { status: 403, remedy:
    'That account is not a director or admin.' },
  // The API's `detail` says how long to wait, so the sign-in shows that instead.
  TOO_MANY_PINS: { status: 429, remedy:
    'Too many wrong PINs. Wait a while, then try again.' },
  SIGNING_SECRET_MISSING: { status: 503, remedy:
    'A signing credential is not set on the server. GET /health’s secrets block says which one.' },
  // What the re-auth overlay keys on. See `isAuthExpired` below.
  TOKEN_INVALID: { status: 401, remedy:
    'Your operator session is no longer valid. Sign in again — nothing you have typed is lost.' },

  // --- ticket 28 Q2: registered now, raised at cutover -----------------------
  // These six land with the `success: false` conversion of /rr/register,
  // /rr/unregister and /player/signup, which is an ORDERED PAIR of pushes inside
  // ticket 25's cutover window (bttc_web first). They are mirrored now so the client
  // and the server agree on the vocabulary before either speaks it. The League Manager
  // calls none of those three endpoints; PLAYER_NOT_FOUND is the exception and IS
  // raised today, by /rr/roster/update, /rr/roster/add and /rr/roster/remove.
  ALREADY_REGISTERED: { status: 409, remedy:
    'That player already has a registration for this event.' },
  EVENT_CLOSED: { status: 409, remedy:
    'The event is closed to public registration. Use the desk controls on the Roster tab.' },
  NOT_REGISTERED: { status: 409, remedy:
    'That player is not registered for this event.' },
  INVALID_PIN: { status: 401, remedy:
    'That PIN does not match.' },
  // Raised only by /rr/register and /rr/unregister, which this app does not call.
  PHONE_MISMATCH: { status: 401, remedy:
    'That phone number is not the one on this member’s account.' },
  WAIVER_REQUIRED: { status: 409, remedy:
    'The liability waiver has to be accepted before this player can register.' },
  PLAYER_NOT_FOUND: { status: 404, remedy:
    'No such member — or they are not on tonight’s roster.' },
  ALREADY_SIGNED_UP: { status: 409, remedy:
    'That player has already signed up.' },

  // --- ticket 28 Q3/Q9: anywhere --------------------------------------------
  // Unlike DB_BUSY this promises nothing: a service can fail after its commit, and the
  // publisher raises it when GitHub did not confirm.
  INTERNAL: { status: 500, remedy:
    'The server hit an internal error. If this was a change, it may not have been saved — check before trying again. The detail is in the server log, not here.' },
  DB_BUSY: { status: 503, remedy:
    'The database was busy and nothing was saved. Try again — SQLite has already waited out its fifteen-second timeout, so this is not a retry loop.' },
});

const TAKEN_OVER = 'Another operator took over tonight’s session. This tab is read-only';

/**
 * `LEASE_LOST` is **not a server code**, and it must never be added to the registry.
 *
 * It appears in ticket 23 Q14's list and in no server contract anywhere -- tickets 12,
 * 14, 15, 16, 22 and 30 raise `LEASE_REQUIRED` and `LEASE_HELD`, never this. Ticket 28
 * resolved it as a **synthesised client state**: `app.js` produces it when the
 * five-second `GET /rr/lock` poll returns a holder who is not us.
 *
 * It lives in its own object rather than in `WIRE_CODES` so that the separation is
 * structural. `test/api.test.js` asserts it is absent from the wire map, which is what
 * stops a future edit from quietly folding it in and putting the mirror one code ahead
 * of `errors.py`.
 */
export const CLIENT_CODES = Object.freeze({
  LEASE_LOST: { status: null, remedy:
    TAKEN_OVER + ' and your unsaved work is still here — take the lease back to commit it.' },
});

/** Every code the operator console can show, wire and synthesised alike. */
export function remedyFor(code) {
  const entry = WIRE_CODES[code] || CLIENT_CODES[code];
  return entry ? entry.remedy : null;
}

/** Whether `code` is one the API itself sends. A gateway has codes of its own. */
const isWireCode = (code) => Object.hasOwn(WIRE_CODES, code);

/** The client-synthesised code, named once so no tab spells the string itself. */
export const LEASE_LOST = 'LEASE_LOST';

/** What a tab that lost the lease says. Work is mentioned only when there is some. */
export function leaseLostText(sameOperator, unsaved) {
  if (sameOperator) {
    return 'You took the session over in another tab. This tab is read-only'
      + (unsaved ? ' and anything unsaved here is still here.' : '.');
  }
  return unsaved ? remedyFor(LEASE_LOST) : TAKEN_OVER + '.';
}

/**
 * The proxy's own code, for a request it could not complete with the API. It is not in
 * `errors.py`, so it is not in `WIRE_CODES`, and it has no fixed remedy: what it means
 * depends on the call. See `noAnswer`.
 */
export const PROXY_ERROR = 'PROXY_ERROR';

/**
 * A failed call.  `code` is `null` for the three body shapes that carry none.
 *
 * `extras` holds the per-code top-level fields `api_error(**extra)` merges into the
 * body: `holder`, `user_ids`, `roster_count`/`max_capacity`,
 * `github_status`/`github_message`.
 */
export class ApiError extends Error {
  constructor({ status, code, detail, extras }) {
    const remedy = remedyFor(code);
    super(detail || remedy || ('HTTP ' + status));
    this.name = 'ApiError';
    this.status = status;
    this.code = code || null;
    this.detail = detail;
    this.remedy = remedy;
    this.extras = extras || {};
  }
}

/** True when the operator's token has expired or is missing -- raises the overlay. */
export function isAuthExpired(err) {
  return err instanceof ApiError && err.code === 'TOKEN_INVALID';
}

/** What a refused sign-in says: the remedy, or the API's sentence when it has the wait. */
export function signInError(err) {
  if (!(err instanceof ApiError)) return String(err);
  return (err.code === 'TOO_MANY_PINS' && err.detail) || err.remedy || err.message;
}

/**
 * A thrown error -> what a banner or a `Failed` row prints. One shape for every tab.
 *
 * `github` carries GitHub's own words on `REF_CONFLICT`, which is the only place the
 * branch-protection failure mode says anything at all. Nothing detects it, because ticket
 * 26 ships no observer.
 */
export function errorOf(err) {
  const known = err instanceof ApiError;
  return {
    text: known ? (err.detail || err.message) : String(err),
    remedy: known ? err.remedy : null,
    code: known ? err.code : null,
    github: known ? err.extras.github_message : null,
  };
}

/**
 * What a dropped connection proves, and no more. A write may have landed before its reply
 * was lost, so the honest word is "may"; a read never saves anything, and nor does taking
 * the lease.
 */
function noConnection(method, auth, lease) {
  if (!auth) return 'No connection to the server.';           // the sign-in
  if (lease) return 'No connection to the server, so the lease was not confirmed. Try again in a moment.';
  return method === 'GET' ? 'Could not load — no connection to the server.'
    : 'No connection — this may not have been saved.';
}

/** A read that was given up on after `READ_TIMEOUT_MS`. */
const TOO_LONG = 'Could not load — the server is taking too long to answer. Try again in a moment.';

/**
 * `noConnection`'s counterpart for `PROXY_ERROR` and for a gateway's own 5xx: this device
 * reached the site, and no answer came from the server. Either can follow a connection that
 * dropped after the server received a write, so a write is still only "may".
 */
function noAnswer(method, auth, lease) {
  if (!auth) return 'The server is not answering. Try again in a moment.';        // the sign-in
  if (lease) return 'The server is not answering, so the lease was not confirmed. Try again in a moment.';
  return method === 'GET' ? 'Could not load — the server is not answering. Try again in a moment.'
    : 'The server is not answering — this may not have been saved. Try again in a moment.';
}

/**
 * Whether a write that threw may have landed anyway. Only an answer from the server says it
 * did not: a dropped connection, `PROXY_ERROR`, `INTERNAL`, a 5xx without one of the API's
 * codes, and a throw that is not an `ApiError` prove nothing.
 */
export function outcomeUnknown(err) {
  if (!(err instanceof ApiError)) return true;
  return err.status === 0 || err.code === PROXY_ERROR || err.code === 'INTERNAL'
    || (err.status >= 500 && !isWireCode(err.code));
}

/**
 * Re-read the evening after a save that WORKED. Returns null, or a sentence to put beside
 * the success message: a dropped re-read must never replace it with an error.
 */
export async function rereadAfterSave(read, apply) {
  try {
    apply(await read());
    return null;
  } catch (err) {
    return 'The screen could not be refreshed and may be out of date. Reload the page to update it.';
  }
}

/**
 * **`NO_CHANGES` is a 200.**
 *
 * A publish that returns it is a success with no commit and no build: `POST /git/trees`
 * returned the base tree sha, so nothing differed. Idempotence, not failure -- and free
 * from the data structure, because git content-addresses trees.
 *
 * This is the trap the whole response path is shaped around. An `api.js` that treats a
 * `code` field as failure renders the idempotent case as an error, and the Finalize log
 * would print a `Failed` row for a publish that did exactly the right thing. So the
 * discriminator is `response.ok` **first**, and `code` only after.
 *
 * A real publish returns `code: null`, which is why a merely-present `code` key is not
 * the test either.
 */
export function isNoChanges(result) {
  return !!result && result.code === 'NO_CHANGES';
}

/** `?session_id=` -- ticket 14's transport, as a query parameter. */
function withSessionId(path, sessionId) {
  if (!sessionId) {
    throw new Error('a gated mutation was called with no session_id: ' + path);
  }
  const sep = path.includes('?') ? '&' : '?';
  return path + sep + 'session_id=' + encodeURIComponent(sessionId);
}

/**
 * How long a read may take. A connection that hangs is not a failure to the browser for
 * minutes, and scores wait while Reload session is reading. It holds for the first load too,
 * because `app.js` keeps trying and a server that was asleep is awake by the next try. A write
 * has no limit: giving up on one would leave it unknown whether it was saved.
 */
export const READ_TIMEOUT_MS = 15000;

/** How often `getSession` reads again before it gives up. */
const SESSION_READS = 10;

/** A body that was there and was not JSON. */
const NOT_JSON = Symbol('not JSON');

/**
 * Read a response body without assuming it is JSON.
 *
 * A proxy 502 or an HTML error page would otherwise throw inside `.json()` and be
 * mislabelled as a network failure -- the exact mistake prototype 20 makes at :401. Its
 * text is dropped, so it can never reach the screen. A body that breaks while being read
 * does throw, and that one is a network failure.
 */
async function readBody(response) {
  const text = await response.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { return NOT_JSON; }
}

/**
 * Turn a non-2xx response into an `ApiError`.
 *
 * `main.py`'s flattening handler gives every registered failure a **flat**
 * body: `{"detail": "...", "code": "...", ...extras}`. No envelope, no `success` field,
 * no nested `error` object. Three shapes arrive with **no `code` at all** and each
 * needs its own branch:
 *
 * - **422** -- `{"detail": [ ...pydantic error objects... ]}`, where `detail` is an
 *   ARRAY. Nothing in the operator surface should produce one; if it does it is a
 *   client bug, so say so rather than rendering `[object Object]`.
 * - **the 24 legacy endpoints** -- `POST /events/update` is the one this app calls.
 *   They raise string details and were never converted (ticket 28 Q2 is cutover work).
 * - **a bad `X-API-Key`** -- a plain 401 `{"detail": "Invalid api key"}` from the
 *   proxy's own credential, not the operator's. It must NOT raise the re-auth overlay:
 *   signing in again cannot fix a server-side key.
 */
function toApiError(status, body) {
  if (body && Array.isArray(body.detail)) {
    return new ApiError({
      status,
      code: null,
      detail: 'The server rejected the request as malformed. This is a bug in the operator app, not something to retry.',
      extras: { validation: body.detail },
    });
  }
  const code = body && typeof body.code === 'string' ? body.code : null;
  const detail = body && typeof body.detail === 'string' ? body.detail : null;
  const extras = {};
  if (body && typeof body === 'object') {
    for (const k of Object.keys(body)) {
      if (k !== 'detail' && k !== 'code') extras[k] = body[k];
    }
  }
  return new ApiError({ status, code, detail, extras });
}

/**
 * Build the League Manager's client.
 *
 * @param {object}   opts
 * @param {Function} opts.fetchImpl     `window.fetch` in the browser, a fake in tests
 * @param {string}   [opts.baseUrl]     the proxy prefix
 * @param {Function} opts.getToken      () => the operator token, or null before login
 * @param {Function} opts.getSessionId  () => this tab's lease identity
 * @param {Function} [opts.onAuthExpired]  called when the login has expired, on any call
 *   but the sign-in. The error is still thrown, so the caller keeps its state.
 */
export function createClient({
  fetchImpl, baseUrl = DEFAULT_BASE_URL, getToken, getSessionId, onAuthExpired = () => {},
}) {
  if (typeof fetchImpl !== 'function') throw new Error('createClient needs a fetch');

  // Every write that has had its answer, or lost it. See `getSession`.
  let writesSettled = 0;

  /**
   * `list` names an array the reply must have. `lease` marks the two calls that take the
   * lease, which save nothing.
   */
  async function request(method, path,
    { body, auth = true, gated = false, lease = false, list = null } = {}) {
    const url = baseUrl + (gated ? withSessionId(path, getSessionId()) : path);
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (auth) {
      const token = getToken();
      // No token yet is not an error here -- the cold gate is the caller's problem.
      // Sending an absent header produces TOKEN_INVALID, which is the right answer.
      if (token) headers[AUTH_HEADER] = token;
    }
    const init = { method, headers };
    // The proxy drops bodies on anything but POST and PUT, so nothing here may rely on a DELETE body.
    if (body !== undefined) init.body = JSON.stringify(body);

    let response;
    let parsed;
    let timer = null;
    let limit = null;
    if (method === 'GET') {
      limit = new AbortController();
      init.signal = limit.signal;
      timer = setTimeout(() => limit.abort(), READ_TIMEOUT_MS);
    }
    try {
      response = await fetchImpl(url, init);
      parsed = await readBody(response);
    } catch (err) {
      throw new ApiError({
        status: 0,
        code: null,
        detail: limit?.signal.aborted ? TOO_LONG : noConnection(method, auth, lease),
        extras: { cause: String(err) },
      });
    } finally {
      clearTimeout(timer);
      if (method !== 'GET') writesSettled += 1;
    }
    if (!response.ok) {
      // Unanswered: the proxy says so, or a 5xx carries neither one of the API's codes nor a
      // sentence. The body's `message` is left behind, since it can name the server's
      // internal address.
      const unanswered = parsed?.code === PROXY_ERROR
        || (response.status >= 500 && !isWireCode(parsed?.code)
            && typeof parsed?.detail !== 'string');
      const err = unanswered
        ? new ApiError({ status: response.status,
                         code: parsed?.code === PROXY_ERROR ? PROXY_ERROR : null,
                         detail: noAnswer(method, auth, lease) })
        : toApiError(response.status, parsed);
      if (auth && isAuthExpired(err)) onAuthExpired();
      throw err;
    }
    // Every endpoint answers a success with a JSON object, or with 204 and nothing. Anything
    // else did not come from the API, so it proves nothing: status 0, as for a lost reply.
    const answered = list ? Array.isArray(parsed?.[list])
      : response.status === 204 || (parsed !== null && typeof parsed === 'object');
    if (!answered) {
      throw new ApiError({ status: 0, code: null, detail: noAnswer(method, auth, lease) });
    }
    return parsed;
  }

  /**
   * The whole evening, never older than a write this page knows the outcome of.
   *
   * A read that was out while a write got its answer may show the server as it was before
   * the write, and applying it would hide what was saved. So it is read again. This is here
   * and not at the callers, so that no caller can forget it. A score save still
   * out when the read arrives needs nothing: its own reply is applied after the read.
   */
  async function getSession(eventId) {
    const path = '/rr/session' + (eventId == null ? '' : '?event_id=' + eventId);
    for (let reads = 0; reads < SESSION_READS; reads += 1) {
      const before = writesSettled;
      const body = await request('GET', path, { list: 'groups' });
      if (writesSettled === before) return body;
    }
    throw new ApiError({ status: 0, code: null,
      detail: 'Could not load — changes were still being saved. Try again in a moment.' });
  }

  const ev = (eventId) => (eventId == null ? {} : { event_id: eventId });

  return {
    // --- identity ----------------------------------------------------------
    // POST /rr/login is the ONE call that sends no operator token: it is what
    // issues one. It is reachable unauthenticated through the proxy by design.
    login: (phoneNumber, token) =>
      request('POST', '/rr/login', { body: { phone_number: phoneNumber, token }, auth: false }),

    // --- reads (never gated) -----------------------------------------------
    getSession,
    getMembers: () => request('GET', '/rr/members'),
    getLock: (eventId) =>
      request('GET', '/rr/lock' + (eventId == null ? '' : '?event_id=' + eventId)),
    /**
     * The page a `results` publish would commit, rendered but not pushed. Ticket 33.
     *
     * `{scope, path, html, bytes}`, from the same renderer `POST /rr/publish` uses, so
     * what the operator approves is what goes up.
     *
     * **A read, so it is NOT in `GATED_MUTATIONS`** -- it creates no Git object and
     * makes no network call, which is what lets the read-only operator look at the page
     * too. Its neighbour the publish dry run *is* gated, because that one does create
     * objects; the distinction is about writes, not about publishing.
     *
     * It refuses on exactly the codes publish refuses on, so if this returns the
     * operator has one fewer surprise waiting at Step 2.
     */
    previewResultsPage: (eventId) =>
      request('GET', '/rr/publish/preview'
                     + (eventId == null ? '' : '?event_id=' + eventId)),

    // --- the lease: session_id in the BODY, not the query -------------------
    // These three cannot be gated on holding the lease; they are how it is held.
    acquireLock: (eventId) =>
      request('POST', '/rr/lock',
              { lease: true, body: { ...ev(eventId), session_id: getSessionId() } }),
    takeoverLock: (eventId) =>
      request('POST', '/rr/lock/takeover',
              { lease: true, body: { ...ev(eventId), session_id: getSessionId() } }),

    // --- member creation (not gated: it touches no event) -------------------
    // Returns {user_id} and NO possible_duplicates -- the duplicate warning is
    // client-side and pre-commit (ticket 21 Q7). Never 409s on a name.
    createMember: (member) => request('POST', '/rr/member', { body: member }),

    // --- the eight gated mutations -----------------------------------------
    commitDraw: (groups, settings, eventId) =>
      request('POST', '/rr/draw',
              { gated: true, list: 'groups', body: { ...ev(eventId), groups, settings } }),
    submitScores: (groupOrdinal, cells, eventId) =>
      request('POST', '/rr/groups/' + groupOrdinal + '/scores',
              { gated: true, list: 'deltas', body: { ...ev(eventId), cells } }),
    generateResults: (eventId) =>
      request('POST', '/rr/results', { gated: true, body: { ...ev(eventId) } }),
    updateRosterRow: (patch, eventId) =>
      request('POST', '/rr/roster/update', { gated: true, body: { ...ev(eventId), ...patch } }),
    // A method means the desk has the money. With none, the field is left out of the body.
    addToRoster: (userId, paymentMethod, notes, eventId) =>
      request('POST', '/rr/roster/add',
              { gated: true, body: { ...ev(eventId), user_id: userId, settled: !!paymentMethod,
                                     payment_method: paymentMethod || undefined,
                                     notes: notes ?? null } }),
    removeFromRoster: (userId, eventId) =>
      request('POST', '/rr/roster/remove', { gated: true, body: { ...ev(eventId), user_id: userId } }),
    promoteFromWaitlist: (userId, eventId) =>
      request('POST', '/rr/roster/promote', { gated: true, body: { ...ev(eventId), user_id: userId } }),
    // The DRY RUN is gated too (ticket 16 Q7) -- same endpoint, same query param.
    publish: (scope, { dryRun = false, eventId } = {}) =>
      request('POST', '/rr/publish',
              { gated: true, body: { ...ev(eventId), scope, dry_run: dryRun } }),

    // --- the one legacy endpoint this app calls -----------------------------
    /**
     * The editable roster counter (`58 / [ 60 ]`), ticket 30 Q2.
     *
     * **`announcement_notes: null` is load-bearing and must not be dropped.**
     * `UpdateEventRequest` declares it `Optional[str] = ''`, not `None`, and
     * `event_service.py` writes it whenever it `is not None` -- so **omitting
     * the field blanks the club's announcement notes.** No endpoint returns the
     * current value (`/events/all` responds with `OpenEventResponse`, which omits it),
     * so the client cannot round-trip it either. Sending an explicit `null` is what
     * makes `is not None` false and leaves the column alone. No server change needed.
     *
     * `status` is deliberately NOT sent. `UpdateEventRequest` accepts it, and
     * surfacing it here would hand the client a way to reopen a CLOSED event and undo
     * ticket 15's freeze -- where `POST /rr/draw` closing the event IS "Lock Out
     * Changes".
     *
     * Refuses with 409 ROSTER_FULL rather than lowering the cap below the people
     * already seated -- the port's ninth modification to existing behaviour. Note its
     * `max_capacity` extra is **the value you asked for**, while /roster/add's and
     * /roster/promote's is the event's current cap.
     */
    setMaxCapacity: (eventId, maxCapacity) =>
      request('POST', '/events/update',
              { body: { event_id: eventId, max_capacity: maxCapacity, announcement_notes: null } }),

    /**
     * The member edit form, ticket 30 Q16.
     *
     * `PUT /player/{id}` shallow-merges `details`, which is where `age_status` lives --
     * session 4 put it on `users.details["age_status"]` rather than on a column, so
     * **the edit form needs no server change**. It sits beside `initial_rating` and
     * `rating_survey`, which are already there.
     *
     * **Two fields the request model accepts and this function will not send.**
     * `UpdatePlayerRequest` declares `role` and `is_active` as well, and the proxy
     * allowlists this route:
     *
     * - **`role`** is what the three-request bypass writes (13 Q2b). Not ours to send.
     * - **`is_active`** is ticket 31's soft delete. `undeleteMember` below is the one thing
     *   here that writes it, so saving the form can never restore or delete anyone.
     *
     * **`token` was the third, until F30 shipped 2026-09-10.** It is the member's
     * six-digit PIN and it is now sent -- but only ever *written*, never read back:
     * ticket 13 dropped `token` from `PlayerDbSearchResponse` and from `to_dict`'s
     * 'all' list, so no cached member row carries one and the form has nothing to
     * display. **Blank therefore means unchanged**, which is why `token` is guarded on
     * emptiness rather than on the `!= null` the other five use -- `''` would blank a
     * credential the operator never saw.
     *
     * Why it had to ship: `POST /rr/login` refuses `token == "123456"`
     * (`bttc_api/helpers/auth_helper.py`), and that is the default written for
     * every member who signs up without supplying one *and* for every walk-in the desk
     * creates, so a member promoted to director after cutover could not sign in and the
     * desk had no way to fix it.
     *
     * **An unusable PIN throws before anything is sent**, at `status: 0`, the same
     * shape as the offline arm below. The Roster tab disables Save on the same rule and
     * shows the same sentence, so this arm is a second lock rather than the UX: a bug
     * in the tab must not be able to write a PIN that provably cannot sign in. The two
     * refusals are `123456` itself and a leading zero -- see `member-form.js`'s
     * `pinProblem`, which owns both and explains the `Optional[int]` coercion behind
     * the second.
     *
     * `model_config = ConfigDict(extra="forbid")`, so an unknown key is a 422 rather
     * than a silent no-op -- which is why the caller passes a fixed shape and not a
     * spread. `phone_number` is coerced to `int` server-side and must be ten digits.
     */
    // `async` where its eight siblings are not, and only for the PIN: a bare `throw` in a
    // sync arrow escapes the call rather than the promise, so a caller holding `.catch()`
    // would miss it entirely. `request` already rejects rather than throws; this matches.
    updateMember: async (userId, { firstName, lastName, phoneNumber, email, latestRating, ageStatus, token }) => {
      const body = {};
      if (firstName != null) body.first_name = firstName;
      if (lastName != null) body.last_name = lastName;
      if (phoneNumber != null) body.phone_number = String(phoneNumber).replace(/\D/g, '');
      if (email != null) body.email = email;
      if (latestRating != null) body.latest_rating = latestRating;
      // Shallow-merged, so this does not disturb initial_rating or rating_survey.
      if (ageStatus != null) body.details = { age_status: ageStatus };
      const pin = String(token ?? '').trim();
      if (pin !== '') {
        const problem = pinProblem(pin);
        if (problem) throw new ApiError({ status: 0, code: null, detail: problem });
        body.token = pin;
      }
      return request('PUT', '/player/' + userId, { body });
    },

    /** Restore a deleted member (ticket 31 Q4). */
    undeleteMember: (userId) =>
      request('PUT', '/player/' + userId, { body: { is_active: true } }),

    /** Exposed for the unload path, which needs the URL and headers without a promise. */
    _describeRelease: (eventId) => ({
      url: baseUrl + '/rr/lock/release',
      headers: { 'Content-Type': 'application/json', [AUTH_HEADER]: getToken() || '' },
      body: JSON.stringify({ ...ev(eventId), session_id: getSessionId() }),
    }),
  };
}
