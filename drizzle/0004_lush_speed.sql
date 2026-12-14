CREATE TABLE `error_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`project_id` text,
	`route` text NOT NULL,
	`message` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_error_events_created` ON `error_events` (`created_at`);--> statement-breakpoint
CREATE TABLE `floorplan_analyses` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`asset_id` text NOT NULL,
	`status` text NOT NULL,
	`result` text DEFAULT '{}' NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_floorplan_analyses_project_created` ON `floorplan_analyses` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `metric_events` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`project_id` text,
	`name` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_metric_events_name_created` ON `metric_events` (`name`,`created_at`);--> statement-breakpoint
CREATE TABLE `project_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`generation_id` text,
	`room_id` text,
	`kind` text DEFAULT 'generation' NOT NULL,
	`label` text NOT NULL,
	`snapshot` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_project_versions_project_created` ON `project_versions` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `support_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`project_id` text,
	`category` text NOT NULL,
	`message` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_support_requests_status_created` ON `support_requests` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `user_entitlements` (
	`user_id` text PRIMARY KEY NOT NULL,
	`lifetime` integer DEFAULT false NOT NULL,
	`project_credits_total` integer DEFAULT 0 NOT NULL,
	`project_credits_used` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`deleted_at` text
);
--> statement-breakpoint
ALTER TABLE `generation_jobs` ADD `attempt` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `generation_jobs` ADD `max_attempts` integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE `generation_jobs` ADD `request_key` text;--> statement-breakpoint
ALTER TABLE `generation_jobs` ADD `cost_units` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_generation_jobs_request_key` ON `generation_jobs` (`request_key`);--> statement-breakpoint
ALTER TABLE `orders` ADD `user_id` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `idempotency_key` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `currency` text DEFAULT 'CNY' NOT NULL;--> statement-breakpoint
ALTER TABLE `orders` ADD `updated_at` text;--> statement-breakpoint
ALTER TABLE `orders` ADD `refunded_at` text;--> statement-breakpoint
CREATE INDEX `idx_orders_user_created` ON `orders` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_orders_idempotency` ON `orders` (`idempotency_key`);--> statement-breakpoint
ALTER TABLE `project_designs` ADD `palette_id` text;--> statement-breakpoint
ALTER TABLE `project_designs` ADD `consistency_notes` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `project_entitlements` ADD `generation_budget_total` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `project_entitlements` ADD `generation_budget_used` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `projects` ADD `owner_user_id` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `deleted_at` text;--> statement-breakpoint
CREATE INDEX `idx_projects_owner_updated` ON `projects` (`owner_user_id`,`updated_at`);