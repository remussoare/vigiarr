CREATE TABLE `onvif_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`camera_id` text NOT NULL,
	`camera_name` text NOT NULL,
	`kind` text NOT NULL,
	`topic` text,
	`photo_file` text,
	`clip_file` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `onvif_events_created_idx` ON `onvif_events` (`created_at`);
--> statement-breakpoint
CREATE INDEX `onvif_events_camera_idx` ON `onvif_events` (`camera_id`);
