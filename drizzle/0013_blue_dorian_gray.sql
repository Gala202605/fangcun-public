CREATE TABLE `auth_links` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`nonce_hash` text NOT NULL,
	`return_path` text NOT NULL,
	`expires_at` integer NOT NULL,
	`claim` text
);
--> statement-breakpoint
CREATE TABLE `auth_rate_limits` (
	`bucket` text PRIMARY KEY NOT NULL,
	`count` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `auth_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_auth_sessions_user` ON `auth_sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `checkout_locks` (
	`scope` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `payment_events` (
	`event_key` text PRIMARY KEY NOT NULL,
	`order_id` text NOT NULL,
	`action` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `payment_grants` (
	`order_id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`user_id` text NOT NULL,
	`lifetime` integer NOT NULL,
	`account_credits` integer NOT NULL,
	`state` text NOT NULL,
	`claim` text NOT NULL,
	`created_at` text NOT NULL,
	`reversed_at` text
);
--> statement-breakpoint
CREATE TABLE `stripe_orders` (
	`order_id` text PRIMARY KEY NOT NULL,
	`price_id` text NOT NULL,
	`session_id` text,
	`payment_intent_id` text,
	`mode` text NOT NULL,
	`locale` text NOT NULL,
	`site_origin` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stripe_orders_session_id_unique` ON `stripe_orders` (`session_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `stripe_orders_payment_intent_id_unique` ON `stripe_orders` (`payment_intent_id`);--> statement-breakpoint
ALTER TABLE `generation_jobs` ADD `resolved_at` text;--> statement-breakpoint
ALTER TABLE `generation_jobs` ADD `resolved_by` text;