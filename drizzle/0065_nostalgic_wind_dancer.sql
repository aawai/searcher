ALTER TABLE `ai_artifact_receipts` ADD `undo_json` text;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `personal_cost_micros` integer;--> statement-breakpoint
UPDATE ai_task_attempts SET personal_cost_micros=cost_micros, cost_micros=NULL
 WHERE evidence IS NOT NULL;--> statement-breakpoint
UPDATE ai_source_versions SET size=size+coalesce(octet_length(staging),
 (SELECT sum(octet_length(body)) FROM ai_source_chunks WHERE version_id=ai_source_versions.id),0),
 extractor='legacy-file' WHERE kind='file' AND extractor='markdown-v1';--> statement-breakpoint
-- ai_history_edit also invalidates the corresponding FTS entry for lazy projection.
UPDATE ai_messages SET projection=NULL WHERE role='assistant' AND instr(content,'<')>0;
