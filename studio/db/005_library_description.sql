ALTER TABLE library_assets
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
