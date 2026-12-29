# Preview QA tests

These tests only target the Mi Granja preview and create dedicated sample events dated today and tomorrow.

- `phase1-api-tests.mjs`: Event Mode API acceptance tests.
- `phase1-browser-tests.mjs`: iPad browser and offline tests.
- `phase1-round1b-tests.mjs`: QA round 1 part B regression tests.
- `phase1-round2-tests.mjs`: QA round 2 part A tests for reconnecting, stale changes, clock skew, large photos and offline navigation. Also needs Playwright.
- `phase1-low-tests.mjs`: incident resolution notes, disclosure header sizes and expired changes on the device. Needs Playwright.
- `test-target-tests.mjs`: offline checks that tests default to preview.
- `preview-fixtures.mjs`: creates and selects the dedicated test events.

Run from the repository root, for example `node scripts/qa/phase1-api-tests.mjs`.
Store preview test logins in the gitignored `.sample-staff-preview` file at the repository root, or set `PREVIEW_CREDENTIALS_FILE`. Do not commit credentials.
The round 1B browser tests need Playwright (`PLAYWRIGHT_MODULE` can point to an installed module).

## Test target

All tests, including `scripts/smoke.mjs` and `scripts/ui-smoke.mjs`, default to the preview site and API.
Running the smoke tests against live requires both `--target=live` and `CONFIRM_LIVE_TESTS=yes`.
`PORTAL_API_URL` and `PORTAL_URL` must match the selected target; mismatched overrides are rejected.
The Phase 1 tests in this directory only run against preview.
Preview smoke tests read `.sample-staff-preview`; live smoke tests read `.sample-staff` unless a separate credential file is specified.

## Phase 2 and accounting

- `phase2-api-tests.mjs` and `phase2-browser-tests.mjs`: POS, payment schedules and stock counts.
- `accounting-regression-tests.mjs`: offline comparison with the reports before Phase 2, using in-memory SQLite (Node with `node:sqlite`).
- `accounting-preview-tests.mjs`: existing event income alongside POS sales on preview. Run when no other tests are writing to preview.
- `phase2-b28-tests.mjs`: B28 test-target and live-isolation checks. Optionally verifies saved regression results and read-only live count snapshots with `--results=<dir> --before=<file> --after=<file>`.

## Cleanup and QA fixes

- `phase2-fixes-tests.mjs`: Admin event creation, invalid test markers and export permissions.
- `phase2-cleanup-css-tests.mjs`: offline checks for shift-consistent cleanup and portal CSS. The CSS check reads `/workspace/migranja-refresh` or `SITE_REPO`.
- `scripts/cleanup/preserve-pos-shifts.mjs`: used by the preview cleanup to keep or delete each POS shift together with all its sales and ledger entries.
