CREATE TABLE `assets` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`generation_id` text,
	`kind` text NOT NULL,
	`angle` text,
	`r2_key` text NOT NULL,
	`filename` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `assets_r2_key_unique` ON `assets` (`r2_key`);--> statement-breakpoint
CREATE INDEX `idx_assets_project_created` ON `assets` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_assets_generation` ON `assets` (`generation_id`);--> statement-breakpoint
CREATE TABLE `generations` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`prompt` text NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	`completed_at` text
);
--> statement-breakpoint
CREATE INDEX `idx_generations_project_created` ON `generations` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `project_events` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`kind` text NOT NULL,
	`summary` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_project_events_project_created` ON `project_events` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`access_token` text NOT NULL,
	`title` text NOT NULL,
	`city` text DEFAULT '' NOT NULL,
	`area` text DEFAULT '89' NOT NULL,
	`height` text DEFAULT '2.75' NOT NULL,
	`width` text DEFAULT '3.80' NOT NULL,
	`style_key` text DEFAULT 'cream' NOT NULL,
	`material` text DEFAULT '米灰布艺' NOT NULL,
	`light` text DEFAULT '暖光 3000K' NOT NULL,
	`selected_object` text DEFAULT '沙发' NOT NULL,
	`active_step` integer DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`source_asset_id` text,
	`latest_generation_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_access_token_unique` ON `projects` (`access_token`);--> statement-breakpoint
CREATE INDEX `idx_projects_access_token` ON `projects` (`access_token`);--> statement-breakpoint
CREATE INDEX `idx_projects_updated_at` ON `projects` (`updated_at`);