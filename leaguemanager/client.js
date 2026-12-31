/**
 * `client.js` -- the one live `api.js` client, wired to the browser.
 *
 * `api.js` takes its `fetch`, its base URL and its credential readers as arguments so
 * that `node --test` can drive it. **Something still has to supply the real ones**, and
 * this is the smallest module that can: `app.js` imports the seven tabs, so a tab
 * importing the client back from `app.js` would be a cycle whose only defence is that
 * nothing touches the binding during module evaluation. That works, right up until
 * someone adds a top-level call.
 *
 * An addition to ticket 23 Q16's manifest, like `persist.js` and `search.js`, and for
 * the same kind of reason: the manifest names what must exist, not what may not.
 */
import { createClient } from './api.js';
import {
  sessionId as readOrMakeSessionId, newSessionId, holdSessionId, readAuth,
} from './persist.js';
import { ui } from './store.js';

/**
 * This tab's lease identity (ticket 14 Q6), generated once. Only `claimTab` replaces it.
 *
 * Generated **here**, at module scope, rather than inside the app's `setup()`: the
 * lease is keyed `{user_id, session_id}` and a second `createApp` on the same page
 * must not mint a second identity for the same tab.
 */
function randomHex() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

let tabSessionId = readOrMakeSessionId(window.sessionStorage, randomHex);
let claim = null;

/**
 * The id, once it is certain that no other tab uses it: a duplicated tab gets a new one.
 * Wait for this before asking for the lease.
 */
export async function claimTab() {
  claim ??= (async () => {
    const letGo = await holdSessionId(navigator.locks, tabSessionId);
    if (letGo) return letGo;
    tabSessionId = newSessionId(window.sessionStorage, randomHex);
    return holdSessionId(navigator.locks, tabSessionId);
  })();
  await claim;
  return tabSessionId;
}

/** The page is going away, or into the back/forward cache, where it must hold nothing. */
export function unclaimTab() {
  if (claim) claim.then((letGo) => letGo && letGo());
  claim = null;
}

/**
 * Credentials are read through closures rather than captured, so a re-auth swaps the
 * token underneath every caller without rebuilding anything that holds one. That is
 * what lets the overlay leave the app mounted.
 */
export const api = createClient({
  fetchImpl: (...args) => window.fetch(...args),
  getToken: () => (readAuth(window.sessionStorage) || {}).token || null,
  getSessionId: () => tabSessionId,
  // A 401 on ANY call puts the sign-in window over the still-mounted app (ticket 23 Q15).
  onAuthExpired: () => { ui.reauth = true; ui.gateError = ''; },
});
