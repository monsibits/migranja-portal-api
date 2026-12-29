# Preview QA tests

These tests only target the Mi Granja preview and create dedicated sample events dated today and tomorrow.

- `phase1-api-tests.mjs`: Event Mode API acceptance tests.
- `phase1-browser-tests.mjs`: iPad browser and offline tests.
- `phase1-round1b-tests.mjs`: QA round 1 part B regression tests.
- `phase1-round2-tests.mjs`: QA round 2 part A tests for reconnecting, stale changes, clock skew, large photos and offline navigation. Also needs Playwright.
- `preview-fixtures.mjs`: creates and selects the dedicated test events.

Run from the repository root, for example `node scripts/qa/phase1-api-tests.mjs`.
Store preview test logins in the gitignored `.sample-staff-preview` file at the repository root, or set `PREVIEW_CREDENTIALS_FILE`. Do not commit credentials.
The round 1B browser tests need Playwright (`PLAYWRIGHT_MODULE` can point to an installed module).
