ALTER TABLE greenhouses
    ADD COLUMN area_m2 numeric(14,4) CHECK (area_m2 > 0),
    ADD COLUMN layout_version integer NOT NULL DEFAULT 0;

ALTER TABLE zones DROP CONSTRAINT zones_greenhouse_id_name_key,
    ADD CONSTRAINT zones_greenhouse_id_name_key UNIQUE (greenhouse_id, name)
    DEFERRABLE INITIALLY IMMEDIATE;
