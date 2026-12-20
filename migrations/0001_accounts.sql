-- Accounts that sign in with Face ID (passkeys). Times are milliseconds since 1970.
-- D1 enforces foreign keys, so deleting a user deletes their passkeys and sessions.

CREATE TABLE users (
  id TEXT PRIMARY KEY,            -- 16 random bytes, base64url; also the passkey's user handle
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,            -- the credential id, base64url
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT,                -- JSON array, or NULL
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX passkeys_user_id ON passkeys(user_id);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,    -- hex SHA-256 of the cookie's token
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX sessions_user_id ON sessions(user_id);

CREATE TABLE challenges (
  challenge TEXT PRIMARY KEY,     -- base64url, as sent to the browser
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'login')),
  user_id TEXT,                   -- register only: the id the new account will get
  expires_at INTEGER NOT NULL
);
