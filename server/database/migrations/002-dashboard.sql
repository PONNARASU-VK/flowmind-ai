CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES workspaces ON DELETE CASCADE NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  due_at timestamptz NOT NULL,
  completed_at timestamptz,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tasks_due ON tasks(workspace_id,due_at);
CREATE TABLE events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES workspaces ON DELETE CASCADE NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK(ends_at>starts_at),
  location text NOT NULL DEFAULT '' CHECK(length(location)<=120),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_start ON events(workspace_id,starts_at);
