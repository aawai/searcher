CREATE TABLE `document_asset_reclaims` (
	`storage_ref` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`byte_size` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `document_asset_reclaims_user_idx` ON `document_asset_reclaims` (`user_id`);--> statement-breakpoint
CREATE TABLE `document_import_folders` (
	`user_id` text NOT NULL,
	`batch_id` text NOT NULL,
	`source_key` text NOT NULL,
	`target_id` text NOT NULL,
	`hierarchy_revision` integer NOT NULL,
	PRIMARY KEY(`user_id`, `batch_id`, `source_key`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `document_operations` (
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`request_id` text NOT NULL,
	`fingerprint` text NOT NULL,
	`document_id` text NOT NULL,
	`version` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `kind`, `request_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `document_assets` ADD `paste_expires_at` integer;--> statement-breakpoint
ALTER TABLE `document_assets` ADD `paste_key` text;--> statement-breakpoint
ALTER TABLE `document_assets` ADD `mounted` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `document_assets` ADD `detached` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `document_notebooks` ADD `hierarchy_revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `document_versions` ADD `protected` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `document_versions` ADD `source` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `content_source` text;--> statement-breakpoint
ALTER TABLE `documents` ADD `position_revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
UPDATE documents SET meta_synced = 0
WHERE is_locked = 0 AND deleted_at IS NULL AND instr(current_body, '/documents/') > 0;
