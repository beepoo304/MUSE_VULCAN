DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE snapshot_meta (
  id INTEGER PRIMARY KEY,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sender TEXT NOT NULL,
  subject TEXT NOT NULL,
  date_text TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  body TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE timetable_lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  subject TEXT NOT NULL,
  time_from TEXT NOT NULL,
  time_to TEXT NOT NULL,
  room TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE attendance_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date_text TEXT NOT NULL,
  kind TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE attendance_stats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  value TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE grades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject TEXT NOT NULL,
  grade TEXT NOT NULL,
  date_text TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE homework (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date_text TEXT NOT NULL,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0
);
