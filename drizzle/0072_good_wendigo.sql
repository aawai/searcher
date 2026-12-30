CREATE TABLE `ai_history_origins` (
	`message_id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`label` text NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `ai_messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TRIGGER ai_history_preserve_origin BEFORE DELETE ON ai_providers
BEGIN
    INSERT INTO ai_history_origins(message_id, provider_id, label)
    SELECT m.id, OLD.id, coalesce(nullif(a.display_name,''),m.model_id) || ' · ' || OLD.name
    FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id
    LEFT JOIN ai_models a ON a.provider_id=OLD.id AND a.model_id=m.model_id
    WHERE m.provider_id=OLD.id AND m.model_id<>'' AND m.role IN ('user','assistant')
        AND (OLD.scope='system' OR OLD.owner_user_id=c.user_id)
    ON CONFLICT(message_id) DO UPDATE SET provider_id=excluded.provider_id,label=excluded.label;
END;
