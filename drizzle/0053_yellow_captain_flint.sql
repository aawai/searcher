PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_document_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text DEFAULT 'image' NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`sha256` text NOT NULL,
	`original_name` text NOT NULL,
	`storage_ref` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "document_assets_kind_check" CHECK("__new_document_assets"."kind" in ('image','file')),
	CONSTRAINT "document_assets_mime_check" CHECK(length(trim("__new_document_assets"."mime_type")) > 0),
	CONSTRAINT "document_assets_size_check" CHECK("__new_document_assets"."byte_size" between 1 and 26214400),
	CONSTRAINT "document_assets_storage_ref_check" CHECK("__new_document_assets"."storage_ref" like 'fs:%')
);
--> statement-breakpoint
INSERT INTO `__new_document_assets`("id", "document_id", "user_id", "kind", "mime_type", "byte_size", "sha256", "original_name", "storage_ref", "created_at") SELECT "id", "document_id", "user_id", "kind", "mime_type", "byte_size", "sha256", "original_name", "storage_ref", "created_at" FROM `document_assets` WHERE "storage_ref" LIKE 'fs:%';--> statement-breakpoint
DROP TABLE `document_assets`;--> statement-breakpoint
ALTER TABLE `__new_document_assets` RENAME TO `document_assets`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `document_assets_document_idx` ON `document_assets` (`document_id`);--> statement-breakpoint
CREATE INDEX `document_assets_user_idx` ON `document_assets` (`user_id`);--> statement-breakpoint
CREATE INDEX `document_assets_doc_kind_created_idx` ON `document_assets` (`document_id`,`kind`,`created_at`);--> statement-breakpoint
CREATE INDEX `document_assets_user_kind_idx` ON `document_assets` (`user_id`,`kind`);