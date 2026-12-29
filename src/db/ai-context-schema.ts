import {
    integer,
    primaryKey,
    sqliteTable,
    text,
} from "drizzle-orm/sqlite-core";
import { aiConversations } from "./ai-schema.ts";
import { documents } from "./schema.ts";

export const aiConversationContexts = sqliteTable("ai_conversation_contexts", {
    conversationId: text("conversation_id")
        .primaryKey()
        .references(() => aiConversations.id, { onDelete: "cascade" }),
    referencesJson: text("references_json").notNull().default("[]"),
    summaryJson: text("summary_json"),
    updatedAt: integer("updated_at").notNull(),
});

// A fixed snapshot is explicit, conversation-scoped and never unlocks its source.
export const aiDocumentSnapshots = sqliteTable(
    "ai_document_snapshots",
    {
        conversationId: text("conversation_id")
            .notNull()
            .references(() => aiConversations.id, { onDelete: "cascade" }),
        documentId: text("document_id")
            .notNull()
            .references(() => documents.id, { onDelete: "cascade" }),
        version: integer("version").notNull(),
        body: text("body").notNull(),
        title: text("title").notNull(),
    },
    (t) => [
        primaryKey({ columns: [t.conversationId, t.documentId, t.version] }),
    ],
);
