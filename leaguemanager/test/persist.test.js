/**
 * The draft round-trip -- the test `test/README.md` has been naming as owed.
 *
 *   "**The draft round-trip** (ticket 23 Q17) -- serialise the uncommitted draw to
 *    `bttc_lm_draw_v1_<event_id>`, restore it, re-verify. There is no `store.js` yet.
 *    It belongs to the session that writes it."
 *
 * This is that session. The failure it guards against is measured rather than
 * imagined: an accidental F5 at 7:20pm, after the operator has hand-moved six players
 * between groups, used to lose the whole draw silently, and the recovery is rebuilding
 * it by hand while sixty-five people wait.
 *
 * It also pins the `sessionStorage` inventory at four keys, which is the ticket 04
 * failure mode -- `bttc_roster_cache`, one key, two apps, two disagreeing shapes -- as
 * a test rather than as a comment.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  KEYS, DRAFT_VERSION, draftKey, drawKey,
  readDraft, writeDraft, hasStoredScores,
  readDraw, writeDraw, clearDraw, drawDraftIsLive, drawDraftHasWork, draftsToRestore,
  sessionId, newSessionId, holdSessionId, readAuth, writeAuth, clearAuth, operatorFromToken,
} from '../persist.js';

/** A `sessionStorage` stand-in. The same methods, no browser. */
function fakeStorage(seed = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
    keys: () => [...map.keys()],
    raw: map,
  };
}

/** One that refuses every write, the way Safari does in private mode. */
function hostileStorage() {
  return {
    getItem: () => { throw new Error('SecurityError'); },
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => { throw new Error('SecurityError'); },
    key: () => { throw new Error('SecurityError'); },
    get length() { throw new Error('SecurityError'); },
  };
}

const EVENT = 41;

describe('the uncommitted draw survives a reload — ticket 23 Q17', () => {
  const built = {
    spec: '6³, 6³, 6³, 6³, 6³, 6², 7³, 7³, 7³, 7³',
    sizes: [6, 6, 6, 6, 6, 7, 7, 7, 7, 7],
    tables: [3, 3, 3, 3, 3, 2, 3, 3, 3, 3],
    groups: [[812, 44, 907, 12, 655, 78], [301, 99, 1042, 6, 570, 233]],
    moves: [{ userId: 907, from: 1, to: 2 }, { userId: 570, from: 2, to: 1 }],
    solutionIndex: 1,
    tableCount: 20,
    customSpec: '6², (5, 5)³, 7²',
    promotionGap: 50,
    redrawing: true,
  };

  it('round-trips through the key byte for byte', () => {
    const s = fakeStorage();
    assert.equal(writeDraw(s, EVENT, built), true);
    const back = readDraw(s, EVENT);
    assert.deepEqual(back, built);
  });

  it('keeps the manual moves, which the groups alone cannot reconstruct', () => {
    // This is the half that costs the operator their evening. The groups are
    // recomputable from the roster and the solution; six hand-moves are not.
    const s = fakeStorage();
    writeDraw(s, EVENT, built);
    assert.deepEqual(readDraw(s, EVENT).moves, built.moves);
  });

  it('still reads a draft stored before the last three fields existed', () => {
    const s = fakeStorage({ [drawKey(EVENT)]: JSON.stringify({ v: DRAFT_VERSION, groups: [[1]] }) });
    const back = readDraw(s, EVENT);
    assert.equal(back.customSpec, null);
    assert.equal(back.promotionGap, null);
    assert.equal(back.redrawing, false);
  });

  it('reopens a committed draw only for a re-draw', () => {
    // The Draw List writes a draft with no operator edit, so a plain one must not unlock
    // a draw another operator has committed since.
    assert.equal(drawDraftIsLive(built, true), true);
    assert.equal(drawDraftIsLive({ ...built, redrawing: false }, true), false);
    assert.equal(drawDraftIsLive({ ...built, redrawing: false }, false), true);
    assert.equal(drawDraftIsLive({ ...built, groups: [] }, false), false);
    assert.equal(drawDraftIsLive(null, false), false);
  });

  it('is event-scoped, so last Friday’s draw cannot surface', () => {
    const s = fakeStorage();
    writeDraw(s, 40, built);
    assert.equal(readDraw(s, 41), null);
    assert.equal(drawKey(41), 'bttc_lm_draw_v1_41');
  });

  it('is versioned, so a shape change cannot be misread as this shape', () => {
    const s = fakeStorage();
    writeDraw(s, EVENT, built);
    const stored = JSON.parse(s.getItem(drawKey(EVENT)));
    assert.equal(stored.v, DRAFT_VERSION);
    s.setItem(drawKey(EVENT), JSON.stringify({ ...stored, v: 99 }));
    assert.equal(readDraw(s, EVENT), null);
  });

  it('survives a corrupt or truncated value rather than throwing', () => {
    const s = fakeStorage({ [drawKey(EVENT)]: '{"v":1,"groups":' });
    assert.equal(readDraw(s, EVENT), null);
  });

  it('is cleared by POST /rr/draw 200, and only then', () => {
    const s = fakeStorage();
    writeDraw(s, EVENT, built);
    clearDraw(s, EVENT);
    assert.equal(readDraw(s, EVENT), null);
  });
});

describe('the score draft — ticket 19 Q9', () => {
  const draft = {
    6: { '1_2': { a: '3', b: '1' }, '1_3': { a: '0', b: '0' }, '2_3': { a: 'D', b: 'D' } },
    7: { '1_2': { a: '3', b: '' } },
  };

  it('round-trips the { group: { loSeed_hiSeed: {a,b} } } shape', () => {
    const s = fakeStorage();
    const seats = { 6: { 1: 30, 2: 20, 3: 10 }, 7: { 1: 40, 2: 50 } };
    const saved = { 6: { '1_2': { a: '3', b: '0' } }, 7: {} };
    writeDraft(s, EVENT, draft, { seats, saved });
    assert.deepEqual(readDraft(s, EVENT), { scores: draft, seats, saved });
  });

  it('still reads a draft stored without its seats or the saved scores', () => {
    const s = fakeStorage();
    s.setItem(draftKey(EVENT), JSON.stringify({ v: DRAFT_VERSION, groups: draft }));
    assert.deepEqual(readDraft(s, EVENT), { scores: draft, seats: {}, saved: {} });
  });

  it('preserves all four did-not-happen spellings distinctly', () => {
    // Ticket 19 Q4's whole reason for overturning ticket 11's "no row at all":
    // a D–D must come back as D–D, not as 0–0.
    const s = fakeStorage();
    const spellings = { 9: {
      '1_2': { a: '0', b: '0' }, '1_3': { a: '0', b: 'D' },
      '2_3': { a: 'D', b: '0' }, '1_4': { a: 'D', b: 'D' },
    } };
    writeDraft(s, EVENT, spellings);
    assert.deepEqual(readDraft(s, EVENT).scores, spellings);
  });

  it('removes the key when nothing is unsent', () => {
    const s = fakeStorage();
    writeDraft(s, EVENT, draft);
    assert.equal(writeDraft(s, EVENT, {}), true);
    assert.equal(s.getItem(draftKey(EVENT)), null);
  });

  it('uses a different key from the draw draft', () => {
    // One key holding two shapes is the bttc_roster_cache failure ticket 04 measured.
    assert.notEqual(draftKey(EVENT), drawKey(EVENT));
  });
});

describe('unsent scores in storage, before the event is known', () => {
  const groups = { 3: { '1_2': { a: '3', b: '' } } };

  it('finds a draft of any event, among the other keys', () => {
    for (const eventId of [EVENT, 7]) {
      const s = fakeStorage();
      writeAuth(s, 'tok', 1);
      writeDraw(s, EVENT, { groups: [[1, 2]] });
      writeDraft(s, eventId, groups);
      sessionId(s, () => 'id');
      assert.equal(hasStoredScores(s), true);
    }
  });

  it('is false with nothing stored, or only a draw or a sign-in', () => {
    const draw = fakeStorage();
    writeDraw(draw, EVENT, { groups: [[1, 2]], moves: [{ userId: 1, to: 2 }] });
    const signIn = fakeStorage();
    writeAuth(signIn, 'tok', 1);
    sessionId(signIn, () => 'id');
    for (const s of [fakeStorage(), draw, signIn]) assert.equal(hasStoredScores(s), false);
  });

  it('is false for a draft that would restore nothing', () => {
    for (const stored of [
      JSON.stringify({ v: DRAFT_VERSION, groups: {} }),
      JSON.stringify({ v: DRAFT_VERSION, groups: null }),
      JSON.stringify({ v: DRAFT_VERSION }),
      JSON.stringify({ v: 99, groups }),
      '{"v":1,"groups":',
      'null',
    ]) {
      assert.equal(hasStoredScores(fakeStorage({ [draftKey(EVENT)]: stored })), false, stored);
    }
  });

  it('is false when storage refuses', () => {
    assert.equal(hasStoredScores(hostileStorage()), false);
  });
});

describe('which drafts a session read restores', () => {
  const stored = () => {
    const s = fakeStorage();
    writeDraft(s, EVENT, { 3: { '1_2': { a: '3', b: '' } } });
    writeDraw(s, EVENT, { groups: [[1, 2]], moves: [{ userId: 1, to: 2 }] });
    return s;
  };

  it('restores both on the first load', () => {
    const got = draftsToRestore(stored(), { loaded: false, eventId: null }, EVENT);
    assert.deepEqual(got.scores, { 3: { '1_2': { a: '3', b: '' } } });
    assert.deepEqual(got.draw.moves, [{ userId: 1, to: 2 }]);
  });

  it('leaves the live drafts alone when the same event is read again', () => {
    // A granted takeover re-runs the cold load; what is on screen is newer than storage.
    assert.equal(draftsToRestore(stored(), { loaded: true, eventId: EVENT }, EVENT), null);
  });

  it('swaps to the new event’s drafts when the event changes', () => {
    assert.deepEqual(draftsToRestore(stored(), { loaded: true, eventId: EVENT }, 42),
      { scores: {}, seats: {}, saved: {}, draw: null });
    assert.deepEqual(draftsToRestore(stored(), { loaded: true, eventId: EVENT }, null),
      { scores: {}, seats: {}, saved: {}, draw: null });
  });
});

describe('the sessionStorage inventory is four keys, and none is admin’s', () => {
  it('never names a bttc_admin_*, bttc_roster_cache or bttc_event_metadata key', () => {
    // Same origin, different identity systems (ticket 13, ticket 23 Q15). One app's
    // stale session must not appear to authenticate the other.
    const all = [...Object.values(KEYS), draftKey(EVENT), drawKey(EVENT)];
    for (const k of all) {
      assert.ok(k.startsWith('bttc_lm_'), k + ' is outside this app’s namespace');
      assert.ok(!k.startsWith('bttc_admin_'), k + ' collides with admin/');
      assert.notEqual(k, 'bttc_roster_cache');
      assert.notEqual(k, 'bttc_event_metadata');
    }
  });

  it('is exactly the four the ticket lists', () => {
    assert.deepEqual(Object.values(KEYS).sort(),
      ['bttc_lm_auth', 'bttc_lm_expires', 'bttc_lm_session_id', 'bttc_lm_token']);
  });
});

describe('the per-tab lease identity — ticket 14 Q6', () => {
  it('is generated once and reused, so a reload keeps the same lease', () => {
    const s = fakeStorage();
    let n = 0;
    const rnd = () => 'id-' + (++n);
    assert.equal(sessionId(s, rnd), 'id-1');
    assert.equal(sessionId(s, rnd), 'id-1');
    assert.equal(n, 1);
  });

  it('differs between tabs, which is what makes a second tab a real challenger', () => {
    // If user_id were the whole key, both tabs would believe they held the lease,
    // neither would ever be prompted, and they would clobber each other freely.
    let n = 0;
    const rnd = () => 'id-' + (++n);
    assert.notEqual(sessionId(fakeStorage(), rnd), sessionId(fakeStorage(), rnd));
  });

  it('still yields an id when storage refuses — in memory, for this page', () => {
    assert.equal(sessionId(hostileStorage(), () => 'fallback'), 'fallback');
  });
});

/** `navigator.locks`, as much of it as is used: exclusive, and in turn. */
function fakeLocks() {
  const queues = new Map();
  return {
    request(name, { signal }, held) {
      const before = queues.get(name) || Promise.resolve();
      const aborted = new Promise((_, no) => {
        signal.addEventListener('abort', () => no(new Error('AbortError')));
      });
      const mine = Promise.race([before, aborted]).then(() => held());
      queues.set(name, Promise.all([before, mine.catch(() => {})]));
      return mine;
    },
  };
}

describe('one id, one tab — "Duplicate tab" copies sessionStorage', () => {
  it('refuses an id that another tab holds', async () => {
    const locks = fakeLocks();
    assert.equal(typeof await holdSessionId(locks, 'a', 20), 'function');
    assert.equal(await holdSessionId(locks, 'a', 20), null);
    assert.equal(typeof await holdSessionId(locks, 'b', 20), 'function');
  });

  it('waits for the page before a reload to let go, so the tab keeps its id', async () => {
    const locks = fakeLocks();
    const letGo = await holdSessionId(locks, 'a', 1000);
    setTimeout(letGo, 20);
    assert.equal(typeof await holdSessionId(locks, 'a', 1000), 'function');
  });

  it('keeps the id where the browser has no locks, or refuses them', async () => {
    const refuses = { request: () => { throw new Error('SecurityError'); } };
    assert.equal(typeof await holdSessionId(undefined, 'a'), 'function');
    assert.equal(typeof await holdSessionId(refuses, 'a'), 'function');
  });

  it('stores the new id, and leaves the copied drafts', () => {
    const s = fakeStorage({ [KEYS.SESSION_ID]: 'copied', [draftKey(EVENT)]: 'draft' });
    assert.equal(newSessionId(s, () => 'new'), 'new');
    assert.equal(sessionId(s, () => 'other'), 'new');
    assert.equal(s.getItem(draftKey(EVENT)), 'draft');
  });
});

describe('the cold gate’s credentials — ticket 23 Q15', () => {
  it('round-trips a live token', () => {
    const s = fakeStorage();
    const soon = Math.floor(Date.now() / 1000) + 3600;
    writeAuth(s, 'tok', soon);
    assert.deepEqual(readAuth(s), { token: 'tok', expiresAt: soon });
  });

  it('treats expiry as no session — expires_at is EPOCH SECONDS, not milliseconds', () => {
    // POST /rr/login returns unix seconds; admin/shell.js stores Date.now()
    // milliseconds. Reading one as the other makes a 12h token look ~50,000 years
    // fresh, which is the kind of mistake two apps on one origin invite.
    const s = fakeStorage();
    writeAuth(s, 'tok', Math.floor(Date.now() / 1000) - 1);
    assert.equal(readAuth(s), null);
  });

  it('requires all three keys, so a half-cleared session does not authenticate', () => {
    const s = fakeStorage();
    writeAuth(s, 'tok', Math.floor(Date.now() / 1000) + 3600);
    s.removeItem(KEYS.EXPIRES);
    assert.equal(readAuth(s), null);
  });

  it('clears the credentials and LEAVES BOTH DRAFTS — a re-auth is not a discard', () => {
    // This is what makes ticket 13's "without discarding unsaved client state" true
    // rather than aspirational.
    const s = fakeStorage();
    writeAuth(s, 'tok', Math.floor(Date.now() / 1000) + 3600);
    writeDraft(s, EVENT, { 6: { '1_2': { a: '3', b: '1' } } });
    writeDraw(s, EVENT, { groups: [[1, 2]] });
    clearAuth(s);
    assert.equal(readAuth(s), null);
    assert.deepEqual(readDraft(s, EVENT).scores, { 6: { '1_2': { a: '3', b: '1' } } });
    assert.ok(readDraw(s, EVENT));
  });

  it('reports a refused write rather than pretending it landed', () => {
    assert.equal(writeAuth(hostileStorage(), 'tok', 1), false);
    assert.equal(readAuth(hostileStorage()), null);
  });
});

describe('who the operator is, on a WARM boot — the reload that armed the takeover nag', () => {
  /** `base64url(JSON).signature`, unpadded — `helpers/auth_helper.py:198-223`. */
  function mint(claims, signature = 'not-checked-here') {
    const b64 = Buffer.from(JSON.stringify(claims)).toString('base64url');
    return b64 + '.' + signature;
  }

  it('recovers the user_id a reload used to throw away', () => {
    /**
     * `lock.userId` was assigned in exactly ONE place — `POST /rr/login`'s response,
     * inside `signIn()` — and a warm boot never calls it. So after any reload the app
     * compared every lease holder against `null`, decided it was not the holder, and
     * went read-only for the life of the tab *while holding the lease server-side*:
     * the operator's own name in the lease banner, every control disabled, and a
     * Take over button that took the lease from himself and changed nothing.
     */
    const claims = operatorFromToken(mint({ user_id: 812, role: 'director', exp: 1e10 }));
    assert.equal(claims.user_id, 812);
    assert.equal(claims.role, 'director');
  });

  it('survives base64url’s two substituted characters and its missing padding', () => {
    // `-` and `_` for `+` and `/`, and the server rstrips `=`. A decoder that forgot
    // either would fail on a minority of tokens only — the worst kind of intermittent.
    for (let uid = 1; uid < 400; uid += 1) {
      const token = mint({ user_id: uid, role: 'director', exp: 1e10 });
      assert.equal(operatorFromToken(token).user_id, uid, token);
    }
  });

  it('is null rather than throwing for anything that is not a token', () => {
    for (const bad of [null, undefined, '', 'nodot', '!!!.sig', 'e30.sig']) {
      assert.equal(operatorFromToken(bad), null, JSON.stringify(bad));
    }
  });

  it('does NOT verify the signature, and that is the point', () => {
    // Verification is the server's, on every request. This reads only which user the
    // token already claims to be, to compare against a holder the server reported.
    // Per ADR 0005 the lease is attribution, not access control.
    const claims = operatorFromToken(mint({ user_id: 7, role: 'director', exp: 1 }, 'x'));
    assert.equal(claims.user_id, 7, 'an expired, unsigned token still names its user');
  });
});

describe('which draw drafts the lease banner calls unsaved work', () => {
  const untouched = {
    groups: [[1, 2, 3]], moves: [], solutionIndex: 0, customSpec: null,
    tableCount: 20, promotionGap: 150, redrawing: false,
  };
  const has = (change, { committed = false, settings = null } = {}) =>
    drawDraftHasWork({ ...untouched, ...change }, committed, settings);

  it('is not the draft the Draw List writes by being opened', () => {
    assert.equal(has({}), false);
    assert.equal(has({}, { settings: { table_count: null, promotion_gap: null } }), false);
    assert.equal(has({ tableCount: 18, promotionGap: 0 },
      { settings: { table_count: 18, promotion_gap: 0 } }), false);
  });

  it('is anything the operator did to it', () => {
    for (const change of [
      { moves: [{ userId: 1, to: 2 }] },
      { solutionIndex: 1 },
      { customSpec: '6², 6²' },
      { tableCount: 18 },
      { tableCount: '' },
      { promotionGap: 100 },
    ]) {
      assert.equal(has(change), true, JSON.stringify(change));
    }
    assert.equal(has({}, { settings: { table_count: 18, promotion_gap: 150 } }), true);
  });

  it('is any re-draw, and never a plain draft once a draw is committed', () => {
    assert.equal(has({ redrawing: true }, { committed: true }), true);
    assert.equal(has({ moves: [{ userId: 1, to: 2 }] }, { committed: true }), false);
    assert.equal(drawDraftHasWork(null, false, null), false);
  });
});

describe('a browser that keeps nothing', () => {
  it('says the draft was not kept, and does not throw', () => {
    const storage = hostileStorage();
    const groups = { 1: { '1_2': { a: '3', b: '0' } } };
    assert.equal(writeDraft(storage, EVENT, groups), false);
    assert.equal(writeDraw(storage, EVENT, { groups: [[1, 2]] }), false);
    assert.doesNotThrow(() => clearDraw(storage, EVENT));
    assert.doesNotThrow(() => writeDraft(storage, EVENT, {}));
  });
});

describe('a stored draft with its parts missing', () => {
  it('a score draft with no groups restores no scores', () => {
    const storage = fakeStorage({ [draftKey(EVENT)]: JSON.stringify({ v: DRAFT_VERSION, groups: null }) });
    assert.deepEqual(readDraft(storage, EVENT), { scores: {}, seats: {}, saved: {} });
  });

  it('a draw written without groups comes back as a draft that is not live', () => {
    const storage = fakeStorage();
    assert.equal(writeDraw(storage, EVENT, { spec: '6³' }), true);
    const back = readDraw(storage, EVENT);
    assert.deepEqual(back.groups, []);
    assert.equal(drawDraftIsLive(back, false), false);
  });
});
