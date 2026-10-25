CREATE TABLE IF NOT EXISTS domain_policy_state (
  id TEXT PRIMARY KEY CHECK (id = 'active'),
  revision INTEGER NOT NULL,
  body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS domain_policy_versions (
  revision INTEGER PRIMARY KEY,
  body TEXT NOT NULL
);
