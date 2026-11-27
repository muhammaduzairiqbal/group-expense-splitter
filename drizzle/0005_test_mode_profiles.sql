CREATE TABLE profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX profiles_key_unique ON profiles(key);
--> statement-breakpoint
CREATE TABLE sessions (
  id INTEGER PRIMARY KEY,
  profile_key TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
ALTER TABLE members ADD COLUMN profile_key TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE join_requests ADD COLUMN profile_key TEXT NOT NULL DEFAULT '';
