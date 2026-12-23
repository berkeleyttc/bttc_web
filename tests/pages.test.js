const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./page');

// Every page but the archives, which are never edited, and draw-brackets/, which the
// scoring program overwrites every week.
const findPages = (folder) => fs.readdirSync(path.join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(folder, entry.name);
  if (entry.isDirectory()) return ['results', 'old', 'draw-brackets', 'node_modules', '.git', '.netlify'].includes(file) ? [] : findPages(file);
  return file.endsWith('.html') ? [file] : [];
});
const PAGES = findPages('').filter((file) => !file.startsWith('google')).map((file) => ({ file, html: fs.readFileSync(path.join(ROOT, file), 'utf8') }));
const pagesWith = (pattern) => PAGES.filter(({ html }) => pattern.test(html)).map(({ file }) => file);

test('no page loads the discontinued ga.js', () => {
  assert.deepEqual(pagesWith(/ga\.js|_gaq/), []);
});

test('coaching videos load only when played, and show a picture until then', () => {
  const { html } = PAGES.find(({ file }) => file === 'coaching.html');
  const videos = html.match(/<video[^>]*>/g);
  assert.equal(videos.length, 3);
  for (const video of videos) {
    assert.match(video, /preload="none"/);
    const poster = video.match(/poster="([^"]+)"/)[1];
    assert.ok(fs.statSync(path.join(ROOT, poster)).size < 100_000, poster);
  }
});

test('visitors can zoom in on every page', () => {
  assert.ok(PAGES.length > 15);
  assert.deepEqual(pagesWith(/maximum-scale|user-scalable/), []);
  assert.deepEqual(PAGES.filter(({ html }) => !/<meta (name="viewport"|http-equiv="refresh")/.test(html)).map(({ file }) => file), []);
});

test('titles and the venue name are right', () => {
  assert.deepEqual(pagesWith(/<title>[^<]*Vue/), []);
  assert.deepEqual(pagesWith(/James Kenny\b/), []);
  assert.ok(pagesWith(/James Kenney\b/).includes('draw-brackets-templates/index-asleep.html'));
});

test('the narrow-screen layout of the results is not used on paper, where groups would be cut off', () => {
  const css = fs.readFileSync(path.join(ROOT, 'css/_results-rr.css'), 'utf8');
  const rules = css.match(/@media[^{]*max-width[^{]*/g);
  assert.ok(rules.length);
  for (const rule of rules) assert.match(rule, /^@media screen and/);
});
