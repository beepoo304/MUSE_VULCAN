ALTER TABLE messages ADD COLUMN body TEXT;
--> statement-breakpoint
CREATE TABLE message_body_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_ref TEXT NOT NULL,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  date_text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'oczekuje',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
