const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startFakeApi, loadFunction, request } = require('./helpers');

let fake;
before(async () => { fake = await startFakeApi(); });
after(() => fake.close());
beforeEach(() => { fake.requests.length = 0; });

const call = (method, route, options) =>
  loadFunction('api', { BTTC_API_URL: fake.url, BTTC_API_KEY: 'fake-key' })(request(method, `/.netlify/functions/api${route}`, options));

test('every request the stats pages make is passed on with the API key', async () => {
  const routes = [
    '/stats/players', '/stats/rating-distribution', '/stats/most-improved', '/stats/hall-of-fame', '/stats/tournament/955',
    ...['rating-history', 'match-stats', 'top-rated-win', 'matches', 'tournaments', 'vs/Kai%20Z', 'opponents',
      'performance-vs-rating-ranges', 'tournament-calendar'].map((part) => `/stats/player/Bunny%20Lee/${part}`)
  ];
  for (const route of routes) {
    assert.equal((await call('GET', route)).statusCode, 200, route);
  }
  assert.deepEqual(fake.requests.map((r) => r.url), routes);
  assert.ok(fake.requests.every((r) => r.headers['x-api-key'] === 'fake-key'));
});

test('names reach the API unchanged, whether or not the address arrives encoded', async () => {
  for (const name of ["Pat O'Brien Jr., MD", 'José Núñez', 'A?page=9#x', '100% Bob', 'constructor']) {
    for (const sent of [name, encodeURIComponent(name)]) {
      await call('GET', `/stats/player/${sent}/matches`);
      const { url } = fake.requests.at(-1);
      assert.equal(decodeURIComponent(url), `/stats/player/${name}/matches`);
      assert.ok(!url.includes('?') && !url.includes('#'), url);
    }
  }
});

test('only known query parameters are passed on', async () => {
  await call('GET', '/stats/player/A/matches', { query: { page: '2', page_size: '20', days_back: '180', tournament_id: '5', other: 'x' } });
  await call('GET', '/stats/players', { query: { page: '2' } });
  await call('GET', '/stats/most-improved', { query: { period: '90d', page: '2' } });
  await call('GET', '/stats/hall-of-fame', { query: { period: '90d', page: '2' } });
  assert.deepEqual(fake.requests.map((r) => r.url),
    ['/stats/player/A/matches?page=2&page_size=20&days_back=180&tournament_id=5', '/stats/players', '/stats/most-improved?period=90d',
      '/stats/hall-of-fame']);
});

test('imports, other methods and altered addresses never reach the API', async () => {
  for (const [method, route] of [
    ['POST', '/stats/import'], ['POST', '/stats/import/refresh'], ['GET', '/stats/import'], ['POST', '/stats/players'],
    ['DELETE', '/stats/tournament/1'], ['GET', '/stats'], ['GET', '/stats/'], ['GET', '/stats/player//matches'],
    ['GET', '/stats/player/A/unknown'], ['GET', '/stats/player/../matches'], ['GET', '/stats/player/%2e%2e/matches'],
    ['GET', '/stats/player/A/vs/..'], ['GET', '/stats/tournament/%2e%2e'], ['GET', '/stats/tournament/..%2f..%2frefresh%2fall'],
    ['GET', '/stats/tournament/..%5crefresh'], ['GET', '/stats/tournament/1/extra']
  ]) {
    assert.equal((await call(method, route)).statusCode, 404, `${method} ${route}`);
  }
  assert.equal(fake.requests.length, 0);
});

test('the pages ask for nothing that the proxy refuses', () => {
  const proxy = fs.readFileSync(path.join(__dirname, '..', 'netlify', 'functions', 'api.js'), 'utf8');
  const player = fs.readFileSync(path.join(__dirname, '..', 'stats', 'player.html'), 'utf8');
  const parts = [...player.matchAll(/loadSection\('[^']+', ['`]\/([a-z-]+)|path = `\/([a-z-]+)/g)].map((m) => m[1] || m[2]);
  assert.ok(parts.length >= 5);
  for (const part of parts) assert.ok(proxy.includes(`'/stats/player/:name/${part}`), part);
});
