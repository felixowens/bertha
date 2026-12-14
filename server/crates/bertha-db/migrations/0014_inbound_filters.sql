-- Inbound filters: events bertha drops as they arrive because they aren't the app's
-- fault. All three are on unless a project turns one off.
ALTER TABLE projects ADD COLUMN filter_automated_browser INTEGER NOT NULL DEFAULT 1;
ALTER TABLE projects ADD COLUMN filter_crawler INTEGER NOT NULL DEFAULT 1;
ALTER TABLE projects ADD COLUMN filter_injected_code INTEGER NOT NULL DEFAULT 1;

-- What each filter dropped, by UTC day, with the latest event it dropped that day so
-- someone can see what it's hiding. Nothing else of a dropped event is kept.
CREATE TABLE filtered_events (
  project_id      TEXT NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  day             INTEGER NOT NULL,
  filter          TEXT NOT NULL CHECK (filter IN ('automated_browser', 'crawler', 'injected_code')),
  dropped         INTEGER NOT NULL,
  last_at         INTEGER NOT NULL,
  last_message    TEXT NOT NULL,
  last_user_agent TEXT,
  PRIMARY KEY (project_id, day, filter)
) STRICT, WITHOUT ROWID;
