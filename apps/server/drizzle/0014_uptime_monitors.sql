CREATE TABLE `uptime_monitors` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`interval_sec` integer DEFAULT 60 NOT NULL,
	`timeout_ms` integer DEFAULT 8000 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`last_status` text DEFAULT 'pending' NOT NULL,
	`last_code` integer,
	`last_latency_ms` integer,
	`last_error` text,
	`ssl_days_left` integer,
	`ssl_valid_to` integer,
	`last_checked_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `uptime_checks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`monitor_id` text NOT NULL,
	`ok` integer NOT NULL,
	`status_code` integer,
	`latency_ms` integer,
	`checked_at` integer NOT NULL,
	FOREIGN KEY (`monitor_id`) REFERENCES `uptime_monitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `uptime_checks_monitor_at_idx` ON `uptime_checks` (`monitor_id`, `checked_at`);
