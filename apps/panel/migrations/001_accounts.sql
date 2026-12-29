-- Users live in the neon_auth schema, managed by Neon. These tables refer to them by id.

-- No longer used: it listed who had entered an invite code.
CREATE TABLE beta_access (
  user_id    text PRIMARY KEY,
  granted_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE endpoint (
  name       text PRIMARY KEY CHECK (name ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'),
  owner_id   text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX endpoint_owner ON endpoint (owner_id, created_at DESC);
