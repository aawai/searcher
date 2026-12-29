import { sql } from "drizzle-orm";
import {
    check,
    index,
    primaryKey,
    sqliteTable,
    text,
} from "drizzle-orm/sqlite-core";
import { aiBlobs, aiConversations } from "./ai-schema.ts";

// A temporary conversation's holders share its live set of leases, not one tab's lease.
export const aiAssetHolds = sqliteTable(
    "ai_asset_holds",
    {
        assetId: text("asset_id")
            .notNull()
            .references(() => aiBlobs.id, { onDelete: "cascade" }),
        kind: text("kind", {
            enum: ["conversation", "image", "saved", "source", "legacy"],
        }).notNull(),
        holderId: text("holder_id").notNull(),
        conversationId: text("conversation_id").references(
            () => aiConversations.id,
            { onDelete: "cascade" },
        ),
    },
    (t) => [
        primaryKey({ columns: [t.assetId, t.kind, t.holderId] }),
        index("ai_asset_holds_conversation_idx").on(t.conversationId),
        index("ai_asset_holds_target_idx").on(t.kind, t.holderId),
        check(
            "ai_asset_holds_scope",
            sql`(${t.kind} in ('conversation','image') and ${t.conversationId} is not null) or (${t.kind} in ('saved','source','legacy') and ${t.conversationId} is null)`,
        ),
    ],
);

// Survives an account cascade and a crash between claiming and unlinking.
export const aiAssetDeletions = sqliteTable("ai_asset_deletions", {
    storageRef: text("storage_ref").primaryKey(),
});
