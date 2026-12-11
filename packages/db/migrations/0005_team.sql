-- Up Migration
-- Release v0.5 "Team": roles, ownership, audit log, Telegram alerts and page monitoring.

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users
  ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'buyer', 'affiliate')),
  ADD COLUMN source_id            integer REFERENCES sources (id),
  ADD COLUMN can_see_revenue      boolean     NOT NULL DEFAULT false,
  ADD COLUMN must_change_password boolean     NOT NULL DEFAULT false,
  ADD COLUMN timezone             text        NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN active               boolean     NOT NULL DEFAULT true,
  ADD COLUMN last_login_at        timestamptz,
  -- Raised on deactivation and password changes: sessions made before no longer count.
  ADD COLUMN session_version      integer     NOT NULL DEFAULT 0,
  ADD CONSTRAINT users_affiliate_has_source CHECK (role <> 'affiliate' OR source_id IS NOT NULL);

ALTER TABLE campaigns ADD COLUMN owner_user_id integer REFERENCES users (id) ON DELETE SET NULL;
CREATE INDEX campaigns_owner_idx ON campaigns (owner_user_id);
UPDATE campaigns SET owner_user_id = (SELECT min(id) FROM users WHERE role = 'admin');

ALTER TABLE offers ADD COLUMN created_by integer REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE landings ADD COLUMN created_by integer REFERENCES users (id) ON DELETE SET NULL;
-- Set by page monitoring ("switch to alternative offer"); cleared by hand.
ALTER TABLE offers ADD COLUMN monitor_down boolean NOT NULL DEFAULT false;

CREATE TABLE audit_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  user_id    integer,
  user_email text,
  ip         inet,
  entity     text        NOT NULL,
  entity_id  text,
  action     text        NOT NULL,
  diff       jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC);
CREATE INDEX audit_log_entity_idx ON audit_log (entity, at DESC);

CREATE TABLE alert_settings (
  id                 integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  telegram_bot_token text,                                   -- encrypted with APP_KEY
  chat_ids           text[]      NOT NULL DEFAULT '{}',
  enabled            jsonb       NOT NULL DEFAULT '{}'::jsonb, -- {type: false} switches one off
  updated_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO alert_settings (id) VALUES (1);

-- When each alert was last sent, so it is not repeated within 15 minutes.
CREATE TABLE alert_sent (
  key text PRIMARY KEY,
  at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE monitors (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flow_id         integer REFERENCES flows (id) ON DELETE CASCADE,
  offer_id        integer REFERENCES offers (id) ON DELETE CASCADE,
  url             text        NOT NULL,
  check_type      text        NOT NULL CHECK (check_type IN ('status_200', 'contains', 'not_contains')),
  check_value     text,
  interval_min    integer     NOT NULL DEFAULT 5 CHECK (interval_min IN (5, 15, 60)),
  action          text        NOT NULL DEFAULT 'alert' CHECK (action IN ('alert', 'flow_off', 'switch_offer')),
  webhook_url     text,
  active          boolean     NOT NULL DEFAULT true,
  fail_count      integer     NOT NULL DEFAULT 0,
  last_status     text        CHECK (last_status IN ('up', 'down')),
  last_checked_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT monitors_one_target CHECK ((flow_id IS NULL) <> (offer_id IS NULL))
);

CREATE TABLE monitor_results (
  monitor_id  integer     NOT NULL REFERENCES monitors (id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  ok          boolean     NOT NULL,
  http_status integer,
  ms          integer,
  error       text
);
CREATE INDEX monitor_results_idx ON monitor_results (monitor_id, at DESC);

-- Down Migration
DROP TABLE IF EXISTS monitor_results;
DROP TABLE IF EXISTS monitors;
DROP TABLE IF EXISTS alert_sent;
DROP TABLE IF EXISTS alert_settings;
DROP TABLE IF EXISTS audit_log;
ALTER TABLE offers DROP COLUMN monitor_down, DROP COLUMN created_by;
ALTER TABLE landings DROP COLUMN created_by;
ALTER TABLE campaigns DROP COLUMN owner_user_id;
-- Before v0.5 only admins exist.
DELETE FROM saved_reports WHERE user_id IN (SELECT id FROM users WHERE role <> 'admin');
DELETE FROM users WHERE role <> 'admin';
ALTER TABLE users
  DROP CONSTRAINT users_affiliate_has_source,
  DROP CONSTRAINT users_role_check,
  DROP COLUMN source_id, DROP COLUMN can_see_revenue, DROP COLUMN must_change_password, DROP COLUMN timezone,
  DROP COLUMN active, DROP COLUMN last_login_at, DROP COLUMN session_version;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin'));
