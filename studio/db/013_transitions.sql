ALTER TABLE project_visuals
  ADD COLUMN IF NOT EXISTS transition jsonb;
