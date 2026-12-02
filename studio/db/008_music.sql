ALTER TABLE library_assets
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'none'
  CHECK (role IN ('none', 'background', 'ambient'));

CREATE TABLE IF NOT EXISTS project_music (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('background', 'ambient')),
  library_id uuid REFERENCES library_assets(id) ON DELETE SET NULL,
  title text NOT NULL,
  path text NOT NULL,
  mime text NOT NULL,
  level_db double precision NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, role)
);
