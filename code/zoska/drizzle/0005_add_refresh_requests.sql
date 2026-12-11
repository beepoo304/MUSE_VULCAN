CREATE TABLE refresh_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'oczekuje',
  error TEXT NOT NULL DEFAULT '',
  completed_at INTEGER
);
