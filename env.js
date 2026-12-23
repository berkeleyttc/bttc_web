/**
 * Environment Configuration
 * 
 * Loads configuration constants for the BTTC Round Robin Registration app.
 * For production, you can override these values by creating a custom env.js file.
 */

const ENV = {
  // API Configuration
  API_URL: '/.netlify/functions/api', // Netlify function endpoint (for local dev, use 'http://0.0.0.0:8080')
  // API_KEY: 'secret', // Optional : Set API key for local dev (e.g., 'your-api-key-here')
  
  // Support Contact
  SUPPORT_PHONE: '510-926-6913',
  SUPPORT_METHOD: 'TEXT ONLY',

  // Payment details - stored ENCODED so they cannot be scraped from this file,
  // which is served as plaintext to every visitor. Decoded at render time by
  // rot13() / decodeObfuscatedDigits() in js/bttc-utils.js.
  // Do NOT put the readable values here.
  ZELLE_TEL_ENCODED: '+45322720986',   // digits / 3 -> the club Zelle number
  VENMO_HANDLE_ROT13: 'Ohaal-Yrr-3',   // rot13 -> the club Venmo handle
  
  // Registration Schedule
  // The API decides when registration opens and closes (its REGISTRATION_ settings, or
  // hours set on one event). This is only the usual opening time, shown as "Next
  // opening" before the next event has been created.
  REGISTRATION_OPENING_DAY: 4, // Thursday (0 = Sunday, 1 = Monday, ..., 4 = Thursday)
  REGISTRATION_OPENING_HOUR: 21, // 21:00 (9 PM)
  REGISTRATION_OPENING_MINUTE: 0,
  
  TIMEZONE: 'America/Los_Angeles',
  
  // Capacity Settings
  DEFAULT_PLAYER_CAP: 64,
  FALLBACK_PLAYER_CAP: 65,
  
  // Cache Settings (Time To Live in seconds)
  CACHE_TTL_ROSTER: 60,      // Roster cache TTL in seconds (default: 45s, range: 30-60s)
  
  // Phone Validation
  PHONE_NUMBER_LENGTH: 10,
  PHONE_COUNTRY_CODE: 1,
  
  // Development
  // Shows the registration form at any time. The API still refuses registrations outside
  // its hours: set REGISTRATION_OPENS_DAYS_BEFORE=365 on a local API to try them.
  DEV_OVERRIDE: false,
  
  // Registration Control
  // If true, registration is closed regardless of schedule (priority: DEV_OVERRIDE > REGISTRATION_CLOSED > the API)
  REGISTRATION_CLOSED: false
};

