ALTER TABLE `ai_task_attempts` ADD `reported_images` integer;--> statement-breakpoint
UPDATE ai_task_attempts SET reported_images=1
WHERE status='settled' AND requested_images=1 AND EXISTS (
    SELECT 1 FROM ai_images i WHERE i.user_id=ai_task_attempts.user_id
        AND i.task_id=ai_task_attempts.task_id AND i.position=ai_task_attempts.ordinal+1
);--> statement-breakpoint
CREATE TRIGGER ai_dispatched_attempt_deleted AFTER DELETE ON ai_task_attempts
WHEN OLD.dispatched_at IS NOT NULL BEGIN
    UPDATE ai_restore_state SET lineage=lower(hex(randomblob(16))) WHERE id=1;
END;
