import { sql } from "drizzle-orm";
import {
    index,
    integer,
    sqliteTable,
    text,
    uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { aiConversations } from "./ai-schema.ts";

// Empty message ID identifies the title. NULL body queues a projection, never raw text.
export const aiSearchEntries = sqliteTable(
    "ai_search_entries",
    {
        seq: integer("seq").primaryKey({ autoIncrement: true }),
        userId: text("user_id").notNull(),
        conversationId: text("conversation_id")
            .notNull()
            .references(() => aiConversations.id, { onDelete: "cascade" }),
        messageId: text("message_id").notNull().default(""),
        version: integer("version").notNull().default(1),
        body: text("body"),
    },
    (t) => [
        uniqueIndex("ai_search_target").on(t.conversationId, t.messageId),
        index("ai_search_owner").on(t.userId, t.seq),
        index("ai_search_pending")
            .on(t.userId, t.seq)
            .where(sql`${t.body} IS NULL`),
    ],
);
