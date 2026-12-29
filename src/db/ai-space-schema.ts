import { sql } from "drizzle-orm";
import {
    sqliteTable,
    text,
    integer,
    index,
    check,
} from "drizzle-orm/sqlite-core";
import { users } from "./schema.ts";

export const aiSpaces = sqliteTable(
    "ai_spaces",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        name: text("name").notNull(),
        instruction: text("instruction").notNull().default(""),
        historySearch: integer("history_search", { mode: "boolean" })
            .notNull()
            .default(false),
        toolPreference: text("tool_preference", { enum: ["ask", "off"] })
            .notNull()
            .default("ask"),
        revision: integer("revision").notNull().default(1),
        createdAt: integer("created_at").notNull(),
        updatedAt: integer("updated_at").notNull(),
        deletedAt: integer("deleted_at"),
    },
    (t) => [
        index("ai_spaces_owner_idx").on(t.userId, t.deletedAt, t.updatedAt),
    ],
);

export const aiMemories = sqliteTable(
    "ai_memories",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        scope: text("scope", {
            enum: ["global", "conversation", "space"],
        }).notNull(),
        spaceId: text("space_id").references(() => aiSpaces.id, {
            onDelete: "cascade",
        }),
        conversationId: text("conversation_id"),
        topic: text("topic").notNull(),
        content: text("content").notNull(),
        sourceConversationId: text("source_conversation_id"),
        sourceMessageId: text("source_message_id"),
        sourceDigest: text("source_digest"),
        confirmedAt: integer("confirmed_at").notNull(),
        lastUsedAt: integer("last_used_at"),
        expiresAt: integer("expires_at"),
        enabled: integer("enabled", { mode: "boolean" })
            .notNull()
            .default(true),
        revision: integer("revision").notNull().default(1),
    },
    (t) => [
        index("ai_memories_scope_idx").on(
            t.userId,
            t.spaceId,
            t.conversationId,
            t.topic,
        ),
        index("ai_memories_source_idx").on(t.userId, t.sourceConversationId),
        check(
            "ai_memory_scope_check",
            sql`(${t.scope}='global' AND ${t.spaceId} IS NULL AND ${t.conversationId} IS NULL) OR (${t.scope}='space' AND ${t.spaceId} IS NOT NULL AND ${t.conversationId} IS NULL) OR (${t.scope}='conversation' AND ${t.spaceId} IS NULL AND ${t.conversationId} IS NOT NULL)`,
        ),
    ],
);
