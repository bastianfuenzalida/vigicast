ALTER TABLE `cameras` ADD `track_objects` text DEFAULT '["person"]' NOT NULL;--> statement-breakpoint
ALTER TABLE `cameras` ADD `annotated_fps` integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE `rules` ADD `view_mode` text DEFAULT 'live' NOT NULL;