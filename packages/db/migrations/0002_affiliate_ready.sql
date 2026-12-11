-- Up Migration
-- Release v0.2 — affiliate-ready: sources, tracking fields, statuses, payout rules, outgoing postbacks.

CREATE TABLE sources (
  id                integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name              text        NOT NULL,
  type              text        NOT NULL DEFAULT 'affiliate' CHECK (type IN ('affiliate', 'network')),
  -- [{ "param": "click_id", "field": "external_id" }, ...]
  mapping           jsonb       NOT NULL DEFAULT '[]'::jsonb,
  postback_url      text,
  postback_method   text        NOT NULL DEFAULT 'GET' CHECK (postback_method IN ('GET', 'POST')),
  postback_statuses text[]      NOT NULL DEFAULT '{}',
  active            boolean     NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE campaigns
  ADD COLUMN source_id integer REFERENCES sources (id),
  ADD COLUMN mapping   jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX campaigns_source_id_idx ON campaigns (source_id);

-- Tracking fields on clicks (columns added to the partitioned parent reach every partition).
ALTER TABLE clicks
  ADD COLUMN source_id         integer,
  ADD COLUMN external_id       text,
  ADD COLUMN keyword           text,
  ADD COLUMN creative_id       text,
  ADD COLUMN ad_campaign_id    text,
  ADD COLUMN adset_id          text,
  ADD COLUMN source            text,
  ADD COLUMN fbclid            text,
  ADD COLUMN ttclid            text,
  ADD COLUMN gclid             text,
  ADD COLUMN utm_source        text,
  ADD COLUMN utm_medium        text,
  ADD COLUMN utm_campaign      text,
  ADD COLUMN utm_content       text,
  ADD COLUMN utm_term          text,
  ADD COLUMN extra_params      jsonb  NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN unresolved_params text[] NOT NULL DEFAULT '{}';
DO $$
BEGIN
  FOR i IN 1..30 LOOP
    EXECUTE format('ALTER TABLE clicks ADD COLUMN %I text', 'sub_id_' || i);
  END LOOP;
END
$$;

CREATE TABLE conversion_types (
  status           text PRIMARY KEY,
  counts_conversion boolean NOT NULL,
  revenue_bucket   text    NOT NULL CHECK (revenue_bucket IN ('hold', 'confirmed', 'rejected', 'none')),
  next_statuses    text[]  NOT NULL DEFAULT '{}'
);
INSERT INTO conversion_types (status, counts_conversion, revenue_bucket, next_statuses) VALUES
  ('lead',     true,  'hold',      '{sale,rejected,trash}'),
  ('sale',     true,  'confirmed', '{rejected}'),
  ('rejected', false, 'rejected',  '{sale}'),
  ('trash',    false, 'none',      '{}');

CREATE TABLE payout_rules (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_id  integer       NOT NULL REFERENCES sources (id) ON DELETE CASCADE,
  offer_id   integer       REFERENCES offers (id) ON DELETE CASCADE,
  country    text,
  model      text          NOT NULL CHECK (model IN ('CPL', 'CPA')),
  amount     numeric(14, 4) NOT NULL CHECK (amount >= 0),
  currency   text          NOT NULL,
  valid_from timestamptz   NOT NULL DEFAULT now(),
  active     boolean       NOT NULL DEFAULT true,
  created_at timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX payout_rules_source_idx ON payout_rules (source_id);

-- v0.1 stored the CRM's "payout=" as payout. From v0.2 that is our revenue; "payout" is the affiliate's money.
ALTER TABLE conversions RENAME COLUMN payout   TO revenue;
ALTER TABLE conversions RENAME COLUMN currency TO revenue_currency;
ALTER TABLE conversions
  ADD COLUMN source_id       integer,
  ADD COLUMN external_id     text,
  ADD COLUMN sub_id_1        text,
  ADD COLUMN sub_id_2        text,
  ADD COLUMN sub_id_3        text,
  ADD COLUMN sub_id_4        text,
  ADD COLUMN sub_id_5        text,
  ADD COLUMN payout          numeric(14, 4),
  ADD COLUMN payout_currency text,
  ADD COLUMN payout_model    text CHECK (payout_model IN ('CPL', 'CPA')),
  ADD COLUMN payable         boolean NOT NULL DEFAULT false,
  ADD COLUMN payout_rule_id  integer REFERENCES payout_rules (id) ON DELETE SET NULL;
CREATE INDEX conversions_source_created_idx ON conversions (source_id, created_at DESC);

CREATE TABLE conversion_history (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversion_id bigint      NOT NULL REFERENCES conversions (id) ON DELETE CASCADE,
  from_status   text,
  to_status     text        NOT NULL,
  at            timestamptz NOT NULL DEFAULT now(),
  via           text        NOT NULL CHECK (via IN ('postback', 'import', 'manual'))
);
CREATE INDEX conversion_history_conversion_idx ON conversion_history (conversion_id, at);

CREATE TABLE campaign_postbacks (
  id          integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id integer NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  url         text    NOT NULL,
  method      text    NOT NULL DEFAULT 'GET' CHECK (method IN ('GET', 'POST')),
  statuses    text[]  NOT NULL DEFAULT '{}',
  active      boolean NOT NULL DEFAULT true
);
CREATE INDEX campaign_postbacks_campaign_idx ON campaign_postbacks (campaign_id);

-- One row per attempt. ok = 2xx; will_retry = failed and more attempts are scheduled.
CREATE TABLE postback_out_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversion_id bigint      REFERENCES conversions (id) ON DELETE SET NULL,
  status        text,
  target_type   text        NOT NULL CHECK (target_type IN ('source', 'campaign', 'test')),
  target_id     integer,
  url           text        NOT NULL,
  method        text        NOT NULL,
  attempt       integer     NOT NULL,
  http_status   integer,
  response      text,
  error         text,
  ok            boolean     NOT NULL,
  will_retry    boolean     NOT NULL DEFAULT false,
  sent_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX postback_out_log_sent_idx ON postback_out_log (sent_at DESC);
CREATE INDEX postback_out_log_conversion_idx ON postback_out_log (conversion_id);

-- Down Migration
DROP TABLE IF EXISTS postback_out_log;
DROP TABLE IF EXISTS campaign_postbacks;
DROP TABLE IF EXISTS conversion_history;
ALTER TABLE conversions
  DROP COLUMN IF EXISTS payout_rule_id,
  DROP COLUMN IF EXISTS payable,
  DROP COLUMN IF EXISTS payout_model,
  DROP COLUMN IF EXISTS payout_currency,
  DROP COLUMN IF EXISTS payout,
  DROP COLUMN IF EXISTS sub_id_5,
  DROP COLUMN IF EXISTS sub_id_4,
  DROP COLUMN IF EXISTS sub_id_3,
  DROP COLUMN IF EXISTS sub_id_2,
  DROP COLUMN IF EXISTS sub_id_1,
  DROP COLUMN IF EXISTS external_id,
  DROP COLUMN IF EXISTS source_id;
ALTER TABLE conversions RENAME COLUMN revenue_currency TO currency;
ALTER TABLE conversions RENAME COLUMN revenue TO payout;
DROP TABLE IF EXISTS payout_rules;
DROP TABLE IF EXISTS conversion_types;
DO $$
BEGIN
  FOR i IN 1..30 LOOP
    EXECUTE format('ALTER TABLE clicks DROP COLUMN IF EXISTS %I', 'sub_id_' || i);
  END LOOP;
END
$$;
ALTER TABLE clicks
  DROP COLUMN IF EXISTS unresolved_params,
  DROP COLUMN IF EXISTS extra_params,
  DROP COLUMN IF EXISTS utm_term,
  DROP COLUMN IF EXISTS utm_content,
  DROP COLUMN IF EXISTS utm_campaign,
  DROP COLUMN IF EXISTS utm_medium,
  DROP COLUMN IF EXISTS utm_source,
  DROP COLUMN IF EXISTS gclid,
  DROP COLUMN IF EXISTS ttclid,
  DROP COLUMN IF EXISTS fbclid,
  DROP COLUMN IF EXISTS source,
  DROP COLUMN IF EXISTS adset_id,
  DROP COLUMN IF EXISTS ad_campaign_id,
  DROP COLUMN IF EXISTS creative_id,
  DROP COLUMN IF EXISTS keyword,
  DROP COLUMN IF EXISTS external_id,
  DROP COLUMN IF EXISTS source_id;
ALTER TABLE campaigns DROP COLUMN IF EXISTS mapping, DROP COLUMN IF EXISTS source_id;
DROP TABLE IF EXISTS sources;
