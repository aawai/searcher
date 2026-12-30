ALTER TABLE `ai_providers` ADD `manual_only` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_providers` ADD `shared_usage_pending` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `ai_providers` SET `shared_usage_pending` = 1 WHERE `scope` = 'system';
