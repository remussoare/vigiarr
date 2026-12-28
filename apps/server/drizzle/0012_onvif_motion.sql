ALTER TABLE `onvif_cameras` ADD COLUMN `events_uri` text;
--> statement-breakpoint
ALTER TABLE `onvif_cameras` ADD COLUMN `motion_alerts` integer DEFAULT 1 NOT NULL;
