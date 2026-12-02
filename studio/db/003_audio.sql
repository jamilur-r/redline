ALTER TABLE projects ADD COLUMN IF NOT EXISTS audio_status text NOT NULL DEFAULT 'none';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS audio_error text;
