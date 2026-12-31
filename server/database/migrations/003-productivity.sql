CREATE TABLE workspace_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  recipient uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  sender uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin','member','viewer')),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  UNIQUE (workspace_id,recipient)
);
CREATE INDEX invitations_recipient ON workspace_invites(recipient,expires_at);

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  owner_id uuid REFERENCES users ON DELETE SET NULL,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '',
  status text NOT NULL CHECK(status IN ('active','completed','paused')),
  starts_on date,
  deadline date,
  milestones jsonb NOT NULL DEFAULT '[]',
  archived boolean NOT NULL DEFAULT false,
  version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(deadline >= starts_on),
  UNIQUE(workspace_id,id)
);

ALTER TABLE tasks
  ADD COLUMN project_id uuid,
  ADD COLUMN description text NOT NULL DEFAULT '',
  ADD COLUMN priority text NOT NULL DEFAULT 'medium' CHECK(priority IN ('low','medium','high')),
  ADD COLUMN status text NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','doing','review','done')),
  ADD COLUMN position integer NOT NULL DEFAULT 0,
  ADD COLUMN starts_on date,
  ADD COLUMN category text NOT NULL DEFAULT '',
  ADD COLUMN labels text[] NOT NULL DEFAULT '{}',
  ADD COLUMN checklist jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN recurrence text NOT NULL DEFAULT 'none' CHECK(recurrence IN ('none','daily','weekly','monthly')),
  ADD COLUMN recurrence_zone text NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN next_created boolean NOT NULL DEFAULT false,
  ADD COLUMN reminder integer CHECK(reminder BETWEEN 0 AND 10080),
  ADD COLUMN archived boolean NOT NULL DEFAULT false,
  ADD COLUMN request_id uuid,
  ADD UNIQUE(workspace_id,id),
  ADD UNIQUE(workspace_id,request_id),
  ADD FOREIGN KEY(workspace_id,project_id) REFERENCES projects(workspace_id,id) ON DELETE CASCADE;
UPDATE tasks SET status='done' WHERE completed_at IS NOT NULL;
ALTER TABLE tasks ADD CHECK ((status='done')=(completed_at IS NOT NULL));
CREATE INDEX tasks_board ON tasks(workspace_id,project_id,status,position);
CREATE TABLE task_assignees (
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,task_id,user_id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES workspace_members(workspace_id,user_id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id) ON DELETE CASCADE
);

ALTER TABLE events
  ADD COLUMN category text NOT NULL DEFAULT 'event' CHECK(category IN ('event','study')),
  ADD COLUMN reminder integer CHECK(reminder BETWEEN 0 AND 10080),
  ADD COLUMN series_id uuid;
CREATE INDEX event_series ON events(workspace_id,series_id);

CREATE TABLE work_activity (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  project_id uuid,
  task_id uuid,
  author_id uuid REFERENCES users ON DELETE SET NULL,
  message text NOT NULL,
  comment boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX activity_project ON work_activity(workspace_id,project_id,id DESC);
CREATE INDEX activity_task ON work_activity(workspace_id,task_id,id DESC);

CREATE TABLE notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
  project_id uuid,
  author_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 180),
  body text NOT NULL,
  folder text NOT NULL DEFAULT '',
  labels text[] NOT NULL DEFAULT '{}',
  shared boolean NOT NULL DEFAULT false,
  pinned boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(workspace_id,id),
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects(workspace_id,id) ON DELETE CASCADE
);
CREATE INDEX notes_by_space ON notes(workspace_id,author_id,updated_at DESC);
CREATE TABLE note_history (
  workspace_id uuid NOT NULL,
  note_id uuid NOT NULL,
  version integer NOT NULL,
  title text NOT NULL,
  body text NOT NULL,
  shared boolean NOT NULL,
  saved_at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id,note_id,version),
  FOREIGN KEY(workspace_id,note_id) REFERENCES notes(workspace_id,id) ON DELETE CASCADE
);
