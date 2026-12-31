CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email=lower(email)),
  username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9_]{3,24}$'),
  full_name text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 70),
  password_hash text NOT NULL,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  avatar text NOT NULL DEFAULT 'initials' CHECK (avatar IN ('initials','orbit','wave','loop')),
  discoverable boolean NOT NULL DEFAULT false,
  show_presence boolean NOT NULL DEFAULT false,
  auth_version int NOT NULL DEFAULT 1
);
CREATE TABLE session (
  sid varchar PRIMARY KEY,
  sess json NOT NULL,
  expire timestamp(6) NOT NULL
);
CREATE INDEX session_expire ON session (expire);
CREATE INDEX session_account ON session ((sess->>'userId'));
CREATE TABLE account_tokens (
  digest text PRIMARY KEY,
  user_id uuid REFERENCES users ON DELETE CASCADE NOT NULL,
  purpose text CHECK(purpose IN ('verify','reset')) NOT NULL,
  expires_at timestamptz NOT NULL,
  UNIQUE(user_id,purpose)
);
CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 72),
  kind text NOT NULL CHECK (kind IN ('personal','student','project','team','organization')),
  owner_id uuid NOT NULL REFERENCES users,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_personal_space ON workspaces(owner_id) WHERE kind='personal';
CREATE TABLE workspace_members (
  workspace_id uuid REFERENCES workspaces ON DELETE CASCADE,
  user_id uuid REFERENCES users ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('owner','admin','member','viewer')),
  PRIMARY KEY(workspace_id,user_id)
);
CREATE INDEX memberships_by_user ON workspace_members (user_id);
CREATE UNIQUE INDEX one_workspace_owner ON workspace_members(workspace_id) WHERE role='owner';
