-- QA round 1B: remember the client change time so offline conflicts resolve by when the change was made.
ALTER TABLE checklist_items ADD COLUMN client_changed_at TEXT;
ALTER TABLE run_sheet_steps ADD COLUMN client_changed_at TEXT;
ALTER TABLE incidents ADD COLUMN client_changed_at TEXT;
ALTER TABLE event_arrivals ADD COLUMN client_changed_at TEXT;
