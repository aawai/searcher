CREATE TABLE `ai_web_search_configs` (
	`id` text PRIMARY KEY NOT NULL,
	`scope` text DEFAULT 'system' NOT NULL,
	`owner_user_id` text,
	`provider_type` text NOT NULL,
	`base_url` text,
	`extra_config_json` text,
	`encrypted_api_key` text,
	`enabled` integer DEFAULT true NOT NULL,
	`prefer_native` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "ai_web_search_configs_scope_check" CHECK("ai_web_search_configs"."scope" in ('system', 'user')),
	CONSTRAINT "ai_web_search_configs_provider_type_check" CHECK("ai_web_search_configs"."provider_type" in ('searxng', 'brave', 'serper', 'google_cse'))
);
--> statement-breakpoint
CREATE INDEX `ai_web_search_configs_owner_idx` ON `ai_web_search_configs` (`owner_user_id`);--> statement-breakpoint
CREATE INDEX `ai_web_search_configs_scope_idx` ON `ai_web_search_configs` (`scope`);