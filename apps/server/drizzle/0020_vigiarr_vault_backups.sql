CREATE TABLE `backup_targets` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`config_enc` text NOT NULL,
	`include_db` integer DEFAULT true NOT NULL,
	`include_stacks` integer DEFAULT true NOT NULL,
	`volumes` text DEFAULT '[]' NOT NULL,
	`encrypt_archive` integer DEFAULT true NOT NULL,
	`schedule_hours` integer,
	`retention_count` integer DEFAULT 7 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`last_run_at` integer,
	`last_status` text,
	`last_error` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `backup_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`target_id` text NOT NULL,
	`target_name` text NOT NULL,
	`status` text NOT NULL,
	`filename` text,
	`size_bytes` integer,
	`encrypted` integer DEFAULT true NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`error` text,
	FOREIGN KEY (`target_id`) REFERENCES `backup_targets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `backup_runs_target_started_idx` ON `backup_runs` (`target_id`,`started_at`);
