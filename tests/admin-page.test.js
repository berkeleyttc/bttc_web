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
