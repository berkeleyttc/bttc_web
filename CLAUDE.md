# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is the main website for the Berkeley Table Tennis Club (BTTC). It is a static HTML/CSS/JS site with Vue.js 3 apps (loaded via CDN, no build step) hosted on Netlify, with a Netlify Functions proxy that hides backend credentials.

## Local Development

There is no build system. Files are edited and deployed as-is.

**Option 1 — Direct backend connection (simpler):**
1. Set `API_URL: 'http://0.0.0.0:8080'` in `env.js`
2. Start the backend API on port 8080
3. Open HTML files directly in the browser

**Option 2 — With Netlify function proxy (production-like):**
1. Create `.env` with `BTTC_API_URL` and `BTTC_API_KEY`
2. Set `API_URL: '/.netlify/functions/api'` in `env.js`
3. Run `netlify dev` — serves the site at `http://localhost:8888`

**Test the proxy:**
```bash
curl http://localhost:8888/.netlify/functions/api/rr/roster
```

## Architecture

### Two config files
- **`env.js`** — Frontend config, checked into git. Controls `API_URL`, registration schedule, player cap, cache TTL, etc.
- **`.env`** — Backend secrets (not in git). Used only by the Netlify function: `BTTC_API_URL`, `BTTC_API_KEY`.

### API proxy pattern
Frontend → `/.netlify/functions/api` → Netlify function adds auth headers → hidden backend API. This keeps the backend URL and API key out of frontend code.

`netlify/functions/api.js` holds an allowlist of routes. Public routes are open; admin routes need the signed session from `admin-login.js` (a cookie, plus a key that the open admin page keeps in memory, so reloading or leaving it signs the admin out); everything else is refused. When a page needs a new API route, add it to the list there. Admin sign-in needs `ADMIN_USERNAME`, `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` (32+ characters) and has no defaults.

### Tests
`node --test tests/*.test.js` (Node 20, no packages to install). GitHub runs them on every pull request (`.github/workflows/tests.yml`).

### Releasing
- Before the first release with the signed admin session, set the three `ADMIN_` values in Netlify. Until then nobody can sign in to the admin page.
- When a release needs a change in the API too, release both one right after the other, while no event is open (see `DEPLOYMENT.md` in the API repo).

### Vue.js apps (loaded via CDN)
Each app is a self-contained directory with its own `index.html`, JS, and CSS:
- **`registration/`** — Weekly round-robin registration
- **`roster/`** — Player roster display
- **`signup/`** — New player profile creation
- **`admin/`** — Admin dashboard with approval workflow and audit log (multi-component: `shell.js` handles auth/nav, `admin.js` handles approvals, `audit.js` handles audit log)

### Shared utilities
**`js/bttc-utils.js`** — Used across Vue apps: `getErrorMessage()`, `getFetchOptions()`, `handleApiResponse()`, `validatePhone()`, `formatPhoneNumber()`, `validateToken()`, `getSupportContact()`.

### Static content
- `draw-brackets/` — Round robin bracket pages. The Windows scoring program overwrites this folder every week from templates on the club's computer, so a change made here doesn't last. Change `draw-brackets-templates/`, and copy it to that computer too
- `results/` — Historical results (900+ subdirectories, not programmatically generated)
- Navigation is duplicated across HTML files — there is no templating system

## Key Constraints

- **Do not introduce a build system, bundler, or server-side templating** — the site is intentionally flat and static
- **Do not refactor navigation into shared includes** — duplication is intentional
- **Do not modify `old/` or `results/`** — legacy/archival content
- For new tournaments, copy templates from `draw-brackets-templates/`
