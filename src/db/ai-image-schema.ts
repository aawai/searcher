import {
    index,
    integer,
    sqliteTable,
    text,
    uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { aiConversations, aiMessages } from "./ai-schema.ts";
import { users } from "./schema.ts";

export const aiImages = sqliteTable(
    "ai_images",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        conversationId: text("conversation_id")
            .notNull()
            .references(() => aiConversations.id, { onDelete: "cascade" }),
        messageId: text("message_id")
            .notNull()
            .references(() => aiMessages.id, { onDelete: "cascade" }),
        taskId: text("task_id").notNull(),
        position: integer("position").notNull(),
        assetId: text("asset_id").notNull(),
        sourceId: text("source_id"),
        modelPk: text("model_pk").notNull(),
        modelId: text("model_id").notNull(),
        providerName: text("provider_name").notNull(),
        size: text("size").notNull(),
        prompt: text("prompt").notNull(),
        bytes: integer("bytes").notNull(),
        mimeType: text("mime_type").notNull(),
        createdAt: integer("created_at").notNull(),
    },
    (t) => [
        uniqueIndex("ai_images_task_idx").on(t.taskId, t.position),
        index("ai_images_gallery_idx").on(t.userId, t.createdAt, t.id),
        index("ai_images_source_idx").on(t.userId, t.sourceId),
        index("ai_images_message_idx").on(t.messageId),
        index("ai_images_conversation_idx").on(t.conversationId),
    ],
);
