ALTER TABLE `users` ADD `permissions` text;
--> statement-breakpoint
ALTER TABLE `onvif_events` ADD `starred` integer DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE `onvif_events` ADD `clip_bytes` integer;
--> statement-breakpoint
ALTER TABLE `onvif_events` ADD `duration_sec` integer;
--> statement-breakpoint
ALTER TABLE `uptime_monitors` ADD `kind` text DEFAULT 'http' NOT NULL;
--> statement-breakpoint
ALTER TABLE `uptime_monitors` ADD `expected_keyword` text;
--> statement-breakpoint
ALTER TABLE `uptime_monitors` ADD `retries_before_down` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `uptime_monitors` ADD `consecutive_failures` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `uptime_monitors` ADD `allow_lan` integer DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE `uptime_daily_rollups` (
	`monitor_id` text NOT NULL,
	`day` text NOT NULL,
	`total_checks` integer DEFAULT 0 NOT NULL,
	`up_checks` integer DEFAULT 0 NOT NULL,
	`avg_latency_ms` integer,
	PRIMARY KEY(`monitor_id`, `day`),
	FOREIGN KEY (`monitor_id`) REFERENCES `uptime_monitors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `rule_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`rule_id` text NOT NULL,
	`rule_name` text NOT NULL,
	`trigger_info` text NOT NULL,
	`status` text NOT NULL,
	`duration_ms` integer DEFAULT 0 NOT NULL,
	`detail` text,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `rule_runs_rule_at_idx` ON `rule_runs` (`rule_id`,`at`);
