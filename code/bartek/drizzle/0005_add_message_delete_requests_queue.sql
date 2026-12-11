CREATE TABLE `message_delete_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`message_ref` text NOT NULL,
	`sender` text NOT NULL,
	`subject` text NOT NULL,
	`date` text NOT NULL,
	`status` text DEFAULT 'oczekuje' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
