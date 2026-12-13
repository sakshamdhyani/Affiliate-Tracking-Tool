-- Up Migration
-- Release v1.7 — Affiliate Networks, offer fields, groups.
CREATE TABLE networks (
  id               integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name             text        NOT NULL UNIQUE,
  offer_parameters text        NOT NULL DEFAULT '',
  notes            text        NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE offers
  ADD COLUMN network_id    integer REFERENCES networks (id) ON DELETE SET NULL,
  ADD COLUMN countries     text[]  NOT NULL DEFAULT '{}',
  ADD COLUMN redirect_type text    NOT NULL DEFAULT '302' CONSTRAINT offers_redirect_type_check CHECK (redirect_type IN ('302', '301', 'meta', 'js'));
CREATE INDEX offers_network_idx ON offers (network_id) WHERE network_id IS NOT NULL;

CREATE TABLE entity_groups (
  entity    text    NOT NULL CHECK (entity IN ('campaign', 'offer', 'landing', 'source')),
  entity_id integer NOT NULL,
  name      text    NOT NULL CHECK (name <> ''),
  PRIMARY KEY (entity, entity_id)
);

-- Down Migration
DROP TABLE entity_groups;
DROP INDEX offers_network_idx;
ALTER TABLE offers DROP COLUMN redirect_type, DROP COLUMN countries, DROP COLUMN network_id;
DROP TABLE networks;
