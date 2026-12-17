CREATE TABLE `app_tool_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`caller_id` text NOT NULL,
	`target_id` text NOT NULL,
	`tool` text NOT NULL,
	`title` text NOT NULL,
	`risk` text NOT NULL,
	`permission_hash` text NOT NULL,
	`granted_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`,`user_id`) REFERENCES `members`(`organization_id`,`user_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`caller_id`,`organization_id`) REFERENCES `apps`(`id`,`organization_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_id`,`organization_id`) REFERENCES `apps`(`id`,`organization_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `app_tool_grants_scope` ON `app_tool_grants` (`organization_id`,`user_id`,`caller_id`,`target_id`,`tool`);