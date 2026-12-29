import {
    index,
    integer,
    sqliteTable,
    text,
    uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { users } from "./schema.ts";
import { aiSpaces } from "./ai-space-schema.ts";

export const aiSources = sqliteTable(
    "ai_sources",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        spaceId: text("space_id")
            .notNull()
            .references(() => aiSpaces.id, { onDelete: "cascade" }),
        title: text("title").notNull(),
        revision: integer("revision").notNull(),
        currentId: text("current_id"),
        pendingId: text("pending_id"),
        updatedAt: integer("updated_at").notNull(),
    },
    (t) => [index("ai_sources_scope").on(t.userId, t.spaceId, t.updatedAt)],
);
export const aiSourceVersions = sqliteTable(
    "ai_source_versions",
    {
        id: text("id").primaryKey(),
        userId: text("user_id")
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        title: text("title").notNull(),
        kind: text("kind").notNull(),
        documentId: text("document_id"),
        documentVersion: integer("document_version"),
        assetId: text("asset_id"),
        generated: text("generated"),
        digest: text("digest").notNull(),
        size: integer("size").notNull(),
        characters: integer("characters").notNull(),
        chunks: integer("chunks").notNull().default(0),
        gaps: text("gaps").notNull(),
        extractor: text("extractor").notNull(),
        staging: text("staging"),
        taskId: text("task_id"),
        createdAt: integer("created_at").notNull(),
    },
    (t) => [index("ai_source_versions_owner").on(t.userId, t.digest)],
);
export const aiSourceLinks = sqliteTable(
    "ai_source_links",
    {
        sourceId: text("source_id")
            .notNull()
            .references(() => aiSources.id, { onDelete: "cascade" }),
        versionId: text("version_id")
            .notNull()
            .references(() => aiSourceVersions.id, { onDelete: "cascade" }),
        version: integer("version").notNull(),
    },
    (t) => [
        uniqueIndex("ai_source_links_number").on(t.sourceId, t.version),
        uniqueIndex("ai_source_links_version").on(t.versionId, t.sourceId),
    ],
);
export const aiSourceChunks = sqliteTable(
    "ai_source_chunks",
    {
        rowid: integer("rowid").primaryKey({ autoIncrement: true }),
        id: text("id").notNull().unique(),
        versionId: text("version_id")
            .notNull()
            .references(() => aiSourceVersions.id, { onDelete: "cascade" }),
        ordinal: integer("ordinal").notNull(),
        start: integer("start").notNull(),
        location: text("location").notNull(),
        body: text("body").notNull(),
    },
    (t) => [uniqueIndex("ai_source_chunks_order").on(t.versionId, t.ordinal)],
);
