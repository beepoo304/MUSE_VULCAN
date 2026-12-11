ALTER TABLE `refresh_requests` ADD COLUMN `fetch_completed_at` integer;--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `save_started_at` integer;--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `updated_at` integer;--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `queue_ms` integer;--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `fetch_ms` integer;--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `save_ms` integer;--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `total_ms` integer;--> statement-breakpoint
ALTER TABLE `refresh_requests` ADD COLUMN `partial_sections` text DEFAULT '' NOT NULL;
