CREATE TABLE IF NOT EXISTS project_visuals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES library_assets(id) ON DELETE CASCADE,
  start double precision NOT NULL,
  duration double precision NOT NULL,
  source_start double precision NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS project_visuals_project_start_idx
  ON project_visuals (project_id, start);
