/**
 * Proxy from the site to the BTTC API. Adds the API key, which never reaches
 * the browser.
 *
 * Only the routes listed below are reachable. Admin routes also need the signed
 * session made by admin-login, and League Manager routes the operator token made by
 * POST /rr/login. Anything else, including new API routes, is refused until it is
 * added here on purpose.
 *
 * The Windows scoring program and the GitHub workflows call the API directly
 * with their own API key, so this list does not affect them.
 */

const { isAdminRequest } = require('../lib/admin-session');

// Toggle this flag to switch between dev and production API
// Set to true for PR reviews, false for production
const USE_DEV_API = true;

const BTTC_API_URL = USE_DEV_API
  ? process.env.BTTC_API_DEV_URL
  : process.env.BTTC_API_URL;
const BTTC_API_KEY = USE_DEV_API
  ? process.env.BTTC_DEV_API_KEY
  : process.env.BTTC_API_KEY;

if (!BTTC_API_URL) {
  const missingEnvVar = USE_DEV_API ? 'BTTC_API_DEV_URL' : 'BTTC_API_URL';
  throw new Error(`Missing required environment variable: ${missingEnvVar}`);
}
if (!BTTC_API_KEY) {
  const missingEnvVar = USE_DEV_API ? 'BTTC_DEV_API_KEY' : 'BTTC_API_KEY';
  throw new Error(`Missing required environment variable: ${missingEnvVar}`);
}

const FUNCTION_PATH = '/.netlify/functions/api';

// "METHOD /path": the query parameters that are passed on. Others are dropped.
const PUBLIC_ROUTES = {
  'GET /rr/search': ['phone'],
  'GET /rr/roster': [],
  'POST /rr/capacity': [],
  'POST /rr/register': [],
  'POST /rr/unregister': [],
  'GET /player/search': ['type', 'value'],
  'POST /player/signup': []
};

const ADMIN_ROUTES = {
  'GET /rr/roster': ['include_id', 'event_id'],
  'GET /rr/registration-audit': ['event_type', 'limit'],
  'POST /rr/registration/confirm': [],
  'POST /rr/waitlist/promote': [],
  'POST /events/all': [],
  'POST /events/open': [],
  'POST /events/close': [],
  'POST /events/update': []
};

// The calls in leaguemanager/api.js. ":n" matches one number. The operator token
// (X-User-Auth) is passed on with these and no others. The API checks it on every
// /rr/ route here except the sign-in, which is what issues it.
const LEAGUE_MANAGER_ROUTES = {
  'POST /rr/login': [],
  'GET /rr/session': ['event_id'],
  'GET /rr/members': [],
  'POST /rr/member': [],
  'GET /rr/lock': ['event_id'],
  'POST /rr/lock': [],
  'POST /rr/lock/takeover': [],
  'POST /rr/lock/release': [],
  'GET /rr/publish/preview': ['event_id'],
  // The changes only the holder of the editor lease may make
  'POST /rr/draw': ['session_id'],
  'POST /rr/groups/:n/scores': ['session_id'],
  'POST /rr/results': ['session_id'],
  'POST /rr/roster/update': ['session_id'],
  'POST /rr/roster/add': ['session_id'],
  'POST /rr/roster/remove': ['session_id'],
  'POST /rr/roster/promote': ['session_id'],
  'POST /rr/publish': ['session_id'],
  // Not operator routes in the API: see OPERATOR_CHECKED_HERE
  'PUT /player/:n': [],
  'POST /events/update': []
};

// The API does not check the operator token on these, so this function has the API check
// it first, with a read that needs one. The first can set any member's PIN.
const OPERATOR_CHECKED_HERE = ['PUT /player/:n', 'POST /events/update'];
const OPERATOR_CHECK_PATH = '/rr/lock';

const respond = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body)
});

// The site's pages read "error", League Manager reads "detail", as in the API's answers
const refuse = (statusCode, message, code) => respond(statusCode, { error: message, detail: message, code });

// Returns the path in one form, or null for one that must not be matched at all. The
// result is what is matched and also what is sent, so the two can't differ.
const normalisePath = (raw) => {
  let path = String(raw || '');
  if (path.startsWith(FUNCTION_PATH)) path = path.slice(FUNCTION_PATH.length);
  try { path = decodeURIComponent(path); } catch { return null; }
  if (/[\\\0]/.test(path)) return null;
  const segments = path.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (segments.includes('..')) return null;  // never resolved upward
  return `/${segments.join('/')}`;
};

// The League Manager entry that matches, or undefined
const findLeagueManagerRoute = (method, path) => {
  const parts = path.split('/');
  return Object.keys(LEAGUE_MANAGER_ROUTES).find((route) => {
    const [routeMethod, pattern] = route.split(' ');
    const wanted = pattern.split('/');
    return routeMethod === method && wanted.length === parts.length
      && wanted.every((segment, i) => (segment === ':n' ? /^\d+$/.test(parts[i]) : segment === parts[i]));
  });
};

// A request for player contact details on a route that also has a public form
const asksForAdminData = (event) => event.queryStringParameters?.include_id !== undefined;

// Decides who may make this request. Returns { refusal } or { route, queryNames, operatorToken, checkOperator }
const authorise = (event, path) => {
  const route = `${event.httpMethod} ${path}`;
  const isPublic = Object.hasOwn(PUBLIC_ROUTES, route);
  const isAdminRoute = Object.hasOwn(ADMIN_ROUTES, route);
  const needsAdmin = isAdminRoute && (!isPublic || asksForAdminData(event));

  if (isPublic && !needsAdmin) return { route, queryNames: PUBLIC_ROUTES[route] };
  if (needsAdmin && isAdminRequest(event)) return { route, queryNames: ADMIN_ROUTES[route] };

  const operatorRoute = findLeagueManagerRoute(event.httpMethod, path);
  // On a route both apps use, an admin page whose session has ended must hear about its own sign-in
  if (needsAdmin && (!operatorRoute || event.headers?.['x-admin-session'])) {
    return { refusal: refuse(401, 'Please sign in as an admin.', 'ADMIN_LOGIN_REQUIRED') };
  }
  if (!operatorRoute) return { refusal: refuse(404, 'Not found', 'ROUTE_NOT_ALLOWED') };

  const operatorToken = event.headers?.['x-user-auth'];
  const checkOperator = OPERATOR_CHECKED_HERE.includes(operatorRoute);
  if (checkOperator && !operatorToken) return { refusal: refuse(401, 'Operator sign-in required.', 'TOKEN_INVALID') };
  return { route: operatorRoute, queryNames: LEAGUE_MANAGER_ROUTES[operatorRoute], operatorToken, checkOperator };
};

const passOn = async (response) => ({
  statusCode: response.status,
  headers: {
    'Content-Type': response.headers.get('content-type') || 'application/json',
    'Cache-Control': 'no-store'
  },
  body: await response.text()
});

// Returns the API's answer if it does not accept the operator token, or null if it does.
// With no event yet the API answers 404 NO_OPEN_EVENT, but only after accepting the token.
const refusalOfOperator = async (headers) => {
  const answer = await passOn(await fetch(`${BTTC_API_URL}${OPERATOR_CHECK_PATH}`, { method: 'GET', headers }));
  if (answer.statusCode === 200) return null;
  if (answer.statusCode === 404 && answer.body.includes('"NO_OPEN_EVENT"')) return null;
  return answer;
};

const handler = async (event) => {
  const path = normalisePath(event.path);
  if (path === null) return refuse(404, 'Not found', 'ROUTE_NOT_ALLOWED');

  const { refusal, route, queryNames, operatorToken, checkOperator } = authorise(event, path);
  if (refusal) return refusal;

  const query = new URLSearchParams();
  for (const name of queryNames) {
    const value = event.queryStringParameters?.[name];
    if (value !== undefined) query.set(name, value);
  }
  const queryString = query.toString() ? `?${query}` : '';

  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'User-Agent': 'BTTC-Web-Client',
    'X-API-Key': BTTC_API_KEY,
    ...(operatorToken && { 'X-User-Auth': operatorToken })
  };
  const requestOptions = { method: event.httpMethod, headers };
  if (['POST', 'PUT'].includes(event.httpMethod) && event.body) {
    requestOptions.body = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
  }

  try {
    if (checkOperator) {
      const operatorRefusal = await refusalOfOperator(headers);
      if (operatorRefusal) return operatorRefusal;
    }
    return await passOn(await fetch(`${BTTC_API_URL}${path}${queryString}`, requestOptions));
  } catch (error) {
    // Log the route only: the query string can hold a phone number, and the
    // response must not reveal the hidden API address
    console.error('API proxy error:', route, error.cause?.code || error.name);
    return refuse(502, 'The registration service is temporarily unavailable. Please try again in a few minutes.', 'PROXY_ERROR');
  }
};

// The lists and the matching are exported for the tests
module.exports = { handler, PUBLIC_ROUTES, ADMIN_ROUTES, LEAGUE_MANAGER_ROUTES, OPERATOR_CHECKED_HERE, normalisePath, findLeagueManagerRoute };
