CREATE TABLE `user_document_locks` (
	`user_id` text PRIMARY KEY NOT NULL,
	`password_hash` text NOT NULL,
	`auto_lock_policy` text DEFAULT 'idle_10m' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "user_document_locks_policy_check" CHECK("user_document_locks"."auto_lock_policy" in ('on_leave','idle_5m','idle_10m','idle_30m'))
);
--> statement-breakpoint
ALTER TABLE `documents` ADD `is_locked` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `documents` ADD `locked_at` integer;--> statement-breakpoint
DROP TRIGGER IF EXISTS `documents_ai`;--> statement-breakpoint
DROP TRIGGER IF EXISTS `documents_au`;--> statement-breakpoint
CREATE TRIGGER `documents_ai` AFTER INSERT ON `documents` WHEN new.`deleted_at` IS NULL BEGIN
    INSERT INTO `document_fts_map`(`document_id`) VALUES (new.`id`);
    INSERT INTO `documents_fts`(`rowid`, `title`, `body`)
    SELECT `fts_rowid`, new.`title`, CASE WHEN new.`is_locked` = 1 THEN '' ELSE new.`current_body` END
    FROM `document_fts_map`
    WHERE `document_id` = new.`id`;
END;--> statement-breakpoint
CREATE TRIGGER `documents_au` AFTER UPDATE OF `title`, `current_body`, `deleted_at`, `is_locked` ON `documents` BEGIN
    DELETE FROM `document_fts_map` WHERE `document_id` = old.`id`;
    INSERT INTO `document_fts_map`(`document_id`)
    SELECT new.`id` WHERE new.`deleted_at` IS NULL;
    INSERT INTO `documents_fts`(`rowid`, `title`, `body`)
    SELECT `fts_rowid`, new.`title`, CASE WHEN new.`is_locked` = 1 THEN '' ELSE new.`current_body` END
    FROM `document_fts_map`
    WHERE `document_id` = new.`id` AND new.`deleted_at` IS NULL;
END;