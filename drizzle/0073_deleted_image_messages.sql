-- Image replies use the task ID as the assistant message ID, even in temporary chats.
UPDATE ai_messages AS m
SET parts_json = '[{"type":"image-deleted"}]'
WHERE m.role = 'assistant' AND m.parts_json = '[]'
  AND EXISTS (
    SELECT 1 FROM ai_tasks t
    JOIN ai_conversations c ON c.id = m.conversation_id AND c.user_id = t.user_id
    WHERE t.id = m.id AND (
      (t.conversation_id = m.conversation_id AND t.kind IN ('image-generation', 'image-editing'))
      -- Expiry clears the task's conversation ID and may strip its kind.
      OR (t.conversation_id IS NULL AND t.payload_json IS NULL
        AND t.kind IN ('', 'image-generation', 'image-editing') AND EXISTS (
          SELECT 1 FROM ai_task_attempts a
          WHERE a.task_id = t.id AND a.user_id = t.user_id
            AND (a.purpose IN ('image-generation', 'image-editing')
              -- Pre-0069 redactions may have no purpose to backfill.
              OR (a.purpose IS NULL AND a.requested_images > 0 AND m.content = '图片已删除'))
        ))
    )
  );
