-- Phase 1: iPad Event Mode, devices, run sheets, checklists v2, attachments, sync_ops, incidents, arrivals.

CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  user_id TEXT NOT NULL,
  last_sync_at TEXT,
  app_version TEXT,
  pending_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS run_sheet_steps (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  time TEXT,
  title TEXT NOT NULL,
  owner TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  done_at TEXT,
  done_by TEXT,
  notes TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  client_uuid TEXT,
  device_id TEXT,
  updated_at TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

ALTER TABLE hk_templates ADD COLUMN event_type TEXT;
ALTER TABLE hk_template_items ADD COLUMN requires_photo INTEGER NOT NULL DEFAULT 0;

ALTER TABLE checklists ADD COLUMN phase TEXT;
ALTER TABLE checklists ADD COLUMN device_id TEXT;
ALTER TABLE checklists ADD COLUMN started_at TEXT;
ALTER TABLE checklists ADD COLUMN completed_at TEXT;
ALTER TABLE checklists ADD COLUMN signed_off_by TEXT;
ALTER TABLE checklists ADD COLUMN signed_off_at TEXT;
ALTER TABLE checklists ADD COLUMN round_no INTEGER NOT NULL DEFAULT 1;
ALTER TABLE checklists ADD COLUMN client_uuid TEXT;

ALTER TABLE checklist_items ADD COLUMN requires_photo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE checklist_items ADD COLUMN done_by TEXT;
ALTER TABLE checklist_items ADD COLUMN done_at TEXT;
ALTER TABLE checklist_items ADD COLUMN client_uuid TEXT;
ALTER TABLE checklist_items ADD COLUMN device_id TEXT;
ALTER TABLE checklist_items ADD COLUMN updated_at TEXT;

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  event_id TEXT,
  storage_backend TEXT NOT NULL DEFAULT 'd1_preview',
  r2_key TEXT,
  drive_file_id TEXT,
  filename TEXT,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL DEFAULT 0,
  taken_at TEXT,
  uploaded_by TEXT,
  device_id TEXT,
  client_uuid TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS attachment_blobs (
  attachment_id TEXT PRIMARY KEY,
  data_base64 TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_ops (
  id TEXT PRIMARY KEY,
  client_uuid TEXT NOT NULL UNIQUE,
  device_id TEXT,
  user_id TEXT,
  entity TEXT NOT NULL,
  entity_id TEXT,
  result_json TEXT,
  received_at TEXT NOT NULL,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'other',
  severity TEXT NOT NULL DEFAULT 'medium',
  detail TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  reported_by TEXT,
  resolved_at TEXT,
  resolved_by TEXT,
  resolution_notes TEXT,
  client_uuid TEXT,
  device_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS event_arrivals (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'supplier',
  name TEXT NOT NULL,
  expected_at TEXT,
  arrived_at TEXT,
  arrived_by TEXT,
  notes TEXT,
  client_uuid TEXT,
  device_id TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT,
  is_sample INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);
CREATE INDEX IF NOT EXISTS idx_run_sheet_event ON run_sheet_steps(event_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_run_sheet_uuid ON run_sheet_steps(client_uuid);
CREATE INDEX IF NOT EXISTS idx_checklists_event_phase ON checklists(event_id, phase);
CREATE INDEX IF NOT EXISTS idx_attachments_entity ON attachments(entity, entity_id);
CREATE INDEX IF NOT EXISTS idx_attachments_event ON attachments(event_id);
CREATE INDEX IF NOT EXISTS idx_attachments_uuid ON attachments(client_uuid);
CREATE INDEX IF NOT EXISTS idx_incidents_event_status ON incidents(event_id, status);
CREATE INDEX IF NOT EXISTS idx_incidents_uuid ON incidents(client_uuid);
CREATE INDEX IF NOT EXISTS idx_arrivals_event ON event_arrivals(event_id);
CREATE INDEX IF NOT EXISTS idx_arrivals_uuid ON event_arrivals(client_uuid);
CREATE INDEX IF NOT EXISTS idx_sync_ops_device ON sync_ops(device_id, received_at);
