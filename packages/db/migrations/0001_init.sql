-- Up Migration
-- Release v0.1 — walking skeleton schema.

CREATE TABLE users (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text        NOT NULL,
  password_hash text        NOT NULL,
  role          text        NOT NULL DEFAULT 'admin' CHECK (role IN ('admin')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE settings (
  key        text PRIMARY KEY,
  value      text        NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Postback key: random 16 characters, created at install.
INSERT INTO settings (key, value)
VALUES ('postback_key', substr(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 1, 16));

CREATE TABLE domains (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  host       text        NOT NULL UNIQUE,
  is_admin   boolean     NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE offers (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text        NOT NULL,
  type       text        NOT NULL CHECK (type IN ('local', 'redirect')),
  url        text,
  folder     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offers_redirect_needs_url CHECK (type <> 'redirect' OR (url IS NOT NULL AND url <> ''))
);

CREATE TABLE campaigns (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text        NOT NULL,
  domain_id  integer     NOT NULL REFERENCES domains (id),
  alias      text        NOT NULL,
  offer_id   integer     NOT NULL REFERENCES offers (id),
  status     text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaigns_domain_alias_key UNIQUE (domain_id, alias)
);
CREATE INDEX campaigns_offer_id_idx ON campaigns (offer_id);

-- Partitioned by month from day one, so nothing has to move later.
-- v0.4 adds the job that creates future partitions and drops old ones.
CREATE TABLE clicks (
  subid       text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  campaign_id integer,
  offer_id    integer,
  ip          inet,
  user_agent  text,
  referrer    text,
  params      jsonb       NOT NULL DEFAULT '{}'::jsonb
) PARTITION BY RANGE (created_at);

-- Indexes on the parent are created on every partition.
CREATE INDEX clicks_subid_idx ON clicks (subid);
CREATE INDEX clicks_created_at_idx ON clicks (created_at DESC);
CREATE INDEX clicks_campaign_created_idx ON clicks (campaign_id, created_at DESC);

-- Partitions for the current month and the next 3 months (UTC month boundaries).
DO $$
DECLARE
  m     date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  i     int;
  start date;
  stop  date;
BEGIN
  FOR i IN 0..3 LOOP
    start := (m + make_interval(months => i))::date;
    stop  := (m + make_interval(months => i + 1))::date;
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I PARTITION OF clicks FOR VALUES FROM (%L) TO (%L)',
      'clicks_' || to_char(start, 'YYYY_MM'),
      start::timestamp AT TIME ZONE 'UTC',
      stop::timestamp AT TIME ZONE 'UTC'
    );
  END LOOP;
END
$$;

CREATE TABLE conversions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  subid       text           NOT NULL,
  tid         text           NOT NULL DEFAULT '',
  status      text           NOT NULL,
  payout      numeric(14, 4),
  currency    text,
  campaign_id integer,
  offer_id    integer,
  created_at  timestamptz    NOT NULL DEFAULT now(),
  updated_at  timestamptz    NOT NULL DEFAULT now(),
  CONSTRAINT conversions_subid_tid_key UNIQUE (subid, tid)
);
CREATE INDEX conversions_created_at_idx ON conversions (created_at DESC);
CREATE INDEX conversions_campaign_created_idx ON conversions (campaign_id, created_at DESC);

CREATE TABLE postback_in_log (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now(),
  method      text        NOT NULL,
  query       jsonb       NOT NULL DEFAULT '{}'::jsonb,
  body        jsonb       NOT NULL DEFAULT '{}'::jsonb,
  ip          inet,
  outcome     text        NOT NULL,
  error       text
);
CREATE INDEX postback_in_log_received_idx ON postback_in_log (received_at DESC);
CREATE INDEX postback_in_log_outcome_idx ON postback_in_log (outcome, received_at DESC);

-- Down Migration
DROP TABLE IF EXISTS postback_in_log;
DROP TABLE IF EXISTS conversions;
DROP TABLE IF EXISTS clicks;
DROP TABLE IF EXISTS campaigns;
DROP TABLE IF EXISTS offers;
DROP TABLE IF EXISTS domains;
DROP TABLE IF EXISTS settings;
DROP TABLE IF EXISTS users;
