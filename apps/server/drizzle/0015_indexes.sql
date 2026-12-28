CREATE INDEX IF NOT EXISTS `sessions_user_id_idx` ON `sessions` (`user_id`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `maintenance_runs_started_at_idx` ON `maintenance_runs` (`started_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `maintenance_runs_status_idx` ON `maintenance_runs` (`status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `audit_log_at_idx` ON `audit_log` (`at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `uptime_checks_checked_at_idx` ON `uptime_checks` (`checked_at`);
