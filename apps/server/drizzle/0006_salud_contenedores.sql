CREATE TABLE `container_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`at` integer NOT NULL,
	`cpu` real NOT NULL,
	`mem` real NOT NULL
);
--> statement-breakpoint
CREATE INDEX `container_samples_name_at` ON `container_samples` (`name`,`at`);
