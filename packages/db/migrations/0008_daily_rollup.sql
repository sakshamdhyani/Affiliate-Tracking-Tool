-- Up Migration
-- Release v1.2 — Daily roll-up: one row per local day of stats_hourly, for fast long-range reports.

CREATE TABLE stats_daily (
  day                   date    NOT NULL,   -- in the reporting time zone
  campaign_id           integer,
  flow_id               integer,
  source_id             integer,
  offer_id              integer,
  landing_id            integer,
  country               text,
  device_type           text,
  sub_id_1              text,
  clicks                integer        NOT NULL DEFAULT 0,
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
  cost_inr              numeric(18, 4) NOT NULL DEFAULT 0,
  CONSTRAINT stats_daily_key UNIQUE NULLS NOT DISTINCT
    (day, campaign_id, flow_id, source_id, offer_id, landing_id, country, device_type, sub_id_1)
);

-- Days before `through` are rolled up (valid unless listed in stats_dirty_days).
-- `tz` is the reporting time zone the table was built for.
CREATE TABLE stats_rollup_state (
  id      boolean PRIMARY KEY DEFAULT true CHECK (id),
  tz      text,
  through date
);
INSERT INTO stats_rollup_state (id) VALUES (true);

-- Days whose hourly rows changed after they were rolled up (or may have).
CREATE TABLE stats_dirty_days (
  day       date PRIMARY KEY,
  marked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Only rows older than 48 hours can belong to a rolled-up day (through = today - 2), so the
-- busy path (the current hour) never runs this. The update (not DO NOTHING) takes a row lock,
-- which makes the roll-up job's repeatable-read transaction notice a concurrent mark.
CREATE FUNCTION stats_mark_dirty() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  b timestamptz := CASE WHEN TG_OP = 'DELETE' THEN OLD.bucket ELSE NEW.bucket END;
BEGIN
  INSERT INTO stats_dirty_days (day) VALUES ((b AT TIME ZONE report_tz())::date)
  ON CONFLICT (day) DO UPDATE SET marked_at = clock_timestamp();
  RETURN NULL;
END
$$;

CREATE TRIGGER stats_hourly_dirty_ins_upd AFTER INSERT OR UPDATE ON stats_hourly
  FOR EACH ROW WHEN (NEW.bucket < now() - interval '48 hours') EXECUTE FUNCTION stats_mark_dirty();
CREATE TRIGGER stats_hourly_dirty_del AFTER DELETE ON stats_hourly
  FOR EACH ROW WHEN (OLD.bucket < now() - interval '48 hours') EXECUTE FUNCTION stats_mark_dirty();

-- Down Migration
DROP TRIGGER IF EXISTS stats_hourly_dirty_del ON stats_hourly;
DROP TRIGGER IF EXISTS stats_hourly_dirty_ins_upd ON stats_hourly;
DROP FUNCTION IF EXISTS stats_mark_dirty();
DROP TABLE IF EXISTS stats_dirty_days;
DROP TABLE IF EXISTS stats_rollup_state;
DROP TABLE IF EXISTS stats_daily;
