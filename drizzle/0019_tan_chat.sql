CREATE TABLE `floorplan_analysis_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`day` text NOT NULL,
	`user_key` text NOT NULL,
	`project_key` text NOT NULL,
	`reserved_at` integer NOT NULL,
	`allowed` integer NOT NULL,
	CONSTRAINT "floorplan_analysis_usage_allowed" CHECK("floorplan_analysis_usage"."allowed" = 1)
);
--> statement-breakpoint
CREATE INDEX `idx_analysis_usage_day_user` ON `floorplan_analysis_usage` (`day`,`user_key`);--> statement-breakpoint
CREATE INDEX `idx_analysis_usage_day_project` ON `floorplan_analysis_usage` (`day`,`project_key`);