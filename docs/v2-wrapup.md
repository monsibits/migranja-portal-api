# Mi Granja v2 wrap-up

31 December 2026 (Asia/Manila). Ready for Kiya's final end-to-end pass. Kiya approved Phase 4 slice 2 at p21, completing D1–D10 of the Phase 4 brief. Everything below is on **preview-v2** and preview deployments only, using sample data at ₱0 added cost. Main is still v1: API `4bd2276`, site `08a67fd`.

## Phases

| Phase | What was built | Final commits | Deployments | Cache |
|---|---|---|---|---|
| 0 | Separate preview Worker, database and site; installable portal PWA, offline page and caches | API `5365076`; site `af2fbcd` (shared start with Phase 1) | First Worker version `eca74011-7dc5-4210-a8a0-52b6063b359a`; first Pages `60b45e89-0bc6-45a7-8821-7ff3d69951dd` | `mg-portal-shell-v2-p1` |
| 1 | iPad Event Mode: run sheets, walkarounds, incidents, photos, turnover, check-in, offline sync and device management | API `bf41353`; site `04303a4` | Worker version `de922e39-35f2-427a-9180-1fa01191b916`; Pages `609675aa-e7ec-42e9-8908-8e2b1aa3d498` | `mg-portal-shell-v2-p5` |
| 2 | Offline POS, cash shifts, voids, payment schedules, stock counts and accounting integration | API `f321b20`; site `ab37b94` | Worker `4567f55c-b729-47f4-9d86-98de62247529`; Pages `d2dfc0c6-ef51-4970-9f21-50733fc47880` | `mg-portal-shell-v2-p7` |
| 3 | Private client links, payment proofs, contract versions and e-signatures, lead follow-ups and visual polish | API `e67a179`; site `9f80942` | Worker `d2f6c203-9076-4fe3-afee-430076cb7f46`; Pages `ed7fc8da-9fb8-4275-a3fe-e773ac2c7cb2` | `mg-portal-shell-v2-p11` |
| 4 | Owner weekly oversight, staff scheduling by event, offline My schedule, printable post-event reports with CSV and internal feedback | API `2a01841` (deployed), later test-only commits; site `4973f81` | Worker **`7e347579-e792-4ce7-9988-83dc7cf77e08`**, version `50e3cd2d-0791-42c5-9b76-715f7b6d075f`; Pages **`b2c1e85b-a742-42b6-a233-bf9611b9d7f7`** (branch `preview`) | **`mg-portal-shell-v2-p21`** |

Phases 0 and 1 were first committed together. For those phases, Cloudflare no longer lists the Worker deployment IDs, so Worker version IDs are shown; the deployments are matched to each phase by time. The current preview is the Phase 4 deployment.

## Preview access

- Portal: https://migranja-preview.pages.dev/portal/
- API: https://migranja-portal-preview.migranja-events.workers.dev
- Client page: https://migranja-preview.pages.dev/client/ — clients use the private link generated in **Sales → Quotes or Contracts → Client link**; clients have no password login.
- Test logins for Owner, Admin and Staff: `/workspace/migranja-portal-api/.sample-staff-preview` (gitignored). Do not copy passwords elsewhere.

## Final test matrix

**31/31 test suites passed, with 365/365 checks passing**, counting the successful reruns. Logs: `/workspace/migranja-v2/v2-wrapup/`.

| Phase | Suites | Passed |
|---|---|---|
| 0 | API smoke 52/52; UI smoke 49/49 (48 UI checks and deployed-version check) | **101/101** |
| 1 | Event Mode API 18/18; Event Mode browser 6/6; QA round 1B 17/17; QA round 2 8/8; Low-priority fixes 3/3; Test-target defaults 4/4 | **56/56** |
| 2 | Admin, markers and exports 3/3; Preview accounting 6/6; POS and payments API 20/20; POS browser 5/5; Offline accounting 7/7; Cleanup and CSS 4/4; Preview isolation (B28) 4/4 | **49/49** |
| 3 | Slice 1 API 7/7; Slice 1 browser 5/5; Rate limits 9/9; Cleanup 3/3; Versions and follow-ups 2/2; Slice 2 API 10/10; Slice 2 browser 8/8; Cancellation 1/1 | **45/45** |
| 4 | Oversight API 53/53; Oversight browser 13/13; Scheduling API 11/11; Post-event report API 7/7; Scheduling and report browser 10/10; Report printing 4/4; Roster navigation 9/9; Follow-up fixes 7/7 | **114/114** |

- **D8:** The dashboard, Owner and Admin event rosters, online and offline Staff schedule, report lists, Owner/Admin/Staff reports and the offline Staff report passed at **390×844, 768×1024 and 1024×768**, with no CSP violations. The Phase 3 browser tests also passed 33 layout checks at the same sizes.
- **Initial failures, all resolved:** The offline accounting test could not load an exported function (0/7); two export helpers lacked the shared preview-target guard (B28 1/4); the two permanent sample events had stale dates (Phase 1 round 2, 7/8); and the Staff logout menu closed after reconnecting (scheduling browser, 9/10). Only tests changed. Every affected suite then passed in full. The Phase 1 round 2 test now resets those two sample events to today and tomorrow in Manila time.
- **D10:** The cleanup dry run selected **714 rows**. Applying it deleted **714**, with 0 errors and 0 foreign-key issues. `audit_log` remained at **6,523 rows**. Three rows linked to protected QA data were retained. Preview cleanup leaves some POS test-device and earlier QA records that it does not select unless positively marked.
- **A3:** After cleanup, a read-only check at 12:06 PM (Manila) found all **46 live tables** with the same counts as `/workspace/migranja-v2/phase2/live-before.json`: **0 differences**.

## Known limits and open items

- **P2-2:** On live, creating an event as Admin returns 500. The fix is on preview and ships with v2.
- **Google Drive photos:** Waiting on Simon's answer about a Google Cloud service account. Photos currently use private preview storage.
- **BIR official receipts:** Simon decides how to handle official receipts and invoices before any real data is entered. The system does not issue them.
- **v1 go-live waits for v2.**
- Physical iPad installation, Guided Access and a full run with two physical iPads have not been tested.
- Oversight is Owner-only; there is no separate Admin operational oversight dashboard.
- v2 features are gated to preview mode in the API and to the preview host in the site. Merging alone will not enable them on live.
- No automatic emails or SMS are sent.
- Preview `d1_migrations` records only 0001–0007; 0008–0014 were applied directly to preview and their features are tested.

## Proposed go-live checklist

**Proposal only. Nothing gets done without Simon's go.** Kiya's final end-to-end pass should come first.

1. Resolve the open decisions above and prepare a reviewed change that enables v2 on live without enabling preview-only test features.
2. Record the current live Worker and Pages deployments. **Back up live D1** (`migranja-portal`, `43708e46-0ba5-49da-b91c-4da2b41ee1a0`), save the export outside Cloudflare and record the D1 Time Travel bookmark.
3. Apply live migrations **in order**, 0006 through 0014: `0006_phase1_event_mode.sql`, `0007_round1b_sync.sql`, `0008_phase2_pos.sql`, `0009_phase3_client_links.sql`, `0010_phase3_slice2.sql`, `0011_contract_version_history.sql`, `0012_signed_contract_locks.sql`, `0013_phase4_post_event_feedback.sql`, `0014_phase4_feedback_last_editor.sql`. Do not copy preview data or apply preview seeds.
4. **Merge `preview-v2` to `main`** in both repositories and deploy the API Worker, then the site. Bump the service worker cache.
5. **Smoke-test** with explicit live approval: sign in as each role, confirm Admin can create an event, check Event Mode, POS, payment schedules, a client link, scheduling and reports, and confirm the new cache loads.
6. **Roll back if needed:** restore the previous live Worker and Pages deployments and bump the cache so devices receive the restored site. Restore live D1 from the backup only if the data itself must be reverted, after saving any writes made since the backup.

## Suggested end-to-end script for Kiya

Use only preview and name new records **SAMPLE**. Sign out between roles or use separate browser profiles.

1. **Owner — booking and money.** Create a SAMPLE event for today with a fee and a payment schedule. In Sales, create a SAMPLE contract linked to that event and generate a client link for the contract.
2. **Client.** Open the private link without logging in. Check that only this client's document, payment schedule and balance appear. Upload a SAMPLE payment proof, then sign the contract with a name and consent. Print the signed copy.
3. **Owner — verify client activity.** Confirm the contract is Signed in Sales. Confirm the proof did not mark anything paid; record a test payment manually and check the balance. Revoke the link and confirm the client page no longer opens.
4. **Admin — events and staffing.** Create a SAMPLE event without fees to confirm P2-2. Assign the Carlo sample Staff account on both today's event and another event, with role, call time and end time. Change an assignment, and try an overlapping assignment to confirm it is blocked. Switch quickly between the two events and confirm each shows only its own roster.
5. **Staff — event day.** Open My schedule and confirm only your own assignments and your teams appear. Download the schedule, go offline, reload, and confirm it is still available. In Event Mode, download the event, go offline, complete a run-sheet step and checklist, and add an incident with a photo. Reconnect and confirm everything syncs once.
6. **Admin or Owner — POS and closing.** Open a POS shift, record a sale linked to the event and an expo sale, and void one sale. Close the shift and check the cash variance. In Event Mode, sign off the turnover checklist. As Admin, confirm a stock count can be submitted or approved.
7. **Post-event report.** As Owner, open `#/post-event-report` for the event. Resolve any remaining incidents or checklists, add internal feedback, download the CSV and print the A4 report. As Admin and assigned Staff, open the same report and exports and confirm no money appears.
8. **Owner — oversight.** Open `#/oversight`, move between weeks, open an exception link and confirm it reaches the right record. Check the audit log for the actions taken.
9. **Role checks and logout.** As Admin and Staff, confirm `#/oversight` is refused, and as Staff confirm an unassigned event's report is refused. Repeat key screens at phone and iPad sizes. Log out as Staff and confirm downloaded offline data is cleared. Record the IDs of any new test data so it can be cleaned up after a dry run.
