CREATE TABLE `ai_cost_consents` (
	`user_id` text NOT NULL,
	`risk_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_id`, `risk_hash`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ai_model_rates` (
	`provider_id` text NOT NULL,
	`model_id` text NOT NULL,
	`rate_json` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`provider_id`, `model_id`),
	FOREIGN KEY (`provider_id`) REFERENCES `ai_providers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `ai_restore_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`lineage` text NOT NULL,
	`snapshot_at` integer,
	`blocked_at` integer,
	`released_at` integer,
	`released_by` text
);
--> statement-breakpoint
ALTER TABLE `ai_providers` ADD `protocol` text DEFAULT 'openai-compatible' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_providers` ADD `auth_mode` text DEFAULT 'key' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `purpose` text;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `price_snapshot_json` text;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `estimated_picos` text;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `estimate_partial` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `estimate_covered_json` text;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `estimate_tier` text;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `requested_images` integer;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `cache_read_tokens` integer;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `cache_write_tokens` integer;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `received_at` integer;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `receipt_conflict` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `ai_task_attempt_dispatched` ON `ai_task_attempts` (`user_id`,`dispatched_at`);--> statement-breakpoint
ALTER TABLE `ai_tasks` ADD `terminal_at` integer;--> statement-breakpoint
CREATE INDEX `ai_tasks_terminal` ON `ai_tasks` (`terminal_at`) WHERE payload_json IS NOT NULL AND terminal_at IS NOT NULL;
--> statement-breakpoint
-- Older rows have no independent terminal clock. Fix the best available timestamp once.
UPDATE ai_tasks SET terminal_at=updated_at WHERE status IN ('succeeded','failed','partial','cancelled','unknown');
--> statement-breakpoint
UPDATE ai_task_attempts SET requested_images=images,
    purpose=(SELECT nullif(kind,'') FROM ai_tasks WHERE id=ai_task_attempts.task_id),
    received_at=CASE WHEN cost_micros IS NOT NULL THEN settled_at END;
--> statement-breakpoint
CREATE TRIGGER ai_task_terminal_insert AFTER INSERT ON ai_tasks
WHEN NEW.terminal_at IS NULL AND NEW.status IN ('succeeded','failed','partial','cancelled','unknown')
BEGIN
    UPDATE ai_tasks SET terminal_at=NEW.updated_at WHERE id=NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER ai_task_terminal_update AFTER UPDATE OF status ON ai_tasks
WHEN OLD.terminal_at IS NULL AND NEW.terminal_at IS NULL AND NEW.status IN ('succeeded','failed','partial','cancelled','unknown')
BEGIN
    UPDATE ai_tasks SET terminal_at=NEW.updated_at WHERE id=NEW.id;
END;