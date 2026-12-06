-- Friend notification inbox (mirrors Supabase public.notifications shape).
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('friend_request', 'friend_accepted', 'friend_online', 'friend_pb', 'friend_chat')),
  title TEXT NOT NULL,
  body TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  read_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON notifications (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS notifications_user_unread_idx
  ON notifications (user_id)
  WHERE read_at IS NULL;

-- 2) Who follows whom. Times are ISO strings (same as notifications.created_at).
CREATE TABLE IF NOT EXISTS follows (
  follower_id TEXT NOT NULL,
  followee_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (follower_id, followee_id)
);

CREATE INDEX IF NOT EXISTS follows_followee_idx ON follows (followee_id);

-- 3) One row per PB / chat event, shared by every follower. Pruned after 24 hours.
CREATE TABLE IF NOT EXISTS activity (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pb', 'chat')),
  title TEXT NOT NULL,
  body TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS activity_actor_created_idx ON activity (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS activity_created_idx ON activity (created_at);

-- 4) Per-follower read/clear state for shared activity rows.
CREATE TABLE IF NOT EXISTS activity_state (
  user_id TEXT PRIMARY KEY,
  seen_at TEXT,
  cleared_at TEXT
);

CREATE TABLE IF NOT EXISTS activity_hidden (
  user_id TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, activity_id)
);

-- 5) Opt-out: activity_off = 1 means no friend/follow PB or chat notifications.
CREATE TABLE IF NOT EXISTS notify_prefs (
  user_id TEXT PRIMARY KEY,
  activity_off INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
