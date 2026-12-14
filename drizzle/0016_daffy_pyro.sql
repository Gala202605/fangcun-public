CREATE TABLE `generation_commit_checks` (
	`job_id` text PRIMARY KEY NOT NULL,
	`valid` integer NOT NULL,
	CONSTRAINT "generation_commit_checks_valid" CHECK("generation_commit_checks"."valid" = 1)
);
--> statement-breakpoint
CREATE TABLE `generation_dispatch` (
	`job_id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` integer,
	`available_at` integer NOT NULL,
	`failure_count` integer DEFAULT 0 NOT NULL,
	`error` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_generation_dispatch_due` ON `generation_dispatch` (`status`,`available_at`,`lease_until`);--> statement-breakpoint
CREATE TABLE `generation_step_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`revision` integer NOT NULL,
	`status` text NOT NULL,
	`result_key` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_generation_step_job_revision` ON `generation_step_calls` (`job_id`,`revision`);