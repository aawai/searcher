PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_user_avatars` (
	`user_id` text PRIMARY KEY NOT NULL,
	`avatar_id` text NOT NULL,
	`original_mime_type` text NOT NULL,
	`original_byte_size` integer NOT NULL,
	`original_width` integer NOT NULL,
	`original_height` integer NOT NULL,
	`original_storage_ref` text,
	`original_sha256` text,
	`original_data` blob,
	`display_mime_type` text NOT NULL,
	`display_byte_size` integer NOT NULL,
	`display_size` integer NOT NULL,
	`display_storage_ref` text,
	`display_sha256` text,
	`display_data` blob,
	`crop_x` real NOT NULL,
	`crop_y` real NOT NULL,
	`crop_size` real NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "user_avatars_original_mime_check" CHECK("__new_user_avatars"."original_mime_type" in ('image/png','image/jpeg','image/webp','image/avif')),
	CONSTRAINT "user_avatars_display_mime_check" CHECK("__new_user_avatars"."display_mime_type" in ('image/webp','image/png')),
	CONSTRAINT "user_avatars_original_size_check" CHECK("__new_user_avatars"."original_byte_size" between 1 and 10485760),
	CONSTRAINT "user_avatars_display_size_check" CHECK("__new_user_avatars"."display_byte_size" between 1 and 1048576),
	CONSTRAINT "user_avatars_crop_check" CHECK("__new_user_avatars"."crop_x" >= 0 and "__new_user_avatars"."crop_y" >= 0 and "__new_user_avatars"."crop_size" > 0 and "__new_user_avatars"."crop_size" <= 1),
	CONSTRAINT "user_avatars_original_storage_check" CHECK(("__new_user_avatars"."original_storage_ref" is not null and "__new_user_avatars"."original_storage_ref" like 'fs:%') or "__new_user_avatars"."original_data" is not null),
	CONSTRAINT "user_avatars_display_storage_check" CHECK(("__new_user_avatars"."display_storage_ref" is not null and "__new_user_avatars"."display_storage_ref" like 'fs:%') or "__new_user_avatars"."display_data" is not null)
);
--> statement-breakpoint
INSERT INTO `__new_user_avatars`("user_id", "avatar_id", "original_mime_type", "original_byte_size", "original_width", "original_height", "original_storage_ref", "original_sha256", "original_data", "display_mime_type", "display_byte_size", "display_size", "display_storage_ref", "display_sha256", "display_data", "crop_x", "crop_y", "crop_size", "updated_at") SELECT "user_id", "avatar_id", "original_mime_type", "original_byte_size", "original_width", "original_height", NULL, NULL, "original_data", "display_mime_type", "display_byte_size", "display_size", NULL, NULL, "display_data", "crop_x", "crop_y", "crop_size", "updated_at" FROM `user_avatars`;--> statement-breakpoint
DROP TABLE `user_avatars`;--> statement-breakpoint
ALTER TABLE `__new_user_avatars` RENAME TO `user_avatars`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `user_avatars_avatar_id_unique` ON `user_avatars` (`avatar_id`);--> statement-breakpoint
CREATE INDEX `user_avatars_user_avatar_idx` ON `user_avatars` (`user_id`,`avatar_id`);--> statement-breakpoint
CREATE TABLE `__new_ai_blobs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`conversation_id` text,
	`mime_type` text NOT NULL,
	`storage_ref` text,
	`sha256` text,
	`data` text,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `ai_conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_blobs_storage_check" CHECK(("__new_ai_blobs"."storage_ref" is not null and "__new_ai_blobs"."storage_ref" like 'fs:%') or "__new_ai_blobs"."data" is not null)
);
--> statement-breakpoint
INSERT INTO `__new_ai_blobs`("id", "user_id", "conversation_id", "mime_type", "storage_ref", "sha256", "data", "size", "created_at") SELECT "id", "user_id", "conversation_id", "mime_type", NULL, NULL, "data", "size", "created_at" FROM `ai_blobs`;--> statement-breakpoint
DROP TABLE `ai_blobs`;--> statement-breakpoint
ALTER TABLE `__new_ai_blobs` RENAME TO `ai_blobs`;--> statement-breakpoint
CREATE INDEX `ai_blobs_user_idx` ON `ai_blobs` (`user_id`);--> statement-breakpoint
CREATE INDEX `ai_blobs_conversation_idx` ON `ai_blobs` (`conversation_id`);