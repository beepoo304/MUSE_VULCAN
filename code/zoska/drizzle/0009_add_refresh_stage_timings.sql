ALTER TABLE refresh_requests ADD COLUMN fetch_started_at INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN save_started_at INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN last_heartbeat_at INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN missing_sections TEXT NOT NULL DEFAULT '';
