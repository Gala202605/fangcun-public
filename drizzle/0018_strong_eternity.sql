CREATE TABLE `generation_inputs` (
	`object_key` text PRIMARY KEY NOT NULL,
	`job_id` text NOT NULL,
	`project_id` text NOT NULL,
	`created_at` integer NOT NULL
);
