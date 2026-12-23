const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadPage, ROOT } = require('./page');

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const APPS = ['registration/registration.js', 'signup/signup.js', 'roster/roster.js', 'admin/admin.js', 'admin/audit.js', 'admin/events.js', 'admin/shell.js'];

test('dialogs are real dialogs: named, and closed with Escape', () => {
  for (const [file, count] of [['registration/registration.js', 2], ['signup/signup.js', 1]]) {
    const source = read(file);
    assert.doesNotMatch(source, /<div[^>]*class="dialog-overlay"/, file);
    const dialogs = source.match(/<dialog\s[^>]*>/g);
    assert.equal(dialogs?.length, count, file);
    for (const dialog of dialogs) {
      assert.match(dialog, /v-modal/);
      assert.match(dialog, /@keydown\.esc\.prevent="handleClose"/);
      assert.ok(source.includes(`id="${dialog.match(/aria-labelledby="([^"]+)"/)[1]}"`));
    }
    assert.match(source, /app\.directive\('modal', modalDirective\)/);
  }
});

test('a dialog takes the focus back when the focused button goes away', () => {
  const page = loadPage(['env.js', 'js/bttc-utils.js']);
  const modal = page.component('modalDirective');
  const calls = [];
  const close = { focus: () => calls.push('focus Close') };
  const field = {};
  const el = {
    showModal: () => calls.push('open'), close: () => calls.push('close'),
    contains: (node) => node === el || node === field, querySelector: () => close, focus: () => {}
  };
  modal.mounted(el);
  page.context.document.activeElement = field;
  modal.updated(el);
  assert.deepEqual(calls, ['open'], 'typing in a field is not interrupted');
  page.context.document.activeElement = page.context.document.body;
  modal.updated(el);
  modal.beforeUnmount(el);
  assert.deepEqual(calls, ['open', 'focus Close', 'close']);
});

test('tables are sorted with buttons, and say how they are sorted', async () => {
  for (const [file, count] of [['roster/roster.js', 4], ['admin/admin.js', 5]]) {
    const source = read(file);
    assert.doesNotMatch(source, /<(th|div|span|td)\b[^>]*@click="(sortBy|selectPlayer)/, file);
    assert.equal(source.match(/<th [^>]*:aria-sort="getAriaSort\('\w+'\)">\s*<button type="button"/g)?.length, count, file);
  }
  assert.doesNotMatch(read('signup/signup.js'), /<div[^>]*@click="selectPlayer/);

  const page = loadPage(['env.js', 'js/bttc-utils.js', 'roster/roster.js']);
  const app = await page.setup('RosterApp');
  app.sortBy('rating');
  const first = app.getAriaSort('rating');
  app.sortBy('rating');
  assert.deepEqual([first, app.getAriaSort('rating')].sort(), ['ascending', 'descending']);
  assert.equal(app.getAriaSort('full_name'), 'none');
});

test('every form field has a label', () => {
  for (const file of APPS) {
    const source = read(file).replace(/<label\b[^>]*>(?:(?!<\/label>)[\s\S])*<input[\s\S]*?<\/label>/g, '');
    for (const field of source.match(/<(input|select|textarea)\b(?:"[^"]*"|[^>"])*>/g) || []) {
      const id = field.match(/\sid="([^"]+)"/)?.[1];
      assert.ok(/aria-label=/.test(field) || (id && source.includes(`for="${id}"`)), `${file}: ${field}`);
    }
  }
});

test('every picture has a description', () => {
  for (const file of ['index.html', 'about.html', 'coaching.html', 'draw-brackets/index.html', 'draw-brackets-templates/index-asleep.html']) {
    for (const image of read(file).match(/<img\b[^>]*>/g) || []) assert.match(image, /\salt="/, `${file}: ${image}`);
  }
});

test('links stand out enough from their background, and keyboard focus is visible', () => {
  const luminance = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
    return (light + 0.05) / (dark + 0.05);
  };
  const css = read('css/style.css');
  const link = css.match(/^a \{ color: (#\w{6}); \}/m)[1];
  for (const background of ['#ebe9e4', '#ffc8c8', '#ffffff']) assert.ok(contrast(link, background) >= 4.5, `${link} on ${background}`);
  const [, background, color] = css.match(/^\.results a \{.*background-color: (#\w{6}); color: (#\w{6})/m);
  assert.ok(contrast(color, background) >= 4.5, `${color} on ${background}`);
  assert.doesNotMatch(css, /#607890/, 'visited links must not fall back to a paler colour');
  assert.match(css, /^:focus-visible \{ outline: 3px solid/m);
});
