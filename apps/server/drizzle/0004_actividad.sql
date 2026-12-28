CREATE TABLE `activity_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`target` text NOT NULL,
	`status` text NOT NULL,
	`user_id` integer,
	`by` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`error` text,
	`details` text,
	`steps` text
);
--> statement-breakpoint
CREATE INDEX `activity_runs_started_at` ON `activity_runs` (`started_at`);