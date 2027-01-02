/**
 * `publish.js` -- the half of publishing that is a decision rather than a request.
 *
 * These rules were unreachable by `node --test` until `Publish brackets` moved to the
 * Draw List tab. They lived inside `tabs/finalize.js`, which imports `store.js`, which
 * reaches `window.Vue` -- the line `test/README.md` draws. Two tabs now depend on them
 * agreeing, so they were extracted to a pure module, and extracting them is what made them
 * testable. The tests exist for that reason and not for coverage.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SCOPE_LABEL, BUTTON_LABEL, SCOPE_NAME,
  linksFor, tagClass, outcomeOf, isTakenDown, clearsBracketsStale, bracketsNotice,
  skippedNote, publishTime, appliedText, logRow, instant,
} from '../publish.js';

describe('outcomeOf -- NO_CHANGES at 200 is a success, not a failure', () => {
  it('tags a NO_CHANGES body `No changes`, never `Failed`', () => {
    const out = outcomeOf({ code: 'NO_CHANGES', published_at: '2026-08-29T19:42:00Z' }, false);
    assert.equal(out.tag, 'No changes');
  });

  it('still says `No changes` under a dry run -- nothing differed either way', () => {
    assert.equal(outcomeOf({ code: 'NO_CHANGES' }, true).tag, 'No changes');
  });

  it('tags a real publish `Committed`', () => {
    const out = outcomeOf({ code: null, commit_sha: 'a1b2c3d4e5f6' }, false);
    assert.equal(out.tag, 'Committed');
    assert.equal(out.dryRun, false);
  });

  it('tags a withheld ref update `Dry run`', () => {
    const out = outcomeOf({ code: null, commit_sha: 'a1b2c3d4e5f6' }, true);
    assert.equal(out.tag, 'Dry run');
    assert.equal(out.dryRun, true);
  });

  it('carries the body through untouched, since the row reads sha and times off it', () => {
    const body = { code: null, commit_sha: 'abc', files_written: ['x'] };
    assert.equal(outcomeOf(body, false).record, body);
  });
});

describe('linksFor -- emitted in the SERVED form, so the operator does not eat a 301', () => {
  it('lowercases and strips .html from the session page', () => {
    const links = linksFor('results', {
      files_written: ['results/RR_Results_2026May29.html', 'results/index.json'],
    });
    const page = links.find((l) => l.label === 'session page');
    assert.equal(page.href, '/results/rr_results_2026may29');
  });

  it('emits three links for results, because one commit has three visible outcomes', () => {
    const links = linksFor('results', { files_written: ['results/RR_Results_2026May29.html'] });
    assert.deepEqual(links.map((l) => l.label), ['session page', 'index', 'brackets']);
  });

  it('omits the session page when the commit wrote none, keeping index and brackets', () => {
    const links = linksFor('results', { files_written: ['draw-brackets/index.html'] });
    assert.deepEqual(links.map((l) => l.label), ['index', 'brackets']);
  });

  it('gives brackets and sleep the one link they share', () => {
    for (const scope of ['brackets', 'sleep']) {
      assert.deepEqual(linksFor(scope, {}), [{ href: '/draw-brackets/', label: 'brackets' }]);
    }
  });

  it('survives a record with no files_written at all', () => {
    assert.deepEqual(linksFor('results', {}).map((l) => l.label), ['index', 'brackets']);
    assert.deepEqual(linksFor('results', null).map((l) => l.label), ['index', 'brackets']);
  });

  it('returns nothing for a scope it does not know', () => {
    assert.deepEqual(linksFor('nonsense', {}), []);
  });
});

/**
 * **Run against every shape the server actually emits, not just the one this file used to
 * build.** `rr_publish_service.py:557-568` writes the timestamp under two different keys:
 *
 *   persisted  `events.details["rr_publish"][scope]`   -> `{ at }`            (COLD LOAD)
 *   committed  `POST /rr/publish` 200                  -> `{ at, published_at }`
 *   dry run / NO_CHANGES  (`:508`, `:534`)             -> `{ published_at }`
 *
 * This describe previously built only the third and asserted `isTakenDown` on it, which is
 * the one shape that never survives an F5 -- `finalize.js:199` and `draw.js:626` store a
 * body into `session.rrPublish` only when the tag is `Committed`. The persisted shape was
 * therefore never exercised, and `isTakenDown` read `published_at` alone, so on every cold
 * load it saw `null` and returned `false`: a live link to a deleted page.
 */
const SHAPES = {
  'persisted (cold load)': (t) => ({ published_at: undefined, at: t }),
  'committed response': (t) => ({ at: t, published_at: t }),
  'dry run / NO_CHANGES response': (t) => ({ published_at: t }),
};

for (const [shapeName, at] of Object.entries(SHAPES)) {
  describe('isTakenDown -- ' + shapeName, () => {
    it('is false when brackets was never published', () => {
      assert.equal(isTakenDown({}), false);
      assert.equal(isTakenDown({ sleep: at('2026-08-29T22:58:00Z') }), false);
      assert.equal(isTakenDown(null), false);
    });

    it('is false when brackets is the most recent write to the page', () => {
      assert.equal(isTakenDown({
        brackets: at('2026-08-29T19:42:00Z'),
        sleep: at('2026-08-28T22:58:00Z'),
      }), false);
    });

    it('is true when a later sleep took the page down', () => {
      assert.equal(isTakenDown({
        brackets: at('2026-08-29T19:42:00Z'),
        sleep: at('2026-08-29T22:58:00Z'),
      }), true);
    });

    it('is true when a later results publish took the brackets down with it', () => {
      assert.equal(isTakenDown({
        brackets: at('2026-08-29T19:42:00Z'),
        results: at('2026-08-29T22:10:00Z'),
      }), true);
    });

    it('ignores a record with no timestamp rather than treating it as newest', () => {
      assert.equal(isTakenDown({
        brackets: at('2026-08-29T19:42:00Z'),
        sleep: { commit_sha: 'abc' },
      }), false);
    });
  });
}

describe('isTakenDown -- shapes mixed, which is the real cold-load-plus-one-publish case', () => {
  it('sees a persisted sleep as later than a live committed brackets body', () => {
    // The operator published brackets this session (response shape, both keys) and the
    // sleep record came off the cold load (persisted shape, `at` only).
    assert.equal(isTakenDown({
      brackets: { at: '2026-08-29T19:42:00Z', published_at: '2026-08-29T19:42:00Z' },
      sleep: { at: '2026-08-29T22:58:00Z' },
    }), true);
  });

  it('sees a persisted brackets as later than a persisted results', () => {
    assert.equal(isTakenDown({
      brackets: { at: '2026-08-29T22:58:00Z' },
      results: { at: '2026-08-29T19:42:00Z' },
    }), false);
  });

  // The regression itself, stated as one assertion so a revert names the defect.
  it('does not report a persisted brackets record as absent', () => {
    assert.equal(isTakenDown({
      brackets: { at: '2026-08-29T19:42:00Z' },
      sleep: { at: '2026-08-29T22:58:00Z' },
    }), true, 'a cold-load record keys its timestamp `at`, not `published_at`');
  });
});

describe('clearsBracketsStale -- F40, the flag must not outlive its own remedy', () => {
  it('clears on a real committed publish', () => {
    assert.equal(clearsBracketsStale(outcomeOf({ commit_sha: 'a'.repeat(40) }, false)), true);
  });

  it('clears on NO_CHANGES, the one case where the page is provably current', () => {
    assert.equal(clearsBracketsStale(outcomeOf({ code: 'NO_CHANGES' }, false)), true);
  });

  it('does NOT clear on a dry run', () => {
    assert.equal(clearsBracketsStale(outcomeOf({ commit_sha: 'a'.repeat(40) }, true)), false);
  });

  it('does NOT clear on a dry run that happens to find an identical tree', () => {
    // `outcomeOf` lets `isNoChanges` win over `dryRun`, so this is tagged `No changes`
    // while having changed nothing. Tag-only logic would clear the flag on a rehearsal,
    // and the server does not advance the record's `at` for it either.
    const out = outcomeOf({ code: 'NO_CHANGES' }, true);
    assert.equal(out.tag, 'No changes', 'precondition: the tag really is misleading here');
    assert.equal(clearsBracketsStale(out), false);
  });

  it('clears on nothing else', () => {
    assert.equal(clearsBracketsStale(null), false);
    assert.equal(clearsBracketsStale(undefined), false);
    assert.equal(clearsBracketsStale({ tag: 'Failed', dryRun: false }), false);
    assert.equal(clearsBracketsStale({ tag: 'Sending', dryRun: false }), false);
  });
});

describe('bracketsNotice -- the two bracket-page warnings never render together', () => {
  // Publish brackets, re-commit the draw, publish sleep or results: the server's
  // `bracketsStale` and the client's `Taken down` both hold, and until this rule the panel
  // printed both sentences -- "the published brackets show the earlier draw" beside "taken
  // down since". The first premise is false when the second holds: there is no page to be
  // wrong. One sentence carries both facts.
  it('merges into one notice when the page is gone AND the draw has moved', () => {
    assert.equal(bracketsNotice(true, { tag: 'Taken down' }), 'down-and-stale');
  });

  it('is `down` alone when the page is gone and the draw has not moved', () => {
    assert.equal(bracketsNotice(false, { tag: 'Taken down' }), 'down');
  });

  it('is `stale` alone under every other row, since the page is still up', () => {
    for (const tag of ['Committed', 'No changes', 'Sending', 'Dry run', 'Failed']) {
      assert.equal(bracketsNotice(true, { tag }), 'stale', tag);
    }
  });

  it('is `stale` with no row at all, which is the flag before the cold load fills rrPublish', () => {
    assert.equal(bracketsNotice(true, null), 'stale');
    assert.equal(bracketsNotice(true, undefined), 'stale');
  });

  it('is nothing when neither holds', () => {
    assert.equal(bracketsNotice(false, null), null);
    assert.equal(bracketsNotice(false, { tag: 'Committed' }), null);
    assert.equal(bracketsNotice(undefined, { tag: 'Committed' }), null);
  });

  it('reads the flag as a boolean, the way the template does', () => {
    assert.equal(bracketsNotice(1, { tag: 'Taken down' }), 'down-and-stale');
    assert.equal(bracketsNotice(0, { tag: 'Taken down' }), 'down');
  });
});

describe('the labels are one set, so the button and its log row use one word', () => {
  it('names every scope in all three maps', () => {
    for (const scope of ['brackets', 'results', 'sleep']) {
      assert.ok(SCOPE_LABEL[scope], scope + ' has no descriptive label');
      assert.ok(BUTTON_LABEL[scope], scope + ' has no button label');
      assert.ok(SCOPE_NAME[scope], scope + ' has no log-column name');
    }
  });

  it('never shows the operator the word `sleep`', () => {
    assert.equal(BUTTON_LABEL.sleep, 'Take down brackets');
    assert.doesNotMatch(SCOPE_LABEL.sleep, /sleep/i);
    assert.doesNotMatch(SCOPE_NAME.sleep, /sleep/i);
  });
});

describe('tagClass', () => {
  it('maps every tag the two tabs can produce', () => {
    for (const tag of ['Sending', 'Committed', 'No changes', 'Dry run', 'Taken down', 'Failed']) {
      assert.notEqual(tagClass(tag), 'tag', tag + ' fell through to the bare class');
    }
  });

  it('falls back rather than throwing on an unknown tag', () => {
    assert.equal(tagClass('whatever'), 'tag');
  });
});

describe('publish times -- two shapes of the same moment', () => {
  // Records written before the review carry no offset and are in the server's own time,
  // which is UTC. Newer ones carry the club's.
  it('compares instants, not strings', () => {
    // 19:05 at the club is 02:05 UTC the next day: as strings the old record looks later.
    assert.equal(isTakenDown({
      brackets: { at: '2026-08-29T02:05:00' }, sleep: { at: '2026-08-28T19:30:00-07:00' },
    }), true, 'the sleep came 25 minutes after');
    assert.equal(isTakenDown({
      brackets: { at: '2026-08-28T19:05:00-07:00' }, sleep: { at: '2026-08-29T01:00:00' },
    }), false, 'the sleep came an hour before');
  });

  it('prints one moment one way, in the reader’s own time', () => {
    const was = process.env.TZ;
    try {
      process.env.TZ = 'America/Los_Angeles';
      const said = (iso) => publishTime(iso).replace(/\u202f/g, ' ');
      assert.equal(said('2026-08-28T19:05:00-07:00'), 'Aug 28, 7:05 PM');
      assert.equal(said('2026-08-29T02:05:00'), 'Aug 28, 7:05 PM');
      assert.equal(said('2026-08-29T02:05:00Z'), 'Aug 28, 7:05 PM');
    } finally {
      if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
    }
  });

  it('is blank when there is none, and the raw text when it cannot be read', () => {
    assert.equal(publishTime(null), '');
    assert.equal(publishTime(undefined), '');
    assert.equal(publishTime('soon'), 'soon');
  });
});

describe('players the brackets index has no letter for', () => {
  it('names them, and says where they still are', () => {
    const one = skippedNote({ skipped_from_index: [{ user_id: 1, name: 'Given Éxample' }] });
    assert.match(one, /Given Éxample/);
    assert.match(one, /group page/);
    const two = skippedNote({ skipped_from_index: [
      { user_id: 1, name: 'Given Éxample' }, { user_id: 2, name: 'Given 3xample' }] });
    assert.match(two, /Given Éxample, Given 3xample/);
  });

  it('says nothing when nobody was skipped, or the record does not say', () => {
    assert.equal(skippedNote({ skipped_from_index: [] }), null);
    assert.equal(skippedNote({}), null);
    assert.equal(skippedNote(null), null);
  });
});

describe('appliedText -- a rating set by hand is kept, and named', () => {
  const applied = [{}, {}];

  it('names the players whose rating was kept', () => {
    assert.equal(
      appliedText({ applied, ratings_kept: [
        { user_id: 7, first_name: 'Ada', last_name: 'Alpha', rating: 1600 },
        { user_id: 8, first_name: 'Bo', last_name: 'Beta', rating: 1420 }] }),
      'Ratings applied for 2 players. Kept, because the rating was set by hand since: '
        + 'Ada Alpha (1600), Bo Beta (1420).');
    for (const body of [{ applied, ratings_kept: [] }, { applied }]) {
      assert.equal(appliedText(body), 'Ratings applied for 2 players.');
    }
  });

  it('names a rating corrected after the draw that was replaced', () => {
    const ann = { first_name: 'Ann', last_name: 'Able', rating: 1900, new_rating: 1648 };
    assert.equal(
      appliedText({ applied, ratings_kept: [], ratings_replaced: [ann] }),
      'Ratings applied for 2 players. Replaced a rating corrected after the draw: '
        + 'Ann Able (1900 → 1648). Correct it again if needed.');
    assert.equal(appliedText({ applied, ratings_replaced: [] }), 'Ratings applied for 2 players.');
  });
});

/**
 * `logRow` -- the derivation BOTH publish logs now share. F27a.
 *
 * It was written twice, in `tabs/draw.js` and `tabs/finalize.js`, and the divergence had
 * already shipped a bug: reading `published_at` alone blanked the time on every
 * cold-load record, because the PERSISTED shape carries only `at` while the POST response
 * carries both. These four cases pin the pairs that differed.
 */
describe('logRow -- one row derivation for both tabs', () => {
  const POSTED = {
    at: '2027-01-01T19:42:00Z',
    published_at: '2027-01-01T19:42:00Z',
    commit_sha: 'a1b2c3d4e5f6a7b8',
    compare_url: 'https://github.test/compare/abc',
    files_written: ['draw-brackets/index.html'],
    files_deleted: [],
  };

  it('reads `at` FIRST, so a persisted record still shows its time', () => {
    // The cold-load shape: `at` and nothing else. This is the bug that shipped.
    const row = logRow('brackets', { persisted: { at: '2027-01-01T19:42:00Z' } });
    assert.equal(row.tag, 'Committed');
    assert.equal(row.at, '2027-01-01T19:42:00Z');
  });

  it('carries `compare` on a dry run, and only there', () => {
    const dry = logRow('brackets', { live: { tag: 'Dry run', record: POSTED } });
    assert.equal(dry.tag, 'Dry run');
    assert.equal(dry.compare, 'https://github.test/compare/abc');
    assert.deepEqual(dry.links, [], 'a dry run moved no ref, so there is nothing to link');

    const committed = logRow('brackets', { live: { tag: 'Committed', record: POSTED } });
    assert.equal(committed.compare, undefined);
  });

  it('nulls the SHA on `No changes` -- there is no new commit to name', () => {
    const row = logRow('brackets', { live: { tag: 'No changes', record: POSTED } });
    assert.equal(row.tag, 'No changes');
    assert.equal(row.sha, null);
    assert.ok(row.links.length, 'the links stay: the site already serves the right content');
  });

  it('drops the links and the skipped note once the page is taken down', () => {
    const rec = { ...POSTED, skipped_from_index: [{ name: '1st Player' }] };
    const up = logRow('brackets', { persisted: rec });
    assert.ok(up.links.length);
    assert.ok(up.skipped, 'the A-Z note shows while the page is there');

    const down = logRow('brackets', { persisted: rec, takenDown: true });
    assert.equal(down.tag, 'Taken down');
    assert.deepEqual(down.links, [], 'the page was deleted, so the link would 404');
    assert.equal(down.skipped, null, 'and there is no page for the note to describe');
    assert.equal(down.sha, rec.commit_sha, 'but that commit did happen, so the SHA stays');
    assert.equal(down.at, rec.at, 'and so does its time');
  });

  it('lets `No changes` outrank a take-down: that publish proves the page is up', () => {
    const row = logRow('brackets', {
      live: { tag: 'No changes', record: POSTED }, takenDown: true,
    });
    assert.equal(row.tag, 'No changes');
    assert.ok(row.links.length);
  });

  it('keeps the `Taken down` tag string, which bracketsNotice reads', () => {
    const row = logRow('brackets', { persisted: POSTED, takenDown: true });
    assert.equal(bracketsNotice(false, row), 'down');
    assert.equal(bracketsNotice(true, row), 'down-and-stale');
  });

  it('answers Sending and Failed without touching a record', () => {
    assert.deepEqual(logRow('results', { sending: true }),
      { scope: 'results', tag: 'Sending', links: [], at: null, sha: null });

    const err = { text: 'GitHub refused.', code: 'REF_CONFLICT' };
    assert.deepEqual(logRow('results', { live: { tag: 'Failed', error: err } }),
      { scope: 'results', tag: 'Failed', error: err, links: [], at: null, sha: null });
  });

  it('is null when there is nothing live and nothing persisted', () => {
    assert.equal(logRow('brackets', {}), null);
    assert.equal(logRow('brackets'), null);
  });
});

/**
 * `instant` -- the zone rule `publishTime` and `clockTime` now share. F27f.
 *
 * A zoneless stamp read by `new Date(iso)` is taken as LOCAL, which in Berkeley is 7-8
 * hours off. `tabs/settings.js`'s `clockTime` did exactly that, and
 * `roster_updated_at` IS zoneless: the server builds it from
 * `func.max(Registration.updated_at)` and production is SQLite, which returns naive
 * datetimes. So "Roster last changed" showed hours ahead of the truth.
 */
describe('instant -- a zoneless stamp is UTC, not local', () => {
  it('reads a stamp with no offset as UTC', () => {
    assert.equal(instant('2027-01-01T19:42:00'), Date.parse('2027-01-01T19:42:00Z'));
  });

  it('agrees with the same stamp written with an explicit Z', () => {
    assert.equal(instant('2027-01-01T19:42:00'), instant('2027-01-01T19:42:00Z'));
  });

  it('leaves an explicit offset alone', () => {
    assert.equal(instant('2027-01-01T11:42:00-08:00'), Date.parse('2027-01-01T19:42:00Z'));
    assert.equal(instant('2027-01-01T11:42:00-0800'), Date.parse('2027-01-01T19:42:00Z'));
  });

  it('is null on nothing and on a stamp that does not parse', () => {
    assert.equal(instant(null), null);
    assert.equal(instant(''), null);
    assert.equal(instant('whenever'), null);
  });

  it('is what keeps a zoneless stamp from drifting by the local offset', () => {
    // The defect, stated as the difference it used to make.
    const iso = '2027-01-01T19:42:00';
    const asLocal = new Date(iso);
    const drift = asLocal.getTime() - instant(iso);
    // West of Greenwich `getTimezoneOffset()` is positive, so the local reading lands
    // LATER than the true instant -- which is why Berkeley saw the roster stamp ahead.
    assert.equal(drift, asLocal.getTimezoneOffset() * 60000);
    assert.equal(instant(iso), Date.parse(iso + 'Z'));
  });
});
