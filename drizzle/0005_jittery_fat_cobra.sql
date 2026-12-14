DROP INDEX `idx_generation_jobs_request_key`;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_generation_jobs_project_request` ON `generation_jobs` (`project_id`,`request_key`);