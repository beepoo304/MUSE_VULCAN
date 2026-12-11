DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE snapshot (
  id INTEGER PRIMARY KEY,
  fetched_at INTEGER NOT NULL,
  messages_json TEXT NOT NULL DEFAULT '[]',
  plan_json TEXT NOT NULL DEFAULT '[]',
  attendance_json TEXT NOT NULL DEFAULT '{}',
  grades_json TEXT NOT NULL DEFAULT '[]',
  tasks_json TEXT NOT NULL DEFAULT '[]'
);
