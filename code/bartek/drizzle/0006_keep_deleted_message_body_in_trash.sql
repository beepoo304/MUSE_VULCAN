ALTER TABLE `message_delete_requests` ADD COLUMN `body` text;
--> statement-breakpoint
ALTER TABLE `message_delete_requests` ADD COLUMN `read` integer;
