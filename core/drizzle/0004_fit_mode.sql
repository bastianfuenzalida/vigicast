ALTER TABLE `cameras` ADD `view_width` integer;--> statement-breakpoint
ALTER TABLE `cameras` ADD `view_height` integer;--> statement-breakpoint
ALTER TABLE `rules` ADD `fit_mode` text DEFAULT 'cover' NOT NULL;