// Runs a page's scripts without a browser, using a minimal stand-in for the few
// Vue functions they call. Enough to test a component's setup() logic; it does
// not render templates.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

const createStorage = () => {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
    keys: () => [...data.keys()]  // for tests only
  };
};

/**
 * @param {string[]} scripts  Paths from the repo root, in load order
 * @param {object} options
 * @param {function} options.fetch  (url, options) => { status, body } or throws
 * @param {function} options.now    Current time in ms, as the visitor's clock reports it
 * @param {object} options.env      Settings that differ from env.js, or null when env.js did not load
 */
const loadPage = (scripts, { fetch: respond = () => ({ status: 200, body: {} }), now = Date.now, env = {} } = {}) => {
  const requests = [];
  const timers = [];
  const listeners = {};
  const mounted = [];
  class PageDate extends Date {
    constructor(...args) { if (args.length) super(...args); else super(now()); }
    static now() { return now(); }
  }
  const target = {
    addEventListener: (type, handler) => { (listeners[type] ||= []).push(handler); },
    removeEventListener: () => {},
    dispatchEvent: (event) => (listeners[event.type] || []).forEach((handler) => handler(event))
  };
  const context = vm.createContext({
    ...target,
    console: { log() {}, warn() {}, error() {} },
    URLSearchParams, Intl, Date: PageDate, Headers, AbortController,
    CustomEvent: class { constructor(type) { this.type = type; } },
    alert: (message) => { throw new Error(`alert: ${message}`); },
    localStorage: createStorage(),
    sessionStorage: createStorage(),
    location: { href: '' },
    document: { ...target, cookie: '', visibilityState: 'visible', body: { style: {}, ...target }, querySelector: () => null, querySelectorAll: () => [] },
    setTimeout: (run, delay) => timers.push({ run, delay, repeat: false }),
    setInterval: (run, delay) => timers.push({ run, delay, repeat: true }),
    clearTimeout: (id) => { if (id) timers[id - 1] = null; },
    clearInterval: (id) => { if (id) timers[id - 1] = null; },
    fetch: async (url, options = {}) => {
      const request = { url, method: options.method || 'GET', headers: options.headers || {}, body: options.body && JSON.parse(options.body) };
      requests.push(request);
      const cancelled = new Promise((resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal.reason));
      });
      const { status = 200, body = {} } = await Promise.race([respond(request), cancelled]);
      return { ok: status < 400, status, statusText: '', json: async () => body };
    },
    Vue: {
      ref: (value) => ({ value }),
      reactive: (value) => value,
      computed: (get) => ({ get value() { return get(); } }),
      watch: () => {},
      nextTick: async () => {},
      onMounted: (run) => mounted.push(run),
      onUnmounted: () => {},
      createApp: () => ({ mount: () => {}, directive: () => {} })
    }
  });
  context.window = context;
  for (const file of scripts.filter((name) => env || name !== 'env.js')) {
    const source = fs.readFileSync(path.join(ROOT, file), 'utf8');
    vm.runInContext(source, context, { filename: file });
    // Before the page's own scripts, which read some settings as they load. The club's
    // own on/off switch must not decide whether the tests pass
    if (file === 'env.js') Object.assign(vm.runInContext('ENV', context), { REGISTRATION_CLOSED: false }, env);
  }

  return {
    requests,
    timers,
    context,
    component: (name) => vm.runInContext(name, context),
    // Runs setup() and its onMounted hooks, and returns what the template sees
    setup: async (name, props = {}, emit = () => {}) => {
      mounted.length = 0;
      const state = vm.runInContext(name, context).setup(props, { emit });
      await Promise.all(mounted.map((run) => run()));
      await new Promise((resolve) => setImmediate(resolve));  // let requests they did not wait for finish
      return state;
    }
  };
};

module.exports = { loadPage, ROOT };
