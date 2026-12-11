CREATE TABLE `refresh_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_at` integer NOT NULL,
	`started_at` integer,
	`status` text DEFAULT 'oczekuje' NOT NULL,
	`error` text DEFAULT '' NOT NULL,
	`completed_at` integer
);
