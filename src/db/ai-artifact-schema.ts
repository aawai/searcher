import {
    index,
    integer,
    sqliteTable,
    text,
    uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { documents, users } from "./schema.ts";
import { aiMessages } from "./ai-schema.ts";

// The document remains the only editable copy. A purged message loses its backlink,
// not the user's independently saved work.
export const aiArtifactLinks = sqliteTable(
    "ai_artifact_links",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        documentId: text("document_id")
            .notNull()
            .references(() => documents.id, { onDelete: "cascade" }),
        version: integer("version").notNull(),
        messageId: text("message_id").references(() => aiMessages.id, {
            onDelete: "set null",
        }),
        kind: text("kind", {
            enum: ["reference", "answer", "artifact", "decision"],
        }).notNull(),
        spaceId: text("space_id"),
        createdAt: integer("created_at").notNull(),
    },
    (t) => [
        index("ai_artifact_document_idx").on(t.userId, t.documentId),
        index("ai_artifact_message_idx").on(t.messageId),
        index("ai_artifact_space_idx").on(t.userId, t.spaceId, t.kind),
        uniqueIndex("ai_artifact_reference_idx").on(
            t.messageId,
            t.documentId,
            t.version,
            t.kind,
        ),
    ],
);

// Keep non-replayable digests even after unlink and physical deletion.
export const aiArtifactReceipts = sqliteTable("ai_artifact_receipts", {
    id: text("id").primaryKey(),
    userId: text("user_id")
        .notNull()
        .references(() => users.id, { onDelete: "cascade" }),
    digest: text("digest").notNull(),
    documentId: text("document_id").notNull(),
    version: integer("version").notNull(),
    undoJson: text("undo_json"),
    createdAt: integer("created_at").notNull(),
});
