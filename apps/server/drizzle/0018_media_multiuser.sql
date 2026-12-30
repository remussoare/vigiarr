CREATE TABLE `user_media_state` (
	`user_id` integer NOT NULL,
	`media_id` text NOT NULL,
	`watched` integer DEFAULT false NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `media_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `user_media_state_user_idx` ON `user_media_state` (`user_id`);
