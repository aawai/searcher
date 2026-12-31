-- migrate-ai-evidence-0076
DROP TABLE temp.ai_evidence_converted;--> statement-breakpoint
CREATE TABLE `__new_ai_providers` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text,
	`scope` text NOT NULL,
	`name` text NOT NULL,
	`base_url` text NOT NULL,
	`encrypted_api_key` text NOT NULL,
	`protocol` text DEFAULT 'openai-compatible' NOT NULL,
	`auth_mode` text DEFAULT 'key' NOT NULL,
	`manual_only` integer DEFAULT false NOT NULL,
	`shared_usage_pending` integer DEFAULT false NOT NULL,
	`discovery_mode` text DEFAULT 'auto' NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_providers_scope_check" CHECK("__new_ai_providers"."scope" in ('system', 'user')),
	CONSTRAINT "ai_providers_discovery_mode_check" CHECK("__new_ai_providers"."discovery_mode" in ('auto', 'openai-compatible'))
);
--> statement-breakpoint
INSERT INTO `__new_ai_providers`("id", "owner_user_id", "scope", "name", "base_url", "encrypted_api_key", "protocol", "auth_mode", "manual_only", "shared_usage_pending", "discovery_mode", "enabled", "created_at", "updated_at") SELECT "id", "owner_user_id", "scope", "name", "base_url", "encrypted_api_key", "protocol", "auth_mode", "manual_only", "shared_usage_pending", CASE WHEN discovery_mode <> 'cliproxyapi' THEN discovery_mode
    WHEN protocol = 'openai-compatible' THEN 'openai-compatible' ELSE 'auto' END,
    "enabled", "created_at", "updated_at" FROM `ai_providers`;--> statement-breakpoint
DROP TABLE `ai_providers`;--> statement-breakpoint
ALTER TABLE `__new_ai_providers` RENAME TO `ai_providers`;--> statement-breakpoint
CREATE TRIGGER ai_history_preserve_origin BEFORE DELETE ON ai_providers
BEGIN
    INSERT INTO ai_history_origins(message_id, provider_id, label)
    SELECT m.id, OLD.id, coalesce(nullif(a.display_name,''),m.model_id) || ' · ' || OLD.name
    FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id
    LEFT JOIN ai_models a ON a.provider_id=OLD.id AND a.model_id=m.model_id
    WHERE m.provider_id=OLD.id AND m.model_id<>'' AND m.role IN ('user','assistant')
        AND (OLD.scope='system' OR OLD.owner_user_id=c.user_id)
    ON CONFLICT(message_id) DO UPDATE SET provider_id=excluded.provider_id,label=excluded.label;
END;--> statement-breakpoint
CREATE INDEX `ai_providers_owner_idx` ON `ai_providers` (`owner_user_id`);--> statement-breakpoint
CREATE INDEX `ai_providers_scope_idx` ON `ai_providers` (`scope`);