CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`plan_code` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`payment_provider` text,
	`provider_order_id` text,
	`created_at` text NOT NULL,
	`paid_at` text
);
--> statement-breakpoint
CREATE INDEX `idx_orders_project_created` ON `orders` (`project_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `product_plans` (
	`code` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`billing_mode` text NOT NULL,
	`list_price_cents` integer NOT NULL,
	`sale_price_cents` integer NOT NULL,
	`render_credits` integer NOT NULL,
	`lifetime` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE `project_designs` (
	`project_id` text PRIMARY KEY NOT NULL,
	`selected_room_id` text DEFAULT 'living' NOT NULL,
	`rooms` text DEFAULT '[]' NOT NULL,
	`appliances` text DEFAULT '[]' NOT NULL,
	`wall_edits` text DEFAULT '[]' NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `project_entitlements` (
	`project_id` text PRIMARY KEY NOT NULL,
	`plan_code` text DEFAULT 'preview' NOT NULL,
	`render_credits_total` integer DEFAULT 1 NOT NULL,
	`render_credits_used` integer DEFAULT 0 NOT NULL,
	`lifetime` integer DEFAULT false NOT NULL,
	`updated_at` text NOT NULL
);
