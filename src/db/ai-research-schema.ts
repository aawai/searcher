import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { aiConversations } from "./ai-schema.ts";
import { users } from "./schema.ts";
export const aiResearch = sqliteTable(
    "ai_research",
    {
        taskId: text("task_id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        conversationId: text("conversation_id")
            .notNull()
            .references(() => aiConversations.id, { onDelete: "cascade" }),
        revision: integer("revision").notNull().default(0),
        state: text("state").notNull(),
        messageId: text("message_id"),
        createdAt: integer("created_at").notNull(),
    },
    (t) => [
        index("ai_research_owner").on(t.userId, t.conversationId, t.createdAt),
    ],
);
