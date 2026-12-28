CREATE INDEX IF NOT EXISTS `system_events_type_target_at` ON `system_events` (`type`, `target`, `at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `container_samples_at` ON `container_samples` (`at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `metrics_samples_at` ON `metrics_samples` (`at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `login_attempts_at` ON `login_attempts` (`at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `notification_buttons_expires_at` ON `notification_buttons` (`expires_at`);
