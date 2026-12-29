/**
 * Proxy from the site to the BTTC API. Adds the API key, which never reaches
 * the browser.
 *
 * Only the routes listed below are reachable. Admin routes also need the signed
 * session made by admin-login. Anything else, including new API routes, is
 * refused until it is added here on purpose.
 *
 * The Windows scoring program and the GitHub workflows call the API directly
 * with their own API key, so this list does not affect them.
 */

const { isAdminRequest } = require('../lib/admin-session');

// Toggle this flag to switch between dev and production API
// Set to true for PR reviews, false for production
const USE_DEV_API = false;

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

// The same, for the player stats pages. ":name" and ":id" stand for one part of the
// path. Read-only: the stats imports must stay out of this list.
const STATS_ROUTES = {
  '/stats/players': [],
  '/stats/rating-distribution': [],
  '/stats/most-improved': ['period'],
  '/stats/hall-of-fame': [],
  '/stats/player/:name/rating-history': [],
  '/stats/player/:name/match-stats': ['days_back'],
  '/stats/player/:name/top-rated-win': [],
  '/stats/player/:name/matches': ['page', 'page_size', 'days_back', 'tournament_id'],
  '/stats/player/:name/tournaments': [],
  '/stats/player/:name/vs/:name': ['page', 'page_size'],
  '/stats/player/:name/opponents': [],
  '/stats/player/:name/performance-vs-rating-ranges': ['days_back'],
  '/stats/player/:name/tournament-calendar': [],
  '/stats/tournament/:id': []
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

const respond = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(body)
});

// A request for player contact details on a route that also has a public form
const asksForAdminData = (event) => event.queryStringParameters?.include_id !== undefined;

const decode = (part) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;  // Not encoded, such as a name with a % in it
  }
};

// Finds a stats route, and encodes the names again so that they cannot change the address
const findStatsRoute = (method, path) => {
  if (method !== 'GET' || !path.startsWith('/stats/')) return null;
  const parts = path.split('/').map(decode);
  if (parts.some((part) => part === '.' || part === '..' || /[/\\]/.test(part))) return null;
  const match = Object.entries(STATS_ROUTES).find(([route]) => {
    const wanted = route.split('/');
    return wanted.length === parts.length
      && wanted.every((part, i) => (part.startsWith(':') ? parts[i] !== '' : part === parts[i]));
  });
  return match && { path: parts.map(encodeURIComponent).join('/'), parameters: match[1] };
};

exports.handler = async (event) => {
  const path = event.path.startsWith(FUNCTION_PATH) ? event.path.slice(FUNCTION_PATH.length) : event.path;
  const route = `${event.httpMethod} ${path}`;
  const isPublic = Object.hasOwn(PUBLIC_ROUTES, route);
  const isAdminRoute = Object.hasOwn(ADMIN_ROUTES, route);

  const statsRoute = findStatsRoute(event.httpMethod, path);

  if (!isPublic && !isAdminRoute && !statsRoute) {
    return respond(404, { error: 'Not found', code: 'ROUTE_NOT_ALLOWED' });
  }

  const needsAdmin = isAdminRoute && (!isPublic || asksForAdminData(event));
  if (needsAdmin && !isAdminRequest(event)) {
    return respond(401, { error: 'Please sign in as an admin.', code: 'ADMIN_LOGIN_REQUIRED' });
  }

  const query = new URLSearchParams();
  for (const name of statsRoute?.parameters ?? (needsAdmin ? ADMIN_ROUTES : PUBLIC_ROUTES)[route]) {
    const value = event.queryStringParameters?.[name];
    if (value !== undefined) query.set(name, value);
  }
  const queryString = query.toString() ? `?${query}` : '';

  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'User-Agent': 'BTTC-Web-Client',
    'X-API-Key': BTTC_API_KEY
  };
  const requestOptions = { method: event.httpMethod, headers };
  if (event.httpMethod === 'POST' && event.body) {
    requestOptions.body = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
  }

  try {
    const response = await fetch(`${BTTC_API_URL}${statsRoute?.path ?? path}${queryString}`, requestOptions);
    return {
      statusCode: response.status,
      headers: {
        'Content-Type': response.headers.get('content-type') || 'application/json',
        'Cache-Control': 'no-store'
      },
      body: await response.text()
    };
  } catch (error) {
    // Log the route only: the query string can hold a phone number, and the
    // response must not reveal the hidden API address
    console.error('API proxy error:', route, error.cause?.code || error.name);
    return respond(502, {
      error: 'The registration service is temporarily unavailable. Please try again in a few minutes.',
      code: 'PROXY_ERROR'
    });
  }
};
