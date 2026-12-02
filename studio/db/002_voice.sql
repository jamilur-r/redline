ALTER TABLE voice_profiles ADD COLUMN IF NOT EXISTS profile_dir text;
ALTER TABLE voice_profiles ADD COLUMN IF NOT EXISTS ref_path text;
ALTER TABLE voice_profiles ADD COLUMN IF NOT EXISTS prompt_text text;
ALTER TABLE voice_profiles ADD COLUMN IF NOT EXISTS samples jsonb;
ALTER TABLE voice_profiles ADD COLUMN IF NOT EXISTS error text;
ALTER TABLE voice_profiles ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
