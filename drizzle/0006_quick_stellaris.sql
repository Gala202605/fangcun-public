DROP INDEX `idx_orders_idempotency`;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_orders_user_idempotency` ON `orders` (`user_id`,`idempotency_key`);