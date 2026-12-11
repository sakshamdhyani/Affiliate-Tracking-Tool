-- Up Migration
-- Release v1.1 — Polish.

-- Outgoing postbacks and Facebook events are written here together with their conversion and
-- removed once they are in the queue, so none is lost when Redis is away at that moment.
CREATE TABLE postback_outbox (
  job_id     text        PRIMARY KEY,
  data       jsonb       NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX postback_outbox_created_idx ON postback_outbox (created_at);

-- Without this mark the database never uses more than one processor core for a query that asks
-- for the reporting time zone.
ALTER FUNCTION report_tz() PARALLEL SAFE;
ALTER FUNCTION stats_bucket(timestamptz) PARALLEL SAFE;

-- Down Migration
ALTER FUNCTION stats_bucket(timestamptz) PARALLEL UNSAFE;
ALTER FUNCTION report_tz() PARALLEL UNSAFE;
DROP TABLE IF EXISTS postback_outbox;
