CREATE TABLE IF NOT EXISTS `project_deploys` (
	`project_id` text PRIMARY KEY NOT NULL,
	`project_name` text NOT NULL,
	`repo_url` text NOT NULL,
	`branch` text DEFAULT 'main' NOT NULL,
	`strategy` text DEFAULT 'git_compose' NOT NULL,
	`token_enc` text,
	`registry_user` text,
	`webhook_enabled` integer DEFAULT 0 NOT NULL,
	`webhook_secret_enc` text NOT NULL,
	`poll_mode` text DEFAULT 'off' NOT NULL,
	`poll_minutes` integer,
	`poll_hours` integer,
	`build_on_deploy` integer DEFAULT 1 NOT NULL,
	`last_commit` text,
	`last_commit_message` text,
	`last_checked_at` integer,
	`last_deployed_at` integer,
	`last_status` text,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_deploys_name` ON `project_deploys` (`project_name`);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `project_deploy_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` text NOT NULL,
	`project_name` text NOT NULL,
	`trigger` text NOT NULL,
	`by` text,
	`commit_sha` text,
	`commit_message` text,
	`status` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`error` text,
	`log` text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `project_deploy_runs_project` ON `project_deploy_runs` (`project_id`, `started_at`);
