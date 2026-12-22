-- The published release an app was installed from (apps.schema.ts), so a later
-- "new version" notice knows where to look. Null for every app until its next
-- install.

ALTER TABLE `apps` ADD `release_repo_url` text;--> statement-breakpoint
ALTER TABLE `apps` ADD `release_tag` text;--> statement-breakpoint
ALTER TABLE `apps` ADD `release_sha256` text;--> statement-breakpoint
ALTER TABLE `apps` ADD `release_version_id` text;
