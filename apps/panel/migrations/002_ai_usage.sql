-- Rule drafts written by AI, counted per user and UTC day.
CREATE TABLE ai_usage (
  user_id text NOT NULL,
  day     date NOT NULL DEFAULT (now() AT TIME ZONE 'utc')::date,
  drafts  integer NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX ai_usage_day ON ai_usage (day);
-- In Neon, also run: GRANT SELECT, INSERT, UPDATE ON ai_usage TO beehive_app;
