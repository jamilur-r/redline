ALTER TABLE project_visuals
  ADD COLUMN IF NOT EXISTS motion jsonb;
