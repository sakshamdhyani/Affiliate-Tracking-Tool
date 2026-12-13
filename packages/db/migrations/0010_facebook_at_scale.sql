-- Up Migration
-- Release v1.4 — Facebook at scale: saved Conversions API pixels.
CREATE TABLE fb_pixels (
  id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pixel_id        text        NOT NULL UNIQUE,
  name            text        NOT NULL,
  token_encrypted text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- A campaign that points here uses this pixel and token instead of its own capi_pixel_id / capi_token_encrypted.
ALTER TABLE campaigns ADD COLUMN fb_pixel_id integer REFERENCES fb_pixels (id);
CREATE INDEX campaigns_fb_pixel_idx ON campaigns (fb_pixel_id) WHERE fb_pixel_id IS NOT NULL;

-- Down Migration
DROP INDEX campaigns_fb_pixel_idx;
ALTER TABLE campaigns DROP COLUMN fb_pixel_id;
DROP TABLE fb_pixels;
