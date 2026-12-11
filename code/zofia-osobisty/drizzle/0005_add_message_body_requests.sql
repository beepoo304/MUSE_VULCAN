CREATE TABLE body_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  message_sender TEXT NOT NULL,
  message_subject TEXT NOT NULL,
  message_date TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'oczekuje',
  error TEXT NOT NULL DEFAULT ''
);
