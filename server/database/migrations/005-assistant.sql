ALTER TABLE users ADD COLUMN ai_preferences jsonb NOT NULL DEFAULT '{}';
ALTER TABLE notifications DROP CONSTRAINT notifications_category_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_category_check CHECK
 (category IN ('friends','groups','messages','workspaces','tasks','projects','reminders','ai'));

-- Chats belong to one member in one workspace. Leaving removes private history.
CREATE TABLE ai_chats (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 workspace_id uuid NOT NULL,
 user_id uuid NOT NULL,
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 90),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(workspace_id,user_id) REFERENCES workspace_members(workspace_id,user_id) ON DELETE CASCADE
);
CREATE INDEX ai_directory ON ai_chats(workspace_id,user_id,updated_at DESC);
CREATE TABLE ai_turns (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 chat_id uuid NOT NULL REFERENCES ai_chats ON DELETE CASCADE,
 prompt text NOT NULL CHECK(length(prompt) BETWEEN 1 AND 4000),
 answer text NOT NULL CHECK(length(answer) BETWEEN 1 AND 20000),
 kind text NOT NULL,
 source text NOT NULL,
 shared text[] NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX ai_history ON ai_turns(chat_id,id DESC);
CREATE TABLE ai_proposals (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 turn_id bigint NOT NULL UNIQUE REFERENCES ai_turns ON DELETE CASCADE,
 version integer NOT NULL DEFAULT 1,
 items jsonb NOT NULL CHECK(jsonb_typeof(items)='array'),
 target jsonb,
 zone text NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT now()+interval '1 day',
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected')),
 result jsonb,
 CHECK ((state='approved')=(result IS NOT NULL))
);
-- No prompt bodies in the audit or quota ledgers. Deleting a chat cannot reset quota.
CREATE TABLE ai_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE,
 actor_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 proposal_id uuid NOT NULL,
 kind text NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('approved','rejected','failed')),
 affected uuid[] NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX ai_one_execution ON ai_audit(proposal_id) WHERE outcome='approved';
CREATE INDEX ai_audit_history ON ai_audit(workspace_id,actor_id,id DESC);
CREATE TABLE ai_usage (
 user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
 request_id uuid NOT NULL,
 source text NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','completed','failed','cancelled')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(user_id,request_id)
);
CREATE INDEX ai_limits ON ai_usage(source,created_at DESC);
CREATE INDEX ai_user_limits ON ai_usage(user_id,source,created_at DESC);
