# v2 go-live readiness — checklist items 2–12

31 December 2026 (Asia/Manila). Proposal and preparation only. No live changes, costs, sign-ins or OAuth changes were made. Simon approves the launch.

## 2. Backups, exports and restore
- Cloudflare D1 Time Travel is complemented by the draft daily offsite backup plan below. Take an additional backup immediately before every release.
- Include every D1 table, especially `attachments`, `attachment_blobs`, `payment_proofs`, `payment_proof_files`, `signatures`, `signature_documents` and `contract_versions`. If Google Drive is enabled later, back up that private Drive separately and record the mapping to attachment IDs.
- **Restore test:** `python3 scripts/release/restore-test.py`. This test used **synthetic local data only**. A local export restored into a separate scratch database: 81 tables, 84/84 synthetic rows, identical content and schema, verified attachment bytes, integrity OK, no foreign-key issues. The scratch database was deleted. Results: `docs/v2-restore-test.json`. This was not a Cloudflare D1 Time Travel restore. It also did not test offsite backups. The saved restore result has 81 tables, while the current migration rehearsal through 0015 ends with 82. Repeat the restore test on the current schema and a full backup before release.
- Existing Owner report exports use `/api/reports/export`; this is not a full business export. A full export can be taken by the Owner directly from D1 together with external files. Recover individual records by restoring a backup into a separate scratch database, extracting the needed record and its dependencies, and reviewing the result before any approved write.

### DRAFT — daily offsite backup plan (for Simon's approval)
**Draft only. Nothing has been set up.** Cost is **₱0** unless Simon approves otherwise.

- **Where:** A private, non-shared folder in Simon's existing personal Google Drive, using only its available free storage. Export the full live D1 database and any files stored outside D1, then encrypt the backup before uploading. Record its date, size and checksum. Keep preview backups separate. If free storage runs out, stop and ask Simon.
- **When and retention:** Every night at 2:00 AM Manila time. Keep 30 daily backups and one monthly backup for each of the previous 12 months. Take an extra backup immediately before every release and keep it for at least 30 days. Never delete the last good backup after a failed run.
- **Access:** Only Simon, the Owner, and one named administrator approved by Simon, both using two-step verification. No public links. Store the encryption password and a recovery copy separately from Google Drive.
- **Cost:** ₱0 within existing free Google storage and free Cloudflare limits. Any paid storage, hosting or automation requires Simon's prior approval.
- **Monitoring:** Simon or the named administrator checks weekly that the daily backups completed.
- **Restore drill:** Before launch and every quarter afterward, restore an offsite backup into a separate local scratch database, never over live. Compare table counts, financial totals, attachment bytes, integrity and foreign keys. Record the result and securely delete the scratch copy.

- **Needs Simon:** approve backup destination, retention and access; a full self-service Owner export and individual-record recovery interface are not implemented.

## 3. Migration rehearsal and partial failure
- Live D1 `migranja-portal`: `43708e46-0ba5-49da-b91c-4da2b41ee1a0`. Read-only history before rehearsal: 0001–0005.
- Preview D1 `migranja-portal-preview`: `0511bc3e-ed3b-433d-a48f-afb18f34e681`.
- Rehearsed 0006–0015 in order on local SQLite using a read-only export of the live schema and **synthetic local data only** (synthetic sample and non-sample rows). All 10 passed, including 0015 for refund allocation reversals; 46 tables became 82. Existing rows and counts were unchanged, 2 contract versions survived 0011, and foreign-key and integrity checks passed. Columns and foreign keys match a database built from all repository migrations (the fresh local build omits D1's own `d1_migrations` table). Results: `docs/v2-migration-rehearsal.json`.
- Preview previously listed only 0001–0007. After verifying that all 185 expected schema objects and their columns existed, preview history was updated with 0008–0014 at 12:33 PM Manila. Those timestamps record the reconciliation, not the original application time. No migration was rerun.
- **During release:** verify the target database name and ID immediately before the backup, before each migration and before deployment. Apply each migration and its history entry atomically; stop at the first failure and keep the maintenance window active. Record which migrations completed. Include 0015 in the same ordered release and check preview and live migration history for 0015 beforehand. Do not rerun or manually undo 0011–0015 blindly.
- **If a migration fails midway:** inspect `d1_migrations` and the schema. If the failed migration rolled back, fix and rehearse the problem before resuming with the next unapplied migration. If the state is partial or uncertain, restore the pre-release backup or Time Travel bookmark after Simon approves, then verify counts, foreign keys and files. A simulated local mid-migration failure rolled back completely.
- Before the actual release, repeat the rehearsal through 0015 with a fresh full backup, because this rehearsal used the live schema with synthetic local data only.

## 4. Rollback
- **Decision owner (proposed):** Simon.
- Roll back for any privacy/access failure, missing or changed financial records, failed foreign-key checks, inability to sign in, or a failed critical Owner, Admin, Staff or client flow.
- Use a scheduled maintenance window. Before starting, have every device sync and confirm no pending offline operations, then stop writes. Recheck pending operations before rolling back.
- Local check against the migrated schema: all 166 static v1 SQL statements extracted from API `main` (`4bd2276`) prepared successfully. Basic event and contract inserts and updates also succeeded. Dynamic SQL and a full v1 application run were not tested. Details: `docs/v2-v1-compatibility.json`.
- Returning only the v1 code leaves v2 schema, including the refund allocation changes in 0015, and locks in place. Restoring the database loses writes made after the backup, so preserve those writes first and obtain Simon's approval. Bump the portal cache after a rollback so devices load the restored site.
- **Needs Simon:** approve the maintenance window and serve as rollback decision owner.

## 5. P2-2
- API commit **`fed65ce3390edd0f1cd9a0cbdac078af11147bf2`** binds missing Admin event fees and deposits as `NULL`. It is an ancestor of `preview-v2`.
- The current event insert in `src/index.js` retains `ev.fee ?? null` and `ev.deposit ?? null`; this binding does not depend on preview mode.
- Before tagging the release, verify `git merge-base --is-ancestor fed65ce <release-commit>`. If v2 is delayed, the fix can be carried separately to v1 after review.
- **Needs Simon:** approve creating and removing a real, non-sample Admin event on live after release.

## 6. Real-data mode
- API `68c857c`: payment proofs and their attachments now inherit `is_sample` from preview mode, the client link and its contract, quote or event. Outside preview, real records are stored as 0 and their storage backend is labeled `d1`.
- API `859040c`: the same distinction applies to signatures, signature documents, follow-ups and related audit entries.
- Existing client-link creation derives the flag from preview mode or the linked document. Feedback and event scheduling already derive it from the user and event.
- Existing records were not changed. v2 features remain gated to preview; enabling them on live requires a separate approved change.

## 7. Sample-data inventory and purge
- Read-only live inventory at 12:32 PM Manila: `docs/v2-live-sample-inventory.json`. There were **1,056 rows marked sample**, including **624 audit-log rows** and **4 sample users** (one Owner, one Admin, two Staff). The 432 non-audit sample rows include 55 events, 66 payments and 76 expenses.
- Accounts, areas, venues and stock locations also contain configuration rows. Live has one non-sample Owner and one non-sample Admin.
- Proposed procedure: back up live, refresh the inventory, produce a dry-run manifest, preserve real rows and `audit_log`, delete only verified sample rows, check foreign keys, disable sample users and demo mode, and revoke their sessions and links.
- Do not use the README smoke script on live without recording and cleaning every record it creates.
- **Needs Simon:** approve and perform any live purge or account change.

## 8. Staff onboarding
Draft instructions:
1. The Owner creates one account per person and assigns Owner, Admin or Staff. Each person sets a unique password; credentials are never shared.
2. For a forgotten password, the Owner verifies the person's identity and uses the account reset process. When someone leaves, disable the account and revoke its sessions and devices.
3. Train the Owner on payments, proofs and reports; Admin on bookings, events and scheduling; Staff on assigned events, shifts and offline use.
4. Send each client their private link through a confirmed private channel. No email or SMS is sent automatically. The client should not forward the link. Revoke it if sent to the wrong person.

- **Needs Simon:** provide staff identities, create live accounts and deliver training.

## 9. Physical iPads
Test list for each device:
1. Open the production portal in Safari, add it to the Home Screen and launch from that icon.
2. Sign in and confirm the correct role.
3. Download assigned work, enable airplane mode, reopen the app and complete a checklist.
4. Reconnect and confirm changes sync once.
5. Repeat with two iPads and confirm neither loses changes.
6. Log out on a shared iPad and confirm the next user cannot see downloaded data.
7. Enable and exit Guided Access.
8. Remove a device and confirm it can no longer access the portal.

- **Needs Simon or staff:** perform these tests on physical iPads.

## 10. Production storage and integrations
- Client links are generated as relative paths (`/client/#<token>`). The portal builds the copied link from `window.location.origin`, so a link created on the production site points to production.
- Proof files are currently stored privately in D1 as base64, which increases size by about one third. Each upload can be up to 5 MB.
- **Needs Simon:** choose production storage, including any Google Cloud service account or paid storage; decide how BIR receipts and invoices will be handled. After launch, verify a client link opens on `https://www.migranjaevents.com/client/`.

## 11. Security and privacy
- In source, v2 client and staff Phase 3 routes and the QA rate-limit bypass require `PREVIEW_MODE === "1"`. The root Wrangler configuration for the live Worker does not set `PREVIEW_MODE`.
- Payment proofs are Owner-only.
- Proposed retention: keep financial and signed-contract records according to the retention period chosen by Simon and the business's accountant; remove unnecessary client personal data after that period. Limit access to staff who need it for their role.
- Before launch, review correction and deletion requests for client records. Existing signed-contract locks intentionally prevent direct changes to signed content; corrections need a documented cancellation or replacement process.
- **Needs Simon:** verify deployed live settings and secrets without reusing preview credentials, approve retention and deletion policy, and handle any required privacy requests.

## 12. Release verification and operations
- Checked merge compatibility with this API branch and the site's `preview-v2`: both merge cleanly into their respective `main` branches at the time of checking. Recheck immediately before release and record exact API and site commits.
- Proposed approver: Simon.
- After release, on approved records, check Owner, Admin and Staff permissions and two separate client links for isolation. Check client revocation and logout.
- Use existing Cloudflare Worker observability to review errors. Proposed pilot: one Owner-supervised event, followed by a review before opening v2 to all bookings.
- **Needs Simon:** final launch approval, alert configuration or recipients, support contact, and pilot approval.
