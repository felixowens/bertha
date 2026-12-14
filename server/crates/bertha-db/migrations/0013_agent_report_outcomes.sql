-- How the owner dealt with a report, and what they said about it. Reports marked done
-- before this keep no outcome.
ALTER TABLE agent_reports ADD COLUMN outcome TEXT CHECK (outcome IN ('shipped', 'deferred', 'rejected'));
ALTER TABLE agent_reports ADD COLUMN note TEXT NOT NULL DEFAULT '';
