ALTER TABLE `generation_jobs` ADD `blueprint` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE `generation_jobs` ADD `quality_report` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `generation_jobs` ADD `current_view` text;