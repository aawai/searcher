CREATE TABLE `ai_artifact_links` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`document_id` text NOT NULL,
	`version` integer NOT NULL,
	`message_id` text,
	`kind` text NOT NULL,
	`space_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `ai_messages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `ai_artifact_document_idx` ON `ai_artifact_links` (`user_id`,`document_id`);--> statement-breakpoint
CREATE INDEX `ai_artifact_message_idx` ON `ai_artifact_links` (`message_id`);--> statement-breakpoint
CREATE INDEX `ai_artifact_space_idx` ON `ai_artifact_links` (`user_id`,`space_id`,`kind`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_artifact_reference_idx` ON `ai_artifact_links` (`message_id`,`document_id`,`version`,`kind`);--> statement-breakpoint
CREATE TABLE `ai_artifact_receipts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`digest` text NOT NULL,
	`document_id` text NOT NULL,
	`version` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ai_asset_deletions` (
	`storage_ref` text PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ai_asset_holds` (
	`asset_id` text NOT NULL,
	`kind` text NOT NULL,
	`holder_id` text NOT NULL,
	`conversation_id` text,
	PRIMARY KEY(`asset_id`, `kind`, `holder_id`),
	FOREIGN KEY (`asset_id`) REFERENCES `ai_blobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `ai_conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_asset_holds_scope" CHECK(("ai_asset_holds"."kind" in ('conversation','image') and "ai_asset_holds"."conversation_id" is not null) or ("ai_asset_holds"."kind" in ('saved','source','legacy') and "ai_asset_holds"."conversation_id" is null))
);
--> statement-breakpoint
CREATE INDEX `ai_asset_holds_conversation_idx` ON `ai_asset_holds` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `ai_asset_holds_target_idx` ON `ai_asset_holds` (`kind`,`holder_id`);--> statement-breakpoint
CREATE TABLE `ai_capability_checks` (
	`model_pk` text NOT NULL,
	`purpose` text NOT NULL,
	`configuration_id` text NOT NULL,
	`checked_at` integer NOT NULL,
	`reason` text,
	PRIMARY KEY(`model_pk`, `purpose`),
	FOREIGN KEY (`model_pk`) REFERENCES `ai_models`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ai_purpose_defaults` (
	`user_id` text NOT NULL,
	`space_id` text DEFAULT '' NOT NULL,
	`purpose` text NOT NULL,
	`model_pk` text NOT NULL,
	PRIMARY KEY(`user_id`, `space_id`, `purpose`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ai_conversation_contexts` (
	`conversation_id` text PRIMARY KEY NOT NULL,
	`references_json` text DEFAULT '[]' NOT NULL,
	`summary_json` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `ai_conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ai_document_snapshots` (
	`conversation_id` text NOT NULL,
	`document_id` text NOT NULL,
	`version` integer NOT NULL,
	`body` text NOT NULL,
	`title` text NOT NULL,
	PRIMARY KEY(`conversation_id`, `document_id`, `version`),
	FOREIGN KEY (`conversation_id`) REFERENCES `ai_conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ai_images` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`message_id` text NOT NULL,
	`task_id` text NOT NULL,
	`position` integer NOT NULL,
	`asset_id` text NOT NULL,
	`source_id` text,
	`model_pk` text NOT NULL,
	`model_id` text NOT NULL,
	`provider_name` text NOT NULL,
	`size` text NOT NULL,
	`prompt` text NOT NULL,
	`bytes` integer NOT NULL,
	`mime_type` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `ai_conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `ai_messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_images_task_idx` ON `ai_images` (`task_id`,`position`);--> statement-breakpoint
CREATE INDEX `ai_images_gallery_idx` ON `ai_images` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `ai_images_source_idx` ON `ai_images` (`user_id`,`source_id`);--> statement-breakpoint
CREATE INDEX `ai_images_message_idx` ON `ai_images` (`message_id`);--> statement-breakpoint
CREATE INDEX `ai_images_conversation_idx` ON `ai_images` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `ai_search_entries` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`message_id` text DEFAULT '' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`body` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `ai_conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_search_target` ON `ai_search_entries` (`conversation_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `ai_search_owner` ON `ai_search_entries` (`user_id`,`seq`);--> statement-breakpoint
CREATE INDEX `ai_search_pending` ON `ai_search_entries` (`user_id`,`seq`) WHERE "ai_search_entries"."body" IS NULL;--> statement-breakpoint
CREATE TABLE `ai_source_chunks` (
	`rowid` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`version_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`start` integer NOT NULL,
	`location` text NOT NULL,
	`body` text NOT NULL,
	FOREIGN KEY (`version_id`) REFERENCES `ai_source_versions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_source_chunks_id_unique` ON `ai_source_chunks` (`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_source_chunks_order` ON `ai_source_chunks` (`version_id`,`ordinal`);--> statement-breakpoint
CREATE TABLE `ai_source_links` (
	`source_id` text NOT NULL,
	`version_id` text NOT NULL,
	`version` integer NOT NULL,
	FOREIGN KEY (`source_id`) REFERENCES `ai_sources`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`version_id`) REFERENCES `ai_source_versions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_source_links_number` ON `ai_source_links` (`source_id`,`version`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_source_links_version` ON `ai_source_links` (`version_id`,`source_id`);--> statement-breakpoint
CREATE TABLE `ai_source_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`title` text NOT NULL,
	`kind` text NOT NULL,
	`document_id` text,
	`document_version` integer,
	`asset_id` text,
	`generated` text,
	`digest` text NOT NULL,
	`size` integer NOT NULL,
	`characters` integer NOT NULL,
	`chunks` integer DEFAULT 0 NOT NULL,
	`gaps` text NOT NULL,
	`extractor` text NOT NULL,
	`staging` text,
	`task_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_source_versions_owner` ON `ai_source_versions` (`user_id`,`digest`);--> statement-breakpoint
CREATE TABLE `ai_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`space_id` text NOT NULL,
	`title` text NOT NULL,
	`revision` integer NOT NULL,
	`current_id` text,
	`pending_id` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `ai_spaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_sources_scope` ON `ai_sources` (`user_id`,`space_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `ai_memories` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`scope` text NOT NULL,
	`space_id` text,
	`conversation_id` text,
	`topic` text NOT NULL,
	`content` text NOT NULL,
	`source_conversation_id` text,
	`source_message_id` text,
	`source_digest` text,
	`confirmed_at` integer NOT NULL,
	`last_used_at` integer,
	`expires_at` integer,
	`enabled` integer DEFAULT true NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`space_id`) REFERENCES `ai_spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_memory_scope_check" CHECK(("ai_memories"."scope"='global' AND "ai_memories"."space_id" IS NULL AND "ai_memories"."conversation_id" IS NULL) OR ("ai_memories"."scope"='space' AND "ai_memories"."space_id" IS NOT NULL AND "ai_memories"."conversation_id" IS NULL) OR ("ai_memories"."scope"='conversation' AND "ai_memories"."space_id" IS NULL AND "ai_memories"."conversation_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `ai_memories_scope_idx` ON `ai_memories` (`user_id`,`space_id`,`conversation_id`,`topic`);--> statement-breakpoint
CREATE INDEX `ai_memories_source_idx` ON `ai_memories` (`user_id`,`source_conversation_id`);--> statement-breakpoint
CREATE TABLE `ai_spaces` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`instruction` text DEFAULT '' NOT NULL,
	`history_search` integer DEFAULT false NOT NULL,
	`tool_preference` text DEFAULT 'ask' NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_spaces_owner_idx` ON `ai_spaces` (`user_id`,`deleted_at`,`updated_at`);--> statement-breakpoint
CREATE TABLE `ai_task_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`user_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`status` text NOT NULL,
	`upper_micros` integer,
	`cost_micros` integer,
	`price_version` text,
	`currency` text NOT NULL,
	`input_tokens` integer,
	`output_tokens` integer,
	`images` integer NOT NULL,
	`duration_ms` integer,
	`upstream_id` text,
	`evidence` text,
	`over_limit` integer DEFAULT false NOT NULL,
	`prepared_at` integer NOT NULL,
	`dispatched_at` integer,
	`settled_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `ai_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_task_attempt_ordinal` ON `ai_task_attempts` (`task_id`,`ordinal`);--> statement-breakpoint
CREATE INDEX `ai_task_attempt_account` ON `ai_task_attempts` (`user_id`,`status`);--> statement-breakpoint
CREATE INDEX `ai_task_attempt_provider` ON `ai_task_attempts` (`provider_id`,`status`);--> statement-breakpoint
CREATE TABLE `ai_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`key_hash` text NOT NULL,
	`request_hash` text,
	`kind` text NOT NULL,
	`payload_json` text,
	`target_json` text,
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`conversation_id` text,
	`predecessor_id` text,
	`budget_json` text NOT NULL,
	`confirmed` integer NOT NULL,
	`status` text NOT NULL,
	`generation` integer DEFAULT 0 NOT NULL,
	`seq` integer DEFAULT 1 NOT NULL,
	`progress_json` text,
	`result_id` text,
	`reason` text,
	`started_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ai_tasks_key` ON `ai_tasks` (`user_id`,`key_hash`);--> statement-breakpoint
CREATE INDEX `ai_tasks_queue` ON `ai_tasks` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `ai_tasks_recent` ON `ai_tasks` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `ai_tasks_conversation` ON `ai_tasks` (`conversation_id`,`status`);--> statement-breakpoint
CREATE TABLE `ai_usage_limits` (
	`scope` text PRIMARY KEY NOT NULL,
	`limits_json` text NOT NULL,
	`revision` integer NOT NULL
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_ai_blobs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`conversation_id` text,
	`state` text DEFAULT 'legacy' NOT NULL,
	`version` integer DEFAULT 0 NOT NULL,
	`mime_type` text NOT NULL,
	`storage_ref` text,
	`sha256` text,
	`data` text,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `ai_conversations`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "ai_blobs_state_check" CHECK("__new_ai_blobs"."state" in ('legacy','ready','missing','pending','deleting')),
	CONSTRAINT "ai_blobs_ready_check" CHECK("__new_ai_blobs"."state" <> 'ready' or ("__new_ai_blobs"."storage_ref" is not null and "__new_ai_blobs"."sha256" is not null and length("__new_ai_blobs"."sha256") = 64)),
	CONSTRAINT "ai_blobs_storage_check" CHECK(("__new_ai_blobs"."storage_ref" is not null and "__new_ai_blobs"."storage_ref" like 'fs:%') or "__new_ai_blobs"."data" is not null)
);
--> statement-breakpoint
INSERT INTO `__new_ai_blobs`("id", "user_id", "conversation_id", "mime_type", "storage_ref", "sha256", "data", "size", "created_at") SELECT "id", "user_id", "conversation_id", "mime_type", "storage_ref", "sha256", "data", "size", "created_at" FROM `ai_blobs`;--> statement-breakpoint
DROP TABLE `ai_blobs`;--> statement-breakpoint
ALTER TABLE `__new_ai_blobs` RENAME TO `ai_blobs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `ai_blobs_user_idx` ON `ai_blobs` (`user_id`);--> statement-breakpoint
CREATE INDEX `ai_blobs_conversation_idx` ON `ai_blobs` (`conversation_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_blobs_storage_ref_unique` ON `ai_blobs` (`storage_ref`);--> statement-breakpoint
CREATE INDEX `ai_blobs_state_idx` ON `ai_blobs` (`state`,`id`);--> statement-breakpoint
ALTER TABLE ai_conversations ADD branch_revision integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE ai_conversations ADD revision integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE ai_conversations ADD space_id text CONSTRAINT ai_conversation_scope CHECK(history_enabled=1 OR space_id IS NULL);--> statement-breakpoint
ALTER TABLE ai_conversations ADD title_manual integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE ai_conversations ADD pinned_at integer;--> statement-breakpoint
ALTER TABLE ai_conversations ADD archived_at integer;--> statement-breakpoint
ALTER TABLE ai_conversations ADD favorite_at integer;--> statement-breakpoint
ALTER TABLE ai_conversations ADD closed_at integer;--> statement-breakpoint
CREATE INDEX ai_conversations_space_idx ON ai_conversations (user_id,space_id,deleted_at);--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `projection` text;--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `context_json` text;--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `task_id` text;--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `favorite_at` integer;--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `excluded` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_messages` ADD `side_thread_id` text;--> statement-breakpoint
CREATE INDEX `ai_messages_parent_idx` ON `ai_messages` (`conversation_id`,`parent_message_id`);--> statement-breakpoint
CREATE INDEX `ai_messages_task_idx` ON `ai_messages` (`task_id`);
--> statement-breakpoint
INSERT INTO ai_asset_holds(asset_id,kind,holder_id,conversation_id)
SELECT id, CASE WHEN conversation_id IS NULL THEN 'legacy' ELSE 'conversation' END,
       coalesce(conversation_id,id),conversation_id FROM ai_blobs;
--> statement-breakpoint
CREATE TRIGGER ai_blob_legacy_insert AFTER INSERT ON ai_blobs WHEN NEW.state='legacy'
BEGIN
 INSERT INTO ai_asset_holds(asset_id,kind,holder_id,conversation_id) VALUES
 (NEW.id, CASE WHEN NEW.conversation_id IS NULL THEN 'legacy' ELSE 'conversation' END,
  coalesce(NEW.conversation_id,NEW.id),NEW.conversation_id);
END;
--> statement-breakpoint
CREATE TRIGGER ai_asset_validate BEFORE INSERT ON ai_asset_holds
WHEN NOT EXISTS (SELECT 1 FROM ai_blobs b WHERE b.id=NEW.asset_id AND b.state NOT IN ('deleting','missing')
 AND (b.state<>'legacy' OR (NEW.kind='legacy' AND b.conversation_id IS NULL) OR (NEW.kind='conversation' AND b.conversation_id=NEW.holder_id))
 AND (NEW.conversation_id IS NULL OR EXISTS (SELECT 1 FROM ai_conversations c WHERE c.id=NEW.conversation_id AND c.user_id=b.user_id)))
BEGIN SELECT RAISE(ABORT,'invalid asset holder'); END;
--> statement-breakpoint
CREATE TRIGGER ai_asset_retained AFTER INSERT ON ai_asset_holds
BEGIN
 UPDATE ai_blobs SET version=version+1,state=CASE WHEN state='pending' THEN 'ready' ELSE state END WHERE id=NEW.asset_id;
END;
--> statement-breakpoint
CREATE TRIGGER ai_asset_released AFTER DELETE ON ai_asset_holds
BEGIN
 UPDATE ai_blobs SET version=version+1,state=CASE WHEN EXISTS (SELECT 1 FROM ai_asset_holds WHERE asset_id=OLD.asset_id) THEN state ELSE 'pending' END WHERE id=OLD.asset_id;
END;
--> statement-breakpoint
CREATE TRIGGER ai_asset_unlink AFTER DELETE ON ai_blobs WHEN OLD.storage_ref IS NOT NULL
BEGIN INSERT OR IGNORE INTO ai_asset_deletions(storage_ref) VALUES(OLD.storage_ref); END;
--> statement-breakpoint
CREATE TRIGGER ai_asset_reserved_path BEFORE INSERT ON ai_blobs WHEN EXISTS(SELECT 1 FROM ai_asset_deletions WHERE storage_ref=NEW.storage_ref)
BEGIN SELECT RAISE(ABORT,'asset path reserved'); END;
--> statement-breakpoint
CREATE VIRTUAL TABLE ai_search_fts USING fts5(body, content='ai_search_entries', content_rowid='seq', tokenize='trigram');--> statement-breakpoint
CREATE TRIGGER ai_search_add AFTER INSERT ON ai_search_entries WHEN NEW.body IS NOT NULL BEGIN
  INSERT INTO ai_search_fts(rowid,body) VALUES(NEW.seq,NEW.body);
END;--> statement-breakpoint
CREATE TRIGGER ai_search_remove AFTER DELETE ON ai_search_entries WHEN OLD.body IS NOT NULL BEGIN
  INSERT INTO ai_search_fts(ai_search_fts,rowid,body) VALUES('delete',OLD.seq,OLD.body);
END;--> statement-breakpoint
CREATE TRIGGER ai_search_replace AFTER UPDATE OF body ON ai_search_entries BEGIN
  INSERT INTO ai_search_fts(ai_search_fts,rowid,body) SELECT 'delete',OLD.seq,OLD.body WHERE OLD.body IS NOT NULL;
  INSERT INTO ai_search_fts(rowid,body) SELECT NEW.seq,NEW.body WHERE NEW.body IS NOT NULL;
END;--> statement-breakpoint
CREATE TRIGGER ai_history_new AFTER INSERT ON ai_conversations WHEN NEW.history_enabled=1 AND NEW.deleted_at IS NULL BEGIN
  INSERT INTO ai_search_entries(user_id,conversation_id) VALUES(NEW.user_id,NEW.id);
END;--> statement-breakpoint
CREATE TRIGGER ai_history_visibility AFTER UPDATE OF history_enabled,deleted_at,user_id ON ai_conversations WHEN NEW.history_enabled<>OLD.history_enabled OR NEW.deleted_at IS NOT OLD.deleted_at OR NEW.user_id<>OLD.user_id BEGIN
  DELETE FROM ai_search_entries WHERE conversation_id=OLD.id;
  INSERT INTO ai_search_entries(user_id,conversation_id) SELECT NEW.user_id,NEW.id WHERE NEW.history_enabled=1 AND NEW.deleted_at IS NULL;
  INSERT INTO ai_search_entries(user_id,conversation_id,message_id,body)
    SELECT NEW.user_id,NEW.id,id,NULL FROM ai_messages WHERE conversation_id=NEW.id AND role IN ('user','assistant') AND NEW.history_enabled=1 AND NEW.deleted_at IS NULL;
END;--> statement-breakpoint
CREATE TRIGGER ai_history_rename AFTER UPDATE OF title,title_manual ON ai_conversations WHEN NEW.title<>OLD.title OR NEW.title_manual<>OLD.title_manual BEGIN
  UPDATE ai_search_entries SET body=NULL WHERE conversation_id=NEW.id AND message_id='';
END;--> statement-breakpoint
CREATE TRIGGER ai_history_message AFTER INSERT ON ai_messages WHEN NEW.role IN ('user','assistant') BEGIN
  INSERT INTO ai_search_entries(user_id,conversation_id,message_id,body)
    SELECT user_id,id,NEW.id,NEW.projection FROM ai_conversations WHERE id=NEW.conversation_id AND history_enabled=1 AND deleted_at IS NULL;
  UPDATE ai_search_entries SET body=NULL WHERE conversation_id=NEW.conversation_id AND message_id='' AND NEW.role='user' AND body IS NOT NULL;
END;--> statement-breakpoint
CREATE TRIGGER ai_history_edit AFTER UPDATE OF role,content,projection,conversation_id ON ai_messages BEGIN
  DELETE FROM ai_search_entries WHERE conversation_id=OLD.conversation_id AND message_id=OLD.id;
  INSERT INTO ai_search_entries(user_id,conversation_id,message_id,body)
    SELECT user_id,id,NEW.id,CASE WHEN (NEW.content<>OLD.content OR NEW.role<>OLD.role) AND NEW.projection IS OLD.projection THEN NULL ELSE NEW.projection END FROM ai_conversations WHERE id=NEW.conversation_id AND history_enabled=1 AND deleted_at IS NULL AND NEW.role IN ('user','assistant');
  UPDATE ai_search_entries SET body=NULL WHERE conversation_id IN (NEW.conversation_id,OLD.conversation_id) AND message_id='' AND (NEW.role='user' OR OLD.role='user') AND body IS NOT NULL;
END;--> statement-breakpoint
CREATE TRIGGER ai_history_delete AFTER DELETE ON ai_messages BEGIN
  DELETE FROM ai_search_entries WHERE conversation_id=OLD.conversation_id AND message_id=OLD.id;
  UPDATE ai_search_entries SET body=NULL WHERE conversation_id=OLD.conversation_id AND message_id='' AND OLD.role='user' AND body IS NOT NULL;
END;--> statement-breakpoint
INSERT INTO ai_search_entries(user_id,conversation_id) SELECT user_id,id FROM ai_conversations WHERE history_enabled=1 AND deleted_at IS NULL;--> statement-breakpoint
INSERT INTO ai_search_entries(user_id,conversation_id,message_id)
  SELECT c.user_id,c.id,m.id FROM ai_conversations c JOIN ai_messages m ON m.conversation_id=c.id WHERE c.history_enabled=1 AND c.deleted_at IS NULL AND m.role IN ('user','assistant');
--> statement-breakpoint
CREATE VIRTUAL TABLE ai_source_fts USING fts5(body, content='ai_source_chunks',content_rowid='rowid',tokenize='trigram');
--> statement-breakpoint
CREATE TRIGGER ai_source_chunk_insert AFTER INSERT ON ai_source_chunks BEGIN INSERT INTO ai_source_fts(rowid,body) VALUES(new.rowid,new.body); END;
--> statement-breakpoint
CREATE TRIGGER ai_source_chunk_delete AFTER DELETE ON ai_source_chunks BEGIN INSERT INTO ai_source_fts(ai_source_fts,rowid,body) VALUES('delete',old.rowid,old.body); END;
--> statement-breakpoint
CREATE TRIGGER ai_shred_document_snapshot AFTER UPDATE OF is_locked,deleted_at ON documents WHEN NEW.is_locked=1 OR NEW.deleted_at IS NOT NULL BEGIN
 DELETE FROM ai_document_snapshots WHERE document_id=OLD.id;
END;
--> statement-breakpoint
CREATE TRIGGER ai_invalidate_summary AFTER UPDATE OF revision,branch_revision ON ai_conversations WHEN NEW.revision<>OLD.revision OR (NEW.branch_revision<>OLD.branch_revision AND NOT EXISTS (SELECT 1 FROM ai_messages a JOIN ai_messages u ON u.id=a.parent_message_id WHERE a.id=NEW.active_leaf_message_id AND u.parent_message_id IS OLD.active_leaf_message_id)) BEGIN
 UPDATE ai_conversation_contexts SET summary_json=NULL WHERE conversation_id=OLD.id;
END;

--> statement-breakpoint
CREATE TRIGGER ai_asset_image_deleted AFTER DELETE ON ai_images BEGIN
 DELETE FROM ai_asset_holds WHERE kind='image' AND holder_id=OLD.id AND asset_id=OLD.asset_id;
END;
--> statement-breakpoint
CREATE TRIGGER ai_asset_source_deleted AFTER DELETE ON ai_source_versions WHEN OLD.asset_id IS NOT NULL BEGIN
 DELETE FROM ai_asset_holds WHERE kind='source' AND holder_id=OLD.id AND asset_id=OLD.asset_id;
END;
--> statement-breakpoint
CREATE TRIGGER ai_asset_message_deleted AFTER DELETE ON ai_messages
WHEN OLD.parts_json IS NOT NULL AND json_valid(OLD.parts_json) AND EXISTS(SELECT 1 FROM ai_conversations WHERE id=OLD.conversation_id)
BEGIN
 DELETE FROM ai_asset_holds WHERE kind='conversation' AND holder_id=OLD.conversation_id
 AND asset_id IN (SELECT json_extract(p.value,'$.id') FROM json_each(OLD.parts_json) p WHERE p.type='object' AND json_extract(p.value,'$.type')='attachment')
 AND NOT EXISTS (SELECT 1 FROM ai_messages m, json_each(CASE WHEN json_valid(m.parts_json) THEN m.parts_json ELSE '[]' END) p
   WHERE m.conversation_id=OLD.conversation_id AND p.type='object' AND json_extract(p.value,'$.type')='attachment' AND json_extract(p.value,'$.id')=ai_asset_holds.asset_id);
END;

