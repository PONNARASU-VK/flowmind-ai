ALTER TABLE users
  ADD COLUMN show_profile boolean NOT NULL DEFAULT true,
  ADD COLUMN show_last_seen boolean NOT NULL DEFAULT false,
  ADD COLUMN last_seen timestamptz,
  ADD COLUMN notification_prefs jsonb NOT NULL DEFAULT '{}';

CREATE TABLE friendships (
  sender uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  recipient uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  accepted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(sender,recipient),
  CHECK(sender<>recipient)
);
CREATE UNIQUE INDEX friendship_pair ON friendships(least(sender,recipient),greatest(sender,recipient));
CREATE INDEX friendships_received ON friendships(recipient);
CREATE TABLE blocks (
  blocker uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  blocked uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  PRIMARY KEY(blocker,blocked),
  CHECK(blocker<>blocked)
);
CREATE INDEX blocks_received ON blocks(blocked);
CREATE FUNCTION is_blocked(a uuid,b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM blocks WHERE (blocker=a AND blocked=b) OR (blocker=b AND blocked=a))
$$;
CREATE FUNCTION friends_with(a uuid,b uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS(SELECT 1 FROM friendships WHERE accepted AND
    ((sender=a AND recipient=b) OR (sender=b AND recipient=a))) AND NOT is_blocked(a,b)
$$;

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text CHECK(length(name) BETWEEN 1 AND 80),
  avatar text NOT NULL DEFAULT 'initials' CHECK(avatar IN ('initials','orbit','wave','loop')),
  first_user uuid REFERENCES users ON DELETE CASCADE,
  second_user uuid REFERENCES users ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(first_user,second_user),
  CHECK ((name IS NULL AND first_user IS NOT NULL AND second_user IS NOT NULL AND first_user<second_user)
    OR (name IS NOT NULL AND first_user IS NULL AND second_user IS NULL))
);
CREATE TABLE conversation_members (
  conversation_id uuid REFERENCES conversations ON DELETE CASCADE,
  user_id uuid REFERENCES users ON DELETE CASCADE,
  admin boolean NOT NULL DEFAULT false,
  muted boolean NOT NULL DEFAULT false,
  visible_after bigint NOT NULL DEFAULT 0,
  last_read bigint NOT NULL DEFAULT 0,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(conversation_id,user_id)
);
CREATE INDEX member_inbox ON conversation_members(user_id,conversation_id);
CREATE VIEW chat_access AS SELECT m.* FROM conversation_members m
 JOIN conversations c ON c.id=m.conversation_id
 WHERE c.name IS NOT NULL OR (m.user_id IN(c.first_user,c.second_user) AND friends_with(c.first_user,c.second_user));

CREATE TABLE group_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE,
  sender uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  recipient uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days',
  UNIQUE(conversation_id,recipient)
);
CREATE INDEX group_inbox ON group_invites(recipient,expires_at);
CREATE TABLE messages (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  client_id uuid,
  body text NOT NULL CHECK(length(body)<=4000),
  system boolean NOT NULL DEFAULT false,
  reply_to bigint,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  edited_at timestamptz,
  deleted boolean NOT NULL DEFAULT false,
  version int NOT NULL DEFAULT 1,
  UNIQUE(sender_id,client_id),
  UNIQUE(conversation_id,id),
  FOREIGN KEY(conversation_id,reply_to) REFERENCES messages(conversation_id,id) ON DELETE SET NULL (reply_to),
  CHECK(system OR client_id IS NOT NULL)
);
CREATE INDEX message_history ON messages(conversation_id,id DESC);
CREATE TABLE notifications (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  actor_id uuid REFERENCES users ON DELETE CASCADE,
  category text NOT NULL CHECK(category IN ('friends','groups','messages','workspaces','tasks','projects','reminders')),
  title text NOT NULL,
  workspace_id uuid REFERENCES workspaces ON DELETE CASCADE,
  conversation_id uuid REFERENCES conversations ON DELETE CASCADE,
  link text NOT NULL,
  event_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  opened boolean NOT NULL DEFAULT false,
  dismissed boolean NOT NULL DEFAULT false,
  UNIQUE(user_id,event_key)
);
CREATE INDEX inbox_recent ON notifications(user_id,id DESC) WHERE NOT dismissed;
CREATE INDEX inbox_unread ON notifications(user_id) WHERE NOT dismissed AND NOT opened;
CREATE INDEX reminders_events ON events(starts_at) WHERE reminder IS NOT NULL;
CREATE INDEX reminders_tasks ON tasks(due_at) WHERE NOT archived AND completed_at IS NULL;

CREATE INDEX messages_by_sender ON messages(sender_id,created_at DESC) WHERE NOT system;
