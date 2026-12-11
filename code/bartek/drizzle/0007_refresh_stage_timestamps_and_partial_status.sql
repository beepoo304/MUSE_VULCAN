ALTER TABLE refresh_requests ADD COLUMN started_at INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN fetch_done_at INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN finished_at INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN last_heartbeat_at INTEGER;
