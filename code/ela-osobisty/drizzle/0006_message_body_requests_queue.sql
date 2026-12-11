CREATE TABLE `message_body_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`message_ref` text NOT NULL,
	`sender` text NOT NULL,
	`subject` text NOT NULL,
	`date_text` text NOT NULL,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`status` text DEFAULT 'oczekuje' NOT NULL,
	`error` text DEFAULT '' NOT NULL,
	`completed_at` integer
);
