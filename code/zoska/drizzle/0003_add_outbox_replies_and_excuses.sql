CREATE TABLE replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  message_sender TEXT NOT NULL,
  message_subject TEXT NOT NULL,
  message_date TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'oczekuje',
  error TEXT NOT NULL DEFAULT '',
  sent_at INTEGER
);
--> statement-breakpoint
CREATE TABLE excuses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL DEFAULT '',
  lessons TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'oczekuje',
  error TEXT NOT NULL DEFAULT '',
  sent_at INTEGER
);
