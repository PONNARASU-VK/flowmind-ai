-- These records belong to one membership, even in shared workspaces.
CREATE TABLE goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  kind text NOT NULL CHECK (kind IN ('personal','learning','project')),
  project_id uuid,
  target int NOT NULL CHECK (target BETWEEN 1 AND 1000000),
  progress int NOT NULL CHECK (progress BETWEEN 0 AND target),
  unit text NOT NULL CHECK (length(unit) BETWEEN 1 AND 32),
  deadline date,
  milestones jsonb NOT NULL DEFAULT '[]',
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id,user_id) REFERENCES workspace_members ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,project_id) REFERENCES projects(workspace_id,id) ON DELETE SET NULL (project_id)
);
CREATE INDEX goals_member ON goals(workspace_id,user_id,deadline);
CREATE TABLE habits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  frequency text NOT NULL CHECK (frequency IN ('daily','weekly')),
  starts_on date NOT NULL,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (workspace_id,user_id) REFERENCES workspace_members ON DELETE CASCADE
);
CREATE INDEX habits_member ON habits(workspace_id,user_id);
CREATE TABLE habit_logs (
  habit_id uuid NOT NULL REFERENCES habits ON DELETE CASCADE,
  period date NOT NULL,
  logged_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (habit_id,period)
);

-- Segments store [start, capped end] in epoch milliseconds. Pause or reset
-- trims the final segment so even a suspended tab never earns extra time.
CREATE TABLE focus_sessions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  task_id uuid,
  mode text NOT NULL CHECK (mode IN ('focus','short','long')),
  duration int NOT NULL CHECK (duration BETWEEN 1 AND 180),
  quiet boolean NOT NULL,
  state text NOT NULL CHECK (state IN ('running','paused','completed','reset')),
  segments jsonb NOT NULL CHECK (jsonb_array_length(segments)>0),
  last_end timestamptz NOT NULL,
  version int NOT NULL DEFAULT 1,
  FOREIGN KEY (workspace_id,user_id) REFERENCES workspace_members ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,task_id) REFERENCES tasks(workspace_id,id) ON DELETE SET NULL (task_id)
);
CREATE UNIQUE INDEX focus_active ON focus_sessions(user_id) WHERE state IN ('running','paused');
CREATE INDEX focus_history ON focus_sessions(workspace_id,user_id,id DESC);
CREATE INDEX focus_range ON focus_sessions(workspace_id,user_id,last_end);
CREATE INDEX task_completion ON tasks(workspace_id,completed_at) WHERE NOT archived;
