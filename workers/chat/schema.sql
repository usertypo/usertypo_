-- usertypo_ chat storage (D1). Times are epoch milliseconds.
-- Apply: npm run d1:migrate:dev --prefix workers/chat

-- Community chat. Rows older than 365 days are pruned by the GlobalChat alarm.
CREATE TABLE IF NOT EXISTS chat_global (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  public_id TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL,
  avatar_url TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS chat_global_created_idx ON chat_global (created_at);
CREATE INDEX IF NOT EXISTS chat_global_user_idx ON chat_global (user_id, id);

-- Friend DMs. One row per message; conv_key = the two user ids sorted and joined with '|'.
CREATE TABLE IF NOT EXISTS chat_dm (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_key TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

CREATE INDEX IF NOT EXISTS chat_dm_conv_idx ON chat_dm (conv_key, id);

-- Each user's chat list (one row per user per peer).
CREATE TABLE IF NOT EXISTS chat_conv (
  user_id TEXT NOT NULL,
  peer_id TEXT NOT NULL,
  last_body TEXT NOT NULL DEFAULT '',
  last_at INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, peer_id)
);

CREATE INDEX IF NOT EXISTS chat_conv_user_last_idx ON chat_conv (user_id, last_at DESC);
