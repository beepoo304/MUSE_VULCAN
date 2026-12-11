CREATE TABLE reply_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_ref TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'oczekuje',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE excuse_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date_text TEXT NOT NULL,
  lessons TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'oczekuje',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
