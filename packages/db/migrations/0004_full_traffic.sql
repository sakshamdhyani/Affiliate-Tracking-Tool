-- Up Migration
-- Release v0.4 — ready for full traffic: hourly summaries, saved reports, currency, caps, domains, retention.

-- ── Reporting time zone and retention ──────────────────────────────────────
-- report_timezone mirrors REPORT_TZ from .env (the API and worker write it at start).
INSERT INTO settings (key, value) VALUES ('report_timezone', 'Asia/Kolkata') ON CONFLICT (key) DO NOTHING;
INSERT INTO settings (key, value) VALUES ('retention_months', '2') ON CONFLICT (key) DO NOTHING;

CREATE FUNCTION report_tz() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT value FROM settings WHERE key = 'report_timezone'), 'Asia/Kolkata')
$$;

-- Start of the hour, as seen in the reporting time zone (India is UTC+5:30, so not a UTC hour).
CREATE FUNCTION stats_bucket(ts timestamptz) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT date_trunc('hour', ts AT TIME ZONE report_tz()) AT TIME ZONE report_tz()
$$;

-- ── Offers, domains ────────────────────────────────────────────────────────
ALTER TABLE offers
  ADD COLUMN default_revenue          numeric(14, 4) CHECK (default_revenue >= 0),
  ADD COLUMN default_revenue_currency text,
  ADD COLUMN cap_daily                integer CHECK (cap_daily > 0),
  ADD COLUMN cap_timezone             text    NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN alt_offer_id             integer REFERENCES offers (id) ON DELETE SET NULL;

ALTER TABLE domains
  ADD COLUMN index_campaign_id integer REFERENCES campaigns (id) ON DELETE SET NULL,
  ADD COLUMN catch_404         boolean NOT NULL DEFAULT false,
  ADD COLUMN dns_status        text    NOT NULL DEFAULT 'waiting' CHECK (dns_status IN ('waiting', 'ok', 'error')),
  ADD COLUMN ssl_status        text    NOT NULL DEFAULT 'pending' CHECK (ssl_status IN ('pending', 'active', 'error')),
  ADD COLUMN last_checked_at   timestamptz;

-- ── Clicks ─────────────────────────────────────────────────────────────────
-- Makes writing a queued batch twice harmless (created_at is set when the click is served).
CREATE UNIQUE INDEX clicks_subid_created_key ON clicks (subid, created_at);

-- Creates partitions up to 2 months ahead; drops those older than the retention window
-- (the current month plus `keep_months` before it) and deletes logs of the same age.
CREATE FUNCTION maintain_partitions(at_time timestamptz DEFAULT now(), keep_months integer DEFAULT 2)
RETURNS TABLE (action text, partition text) LANGUAGE plpgsql AS $$
DECLARE
  this_month date := date_trunc('month', at_time AT TIME ZONE 'UTC')::date;
  cutoff     date := (this_month - make_interval(months => keep_months))::date;
  start_at   date;
  name       text;
BEGIN
  FOR i IN 0..2 LOOP
    start_at := (this_month + make_interval(months => i))::date;
    name := 'clicks_' || to_char(start_at, 'YYYY_MM');
    IF to_regclass(name) IS NULL THEN
      EXECUTE format('CREATE TABLE %I PARTITION OF clicks FOR VALUES FROM (%L) TO (%L)', name,
        start_at::timestamp AT TIME ZONE 'UTC', (start_at + interval '1 month')::timestamp AT TIME ZONE 'UTC');
      action := 'created'; partition := name; RETURN NEXT;
    END IF;
  END LOOP;

  FOR name IN
    SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
     WHERE i.inhparent = 'clicks'::regclass AND c.relname ~ '^clicks_\d{4}_\d{2}$'
       AND to_date(substr(c.relname, 8), 'YYYY_MM') < cutoff
     ORDER BY c.relname
  LOOP
    EXECUTE format('DROP TABLE %I', name);
    action := 'dropped'; partition := name; RETURN NEXT;
  END LOOP;

  DELETE FROM postback_in_log  WHERE received_at < cutoff::timestamp AT TIME ZONE 'UTC';
  DELETE FROM postback_out_log WHERE sent_at     < cutoff::timestamp AT TIME ZONE 'UTC';
END
$$;

-- ── Currency ───────────────────────────────────────────────────────────────
-- Rates are typed in by the admin; a rate applies from its date until a newer one.
CREATE TABLE currency_rates (
  date        date           NOT NULL,
  currency    text           NOT NULL CHECK (currency = upper(currency) AND currency <> 'INR'),
  rate_to_inr numeric(18, 8) NOT NULL CHECK (rate_to_inr > 0),
  PRIMARY KEY (date, currency)
);

-- No currency means INR (the base currency). NULL = no rate entered yet.
CREATE FUNCTION fx_rate_for(cur text, day date) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN cur IS NULL OR upper(cur) = 'INR' THEN 1
              ELSE (SELECT rate_to_inr FROM currency_rates
                     WHERE currency = upper(cur) AND date <= day ORDER BY date DESC LIMIT 1) END
$$;

-- ── Conversions ────────────────────────────────────────────────────────────
ALTER TABLE conversions
  ADD COLUMN flow_id      integer,
  ADD COLUMN landing_id   integer,
  ADD COLUMN device_type  text,
  ADD COLUMN fx_rate      numeric(18, 8),
  ADD COLUMN revenue_inr  numeric(14, 4),
  ADD COLUMN payout_inr   numeric(14, 4),
  ADD COLUMN click_bucket timestamptz;
CREATE INDEX conversions_click_bucket_idx ON conversions (click_bucket);

UPDATE conversions v
   SET flow_id = k.flow_id, landing_id = k.landing_id, device_type = k.device_type, click_bucket = stats_bucket(k.created_at)
  FROM clicks k WHERE k.subid = v.subid;
UPDATE conversions SET click_bucket = stats_bucket(created_at) WHERE click_bucket IS NULL;
-- Only INR amounts can be filled now; the others are filled when their rate is entered.
UPDATE conversions
   SET revenue_inr = round(revenue * fx_rate_for(revenue_currency, (created_at AT TIME ZONE report_tz())::date), 4),
       payout_inr  = round(payout * fx_rate_for(payout_currency, (created_at AT TIME ZONE report_tz())::date), 4),
       fx_rate     = fx_rate_for(CASE WHEN revenue IS NOT NULL THEN revenue_currency ELSE payout_currency END,
                                 (created_at AT TIME ZONE report_tz())::date);

-- ── Hourly summaries ───────────────────────────────────────────────────────
CREATE TABLE stats_hourly (
  bucket                timestamptz NOT NULL,
  campaign_id           integer,
  flow_id               integer,
  source_id             integer,
  offer_id              integer,
  landing_id            integer,
  country               text,
  device_type           text,
  sub_id_1              text,
  clicks                integer        NOT NULL DEFAULT 0,  -- without bots
  unique_clicks         integer        NOT NULL DEFAULT 0,
  bots                  integer        NOT NULL DEFAULT 0,
  lp_clicks             integer        NOT NULL DEFAULT 0,
  leads                 integer        NOT NULL DEFAULT 0,
  sales                 integer        NOT NULL DEFAULT 0,
  rejected              integer        NOT NULL DEFAULT 0,
  trash                 integer        NOT NULL DEFAULT 0,
  revenue_hold_inr      numeric(18, 4) NOT NULL DEFAULT 0,
  revenue_confirmed_inr numeric(18, 4) NOT NULL DEFAULT 0,
  revenue_rejected_inr  numeric(18, 4) NOT NULL DEFAULT 0,
  payout_inr            numeric(18, 4) NOT NULL DEFAULT 0,
  cost_inr              numeric(18, 4) NOT NULL DEFAULT 0,  -- filled from v1.0
  CONSTRAINT stats_hourly_key UNIQUE NULLS NOT DISTINCT
    (bucket, campaign_id, flow_id, source_id, offer_id, landing_id, country, device_type, sub_id_1)
);

INSERT INTO stats_hourly (bucket, campaign_id, flow_id, source_id, offer_id, landing_id, country, device_type, sub_id_1,
                          clicks, unique_clicks, bots, lp_clicks)
SELECT stats_bucket(created_at), campaign_id, flow_id, source_id, offer_id, landing_id, country, device_type, sub_id_1,
       count(*) FILTER (WHERE NOT is_bot), count(*) FILTER (WHERE NOT is_bot AND is_unique_campaign),
       count(*) FILTER (WHERE is_bot), count(*) FILTER (WHERE NOT is_bot AND lp_clicked_at IS NOT NULL)
  FROM clicks GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9;

-- Adds (sign = 1) or removes (sign = -1) what one conversion contributes to its click's hour.
CREATE FUNCTION stats_apply_conversion(v conversions, sign integer) RETURNS void LANGUAGE plpgsql AS $$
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

SELECT stats_apply_conversion(v, 1) FROM conversions v;

-- Fills the INR amounts. A stored amount is kept unless the money itself changes (or is cleared to re-rate it).
CREATE FUNCTION conversions_fill() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  day date := (NEW.created_at AT TIME ZONE report_tz())::date;
BEGIN
  IF NEW.click_bucket IS NULL THEN NEW.click_bucket := stats_bucket(NEW.created_at); END IF;
  IF TG_OP = 'INSERT' OR NEW.revenue IS DISTINCT FROM OLD.revenue
     OR NEW.revenue_currency IS DISTINCT FROM OLD.revenue_currency OR NEW.revenue_inr IS NULL THEN
    NEW.revenue_inr := round(NEW.revenue * fx_rate_for(NEW.revenue_currency, day), 4);
    NEW.fx_rate := fx_rate_for(CASE WHEN NEW.revenue IS NOT NULL THEN NEW.revenue_currency ELSE NEW.payout_currency END, day);
  END IF;
  IF TG_OP = 'INSERT' OR NEW.payout IS DISTINCT FROM OLD.payout
     OR NEW.payout_currency IS DISTINCT FROM OLD.payout_currency OR NEW.payout_inr IS NULL THEN
    NEW.payout_inr := round(NEW.payout * fx_rate_for(NEW.payout_currency, day), 4);
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION conversions_to_stats() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM stats_apply_conversion(OLD, -1); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM stats_apply_conversion(NEW, 1); END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER conversions_fill_trg BEFORE INSERT OR UPDATE ON conversions FOR EACH ROW EXECUTE FUNCTION conversions_fill();
CREATE TRIGGER conversions_stats_trg AFTER INSERT OR UPDATE OR DELETE ON conversions FOR EACH ROW EXECUTE FUNCTION conversions_to_stats();

-- ── Saved reports ──────────────────────────────────────────────────────────
CREATE TABLE saved_reports (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    integer     NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name       text        NOT NULL,
  definition jsonb       NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE IF EXISTS saved_reports;
DROP TRIGGER IF EXISTS conversions_stats_trg ON conversions;
DROP TRIGGER IF EXISTS conversions_fill_trg ON conversions;
DROP FUNCTION IF EXISTS conversions_to_stats();
DROP FUNCTION IF EXISTS conversions_fill();
DROP FUNCTION IF EXISTS stats_apply_conversion(conversions, integer);
DROP TABLE IF EXISTS stats_hourly;
ALTER TABLE conversions
  DROP COLUMN IF EXISTS click_bucket,
  DROP COLUMN IF EXISTS payout_inr,
  DROP COLUMN IF EXISTS revenue_inr,
  DROP COLUMN IF EXISTS fx_rate,
  DROP COLUMN IF EXISTS device_type,
  DROP COLUMN IF EXISTS landing_id,
  DROP COLUMN IF EXISTS flow_id;
DROP FUNCTION IF EXISTS fx_rate_for(text, date);
DROP TABLE IF EXISTS currency_rates;
DROP FUNCTION IF EXISTS maintain_partitions(timestamptz, integer);
DROP INDEX IF EXISTS clicks_subid_created_key;
ALTER TABLE domains
  DROP COLUMN IF EXISTS last_checked_at,
  DROP COLUMN IF EXISTS ssl_status,
  DROP COLUMN IF EXISTS dns_status,
  DROP COLUMN IF EXISTS catch_404,
  DROP COLUMN IF EXISTS index_campaign_id;
ALTER TABLE offers
  DROP COLUMN IF EXISTS alt_offer_id,
  DROP COLUMN IF EXISTS cap_timezone,
  DROP COLUMN IF EXISTS cap_daily,
  DROP COLUMN IF EXISTS default_revenue_currency,
  DROP COLUMN IF EXISTS default_revenue;
DROP FUNCTION IF EXISTS stats_bucket(timestamptz);
DROP FUNCTION IF EXISTS report_tz();
DELETE FROM settings WHERE key IN ('report_timezone', 'retention_months');
