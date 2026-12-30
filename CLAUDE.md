# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is the main website for the Berkeley Table Tennis Club (BTTC). It is a static HTML/CSS/JS site with Vue.js 3 apps (loaded via CDN, no build step) hosted on Netlify, with a Netlify Functions proxy that hides backend credentials.

## League Manager port — read this before writing code

A port of the club's WinForms round-robin manager adds a fifth Vue app here, at `/leaguemanager/`.
The whole plan lives outside this repo, at `port-planner/.scratch/league-manager-port/map.md` in the
`bttc_rr` repo — start there for any question about what the port does or why.

**Work on `feature/league-manager`.** It is pushed and tracking. Do not commit port work to `main`.

**Never `git add -A` in this repo.** The working copy's `env.js` differs from `origin/main`: it
hardcodes the backend host, a **live `API_KEY` and an `ADMIN_PASSWORD`**, none of which are on
`origin/main`, where `API_URL` is the Netlify proxy. This repo is **public** and the branch has an
upstream, so one careless stage-and-push publishes both credentials. Stage by path, every time.

**`main` requires a pull request** — classic branch protection. Two things follow:

- The port lands on `main` through a PR, not a push.
- **Do not touch that protection rule.** The `BTTC Publisher` GitHub App sits on its *Allow specified
  actors to bypass required pull requests* list, and that bypass is the only reason the API can
  publish results and brackets into this repo. Remove it — during a settings tidy-up, or by
  rebuilding the rule — and every publish fails with *"Changes must be made through a pull request"*,
  a message that never mentions the port and that nothing detects.

**At cutover, this repo is pushed first**, then `bttc_api` — two apps here (`registration/` and
`signup/`) switch to reading status codes instead of `success: false`. They still understand
`success: false`, so nothing breaks in the minutes between the two pushes.

**The dev site is Netlify's deploy preview of the draft PR** from `feature/league-manager` to
`main` (ticket 34; there is no `staging` branch — that design was reversed). While the branch is in
test it carries one commit flipping `netlify/functions/api.js`'s `USE_DEV_API` to `true`, which is
that file's own convention for PR reviews; the preview then reaches `bttc-api-dev` through
`BTTC_API_DEV_URL` / `BTTC_DEV_API_KEY` on the site, which `[context.deploy-preview]` already
inherits. `bttc-api-dev` publishes **to this branch** (`BTTC_GH_BRANCH`), so a rehearsal publish
rebuilds the preview and never the club site — and leaves commits authored by *BTTC Publisher* on
the branch, which GitHub writes as `bttc-publisher[bot]`. List them with
`git log origin/main..HEAD --author='bttc-publisher\[bot\]'` — the plain-English name matches
nothing.

**Re-decided 2026-12-28 (runbook step 28·0): they are NOT rebased out.** `main` has been merged into
this branch, and a rebase would drop those merges and bring their conflicts back. Instead
`tools/dev-environment.sh --cutover-clean` in the planner makes **one ordinary commit** that puts
every rehearsed page back to what `main` has and sets `USE_DEV_API` to `false`, leaving alone (and
naming) any page a person edited after the last publish — read those; none may name a rehearsal
night. Then push normally. **Never force-push this branch.** The rehearsal commits stay in its
history, which ticket 34 Q8b accepted because the branch has been public all along; what keeps their
real names out of `main` is that **step 28a is a squash merge**, so `main` gets one commit without
them.

**`/leaguemanager/` uses native ES modules**, the first in this repo. Modules are not a build step, so
the no-bundler constraint below still holds — but **Local Development Option 1 will not work for this
app**, because `file://` cannot load modules. Use `netlify dev`.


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

`netlify/functions/api.js` holds an allowlist of routes. Public routes are open; admin routes need the signed session from `admin-login.js` (a cookie, plus a key that the open admin page keeps in memory, so reloading or leaving it signs the admin out); League Manager routes pass on its operator token (`X-User-Auth`), which the API checks; everything else is refused. The API does not check that token on `PUT /player/{id}` and `POST /events/update`, so the proxy has the API check it first (`OPERATOR_CHECKED_HERE`). When a page needs a new API route or query parameter, add it to the list there. Admin sign-in needs `ADMIN_USERNAME`, `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` (32+ characters) and has no defaults.

### Tests
`node --test tests/*.test.js leaguemanager/test/*.test.js` (no packages to install).

**Node 22 or newer**, not 20. There is no `package.json` anywhere in this repo, so `leaguemanager/`'s
ES-module test files are parsed as modules only by Node's automatic syntax detection, which is on by
default from **v22.7**. On Node 20 every one of them fails with *"Cannot use import statement outside
a module"*; `tests/` is CommonJS and runs on either. Do not use the bare-directory form
`node --test leaguemanager/test/`: it fails on Node 24 (`leaguemanager/test/README.md:14-15`).

GitHub runs both suites on every pull request (`.github/workflows/tests.yml`). That workflow arrived
on `main` after ticket 27 Q3 had recorded that this repo would get no workflow at all, so the Q is
overtaken; it was extended from `tests/*.test.js` to both globs, and pinned to Node 22, when the port
branch merged `main`.

### Releasing
- Before the first release with the signed admin session, set the three `ADMIN_` values in Netlify. Until then nobody can sign in to the admin page.
- When a release needs a change in the API too, release both one right after the other, **while no
  event is open** — this repo first, then `bttc_api` (see the cutover note above). The rule itself is
  recorded in the port planner's `assets/cutover-runbook.md`; `DEPLOYMENT.md` in the API repo does
  **not** state it. Repoint this line at the API repo's `CUTOVER.md` once the runbook lands there.

### Vue.js apps (loaded via CDN)
Each app is a self-contained directory with its own `index.html`, JS, and CSS:
- **`registration/`** — Weekly round-robin registration
- **`roster/`** — Player roster display
- **`signup/`** — New player profile creation
- **`admin/`** — Admin dashboard with approval workflow and audit log (multi-component: `shell.js` handles auth/nav, `admin.js` handles approvals, `audit.js` handles audit log)
- **`leaguemanager/`** — the Friday-night round-robin operator console. **The odd one out, deliberately:** native ES modules (`app.js` + `store.js` + `api.js` + seven `tabs/`), a `store.js` of named reactive exports rather than props-and-emits, its own error vocabulary in `api.js`, and its own design tokens in `ds.css` scoped to `#lm-app`. It loads **neither `env.js` nor `js/bttc-utils.js`** — see below.

### Shared utilities
**`js/bttc-utils.js`** — Used across Vue apps: `getErrorMessage()`, `getWireErrorMessage()`, `postChange()`, `getChangeError()`, `getFetchOptions()`, `handleApiResponse()`, `validatePhone()`, `formatPhoneNumber()`, `validateToken()`, `getSupportContact()`.

**`leaguemanager/` uses none of them, and that is a decision rather than an oversight.** `getErrorMessage()` appends *"contact BTTC support at 510-926-6913 (TEXT ONLY)"* to every branch, which is right for a player stuck on a registration form and wrong for the operator, who **is** the person you would be calling. `leaguemanager/api.js` carries an operator vocabulary instead — thirty-four codes mirroring `bttc_api/helpers/errors.py`, each naming what to do. The cost is named rather than hidden: **two error-mapping functions on one origin.** There is also a mechanical reason: a module cannot `import` a bare top-level `const` from a classic script, so the dependency would be invisible to `node --test` and to any reader.

`env.js` gains nothing for the same kind of reason: every setting that app needs comes from `GET /rr/session`, and declaring them a second time in a hand-edited file checked into git is drift with nothing to catch it.

### Two login systems on one origin
`admin/` and `leaguemanager/` authenticate differently and **neither is wrong**. `admin/` has one shared account: `netlify/functions/admin-login.js` signs the session with `ADMIN_SESSION_SECRET` and the proxy checks it. League Manager's `POST /rr/login` names one operator, is signed with a Fly secret and is checked by the API. `admin/` is not migrated, by decision. An admin session opens no League Manager route and an operator token opens no admin route, except `POST /events/update`, which accepts either. League Manager keeps its session in `sessionStorage` under `bttc_lm_*`; the admin page stores nothing — **do not share them.**

### Static content
- `draw-brackets/` — Round robin bracket pages, replaced every week, so a change made here doesn't last. `bttc_api` publishes them from cutover, from its own templates in `roundrobin/templates/`. Until then the Windows scoring program overwrites the folder from templates on the club's computer: change `draw-brackets-templates/`, and copy it to that computer too
- `results/` — Results, 900+ subdirectories. New sessions are published by `bttc_api` from cutover; older files were made by the desktop app
- Navigation is duplicated across HTML files — there is no templating system

## Key Constraints

- **Do not introduce a build system, bundler, or server-side templating** — the site is intentionally flat and static
- **Do not refactor navigation into shared includes** — duplication is intentional
- **Do not modify `old/` or `results/`** — legacy/archival content
- For new tournaments, copy templates from `draw-brackets-templates/`
