CREATE TABLE `notification_buttons` (
	`id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	`rule_id` text NOT NULL,
	`rule_name` text NOT NULL,
	`channel` text NOT NULL,
	`chat_id` text,
	`message_id` integer,
	`topic` text,
	`alert_id` text,
	`label` text NOT NULL,
	`action` text NOT NULL,
	`then` text,
	`ttl_minutes` integer DEFAULT 10 NOT NULL,
	`meta` text,
	`state` text DEFAULT 'pending' NOT NULL,
	`result` text,
	`pressed_by` text,
	`pressed_at` integer,
	`cleaned` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `notification_buttons_group` ON `notification_buttons` (`group_id`);--> statement-breakpoint
CREATE INDEX `notification_buttons_alert` ON `notification_buttons` (`alert_id`);--> statement-breakpoint
CREATE INDEX `notification_buttons_state` ON `notification_buttons` (`state`,`expires_at`);