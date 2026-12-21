-- One account's clothes, looks and plans. Ids are made on the phone (unique per account), so the same
-- piece keeps its id from the phone's old storage into the account. Times are milliseconds since 1970.
CREATE TABLE items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  data TEXT NOT NULL,         -- JSON from cleanItem()
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE TABLE looks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  data TEXT NOT NULL,         -- JSON from cleanLook()
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE TABLE plans (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  data TEXT NOT NULL,         -- JSON from cleanPlan()
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
-- Photos still to delete from KV (a request can only make 50 KV/D1 calls). The cron empties it.
CREATE TABLE photo_trash (
  key TEXT PRIMARY KEY,
  added_at INTEGER NOT NULL
);
