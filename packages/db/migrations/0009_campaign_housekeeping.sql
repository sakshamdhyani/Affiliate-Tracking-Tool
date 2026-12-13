-- Up Migration
-- Release v1.3 — Campaign housekeeping: campaigns can be archived.
ALTER TABLE campaigns DROP CONSTRAINT campaigns_status_check;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_status_check CHECK (status IN ('active', 'paused', 'archived'));

-- Down Migration
UPDATE campaigns SET status = 'paused' WHERE status = 'archived';
ALTER TABLE campaigns DROP CONSTRAINT campaigns_status_check;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_status_check CHECK (status IN ('active', 'paused'));
