// BTTC Shared Utilities
// Common functions used across Vue.js applications

/**
 * The player-facing half of `bttc_api/helpers/errors.py`'s registry.
 *
 * Ticket 28 Q2 converted `POST /rr/register`, `POST /rr/unregister` and
 * `POST /player/signup` from `{"success": false}`-in-a-200 to a status code plus a
 * machine-readable `code`. These are the codes those three endpoints can raise.
 *
 * **Why this is not a copy of `leaguemanager/api.js`'s WIRE_CODES.** That table is
 * operator-voiced -- *"Use the desk controls on the Roster tab"* -- and
 * `leaguemanager/test/api.test.js` actively FORBIDS the support phone number in it,
 * because the operator is the person you would be calling. These pages are the opposite
 * case: the reader is a player on a registration form, the phone number is exactly the
 * right remedy, and `getErrorMessage()` already appends it. So the mapping is small and
 * the fallback is the shared one.
 *
 * `api.js` is an ES module and this is a classic script loaded by `<script src>`, so it
 * could not import that table even if the wording suited.
 *
 * **A code with no entry here is not an error.** It falls through to
 * `getErrorMessage()`, which is what handles INTERNAL, DB_BUSY, a proxy `ROUTE_NOT_ALLOWED`
 * or `PROXY_ERROR`, and anything a later ticket coins before this map hears about it.
 */
const WIRE_MESSAGES = Object.freeze({
  ALREADY_REGISTERED: 'You are already registered for this event.',
  EVENT_CLOSED:       'Registration for this event is closed.',
  NOT_REGISTERED:     'You are not registered for this event.',
  INVALID_PIN:        'That PIN does not match.',
  TOO_MANY_PINS:      'Too many wrong PINs. Please try again later.',
  PLAYER_NOT_FOUND:   'We could not find that player in the system.',
  ALREADY_SIGNED_UP:  'That player has already completed their signup.',
  PHONE_MISMATCH:     "That phone number does not match this player's account. Please look yourself up again.",
  WAIVER_REQUIRED:    'You must accept the liability waiver to register.',
});

/**
 * The message for a thrown error, preferring the registry code when there is one.
 *
 * Ticket 28 Q2. Everything without a `code` -- and every code this map does not carry --
 * takes the `getErrorMessage()` path unchanged, support phone number and all.
 */
const getWireErrorMessage = (error, context = 'operation') => {
  // The API says which it is (not open yet, already over, or the event itself is closed),
  // or how long to wait after too many wrong PINs
  if (['EVENT_CLOSED', 'TOO_MANY_PINS'].includes(error?.code) && error.detail) return error.detail;
  const mapped = error && error.code ? WIRE_MESSAGES[error.code] : null;
  return mapped || getErrorMessage(error, context);
};

const getSupportContact = () => {
  return typeof ENV !== 'undefined' 
    ? `contact BTTC support at ${ENV.SUPPORT_PHONE} (${ENV.SUPPORT_METHOD})`
    : 'contact BTTC support at 510-926-6913 (TEXT ONLY)';
};

const getErrorMessage = (error, context = 'operation') => {
  const errorMessage = error?.message || String(error || '');
  const errorName = error?.name || '';
  const supportContact = getSupportContact();
  
  // Network errors
  if (
    error instanceof TypeError ||
    errorName === 'TypeError' ||
    errorName === 'AbortError' ||  // took too long (see startRequest)
    errorMessage.includes('Failed to fetch') ||
    errorMessage.includes('NetworkError') ||
    errorMessage.includes('Network request failed') ||
    errorMessage.includes('ERR_INTERNET_DISCONNECTED') ||
    errorMessage.includes('ERR_CONNECTION_REFUSED') ||
    errorMessage.includes('ERR_CONNECTION_TIMED_OUT') ||
    errorMessage.includes('ERR_TIMED_OUT') ||
    errorMessage.includes('Load failed')
  ) {
    return `Unable to connect to the server. The service may be temporarily unavailable. Please try again in a few moments or ${supportContact}.`;
  }
  
  // HTTP errors
  if (error && error.response) {
    const status = error.response.status;
    
    if (status === 0) {
      return `Connection error: The server is unreachable. Please try again later or ${supportContact}.`;
    }
    // 503 MUST be tested before the `>= 500` catch-all. It was written after it, so it
    // was dead code -- and ticket 28 Q9's DB_BUSY is a 503, which is exactly the case
    // where "try again" is true and "technical difficulties" is not.
    if (status === 503) {
      return `Service unavailable: The service is temporarily busy. Please try again in a moment or ${supportContact}.`;
    }
    if (status >= 500) {
      return `Server error: The service is experiencing technical difficulties. Please try again in a few moments or ${supportContact}.`;
    }
    if (status === 404) {
      return `Service not found. Please ${supportContact}.`;
    }
  }
  
  // Generic errors
  if (error && error.message) {
    return `An error occurred during ${context}: ${error.message}. Please try again or ${supportContact}.`;
  }
  
  return `An unexpected error occurred during ${context}. Please try again or ${supportContact}.`;
};

// The admin page's half of the session (see netlify/lib/admin-session.js). Only in
// memory, so it is gone when the page is: browsers bring sessionStorage back when a
// closed tab is reopened, which would sign in the next person on a shared computer.
let adminTabKey = null;
const setAdminTabKey = (key) => { adminTabKey = key; };

const getFetchOptions = (options = {}) => {
  const apiKey = typeof ENV !== 'undefined' ? ENV.API_KEY : '';
  
  if (apiKey || adminTabKey) {
    const existingHeaders = options.headers || {};
    const headers = {
      ...(existingHeaders instanceof Headers 
        ? Object.fromEntries(existingHeaders.entries()) 
        : existingHeaders),
      ...(apiKey && { 'X-API-Key': apiKey }),
      ...(adminTabKey && { 'X-Admin-Session': adminTabKey })
    };
    
    return {
      ...options,
      headers: headers
    };
  }
  
  return options;
};

// When the API rejects what was typed (422), "detail" is a list with one item for each
// problem. An item also holds what was typed, which can be a phone number: leave it out.
const describeErrorDetail = (detail) => {
  if (!Array.isArray(detail)) return detail;
  return detail.map(({ type, loc, msg }) => {
    if (type === 'value_error') return msg.replace(/^Value error, /, '');  // the API's own words: they name the field
    const field = String(loc?.at(-1) ?? '').replaceAll('_', ' ');
    return field ? `${field}: ${msg}` : msg;
  }).join('. ');
};

const handleApiResponse = async (response) => {
  if (!response.ok) {
    let errorMessage = 'Server error';
    let errorCode = null;
    let errorDetail = null;
    try {
      const errorData = await response.json();
      if (errorData.code === 'ADMIN_LOGIN_REQUIRED') {
        // The admin shell listens for this and shows the sign-in form again
        window.dispatchEvent(new CustomEvent('bttc-admin-login-required'));
      }
      // FastAPI returns errors as {"detail": "..."}; check it first so API messages
      // (e.g. "An OPEN event for this type and date already exists.") reach the user
      // instead of the generic fallback.
      errorMessage = describeErrorDetail(errorData.detail) || errorData.message || errorData.error || errorMessage;
      // Ticket 28 Q2: the machine-readable `code` used to be read into scope here and
      // then dropped on the floor. `error.response` cannot carry it -- `.json()` above
      // has already drained the stream, so `error.response.json()` rejects downstream --
      // so the three fields are lifted onto the Error itself.
      errorCode = typeof errorData.code === 'string' ? errorData.code : null;
      errorDetail = typeof errorData.detail === 'string' ? errorData.detail : null;
    } catch {
      errorMessage = response.statusText || `HTTP ${response.status}`;
    }
    
    const error = new Error(errorMessage);
    error.response = response;
    error.status = response.status;
    error.code = errorCode;
    error.detail = errorDetail;
    throw error;
  }
  
  try {
    return await response.json();
  } catch (jsonError) {
    throw new Error('Invalid response from server. Please try again.');
  }
};

// ---- Requests with a time limit ----
// fetch has none. If a phone sleeps or changes network, a request may never end, and
// a page or dialog that waits for it would be stuck until it is reloaded.
const REQUEST_TIMEOUT = 15 * 1000;

const startRequest = () => {
  const controller = new AbortController();
  const limit = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  return {
    signal: controller.signal,  // pass this to fetch
    cancel: () => controller.abort(),
    done: () => clearTimeout(limit)
  };
};

// Registers, unregisters or signs up a player. A refusal is thrown, with the API's `code`.
// An API older than League Manager refused with "success": false in a 200 instead; that is
// thrown too, so the order in which the site and the API are released doesn't matter.
const postChange = async (path, payload) => {
  const apiUrl = typeof ENV !== 'undefined' ? ENV.API_URL : 'http://0.0.0.0:8080';
  const request = startRequest();
  try {
    const response = await fetch(`${apiUrl}${path}`, getFetchOptions({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: request.signal
    }));
    const result = await handleApiResponse(response);
    if (result?.success === false) {
      const error = new Error(result.message || `The ${path.split('/').pop()} request was refused`);
      error.refusal = result.message || null;
      error.response = response;
      throw error;
    }
    return result;
  } finally {
    request.done();
  }
};

// Why postChange failed. Unless the API refused the request (4xx), nobody knows whether
// it was carried out: only the answer may have been lost, or it may still be running.
// DB_BUSY is the exception: the API sends it only when nothing was saved.
const getChangeError = (error, change, howToCheck) => {
  if (error?.refusal) return error.refusal;
  if (error?.response?.status < 500 || error?.code === 'DB_BUSY') return getWireErrorMessage(error, change);
  return `We did not get an answer from the server. Your ${change} may have gone through, so please ${howToCheck} before you retry. If this keeps happening, ${getSupportContact()}.`;
};

// ---- Dialogs ----
// Use as `v-modal` on a <dialog v-if="...">. The browser then keeps the keyboard
// and screen readers inside it, and returns focus to where it was on closing.
const modalDirective = {
  mounted: (el) => el.showModal(),
  // Focus is lost when the focused button is disabled or replaced
  updated: (el) => {
    if (!el.contains(document.activeElement) || document.activeElement === el) {
      (el.querySelector('.dialog-buttons button:last-child:not(:disabled)') || el).focus();
    }
  },
  beforeUnmount: (el) => el.close()
};

// ---- Registration schedule ----
// The API decides when registration is open. Its capacity response carries the
// opening hours and its own clock, so a wrong clock on the visitor's device
// doesn't matter.

const getClubTimezone = () => (typeof ENV !== 'undefined' && ENV.TIMEZONE) || 'America/Los_Angeles';

const readSchedule = (capacityData) => ({
  registrationOpen: !!(capacityData.registration_open ?? capacityData.event_open),
  eventOpen: !!capacityData.event_open,  // false when the event is over, or was called off
  opensAt: Date.parse(capacityData.registration_opens_at) || null,
  closesAt: Date.parse(capacityData.registration_closes_at) || null,
  clockOffset: capacityData.server_time ? Date.parse(capacityData.server_time) - Date.now() : 0
});

const serverNow = (schedule) => Date.now() + (schedule?.clockOffset || 0);

// How long a page may wait before asking the API again: until registration next
// opens or closes, but never longer than `longest`
const timeToNextCheck = (schedule, longest) => {
  const now = serverNow(schedule);
  const changes = [schedule?.opensAt, schedule?.closesAt].filter((time) => time > now).map((time) => time - now);
  return Math.max(1000, Math.min(...changes, longest));
};

const formatClubTime = (time) => new Date(time).toLocaleString('en-US', {
  timeZone: getClubTimezone(),
  weekday: 'long',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short'
});

// The roster is shown from when registration opens until the end of the day it closes
const isRosterVisible = (schedule) => {
  if (!schedule) return false;
  if (!schedule.opensAt || !schedule.closesAt) return schedule.registrationOpen;
  const clubDate = (time) => new Date(time).toLocaleDateString('en-CA', { timeZone: getClubTimezone() });
  const now = serverNow(schedule);
  return now >= schedule.opensAt && clubDate(now) <= clubDate(schedule.closesAt);
};

const validatePhone = (phone) => {
  const digitsOnly = phone.replace(/\D/g, '');
  const cleaned = digitsOnly.replace(/^1/, '');
  const requiredLength = typeof ENV !== 'undefined' ? ENV.PHONE_NUMBER_LENGTH : 10;
  
  if (!cleaned) {
    return { valid: false, message: 'Please enter a phone number.' };
  }
  
  if (cleaned.length < requiredLength) {
    return { valid: false, message: `Phone number must be at least ${requiredLength} digits.` };
  }
  
  if (cleaned.length > requiredLength) {
    return { valid: false, message: `Phone number must be exactly ${requiredLength} digits.` };
  }
  
  const areaCode = cleaned.substring(0, 3);
  if (areaCode[0] === '0' || areaCode[0] === '1') {
    return { valid: false, message: 'Invalid area code. Area codes cannot start with 0 or 1.' };
  }
  
  const exchangeCode = cleaned.substring(3, 6);
  if (exchangeCode[0] === '0' || exchangeCode[0] === '1') {
    return { valid: false, message: 'Invalid phone number format.' };
  }
  
  return { valid: true, phone: cleaned };
};

const validateEmail = (email) => {
  if (!email || !email.trim()) {
    return { valid: false, message: 'Please enter an email address.' };
  }
  
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email.trim())) {
    return { valid: false, message: 'Please enter a valid email address.' };
  }
  
  return { valid: true };
};

const validateToken = (token) => {
  if (!token || !token.trim()) {
    return { valid: false, message: 'Please enter your 6-digit PIN.' };
  }
  
  const cleaned = token.trim().replace(/\D/g, '');
  if (cleaned.length !== 6) {
    return { valid: false, message: 'PIN must be exactly 6 digits.' };
  }
  
  return { valid: true, token: cleaned };
};

const formatPhoneNumber = (phoneString) => {
  // Remove all non-numeric characters. The API returns phone_number as an
  // integer on some endpoints, so coerce instead of assuming a string.
  // The country code goes before the cut to 10 digits, or the last digit would.
  const cleaned = String(phoneString ?? '').replace(/\D/g, '').replace(/^1(?=\d{10})/, '').slice(0, 10);
  
  // Format as xxx-xxx-xxxx
  if (cleaned.length <= 3) {
    return cleaned;
  } else if (cleaned.length <= 6) {
    return `${cleaned.slice(0, 3)}-${cleaned.slice(3)}`;
  } else {
    return `${cleaned.slice(0, 3)}-${cleaned.slice(3, 6)}-${cleaned.slice(6)}`;
  }
};

// For the input event of a phone number box: puts the dashes back after a change anywhere
// in the number, keeps the cursor where the person is editing, and returns the new text.
// `previous` is the text before the change. The box needs :value, not v-model, which
// would already have replaced it, and no maxlength, which cuts a pasted "+1 (510) ...".
const editPhoneNumber = (event, previous) => {
  const box = event.target;
  const digitsOf = (text) => text.replace(/\D/g, '');
  const caret = box.selectionStart ?? box.value.length;
  let before = digitsOf(box.value.slice(0, caret));
  let after = digitsOf(box.value.slice(caret));
  const old = digitsOf(previous);

  // Only a dash was deleted, and it comes back: delete the digit behind it instead
  if (before + after === old && box.value.length < previous.length) {
    if (event.inputType === 'deleteContentBackward') before = before.slice(0, -1);
    if (event.inputType === 'deleteContentForward') after = after.slice(1);
  }

  // No US area code starts with 1, so a 1 entered there is the country code. A 1 that is
  // first because the digits before it were deleted stays: the person is correcting them.
  const entered = before.startsWith('1') && !old.startsWith('1');
  if (entered || /^1\d{10}/.test(before + after)) {
    if (before) before = before.slice(1); else after = after.slice(1);
  }

  // In a full box a further digit is refused, instead of pushing out the last one
  before = before.slice(0, Math.max(0, 10 - after.length));

  const text = formatPhoneNumber(before + after);
  if (box.value !== text) box.value = text;
  // Safari would move the focus to a box that is filled in without it
  if (document.activeElement === box) {
    const count = before.length;
    const position = count + (count > 3 ? 1 : 0) + (count > 6 ? 1 : 0);
    box.setSelectionRange(position, position);
  }
  return text;
};

// Obfuscation decoders.
// Contact details are stored encoded so they cannot be lifted out of the served
// source, and are decoded at render time. Same schemes the static pages use:
// ROT13 for text (about.html), digits-multiplied-by-3 for phone numbers
// (coaching.html, index.html).
const rot13 = (s) => {
  return s.replace(/[a-zA-Z]/g, c => String.fromCharCode((c <= 'Z' ? 90 : 122) >= (c = c.charCodeAt(0) + 13) ? c : c - 26));
};

const decodeObfuscatedDigits = (s) => {
  return s.replace(/\d+/g, match => parseInt(match) / 3);
};

// Cookie utilities for storing phone number for auto-sign-in
const setCookie = (name, value, days = 365) => {
  // Set cookie with expiration date
  const expires = new Date();
  expires.setTime(expires.getTime() + (days * 24 * 60 * 60 * 1000));
  document.cookie = `${name}=${value};expires=${expires.toUTCString()};path=/`;
};

const getCookie = (name) => {
  // Get cookie value by name
  const nameEQ = name + '=';
  const ca = document.cookie.split(';');
  for (let i = 0; i < ca.length; i++) {
    let c = ca[i];
    while (c.charAt(0) === ' ') c = c.substring(1, c.length);
    if (c.indexOf(nameEQ) === 0) return c.substring(nameEQ.length, c.length);
  }
  return null;
};

const deleteCookie = (name) => {
  // Delete cookie by setting expiration to past date
  document.cookie = `${name}=;expires=Thu, 01 Jan 1970 00:00:00 UTC;path=/;`;
};

