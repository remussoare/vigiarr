CREATE TABLE `casa_entity` (
	`entity_id` text PRIMARY KEY NOT NULL,
	`name` text,
	`kind` text,
	`zone` text,
	`hidden` integer,
	`sort` integer,
	`seen_at` integer NOT NULL,
	`added` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `casa_zone` (
	`area_id` text PRIMARY KEY NOT NULL,
	`zone_id` text,
	`floor` text,
	`name` text,
	`icon` text,
	`hidden` integer,
	`sort` integer
);
