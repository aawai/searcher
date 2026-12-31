import {
    index,
    integer,
    sqliteTable,
    text,
    uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
import { users } from "./schema.ts";
import type { TaskStatus, TaskAttempt } from "../shared/ai/tasks.ts";

export const aiTasks = sqliteTable(
    "ai_tasks",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        keyHash: text("key_hash").notNull(),
        requestHash: text("request_hash"),
        kind: text("kind").notNull(),
        payloadJson: text("payload_json"),
        targetJson: text("target_json"),
        providerId: text("provider_id").notNull(),
        modelId: text("model_id").notNull(),
        conversationId: text("conversation_id"),
        predecessorId: text("predecessor_id"),
        budgetJson: text("budget_json").notNull(),
        confirmed: integer("confirmed", { mode: "boolean" }).notNull(),
        status: text("status").$type<TaskStatus>().notNull(),
        generation: integer("generation").notNull().default(0),
        seq: integer("seq").notNull().default(1),
        progressJson: text("progress_json"),
        resultId: text("result_id"),
        reason: text("reason"),
        startedAt: integer("started_at"),
        terminalAt: integer("terminal_at"),
        createdAt: integer("created_at").notNull(),
        updatedAt: integer("updated_at").notNull(),
    },
    (t) => [
        uniqueIndex("ai_tasks_key").on(t.userId, t.keyHash),
        index("ai_tasks_queue").on(t.status, t.createdAt),
        index("ai_tasks_recent").on(t.userId, t.updatedAt),
        index("ai_tasks_terminal").on(t.terminalAt).where(sql`${t.payloadJson} IS NOT NULL AND ${t.terminalAt} IS NOT NULL`),
        index("ai_tasks_conversation").on(t.conversationId, t.status),
    ],
);
export const aiTaskAttempts = sqliteTable(
    "ai_task_attempts",
    {
        id: text("id").primaryKey(),
        taskId: text("task_id")
            .notNull()
            .references(() => aiTasks.id, { onDelete: "cascade" }),
        userId: text("user_id").notNull(),
        ordinal: integer("ordinal").notNull(),
        providerId: text("provider_id").notNull(),
        modelId: text("model_id").notNull(),
        status: text("status").$type<TaskAttempt["status"]>().notNull(),
        billingScope: text("billing_scope", {
            enum: ["personal", "shared", "legacy_unknown"],
        })
            .notNull()
            .default("legacy_unknown"),
        reservedTokens: integer("reserved_tokens").notNull().default(0),
        legacyHoldPaid: integer("legacy_hold_paid").notNull().default(0),
        purpose: text("purpose"),
        priceSnapshotJson: text("price_snapshot_json"),
        estimatedPicos: text("estimated_picos"),
        estimatePartial: integer("estimate_partial", { mode: "boolean" }).notNull().default(false),
        estimateCoveredJson: text("estimate_covered_json"),
        estimateTier: text("estimate_tier"),
        requestedImages: integer("requested_images"),
        reportedImages: integer("reported_images"),
        cacheReadTokens: integer("cache_read_tokens"),
        cacheWriteTokens: integer("cache_write_tokens"),
        receivedAt: integer("received_at"),
        receiptConflict: integer("receipt_conflict", { mode: "boolean" }).notNull().default(false),
        upperMicros: integer("upper_micros"),
        costMicros: integer("cost_micros"),
        personalCostMicros: integer("personal_cost_micros"),
        priceVersion: text("price_version"),
        currency: text("currency").notNull(),
        inputTokens: integer("input_tokens"),
        outputTokens: integer("output_tokens"),
        images: integer("images").notNull(),
        durationMs: integer("duration_ms"),
        reservedMs: integer("reserved_ms").notNull().default(0),
        upstreamId: text("upstream_id"),
        evidence: text("evidence"),
        overLimit: integer("over_limit", { mode: "boolean" })
            .notNull()
            .default(false),
        preparedAt: integer("prepared_at").notNull(),
        dispatchedAt: integer("dispatched_at"),
        settledAt: integer("settled_at"),
    },
    (t) => [
        uniqueIndex("ai_task_attempt_ordinal").on(t.taskId, t.ordinal),
        index("ai_task_attempt_account").on(t.userId, t.status),
        index("ai_task_attempt_dispatched").on(t.userId, t.dispatchedAt),
        index("ai_task_attempt_provider").on(t.providerId, t.status),
        index("ai_task_attempt_billing_user_dispatched").on(
            t.billingScope,
            t.userId,
            t.dispatchedAt,
        ),
        index("ai_task_attempt_billing_provider_dispatched").on(
            t.billingScope,
            t.providerId,
            t.dispatchedAt,
        ),
        index("ai_task_attempt_billing_dispatched").on(
            t.billingScope,
            t.dispatchedAt,
        ),
    ],
);
export const aiUsageLimits = sqliteTable("ai_usage_limits", {
    scope: text("scope").primaryKey(),
    limitsJson: text("limits_json").notNull(),
    revision: integer("revision").notNull(),
});
