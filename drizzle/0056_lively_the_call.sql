CREATE TABLE `document_fts_map` (
	`fts_rowid` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`document_id` text NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `document_fts_map_document_id_unique` ON `document_fts_map` (`document_id`);--> statement-breakpoint
CREATE TABLE `document_links` (
	`source_document_id` text NOT NULL,
	`user_id` text NOT NULL,
	`target_norm` text NOT NULL,
	`raw_target` text NOT NULL,
	PRIMARY KEY(`source_document_id`, `target_norm`, `raw_target`),
	FOREIGN KEY (`source_document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `document_links_user_target_idx` ON `document_links` (`user_id`,`target_norm`);--> statement-breakpoint
CREATE INDEX `document_links_source_idx` ON `document_links` (`source_document_id`);--> statement-breakpoint
CREATE TABLE `document_tags` (
	`document_id` text NOT NULL,
	`user_id` text NOT NULL,
	`tag` text NOT NULL,
	PRIMARY KEY(`document_id`, `tag`),
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `document_tags_user_tag_doc_idx` ON `document_tags` (`user_id`,`tag`,`document_id`);--> statement-breakpoint
DROP INDEX `documents_user_pending_meta_idx`;--> statement-breakpoint
ALTER TABLE `documents` ADD `display_title` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `documents` ADD `snippet` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `documents` ADD `meta_synced` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `documents_user_list_idx` ON `documents` (`user_id`,`deleted_at`,"is_favorite" desc,"updated_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX `documents_user_home_fixed_idx` ON `documents` (`user_id`,`home_sort_order`,`created_at`,`id`) WHERE "documents"."is_home_fixed" = 1 and "documents"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `documents_user_open_tasks_idx` ON `documents` (`user_id`,`open_task_count`) WHERE "documents"."total_task_count" > 0 and "documents"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `documents_user_pending_meta_idx` ON `documents` (`user_id`) WHERE ("documents"."total_task_count" is null or "documents"."meta_synced" = 0) and "documents"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `document_versions_doc_reason_created_idx` ON `document_versions` (`document_id`,`reason`,"created_at" desc,"version" desc);--> statement-breakpoint
CREATE INDEX `search_history_user_created_idx` ON `search_history` (`user_id`,"created_at" desc);--> statement-breakpoint
CREATE INDEX `user_avatars_user_avatar_idx` ON `user_avatars` (`user_id`,`avatar_id`);--> statement-breakpoint
CREATE INDEX `webapps_user_live_sort_idx` ON `webapps` (`user_id`,"sort_order" desc,"created_at" desc) WHERE "webapps"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `ai_conversations_user_hist_del_upd_idx` ON `ai_conversations` (`user_id`,`history_enabled`,`deleted_at`,"updated_at" desc);--> statement-breakpoint
CREATE INDEX `ai_conversations_temp_user_upd_idx` ON `ai_conversations` (`user_id`,`updated_at`) WHERE "ai_conversations"."history_enabled" = 0;--> statement-breakpoint
CREATE INDEX `ai_messages_conv_created_idx` ON `ai_messages` (`conversation_id`,`created_at`);--> statement-breakpoint
DROP TRIGGER IF EXISTS `documents_ai`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `documents_ad`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `documents_au`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `document_fts_map_ad`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `documents_soft_delete_meta_cleanup`;--> statement-breakpoint
DROP TABLE IF EXISTS `documents_fts`;--> statement-breakpoint
CREATE VIRTUAL TABLE `documents_fts` USING fts5(title, body, tokenize='trigram');--> statement-breakpoint
INSERT INTO `document_fts_map`(`document_id`)
SELECT `id` FROM `documents` WHERE `deleted_at` IS NULL;--> statement-breakpoint
INSERT INTO `documents_fts`(`rowid`, `title`, `body`)
SELECT m.`fts_rowid`, d.`title`, d.`current_body`
FROM `document_fts_map` m
JOIN `documents` d ON d.`id` = m.`document_id`
WHERE d.`deleted_at` IS NULL;--> statement-breakpoint
CREATE TRIGGER `document_fts_map_ad` AFTER DELETE ON `document_fts_map` BEGIN
    DELETE FROM `documents_fts` WHERE `rowid` = old.`fts_rowid`;
END;--> statement-breakpoint
CREATE TRIGGER `documents_ai` AFTER INSERT ON `documents` WHEN new.`deleted_at` IS NULL BEGIN
    INSERT INTO `document_fts_map`(`document_id`) VALUES (new.`id`);
    INSERT INTO `documents_fts`(`rowid`, `title`, `body`)
    SELECT `fts_rowid`, new.`title`, new.`current_body`
    FROM `document_fts_map`
    WHERE `document_id` = new.`id`;
END;--> statement-breakpoint
CREATE TRIGGER `documents_au` AFTER UPDATE OF `title`, `current_body`, `deleted_at` ON `documents` BEGIN
    DELETE FROM `document_fts_map` WHERE `document_id` = old.`id`;
    INSERT INTO `document_fts_map`(`document_id`)
    SELECT new.`id` WHERE new.`deleted_at` IS NULL;
    INSERT INTO `documents_fts`(`rowid`, `title`, `body`)
    SELECT `fts_rowid`, new.`title`, new.`current_body`
    FROM `document_fts_map`
    WHERE `document_id` = new.`id` AND new.`deleted_at` IS NULL;
END;--> statement-breakpoint
CREATE TRIGGER `documents_soft_delete_meta_cleanup` AFTER UPDATE OF `deleted_at` ON `documents` WHEN new.`deleted_at` IS NOT NULL BEGIN
    DELETE FROM `document_tags` WHERE `document_id` = old.`id`;
    DELETE FROM `document_links` WHERE `source_document_id` = old.`id`;
END;