CREATE TABLE refresh_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  status TEXT NOT NULL DEFAULT 'oczekuje',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
