ALTER TABLE refresh_requests ADD COLUMN queue_ms INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN fetch_ms INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN save_ms INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN total_ms INTEGER;
--> statement-breakpoint
ALTER TABLE refresh_requests ADD COLUMN partial_sections TEXT NOT NULL DEFAULT '';
