CREATE TABLE `upload_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`user_id` text NOT NULL,
	`revision` text NOT NULL,
	`status` text NOT NULL,
	`total_size` integer NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`claim` text,
	`lease_until` integer,
	`result` text
);
--> statement-breakpoint
CREATE INDEX `idx_upload_batches_user_created` ON `upload_batches` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `upload_commit_checks` (
	`batch_id` text PRIMARY KEY NOT NULL,
	`valid` integer NOT NULL,
	CONSTRAINT "upload_commit_checks_valid" CHECK("upload_commit_checks"."valid" = 1)
);
--> statement-breakpoint
CREATE TABLE `upload_items` (
	`id` text PRIMARY KEY NOT NULL,
	`batch_id` text NOT NULL,
	`object_key` text NOT NULL,
	`filename` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `upload_items_object_key_unique` ON `upload_items` (`object_key`);--> statement-breakpoint
CREATE INDEX `idx_upload_items_batch` ON `upload_items` (`batch_id`);