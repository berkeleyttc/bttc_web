// Runs the scripts of the player stats pages with a minimal stand-in for the page
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { ROOT } = require('./page');

const settle = () => new Promise((resolve) => setImmediate(resolve));

const createElement = () => {
  const children = {};
  const classes = new Set();
  const listeners = {};
  const attributes = {};
  const element = {
    innerHTML: '', textContent: '', value: '', style: {}, dataset: {}, placeholder: '', offsetHeight: 0,
    classList: {
      add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name),
      toggle: (name, on) => (on ? classes.add(name) : classes.delete(name))
    },
    addEventListener: (type, run) => { listeners[type] = run; },
    fire: (type, event) => listeners[type]({ target: element, preventDefault() {}, ...event }),
    querySelector: (selector) => children[selector] || null,
    querySelectorAll: () => [],
    appendChild: (child) => { if (child.className) children[`.${child.className.split(' ').pop()}`] = child; },
    setAttribute: (name, value) => { attributes[name] = String(value); }, getAttribute: (name) => attributes[name] ?? null,
    remove() {}, focus() {}, getContext: () => ({})
  };
  return element;
};

/** `respond(path)` returns the JSON of a request, or a promise of it. If it throws, the request fails. */
const openPage = async (file, address, respond) => {
  const elements = {};
  const addresses = [];
  const [pathname, search] = address.split('?');
  const byId = (id) => {
    if (!elements[id]) {
      elements[id] = createElement();
      elements[id].parentElement = createElement();
    }
    return elements[id];
  };
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} }, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, addEventListener() {}, innerWidth: 1200, history: { replaceState: (state, title, url) => addresses.push(url) },
    location: { pathname, search: search ? `?${search}` : '' },
    document: {
      getElementById: byId, createElement, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], body: createElement()
    },
    Chart: class { static register() {} destroy() {} resize() {} update() {} },
    fetch: async (url) => {
      const body = await respond(decodeURIComponent(url.replace('/.netlify/functions/api/stats', '')));
      return { ok: true, status: 200, json: async () => body };
    }
  });
  context.window = context;
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'stats/stats.js'), 'utf8'), context);
  const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
  for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInContext(script, context);
  await settle();
  return { byId, addresses, run: (code) => vm.runInContext(code, context) };
};

const match = (id, winner) => ({
  match_id: id, tournament_id: 7, tournament_date: '2026-01-02', player1_name: 'Bunny Lee', player2_name: 'Sean Wu',
  player1_score: winner === 'Bunny Lee' ? 3 : 1, player2_score: winner === 'Bunny Lee' ? 1 : 3, winner_name: winner
});
const MATCHES = [match(1, 'Bunny Lee'), match(2, 'Bunny Lee'), match(3, 'Sean Wu')];
const PLAYER = {
  '/rating-history': { chart_data: { labels: [] }, raw_data: [] },
  '/match-stats': { total_matches: 3, wins: 2, losses: 1 },
  '/top-rated-win': {},
  '/performance-vs-rating-ranges': {},
  '/tournaments': { tournaments: [{ tournament_id: 7, tournament_date: '2026-01-02' }] },
  '/matches': { matches: MATCHES, total: 3, total_pages: 1, page: 1, page_size: 20 },
  '/opponents': { opponents: [{ name: 'Sean Wu', opponent_name: 'Sean Wu', match_count: 3 }] },
  '/vs/Sean Wu': { matches: MATCHES, total: 3, total_pages: 1, page: 1, page_size: 20, player1_name: 'Bunny Lee', player2_name: 'Sean Wu', player1_wins: 2, player2_wins: 1 },
  '/tournament-calendar': { tournaments: [] }
};
const openPlayer = (name, respond = () => undefined) => openPage('stats/player.html', `/stats/player/${encodeURIComponent(name)}`, (url) => {
  const part = url.slice(`/player/${name}`.length);
  return respond(part) ?? PLAYER[part.split('?')[0]];
});

/** Answers that arrive when the test says so */
const later = () => {
  const waiting = {};
  return { ask: (key) => new Promise((resolve) => { waiting[key] = resolve; }), answer: async (key, body) => { waiting[key](body); await settle(); } };
};

test('wins and losses are the same whatever the capitals in the address', async () => {
  for (const name of ['Bunny Lee', 'bunny lee', 'BUNNY LEE']) {
    const { byId } = await openPlayer(name);
    assert.match(byId('matchesStats').innerHTML, /<b>2<\/b> won[\s\S]*<b>1<\/b> lost/, name);
    assert.match(byId('headToHeadTable').innerHTML, /won 2 of 3/, name);
    const rows = byId('matchesTable').innerHTML;
    assert.ok(rows.includes('Sean Wu') && !rows.includes('/stats/player/Bunny'), name);
  }
});

test('a player that does not exist is reported', async () => {
  const { byId } = await openPlayer('Nobody', (part) => (part === '/tournaments' ? { tournaments: [] } : undefined));
  assert.equal(byId('error').textContent, 'Player not found');
  assert.equal(byId('content').style.display, 'none');
  assert.equal((await openPlayer('Bunny Lee')).byId('error').textContent, '');
});

test('late answers for another period are ignored', async () => {
  const late = later();
  const page = await openPlayer('Bunny Lee', (part) => (part.includes('days_back=') ? late.ask(part) : undefined));
  page.run('var shown = []; displayStats = (s) => shown.push(s.total_matches); displayPerformanceChart = (d) => shown.push(d.id);');
  page.run('updateChart(180); updateChart(365);');
  await late.answer('/match-stats?days_back=365', { total_matches: 365 });
  await late.answer('/match-stats?days_back=180', { total_matches: 180 });
  await late.answer('/performance-vs-rating-ranges?days_back=365', { id: 'bands 365' });
  await late.answer('/performance-vs-rating-ranges?days_back=180', { id: 'bands 180' });
  assert.equal(page.run('shown.join()'), '365,bands 365');
});

test('all-time numbers that arrive after a period was chosen are kept for the headline', async () => {
  const late = later();
  const page = await openPlayer('Bunny Lee', (part) => (part.startsWith('/match-stats') ? late.ask(part) : undefined));
  page.run('updateChart(180)');
  await late.answer('/match-stats?days_back=180', { total_matches: 1, wins: 1, losses: 0 });
  await late.answer('/match-stats', { total_matches: 3, wins: 2, losses: 1 });
  assert.equal(page.run('`${allTimeStats.total_matches},${lastStats.total_matches}`'), '3,1');
});

test('late answers for another night or opponent are ignored', async () => {
  const late = later();
  const page = await openPlayer('Bunny Lee', (part) => (/tournament_id=[12]\b|\/vs\/[AB]\?/.test(part) ? late.ask(part) : undefined));
  page.run('var shown = []; displayMatches = (m) => shown.push(m[0]); displayHeadToHeadMatches = (m) => shown.push(m[0]);');
  page.run('currentTournamentId = 1; loadMatches(1); currentTournamentId = 2; loadMatches(1);');
  await late.answer('/matches?page=1&page_size=20&tournament_id=2', { matches: ['night 2'] });
  await late.answer('/matches?page=1&page_size=20&tournament_id=1', { matches: ['night 1'] });
  page.run("selectedOpponent = 'A'; loadHeadToHeadMatches('A'); selectedOpponent = 'B'; loadHeadToHeadMatches('B');");
  await late.answer('/vs/B?page=1&page_size=20', { matches: ['B'] });
  await late.answer('/vs/A?page=1&page_size=20', { matches: ['A'] });
  assert.equal(page.run('shown.join()'), 'night 2,B');
});

test('the rating change is removed when a period has no results', async () => {
  const page = await openPlayer('Bunny Lee');
  page.byId('ratingChangeIndicator').innerHTML = '+20 points';
  page.run("displayRatingChart({ chart_data: { labels: ['2010-01-01'] }, raw_data: [{ tournament_date: '2010-01-01', rating_post: 900 }] }, 180)");
  assert.equal(page.byId('ratingChangeIndicator').innerHTML, '');
});

test('a name typed before the players load is applied when they arrive', async () => {
  const late = later();
  const { byId } = await openPage('stats/index.html', '/stats/', (url) => (url === '/players' ? late.ask(url) : {}));
  byId('playerSearch').value = 'bunny';
  byId('playerSearch').fire('input');
  assert.equal(byId('playersListContainer').innerHTML, '');
  await late.answer('/players', { players: ['Bunny Lee', 'Sean Wu'].map((name, i) => ({ name, ranking: i + 1, current_rating: 1500 })), total_tournaments: 1 });
  assert.ok(byId('playersListContainer').innerHTML.includes('Bunny Lee'));
  assert.ok(!byId('playersListContainer').innerHTML.includes('Sean Wu'));
});

const MOST_IMPROVED = { period: '90d', min_nights: 3, players: [] };
const NO_RECORDS = {
  min_nights: { peak_rating: 10, win_rate: 20 }, min_streak: 3, newcomer_nights: 5,
  peak_rating: [], most_nights: [], win_rate: [], biggest_gain: [], longest_streak: []
};
const HALL_OF_FAME = {
  ...NO_RECORDS,
  peak_rating: [{ rank: 1, name: 'Bunny Lee', rating: 2623, date: '2014-01-10' }],
  most_nights: [{ rank: 1, name: 'Bunny Lee', nights: 849, wins: 2633, losses: 1504 }],
  win_rate: [{ rank: 1, name: 'Bunny Lee', percent: 75, wins: 30, losses: 10, nights: 25 }],
  biggest_gain: [{ rank: 1, name: 'Bunny Lee', gain: 263, date: '2013-11-08' }],
  longest_streak: [{ rank: 1, name: 'Bunny Lee', nights: 21, start: '2013-07-12', end: '2014-01-10' }]
};
const TAB_PANELS = { tabRankings: 'rankingsPanel', tabImproved: 'mostImproved', tabFame: 'hallOfFame' };

/** Opens the rankings page and counts the requests */
const openStats = async (address, hallOfFame = () => HALL_OF_FAME) => {
  const requests = [];
  const page = await openPage('stats/index.html', address, (url) => {
    requests.push(url);
    if (url.startsWith('/most-improved')) return MOST_IMPROVED;
    if (url === '/hall-of-fame') return hallOfFame();
    return url === '/players' ? { players: [], total_tournaments: 0 } : {};
  });
  const selected = () => {
    const tabs = Object.keys(TAB_PANELS).filter((id) => page.byId(id).getAttribute('aria-selected') === 'true');
    assert.equal(tabs.length, 1);
    for (const [tab, panel] of Object.entries(TAB_PANELS)) {
      assert.equal(page.byId(panel).hidden, tab !== tabs[0], panel);
      assert.equal(page.byId(tab).tabIndex, tab === tabs[0] ? 0 : -1, tab);
    }
    return tabs[0];
  };
  return { ...page, requests, selected, press: (tab, key) => page.byId(tab).fire('keydown', { key }) };
};

test('the address opens a tab, and each tab has its own address', async () => {
  const improved = await openStats('/stats/?tab=improved&period=90d');
  assert.equal(improved.selected(), 'tabImproved');
  assert.ok(improved.requests.includes('/most-improved?period=90d'));
  assert.equal(improved.addresses.at(-1), '/stats/?tab=improved&period=90d');

  const fame = await openStats('/stats/?tab=fame');
  assert.equal(fame.selected(), 'tabFame');
  assert.equal(fame.addresses.at(-1), '/stats/?tab=fame');
  fame.byId('tabImproved').fire('click');
  assert.equal(fame.addresses.at(-1), '/stats/?tab=improved');
  fame.byId('tabRankings').fire('click');
  assert.equal(fame.selected(), 'tabRankings');
  assert.equal(fame.addresses.at(-1), '/stats/');

  const other = await openStats('/stats/?tab=constructor');
  assert.deepEqual(other.addresses, []);
  assert.ok(!other.requests.some((url) => /most-improved|hall-of-fame/.test(url)));
});

test('the arrow, Home and End keys move through all the tabs', async () => {
  const page = await openStats('/stats/');
  for (const [from, key, to] of [
    ['tabRankings', 'ArrowRight', 'tabImproved'], ['tabImproved', 'ArrowRight', 'tabFame'], ['tabFame', 'ArrowRight', 'tabRankings'],
    ['tabRankings', 'ArrowLeft', 'tabFame'], ['tabFame', 'ArrowLeft', 'tabImproved'], ['tabImproved', 'Home', 'tabRankings'],
    ['tabRankings', 'End', 'tabFame']
  ]) {
    page.press(from, key);
    assert.equal(page.selected(), to, `${from} ${key}`);
  }
  page.press('tabFame', 'a');
  assert.equal(page.selected(), 'tabFame');
});

test('the hall of fame shows five records with their rules, and is loaded once', async () => {
  const page = await openStats('/stats/?tab=fame');
  const html = page.byId('fameBoard').innerHTML;
  assert.equal(html.match(/<table/g).length, 5);
  for (const text of ['At least 10 nights are needed', 'At least 20 nights are needed', 'at least 3', 'first 5 nights do not count',
    '2623', 'Jan 10, 2014', '849', '2633–1504', '75.0%', '30–10', '+263', 'Nov 8, 2013', 'Jul 12, 2013 – Jan 10, 2014']) {
    assert.ok(html.includes(text), text);
  }
  assert.equal(html.match(/href="\/stats\/player\/Bunny%20Lee"/g).length, 5);
  page.byId('tabRankings').fire('click');
  page.byId('tabFame').fire('click');
  await settle();
  assert.equal(page.requests.filter((url) => url === '/hall-of-fame').length, 1);
});

test('names in the hall of fame cannot add HTML to the page', async () => {
  const name = `<img src=x onerror="alert(1)">'`;
  const records = Object.fromEntries(Object.entries(HALL_OF_FAME).map(([key, value]) =>
    [key, Array.isArray(value) ? value.map((row) => ({ ...row, name })) : value]));
  const html = (await openStats('/stats/?tab=fame', () => records)).byId('fameBoard').innerHTML;
  assert.ok(!html.includes('<img'));
  assert.equal(html.match(/&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;&#39;/g).length, 5);
});

test('a record without players says so, and the others are still shown', async () => {
  const html = (await openStats('/stats/?tab=fame', () => ({ ...HALL_OF_FAME, win_rate: [] }))).byId('fameBoard').innerHTML;
  assert.equal(html.match(/No one qualifies for this record yet/g).length, 1);
  assert.equal(html.match(/<table/g).length, 4);
});

test('when the hall of fame fails, the other tabs work and opening it again tries again', async () => {
  let working = false;
  const page = await openStats('/stats/?tab=fame', () => { if (!working) throw new Error('offline'); return HALL_OF_FAME; });
  assert.equal(page.byId('fameBoard').innerHTML, '');
  assert.match(page.byId('hallOfFame').querySelector('.section-error').textContent, /not available right now/);
  page.byId('tabImproved').fire('click');
  await settle();
  assert.match(page.byId('improvedBoard').innerHTML, /in the last 90 days/);
  working = true;
  page.byId('tabFame').fire('click');
  await settle();
  assert.equal(page.byId('fameBoard').innerHTML.match(/<table/g).length, 5);
});

test('search engines are asked not to list the pages with player names', () => {
  for (const page of ['index', 'player', 'tournament']) {
    assert.match(fs.readFileSync(path.join(ROOT, `stats/${page}.html`), 'utf8'), /<meta name="robots" content="noindex">/);
  }
});
