ALTER TABLE `refresh_requests` ADD COLUMN `stage` text DEFAULT 'kolejka' NOT NULL;
--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `started_at` integer;
--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `fetch_done_at` integer;
--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `finished_at` integer;
--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `heartbeat_at` integer;
--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `queue_ms` integer;
--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `fetch_ms` integer;
--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `save_ms` integer;
--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `total_ms` integer;
--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `sections` text DEFAULT '' NOT NULL;
