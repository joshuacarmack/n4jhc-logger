-- Field Day 2027: uploads from N4JHC Logger (several stations, each a full replica).
-- Additive only: last year's rows are kept and tagged FD2026.

ALTER TABLE qsos ADD COLUMN event      TEXT NOT NULL DEFAULT '';
ALTER TABLE qsos ADD COLUMN rev        INTEGER NOT NULL DEFAULT 0;   -- logger's version; higher wins
ALTER TABLE qsos ADD COLUMN deleted    INTEGER NOT NULL DEFAULT 0;   -- tombstone
ALTER TABLE qsos ADD COLUMN is_dupe    INTEGER NOT NULL DEFAULT 0;
ALTER TABLE qsos ADD COLUMN gota       INTEGER NOT NULL DEFAULT 0;
ALTER TABLE qsos ADD COLUMN station    TEXT;                         -- logging station id/name
ALTER TABLE qsos ADD COLUMN class      TEXT;                         -- their class, e.g. 3A
ALTER TABLE qsos ADD COLUMN freq       REAL;                         -- MHz
ALTER TABLE qsos ADD COLUMN updated_at INTEGER;                      -- server receive time

UPDATE qsos SET event = 'FD2026' WHERE event = '';

CREATE INDEX IF NOT EXISTS idx_qsos_event_ts ON qsos(event, ts_epoch);
