ALTER TABLE tenants ADD COLUMN IF NOT EXISTS google_refresh_token TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS google_calendar_id TEXT NOT NULL DEFAULT 'primary';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS google_connected_at TIMESTAMPTZ;
ALTER TABLE reservations ADD COLUMN IF NOT EXISTS google_event_id TEXT;
