-- Phase 4 slice 2: one internal feedback note and rating per event.
CREATE TABLE IF NOT EXISTS post_event_feedback (
  event_id TEXT PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '',
  rating INTEGER CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5)),
  is_sample INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT,
  test_run TEXT
);
