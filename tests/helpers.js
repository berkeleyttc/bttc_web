// Shared by the tests. Run them with: node --test tests/
const http = require('node:http');
const path = require('node:path');

const ADMIN_ENV = {
  ADMIN_USERNAME: 'test-admin',
  ADMIN_PASSWORD: 'test-password',
  ADMIN_SESSION_SECRET: 'test-secret-test-secret-test-secret-'
};

// A stand-in for the BTTC API that records what reaches it
const startFakeApi = async () => {
  const requests = [];
  const answer = { status: 200, body: '{"ok":true}' };  // Tests may change this
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.setHeader('Content-Type', 'application/json');
      res.statusCode = answer.status;
      res.end(answer.body);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { requests, answer, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
};

const loadFunction = (name, env) => {
  for (const key of ['ADMIN_USERNAME', 'ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET', 'BTTC_API_URL', 'BTTC_API_KEY', 'BTTC_API_DEV_URL', 'BTTC_DEV_API_KEY']) {
    delete process.env[key];
  }
  Object.assign(process.env, env);
  // The tests must pass whichever way USE_DEV_API is set in netlify/functions/api.js
  if (env.BTTC_API_URL) process.env.BTTC_API_DEV_URL = env.BTTC_API_URL;
  if (env.BTTC_API_KEY) process.env.BTTC_DEV_API_KEY = env.BTTC_API_KEY;
  const file = path.join(__dirname, '..', 'netlify', 'functions', `${name}.js`);
  delete require.cache[require.resolve(file)];
  return require(file).handler;
};

const request = (method, route, { query, body, session, headers } = {}) => ({
  httpMethod: method,
  path: route,
  headers: { host: 'example.test', ...session, ...headers },
  queryStringParameters: query || {},
  body: body === undefined ? null : JSON.stringify(body)
});

module.exports = { ADMIN_ENV, startFakeApi, loadFunction, request };
