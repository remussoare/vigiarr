CREATE TABLE `container_meta` (
	`name` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`important` integer DEFAULT false NOT NULL,
	`icon` text,
	`url` text,
	`first_seen_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `image_updates` (
	`image` text PRIMARY KEY NOT NULL,
	`local_digest` text,
	`remote_digest` text,
	`status` text NOT NULL,
	`checked_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `maintenance_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task` text NOT NULL,
	`target` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`status` text NOT NULL,
	`details` text
);
--> statement-breakpoint
CREATE TABLE `metrics_samples` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer NOT NULL,
	`res` text NOT NULL,
	`data` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `metrics_res_at` ON `metrics_samples` (`res`,`at`);--> statement-breakpoint
CREATE TABLE `raid_state` (
	`device` text PRIMARY KEY NOT NULL,
	`last_state` text,
	`last_check_at` integer,
	`last_check_result` text
);
--> statement-breakpoint
CREATE TABLE `smart_state` (
	`device` text PRIMARY KEY NOT NULL,
	`counters` text NOT NULL,
	`level` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `system_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`type` text NOT NULL,
	`target` text NOT NULL,
	`severity` text NOT NULL,
	`details` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `system_events_at` ON `system_events` (`at`);--> statement-breakpoint
CREATE TABLE `update_backups` (
	`container` text PRIMARY KEY NOT NULL,
	`image_ref` text NOT NULL,
	`image_id` text NOT NULL,
	`created_at` integer NOT NULL
);
