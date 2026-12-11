-- Up Migration
-- Release v1.0 — Facebook: cost modes, ad accounts and spend, Conversions API, backups.

INSERT INTO settings (key, value) VALUES ('fb_api_version', 'v26.0') ON CONFLICT (key) DO NOTHING;

-- ── Facebook ad accounts and spend ─────────────────────────────────────────
CREATE TABLE fb_accounts (
  id                     integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ad_account_id          text        NOT NULL UNIQUE,          -- digits, without "act_"
  name                   text        NOT NULL,
  currency               text        NOT NULL,
  timezone               text        NOT NULL,
  token_encrypted        text        NOT NULL,
  owner_user_id          integer     REFERENCES users (id) ON DELETE SET NULL,
  active                 boolean     NOT NULL DEFAULT true,
  last_import_at         timestamptz,
  last_error             text,
  fail_count             integer     NOT NULL DEFAULT 0,
  unattributed_alerted_for date,
  created_at             timestamptz NOT NULL DEFAULT now()
);

-- Spend is kept forever, also after its account is removed from the tracker.
CREATE TABLE fb_costs (
  ad_account_id    text           NOT NULL,
  adset_id         text           NOT NULL,
  adset_name       text,
  fb_campaign_id   text,
  fb_campaign_name text,
  date             date           NOT NULL,
  spend            numeric(14, 4) NOT NULL,
  currency         text           NOT NULL,
  spend_inr        numeric(14, 4),                             -- null: no exchange rate yet
  impressions      bigint         NOT NULL DEFAULT 0,
  clicks           bigint         NOT NULL DEFAULT 0,
  imported_at      timestamptz    NOT NULL DEFAULT now(),
  PRIMARY KEY (adset_id, date)
);
CREATE INDEX fb_costs_account_date_idx ON fb_costs (ad_account_id, date);

CREATE TABLE cost_allocations (
  adset_id    text           NOT NULL,
  date        date           NOT NULL,
  bucket      timestamptz    NOT NULL,
  campaign_id integer,
  flow_id     integer,
  source_id   integer,
  offer_id    integer,
  landing_id  integer,
  country     text,
  device_type text,
  sub_id_1    text,
  cost_inr    numeric(18, 4) NOT NULL
);
CREATE INDEX cost_allocations_idx ON cost_allocations (adset_id, date);

CREATE TABLE fb_unattributed (
  adset_id  text           NOT NULL,
  date      date           NOT NULL,
  spend_inr numeric(14, 4) NOT NULL,
  reason    text           NOT NULL,
  PRIMARY KEY (adset_id, date)
);

CREATE TABLE fb_sync_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT now(),
  ad_account_id text        NOT NULL,
  ok            boolean     NOT NULL,
  rows          integer     NOT NULL DEFAULT 0,
  message       text
);
CREATE INDEX fb_sync_log_at_idx ON fb_sync_log (at);

CREATE TABLE capi_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conversion_id bigint,
  campaign_id   integer,
  event_name    text        NOT NULL,
  event_id      text        NOT NULL,
  request       jsonb,
  http_status   integer,
  response      text,
  error         text,
  skipped       text,
  ok            boolean     NOT NULL DEFAULT false,
  attempt       integer     NOT NULL DEFAULT 1,
  sent_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX capi_log_sent_at_idx ON capi_log (sent_at);

CREATE TABLE backups (
  id                  integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz,
  size_bytes          bigint,
  location            text,
  row_counts          jsonb,
  restore_checked_at  timestamptz,
  restore_error       text,
  ok                  boolean     NOT NULL DEFAULT false,
  error               text
);

-- ── Cost mode per campaign, Conversions API settings ───────────────────────
ALTER TABLE campaigns
  ADD COLUMN cost_mode            text NOT NULL DEFAULT 'payout' CHECK (cost_mode IN ('payout', 'facebook', 'manual')),
  ADD COLUMN manual_cpc           numeric(14, 4) CHECK (manual_cpc >= 0),
  ADD COLUMN manual_cpc_currency  text,
  ADD COLUMN fb_account_id        integer REFERENCES fb_accounts (id) ON DELETE SET NULL,
  ADD COLUMN capi_pixel_id        text,
  ADD COLUMN capi_token_encrypted text,
  ADD COLUMN capi_event_map       jsonb NOT NULL DEFAULT '{"lead": "Lead", "sale": "Purchase"}'::jsonb,
  ADD COLUMN capi_test_code       text;

ALTER TABLE sources DROP CONSTRAINT sources_type_check;
ALTER TABLE sources ADD CONSTRAINT sources_type_check CHECK (type IN ('affiliate', 'network', 'facebook'));

-- What a click cost, decided when it was written (manual) or by the spend import (facebook).
-- cost_mode remembers the campaign's mode then, so a later change affects only new data.
ALTER TABLE clicks
  ADD COLUMN cost_mode text,
  ADD COLUMN cost_inr  numeric(14, 4) NOT NULL DEFAULT 0;
CREATE INDEX clicks_adset_idx ON clicks (adset_id, created_at) WHERE adset_id IS NOT NULL;

ALTER TABLE conversions ADD COLUMN cost_mode text;

-- In "payout" mode the payable payout of a conversion is its cost.
CREATE OR REPLACE FUNCTION stats_apply_conversion(v conversions, sign integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  money_bucket text;
BEGIN
  SELECT revenue_bucket INTO money_bucket FROM conversion_types WHERE status = v.status;
  INSERT INTO stats_hourly AS s (bucket, campaign_id, flow_id, source_id, offer_id, landing_id, country, device_type, sub_id_1,
                                 leads, sales, rejected, trash,
                                 revenue_hold_inr, revenue_confirmed_inr, revenue_rejected_inr, payout_inr, cost_inr)
  VALUES (v.click_bucket, v.campaign_id, v.flow_id, v.source_id, v.offer_id, v.landing_id, v.country, v.device_type, v.sub_id_1,
          sign * (v.status = 'lead')::int, sign * (v.status = 'sale')::int,
          sign * (v.status = 'rejected')::int, sign * (v.status = 'trash')::int,
          sign * CASE WHEN money_bucket = 'hold' THEN COALESCE(v.revenue_inr, 0) ELSE 0 END,
          sign * CASE WHEN money_bucket = 'confirmed' THEN COALESCE(v.revenue_inr, 0) ELSE 0 END,
          sign * CASE WHEN money_bucket = 'rejected' THEN COALESCE(v.revenue_inr, 0) ELSE 0 END,
          sign * CASE WHEN v.payable THEN COALESCE(v.payout_inr, 0) ELSE 0 END,
          sign * CASE WHEN v.payable AND v.cost_mode = 'payout' THEN COALESCE(v.payout_inr, 0) ELSE 0 END)
  ON CONFLICT ON CONSTRAINT stats_hourly_key DO UPDATE SET
    leads = s.leads + EXCLUDED.leads, sales = s.sales + EXCLUDED.sales,
    rejected = s.rejected + EXCLUDED.rejected, trash = s.trash + EXCLUDED.trash,
    revenue_hold_inr = s.revenue_hold_inr + EXCLUDED.revenue_hold_inr,
    revenue_confirmed_inr = s.revenue_confirmed_inr + EXCLUDED.revenue_confirmed_inr,
    revenue_rejected_inr = s.revenue_rejected_inr + EXCLUDED.revenue_rejected_inr,
    payout_inr = s.payout_inr + EXCLUDED.payout_inr,
    cost_inr = s.cost_inr + EXCLUDED.cost_inr;
END
$$;

CREATE FUNCTION conversions_cost_mode() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cost_mode IS NULL THEN
    NEW.cost_mode := COALESCE((SELECT cost_mode FROM campaigns WHERE id = NEW.campaign_id), 'payout');
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER conversions_cost_mode_trg BEFORE INSERT ON conversions FOR EACH ROW EXECUTE FUNCTION conversions_cost_mode();

-- Everything so far was affiliate traffic: its payout is its cost (this also fills the summaries).
UPDATE conversions SET cost_mode = 'payout';

-- Down Migration
UPDATE stats_hourly SET cost_inr = 0;
DROP TRIGGER IF EXISTS conversions_cost_mode_trg ON conversions;
DROP FUNCTION IF EXISTS conversions_cost_mode();

CREATE OR REPLACE FUNCTION stats_apply_conversion(v conversions, sign integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  money_bucket text;
BEGIN
  SELECT revenue_bucket INTO money_bucket FROM conversion_types WHERE status = v.status;
  INSERT INTO stats_hourly AS s (bucket, campaign_id, flow_id, source_id, offer_id, landing_id, country, device_type, sub_id_1,
                                 leads, sales, rejected, trash,
                                 revenue_hold_inr, revenue_confirmed_inr, revenue_rejected_inr, payout_inr)
  VALUES (v.click_bucket, v.campaign_id, v.flow_id, v.source_id, v.offer_id, v.landing_id, v.country, v.device_type, v.sub_id_1,
          sign * (v.status = 'lead')::int, sign * (v.status = 'sale')::int,
          sign * (v.status = 'rejected')::int, sign * (v.status = 'trash')::int,
          sign * CASE WHEN money_bucket = 'hold' THEN COALESCE(v.revenue_inr, 0) ELSE 0 END,
          sign * CASE WHEN money_bucket = 'confirmed' THEN COALESCE(v.revenue_inr, 0) ELSE 0 END,
          sign * CASE WHEN money_bucket = 'rejected' THEN COALESCE(v.revenue_inr, 0) ELSE 0 END,
          sign * CASE WHEN v.payable THEN COALESCE(v.payout_inr, 0) ELSE 0 END)
  ON CONFLICT ON CONSTRAINT stats_hourly_key DO UPDATE SET
    leads = s.leads + EXCLUDED.leads, sales = s.sales + EXCLUDED.sales,
    rejected = s.rejected + EXCLUDED.rejected, trash = s.trash + EXCLUDED.trash,
    revenue_hold_inr = s.revenue_hold_inr + EXCLUDED.revenue_hold_inr,
    revenue_confirmed_inr = s.revenue_confirmed_inr + EXCLUDED.revenue_confirmed_inr,
    revenue_rejected_inr = s.revenue_rejected_inr + EXCLUDED.revenue_rejected_inr,
    payout_inr = s.payout_inr + EXCLUDED.payout_inr;
END
$$;

ALTER TABLE conversions DROP COLUMN IF EXISTS cost_mode;
DROP INDEX IF EXISTS clicks_adset_idx;
ALTER TABLE clicks DROP COLUMN IF EXISTS cost_inr, DROP COLUMN IF EXISTS cost_mode;
UPDATE sources SET type = 'network' WHERE type = 'facebook';
ALTER TABLE sources DROP CONSTRAINT sources_type_check;
ALTER TABLE sources ADD CONSTRAINT sources_type_check CHECK (type IN ('affiliate', 'network'));
ALTER TABLE campaigns
  DROP COLUMN IF EXISTS capi_test_code, DROP COLUMN IF EXISTS capi_event_map,
  DROP COLUMN IF EXISTS capi_token_encrypted, DROP COLUMN IF EXISTS capi_pixel_id,
  DROP COLUMN IF EXISTS fb_account_id, DROP COLUMN IF EXISTS manual_cpc_currency,
  DROP COLUMN IF EXISTS manual_cpc, DROP COLUMN IF EXISTS cost_mode;
DROP TABLE IF EXISTS backups;
DROP TABLE IF EXISTS capi_log;
DROP TABLE IF EXISTS fb_sync_log;
DROP TABLE IF EXISTS fb_unattributed;
DROP TABLE IF EXISTS cost_allocations;
DROP TABLE IF EXISTS fb_costs;
DROP TABLE IF EXISTS fb_accounts;
DELETE FROM settings WHERE key = 'fb_api_version';
