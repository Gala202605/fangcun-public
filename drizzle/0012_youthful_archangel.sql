ALTER TABLE `orders` ADD `checkout_url` text;--> statement-breakpoint
ALTER TABLE `project_designs` ADD `floorplan_assessment` text DEFAULT '{}' NOT NULL;