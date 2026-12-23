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
