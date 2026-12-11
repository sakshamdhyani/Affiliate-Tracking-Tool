-- Up Migration
-- Release v0.3 — smart routing: landings, flows, bot lists, enrichment fields on clicks.

CREATE TABLE landings (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text        NOT NULL,
  type       text        NOT NULL CHECK (type IN ('local', 'redirect')),
  url        text,
  folder     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT landings_redirect_needs_url CHECK (type <> 'redirect' OR (url IS NOT NULL AND url <> ''))
);

ALTER TABLE campaigns
  ADD COLUMN rotation          text    NOT NULL DEFAULT 'position' CHECK (rotation IN ('position', 'weight')),
  ADD COLUMN sticky            boolean NOT NULL DEFAULT false,
  ADD COLUMN uniqueness_method text    NOT NULL DEFAULT 'ip_ua' CHECK (uniqueness_method IN ('ip_ua', 'cookie')),
  ADD COLUMN uniqueness_hours  integer NOT NULL DEFAULT 24 CHECK (uniqueness_hours BETWEEN 1 AND 8760),
  ADD COLUMN timezone          text    NOT NULL DEFAULT 'Asia/Kolkata';
-- From v0.3 the offers of a campaign live in its flows; offer_id stays only as the "first offer" given at creation.
ALTER TABLE campaigns ALTER COLUMN offer_id DROP NOT NULL;

CREATE TABLE flows (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id  integer     NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  name         text        NOT NULL,
  type         text        NOT NULL CHECK (type IN ('forced', 'regular', 'default')),
  position     integer     NOT NULL DEFAULT 0,
  weight       integer     NOT NULL DEFAULT 100 CHECK (weight >= 0),
  match_all    boolean     NOT NULL DEFAULT true,
  filters      jsonb       NOT NULL DEFAULT '[]'::jsonb,
  schema       text        NOT NULL DEFAULT 'targets' CHECK (schema IN ('targets', 'redirect', 'action')),
  redirect_url text,
  action       jsonb,
  active       boolean     NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX flows_campaign_idx ON flows (campaign_id, position);
CREATE UNIQUE INDEX flows_one_default_idx ON flows (campaign_id) WHERE type = 'default';

-- A row is either a landing candidate or an offer candidate; each group is picked by weight.
CREATE TABLE flow_targets (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  flow_id    integer NOT NULL REFERENCES flows (id) ON DELETE CASCADE,
  landing_id integer REFERENCES landings (id),
  offer_id   integer REFERENCES offers (id),
  weight     integer NOT NULL DEFAULT 100 CHECK (weight >= 0),
  CONSTRAINT flow_targets_one_of CHECK ((landing_id IS NULL) <> (offer_id IS NULL))
);
CREATE INDEX flow_targets_flow_idx ON flow_targets (flow_id);

CREATE TABLE bot_ips (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  range      cidr        NOT NULL UNIQUE,
  note       text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE bot_user_agents (
  id      integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pattern text NOT NULL UNIQUE,
  note    text
);

INSERT INTO settings (key, value) VALUES ('empty_ua_is_bot', 'true');

ALTER TABLE clicks
  ADD COLUMN flow_id             integer,
  ADD COLUMN landing_id          integer,
  ADD COLUMN country             text,
  ADD COLUMN region              text,
  ADD COLUMN city                text,
  ADD COLUMN isp                 text,
  ADD COLUMN asn                 integer,
  ADD COLUMN device_type         text,
  ADD COLUMN device_vendor       text,
  ADD COLUMN device_model        text,
  ADD COLUMN os                  text,
  ADD COLUMN os_version          text,
  ADD COLUMN browser             text,
  ADD COLUMN browser_version     text,
  ADD COLUMN language            text,
  ADD COLUMN is_bot              boolean NOT NULL DEFAULT false,
  ADD COLUMN bot_reason          text,
  ADD COLUMN is_unique_campaign  boolean,
  ADD COLUMN is_unique_flow      boolean,
  ADD COLUMN is_unique_global    boolean,
  ADD COLUMN lp_clicked_at       timestamptz,
  ADD COLUMN route_reason        text;

ALTER TABLE conversions ADD COLUMN country text;

-- v0.2 campaigns keep working: each gets one default flow pointing at its current offer.
INSERT INTO flows (campaign_id, name, type, position, schema)
SELECT id, 'Default', 'default', 0, 'targets' FROM campaigns WHERE offer_id IS NOT NULL;
INSERT INTO flow_targets (flow_id, offer_id, weight)
SELECT f.id, c.offer_id, 100 FROM flows f JOIN campaigns c ON c.id = f.campaign_id;

-- Down Migration
ALTER TABLE conversions DROP COLUMN IF EXISTS country;
ALTER TABLE clicks
  DROP COLUMN IF EXISTS route_reason,
  DROP COLUMN IF EXISTS lp_clicked_at,
  DROP COLUMN IF EXISTS is_unique_global,
  DROP COLUMN IF EXISTS is_unique_flow,
  DROP COLUMN IF EXISTS is_unique_campaign,
  DROP COLUMN IF EXISTS bot_reason,
  DROP COLUMN IF EXISTS is_bot,
  DROP COLUMN IF EXISTS language,
  DROP COLUMN IF EXISTS browser_version,
  DROP COLUMN IF EXISTS browser,
  DROP COLUMN IF EXISTS os_version,
  DROP COLUMN IF EXISTS os,
  DROP COLUMN IF EXISTS device_model,
  DROP COLUMN IF EXISTS device_vendor,
  DROP COLUMN IF EXISTS device_type,
  DROP COLUMN IF EXISTS asn,
  DROP COLUMN IF EXISTS isp,
  DROP COLUMN IF EXISTS city,
  DROP COLUMN IF EXISTS region,
  DROP COLUMN IF EXISTS country,
  DROP COLUMN IF EXISTS landing_id,
  DROP COLUMN IF EXISTS flow_id;
DELETE FROM settings WHERE key = 'empty_ua_is_bot';
DROP TABLE IF EXISTS bot_user_agents;
DROP TABLE IF EXISTS bot_ips;
-- Campaigns created after v0.3 may have no offer_id; fill it from the default flow before restoring NOT NULL.
UPDATE campaigns c SET offer_id = COALESCE(c.offer_id, (
  SELECT t.offer_id FROM flows f JOIN flow_targets t ON t.flow_id = f.id
   WHERE f.campaign_id = c.id AND t.offer_id IS NOT NULL ORDER BY f.position, t.id LIMIT 1));
DROP TABLE IF EXISTS flow_targets;
DROP TABLE IF EXISTS flows;
ALTER TABLE campaigns ALTER COLUMN offer_id SET NOT NULL;
ALTER TABLE campaigns
  DROP COLUMN IF EXISTS timezone,
  DROP COLUMN IF EXISTS uniqueness_hours,
  DROP COLUMN IF EXISTS uniqueness_method,
  DROP COLUMN IF EXISTS sticky,
  DROP COLUMN IF EXISTS rotation;
DROP TABLE IF EXISTS landings;
