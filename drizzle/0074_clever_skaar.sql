ALTER TABLE `ai_task_attempts` ADD `billing_scope` text DEFAULT 'legacy_unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_task_attempts` ADD `reserved_tokens` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `ai_task_attempt_billing_user_dispatched` ON `ai_task_attempts` (`billing_scope`,`user_id`,`dispatched_at`);--> statement-breakpoint
CREATE INDEX `ai_task_attempt_billing_provider_dispatched` ON `ai_task_attempts` (`billing_scope`,`provider_id`,`dispatched_at`);--> statement-breakpoint
CREATE INDEX `ai_task_attempt_billing_dispatched` ON `ai_task_attempts` (`billing_scope`,`dispatched_at`);