ALTER TABLE `workspaces` ADD `transport` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `workspaces` ADD `transport_host` text;