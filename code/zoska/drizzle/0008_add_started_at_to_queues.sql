ALTER TABLE refresh_requests ADD COLUMN started_at INTEGER;
--> statement-breakpoint
ALTER TABLE body_requests ADD COLUMN started_at INTEGER;
--> statement-breakpoint
ALTER TABLE replies ADD COLUMN started_at INTEGER;
--> statement-breakpoint
ALTER TABLE deletions ADD COLUMN started_at INTEGER;
--> statement-breakpoint
ALTER TABLE excuses ADD COLUMN started_at INTEGER;
