CREATE TABLE `payment_reconciliation` (
	`order_id` text PRIMARY KEY NOT NULL,
	`next_check_at` integer NOT NULL,
	`last_checked_at` integer,
	`failure_count` integer DEFAULT 0 NOT NULL,
	`lease_token` text,
	`lease_until` integer,
	`error_code` text
);
--> statement-breakpoint
CREATE INDEX `idx_payment_reconciliation_due` ON `payment_reconciliation` (`next_check_at`,`lease_until`);--> statement-breakpoint
CREATE TABLE `payment_review_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`review_id` text NOT NULL,
	`actor_id` text NOT NULL,
	`note` text NOT NULL,
	`fingerprint` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `payment_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`kind` text NOT NULL,
	`provider_object_id` text NOT NULL,
	`provider_status` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`currency` text NOT NULL,
	`due_at` integer,
	`observed_at` integer NOT NULL,
	`fingerprint` text NOT NULL,
	`state` text DEFAULT 'open' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`resolved_at` text,
	`resolved_by` text,
	`resolution_note` text
);
--> statement-breakpoint
CREATE INDEX `idx_payment_reviews_open_due` ON `payment_reviews` (`state`,`due_at`,`updated_at`);