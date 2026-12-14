CREATE TABLE `project_shares` (
	`project_id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`expires_at` text,
	`revoked_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_shares_token_unique` ON `project_shares` (`token`);