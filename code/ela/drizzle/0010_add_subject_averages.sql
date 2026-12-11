CREATE TABLE `subject_averages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject` text NOT NULL,
	`average` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL
);
