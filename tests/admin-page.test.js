const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPage } = require('./page');

const SCRIPTS = ['env.js', 'js/bttc-utils.js', 'admin/admin.js', 'admin/audit.js', 'admin/events.js', 'admin/shell.js'];

test('the approvals panel shows the event date', async () => {
  const page = loadPage(SCRIPTS, { fetch: () => ({ body: { roster: [], waitlist: [], capacity: { event_date: '2026-12-25', event_type: 'rr' } } }) });
  const panel = await page.setup('ApprovalsPanel');
  assert.equal(panel.formatEventDate(panel.eventDate.value), 'Friday, December 25, 2026');
  assert.equal(panel.eventType.value, 'rr');
});

test('before any event exists, the approvals panel says so instead of looking broken', async () => {
  const page = loadPage(SCRIPTS, { fetch: () => ({ status: 404, body: { detail: 'No event specified and no active RR event found' } }) });
  assert.equal((await page.setup('ApprovalsPanel')).error.value, 'There is no event yet. Open one in the Events tab.');
});

// The approvals panel with one player waiting and the given number of free spots
const openPanel = async (spots, promote = () => ({ body: { success: true } })) => {
  const page = loadPage(SCRIPTS, {
    fetch: ({ url }) => url.endsWith('/rr/waitlist/promote') ? promote() : {
      body: { roster: [], waitlist: [{ internal_user_id: 11, first_name: 'Ann', last_name: 'Able', position: 1 }], capacity: { spots_available: spots } }
    }
  });
  const panel = await page.setup('ApprovalsPanel');
  const promotions = () => page.requests.filter((r) => r.url.endsWith('/rr/waitlist/promote'));
  return { page, panel, promotions };
};

test('a waitlisted player can be promoted when a spot is free', async () => {
  const { page, panel, promotions } = await openPanel(1);
  assert.match(page.component('ApprovalsPanel').template, /@click="promotePlayer\(player\)"\s+:disabled="!canPromote"/);
  assert.equal(panel.canPromote.value, true);
  await Promise.all([panel.promotePlayer(panel.waitlist.value[0]), panel.promotePlayer(panel.waitlist.value[0])]);
  assert.equal(promotions().length, 1, 'a double click promotes once');
  assert.equal(promotions()[0].body.internal_user_id, 11);
  assert.match(panel.successMessage.value, /Ann Able/);
  assert.equal(page.requests.at(-1).url.includes('/rr/roster'), true, 'the list is refreshed');
});

test('nobody can be promoted onto a full roster', async () => {
  const { panel, promotions } = await openPanel(0);
  assert.equal(panel.canPromote.value, false);
  await panel.promotePlayer(panel.waitlist.value[0]);
  assert.equal(promotions().length, 0);
});

test('a failed promotion says why and keeps the list', async () => {
  const { panel } = await openPanel(1, () => ({ status: 400, body: { detail: 'No roster spot available.' } }));
  await panel.promotePlayer(panel.waitlist.value[0]);
  assert.match(panel.actionError.value, /No roster spot available/);
  assert.equal(panel.error.value, null);
  assert.equal(panel.waitlist.value.length, 1);
});

test('confirming a payment asks for player IDs and sends the right one', async () => {
  const page = loadPage(SCRIPTS, { fetch: () => ({ body: { roster: [{ internal_user_id: 11, full_name: 'Ann Able', status: 'pending' }] } }) });
  const panel = await page.setup('ApprovalsPanel');
  assert.match(page.requests[0].url, /\/rr\/roster\?include_id=true$/);
  await panel.confirmPlayer(panel.pendingPlayers.value[0]);
  const { url, method, body } = page.requests[1];
  assert.match(url, /\/rr\/registration\/confirm$/);
  assert.equal(method, 'POST');
  assert.equal(body.internal_user_id, 11);
});

const signIn = async (answer, offline = () => false) => {
  const page = loadPage(SCRIPTS, { fetch: () => { if (offline()) throw new TypeError('Failed to fetch'); return answer; } });
  const shell = await page.setup('AdminShell');
  Object.assign(shell.username, { value: 'test-admin' });
  Object.assign(shell.password, { value: 'test-password' });
  await shell.login();
  return { page, shell };
};
const SIGNED_IN = { body: { success: true, tabKey: 'tab-key', expiresAt: Date.now() + 60_000 } };
const sentKey = (page) => page.component('getFetchOptions')().headers?.['X-Admin-Session'];

test('signing in lets the panels send this tab\'s key, and signing out removes it, even offline', async () => {
  let offline = false;
  const { page, shell } = await signIn(SIGNED_IN, () => offline);
  assert.match(page.requests[0].url, /\/\.netlify\/functions\/admin-login$/);
  assert.equal(shell.isAuthenticated.value, true);
  assert.equal(sentKey(page), 'tab-key');

  offline = true;
  shell.logout();
  assert.equal(shell.isAuthenticated.value, false);
  assert.equal(sentKey(page), undefined);
  assert.equal(page.requests.at(-1).method, 'DELETE');
});

// Browsers restore a closed tab together with its sessionStorage (Cmd+Shift+T), so
// anything kept there would sign the next person in on a shared computer
test('nothing about the session is stored in the browser, so a reopened tab is signed out', async () => {
  const { page } = await signIn(SIGNED_IN);
  assert.equal(sentKey(page), 'tab-key');
  assert.deepEqual([...page.context.sessionStorage.keys(), ...page.context.localStorage.keys()], []);
});

test('leaving the page signs the admin out, so the Back button does not bring the panel back', async () => {
  const { page, shell } = await signIn(SIGNED_IN);
  page.context.dispatchEvent({ type: 'pagehide' });
  assert.equal(shell.isAuthenticated.value, false);
  assert.equal(sentKey(page), undefined);
});

test('a refused sign-in stays on the form', async () => {
  const { page, shell } = await signIn({ status: 401, body: { success: false, message: 'Invalid username or password.' } });
  assert.equal(shell.isAuthenticated.value, false);
  assert.equal(shell.loginError.value, 'Invalid username or password.');
  assert.equal(sentKey(page), undefined);
});

test('when the session ends, the sign-in form comes back', async () => {
  const { page, shell } = await signIn(SIGNED_IN);
  const refused = { ok: false, status: 401, json: async () => ({ code: 'ADMIN_LOGIN_REQUIRED', error: 'Please sign in as an admin.' }) };
  await assert.rejects(page.component('handleApiResponse')(refused));
  assert.equal(shell.isAuthenticated.value, false);
  assert.match(shell.loginError.value, /session has ended/);
});

test('the audit log names a promotion from the waitlist, and can show only those', async () => {
  const page = loadPage(SCRIPTS, { fetch: () => ({ body: { entries: [{ event_type: 'WAITLIST_PROMOTE', player_full_name: 'Ann Able' }] } }) });
  const panel = await page.setup('AuditPanel');
  assert.equal(panel.eventLabel('WAITLIST_PROMOTE'), 'Promoted');
  assert.match(panel.eventBadgeClass('WAITLIST_PROMOTE'), /event-badge-promote/);
  assert.match(page.component('AuditPanel').template, /@click="setFilter\('WAITLIST_PROMOTE'\)">Promotions</);
  await panel.setFilter('WAITLIST_PROMOTE');
  assert.match(page.requests.at(-1).url, /[?&]event_type=WAITLIST_PROMOTE(&|$)/);
});

test('an event is not opened without a waitlist priority rating, but zero may be chosen', async () => {
  const page = loadPage(SCRIPTS, { fetch: ({ url }) => ({ body: url.endsWith('/events/all') ? [] : { event_name: 'rr', event_date: '2098-01-03' } }) });
  const panel = await page.setup('EventsPanel');
  const opened = () => page.requests.filter((r) => r.url.endsWith('/events/open'));
  for (const wrong of ['', -1, 1950.5, 'abc']) {  // '' is what an emptied number box gives
    panel.error.value = null;
    panel.form.waitlist_priority_rating = wrong;
    await panel.openEvent();
    assert.equal(panel.error.value, 'Waitlist priority rating must be a whole number of zero or more.', String(wrong));
  }
  assert.equal(opened().length, 0);
  panel.form.waitlist_priority_rating = 0;
  await panel.openEvent();
  assert.equal(opened()[0].body.details.waitlist_priority_rating, 0);
});
