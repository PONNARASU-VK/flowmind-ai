ALTER TABLE users
 ADD COLUMN platform_admin boolean NOT NULL DEFAULT false,
 ADD COLUMN suspended boolean NOT NULL DEFAULT false,
 ADD COLUMN moderation_version integer NOT NULL DEFAULT 1,
 ADD CONSTRAINT active_admin CHECK (NOT (platform_admin AND suspended));

CREATE TABLE abuse_reports (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 reporter uuid REFERENCES users ON DELETE CASCADE,
 subject uuid REFERENCES users ON DELETE CASCADE,
 category text NOT NULL CHECK(category IN ('spam','harassment','impersonation','other')),
 details text NOT NULL CHECK(length(details)<=1200),
 state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','resolved','dismissed')),
 created_at timestamptz NOT NULL DEFAULT now(),
 closed_at timestamptz,
 CHECK(reporter<>subject),
 CHECK((state='open')=(closed_at IS NULL))
);
CREATE UNIQUE INDEX open_report ON abuse_reports(reporter,subject) WHERE state='open';
CREATE INDEX report_queue ON abuse_reports(state,id DESC);
CREATE INDEX report_sender ON abuse_reports(reporter,created_at DESC);

-- Preserve the event without retaining names, message bodies, IPs or report text.
CREATE TABLE platform_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor uuid REFERENCES users ON DELETE SET NULL,
 subject uuid REFERENCES users ON DELETE SET NULL,
 action text NOT NULL CHECK(action IN ('grant','revoke','suspend','restore','resolved','dismissed','review')),
 report_id bigint REFERENCES abuse_reports ON DELETE SET NULL,
 reason text CHECK(reason IN ('spam','harassment','impersonation','other','appeal','mistake')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_accounts ON users(username text_pattern_ops) WHERE verified_at IS NOT NULL;
CREATE INDEX usage_by_date ON ai_usage(created_at DESC);
CREATE INDEX tokens_expiry ON account_tokens(expires_at);

-- Count failures per login identifier across IP changes. No raw email or password.
CREATE TABLE login_windows (
 key text PRIMARY KEY,
 attempts int NOT NULL DEFAULT 1,
 expires_at timestamptz NOT NULL
);
CREATE INDEX login_expiry ON login_windows(expires_at);
