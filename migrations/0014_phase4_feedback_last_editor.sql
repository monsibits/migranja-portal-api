-- Phase 4 slice 2: remember who last saved the internal feedback. Preview only.
ALTER TABLE post_event_feedback ADD COLUMN updated_by TEXT;
