-- SAMPLE Event Mode seed for preview (today and tomorrow in Asia/Manila, plus templates).
-- Safe to run once; uses INSERT OR IGNORE.

INSERT OR IGNORE INTO clients (id, name, contact, email, company, notes, created_at, created_by, is_sample) VALUES
  ('cli-em-today', 'SAMPLE · Mendoza-Reyes Wedding', '0917-555-0191', 'mendoza.wedding@sample.invalid', NULL, 'Event Mode today sample client', '2026-12-01T00:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1),
  ('cli-em-tomorrow', 'SAMPLE · Villa Clara Year-End Dinner', '0917-555-0192', 'villaclara@sample.invalid', 'Villa Clara Holdings', 'Event Mode tomorrow sample client', '2026-12-02T00:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1);

INSERT OR IGNORE INTO events (id, date, client, title, type, package, pax, venue, status, fee, deposit, contract_total, client_id, coordinator_id, created_at, created_by, is_sample) VALUES
  ('evt-em-today', date('now', '+8 hours'), 'SAMPLE · Mendoza-Reyes Wedding', 'SAMPLE · Mendoza-Reyes Garden Reception', 'Wedding', 'SAMPLE · Garden wedding', 120, 'Amore Garden', 'Confirmed', 197000, 100000, 197000, 'cli-em-today', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', '2026-12-01T00:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1),
  ('evt-em-tomorrow', date('now', '+8 hours', '+1 day'), 'SAMPLE · Villa Clara Year-End Dinner', 'SAMPLE · Villa Clara Thanksgiving Dinner', 'Corporate', 'SAMPLE · Corporate lunch', 85, 'Ballroom', 'Confirmed', 123750, 60000, 123750, 'cli-em-tomorrow', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', '2026-12-02T00:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1);

INSERT OR IGNORE INTO event_details (event_id, headcount, menu, setup, timeline, notes, coordinator_id, is_sample, created_at, created_by) VALUES
  ('evt-em-today', 120, 'Garden buffet: roast beef, herb chicken, pasta, salad bar, dessert station', '12 round tables of 10, string lights on, whiteTiffany chairs, cake table by fountain. Suppliers: Bloom & Stem Florals, SoundCraft Lights & Audio, Golden Spoon Catering.', '13:00 | Supplier ingress & florist setup | Operations
15:00 | Sound check & garden lights test | Audio Lead
16:30 | Buffet station & cocktail setup | Kitchen
17:30 | Guest arrival & welcome drinks | Front Desk
18:30 | Grand entrance & dinner service | Coordinator
20:30 | Cake cutting & program | Coordinator
22:00 | Guest egress & turnover start | Housekeeping', 'Backup canopy on standby if light rain.', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1, '2026-12-01T00:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150'),
  ('evt-em-tomorrow', 85, 'Plated 3-course dinner, coffee & pastry station', '9 round tables, projector + wireless mics, VIP head table. Suppliers: SoundCraft Lights & Audio, Metro Linen Rental.', '14:00 | Ballroom AV & stage setup | Audio Lead
16:00 | Table setting & linens check | Housekeeping
17:30 | Registration desk opens | Front Desk
18:30 | Program & dinner service | Coordinator
21:30 | Closing & ballroom turnover | Housekeeping', 'VIP parking reserved near main entrance.', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1, '2026-12-02T00:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150');

INSERT OR IGNORE INTO hk_templates (id, name, kind, event_type, area_id, is_sample, created_at) VALUES
  ('tpl-em-walkaround', 'SAMPLE · Event Walkaround Round', 'walkaround', 'Wedding', 'area-garden', 1, '2026-12-01T00:00:00.000Z'),
  ('tpl-em-turnover', 'SAMPLE · Post-Event Turnover', 'turnover', 'Wedding', 'area-garden', 1, '2026-12-01T00:00:00.000Z'),
  ('tpl-em-opening', 'SAMPLE · Venue Opening Check', 'opening', 'All', 'area-ballroom', 1, '2026-12-01T00:00:00.000Z'),
  ('tpl-em-closing', 'SAMPLE · Venue Closing Check', 'closing', 'All', 'area-ballroom', 1, '2026-12-01T00:00:00.000Z');

INSERT OR IGNORE INTO hk_template_items (id, template_id, label, sort_order, requires_photo, is_sample) VALUES
  ('tpli-wa-1', 'tpl-em-walkaround', 'Guest restrooms stocked, dry, and odor-free', 1, 0, 1),
  ('tpli-wa-2', 'tpl-em-walkaround', 'Buffet and drink stations clean and replenished', 2, 0, 1),
  ('tpli-wa-3', 'tpl-em-walkaround', 'Walkways, cables, and garden lighting safe', 3, 0, 1),
  ('tpli-wa-4', 'tpl-em-walkaround', 'Trash bins below 75% full', 4, 0, 1),
  ('tpli-wa-5', 'tpl-em-walkaround', 'Parking and gate marshal on post', 5, 0, 1),
  ('tpli-to-1', 'tpl-em-turnover', 'All tables cleared, linens bagged and counted', 1, 1, 1),
  ('tpli-to-2', 'tpl-em-turnover', 'Venue floor swept, mopped, and damage-checked', 2, 1, 1),
  ('tpli-to-3', 'tpl-em-turnover', 'Guest restrooms deep cleaned and sanitized', 3, 1, 1),
  ('tpli-to-4', 'tpl-em-turnover', 'Kitchen prep area cleaned and gas shut off', 4, 0, 1),
  ('tpli-to-5', 'tpl-em-turnover', 'Sound, lights, and AC breakers turned off', 5, 0, 1),
  ('tpli-op-1', 'tpl-em-opening', 'Main gate unlocked and driveway cleared', 1, 0, 1),
  ('tpli-op-2', 'tpl-em-opening', 'Generator fuel and water pressure checked', 2, 0, 1),
  ('tpli-op-3', 'tpl-em-opening', 'Restrooms cleaned and stocked for guests', 3, 0, 1),
  ('tpli-cl-1', 'tpl-em-closing', 'All doors, windows, and storage rooms locked', 1, 0, 1),
  ('tpli-cl-2', 'tpl-em-closing', 'Perimeter lights on and main gate secured', 2, 1, 1);

INSERT OR IGNORE INTO event_arrivals (id, event_id, kind, name, expected_at, notes, created_at, created_by, is_sample) VALUES
  ('arr-em-1', 'evt-em-today', 'supplier', 'SAMPLE · Bloom & Stem Florals', '13:00', 'Garden arch & centerpieces', '2026-12-29T01:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1),
  ('arr-em-2', 'evt-em-today', 'supplier', 'SAMPLE · SoundCraft Lights & Audio', '13:30', 'Stage audio & string lights', '2026-12-29T01:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1),
  ('arr-em-3', 'evt-em-today', 'coordinator', 'SAMPLE · Bea Cruz (On-the-day Coord)', '14:00', 'Lead event coordinator', '2026-12-29T01:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1),
  ('arr-em-4', 'evt-em-tomorrow', 'supplier', 'SAMPLE · SoundCraft Lights & Audio', '14:00', 'Ballroom AV & projector', '2026-12-29T01:00:00.000Z', '8a6c2d41-1b7e-4c3a-9f11-0d4e8a7b2150', 1);

-- Move existing Event Mode sample events to the current day without touching their child records.
UPDATE events SET date = date('now', '+8 hours') WHERE id = 'evt-em-today' AND is_sample = 1;
UPDATE events SET date = date('now', '+8 hours', '+1 day') WHERE id = 'evt-em-tomorrow' AND is_sample = 1;
