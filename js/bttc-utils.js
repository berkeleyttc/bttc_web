// BTTC Shared Utilities
// Common functions used across Vue.js applications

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
    if (status >= 500) {
      return `Server error: The service is experiencing technical difficulties. Please try again in a few moments or ${supportContact}.`;
    }
    if (status === 404) {
      return `Service not found. Please ${supportContact}.`;
    }
    if (status === 503) {
      return `Service unavailable: The service is temporarily down for maintenance. Please try again later or ${supportContact}.`;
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
    } catch {
      errorMessage = response.statusText || `HTTP ${response.status}`;
    }
    
    const error = new Error(errorMessage);
    error.response = response;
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

// Registers, unregisters or signs up a player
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
    return await handleApiResponse(response);
  } finally {
    request.done();
  }
};

// Why postChange failed. Unless the API refused the request (4xx), nobody knows whether
// it was carried out: only the answer may have been lost, or it may still be running.
const getChangeError = (error, change, howToCheck) => {
  if (error?.response?.status < 500) return getErrorMessage(error, change);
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
  const cleaned = String(phoneString ?? '').replace(/\D/g, '').slice(0, 10);
  
  // Format as xxx-xxx-xxxx
  if (cleaned.length <= 3) {
    return cleaned;
  } else if (cleaned.length <= 6) {
    return `${cleaned.slice(0, 3)}-${cleaned.slice(3)}`;
  } else {
    return `${cleaned.slice(0, 3)}-${cleaned.slice(3, 6)}-${cleaned.slice(6)}`;
  }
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

