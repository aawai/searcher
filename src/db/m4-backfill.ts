import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import {
    extractDocumentMetadata,
    normalizeLinkTarget,
} from "../features/documents/links-tags.ts";
import {
    analyzeDocumentTasks,
    documentDisplayTitle,
    documentSnippet,
    extractPrimaryCommand,
    parseDocumentMarkdown,
} from "../features/documents/markdown.ts";
import type { DatabaseStore, SearchDatabase } from "./database.ts";
import { documentLinks, documents, documentTags } from "./schema.ts";
import { documentLinkIds } from "../shared/document-links.ts";

const BACKFILL_BATCH_SIZE = 200;
const RELATION_INSERT_CHUNK_SIZE = 200;

type DbTx = Parameters<Parameters<SearchDatabase["transaction"]>[0]>[0];
type DbHandle = SearchDatabase | DbTx;

export interface DocumentLinkRowInput {
    readonly targetNorm: string;
    readonly rawTarget: string;
}

export interface DocumentMaterializedMetadata {
    readonly displayTitle: string;
    readonly snippet: string;
    readonly openTaskCount: number;
    readonly totalTaskCount: number;
    readonly primaryCommand: string | null;
    readonly primaryCommandLang: string | null;
    readonly tags: readonly string[];
    readonly links: readonly DocumentLinkRowInput[];
}

/**
 * Computes all materialized document columns and normalized tags/links outside
 * the database write lock using the canonical Markdown extractors.
 */
export function computeDocumentMaterializedMetadata(
    title: string | null,
    body: string,
): DocumentMaterializedMetadata {
    const parsed = parseDocumentMarkdown(body);
    const tasks = body.includes("[")
        ? analyzeDocumentTasks(parsed)
        : { open: 0, total: 0 };
    const cmd = extractPrimaryCommand(parsed);
    const { tags, links } = body.includes("#") || body.includes("[[")
        ? extractDocumentMetadata(parsed)
        : { tags: [], links: [] };
    // Both columns identify a binding: a literal [[id:...]] can never
    // produce the same pair through title normalization.
    const uniqueLinks: DocumentLinkRowInput[] = documentLinkIds(parsed).map(
        (id) => ({ targetNorm: `id:${id}`, rawTarget: id }),
    );
    const seenLinkKeys = new Set<string>();
    for (const link of links) {
        const rawTarget = link.target.trim();
        const targetNorm = normalizeLinkTarget(rawTarget);
        if (!rawTarget || !targetNorm) continue;
        const compositeKey = `${targetNorm}\0${rawTarget}`;
        if (seenLinkKeys.has(compositeKey)) continue;
        seenLinkKeys.add(compositeKey);
        uniqueLinks.push({ targetNorm, rawTarget });
    }
    return {
        displayTitle: documentDisplayTitle(title, parsed),
        snippet: documentSnippet(parsed),
        openTaskCount: tasks.open,
        totalTaskCount: tasks.total,
        primaryCommand: cmd?.command ?? null,
        primaryCommandLang: cmd?.lang ?? null,
        tags,
        links: uniqueLinks,
    };
}

/**
 * Replaces `document_tags` and `document_links` for a single document inside an
 * active write transaction.
 */
export async function syncDocumentRelations(
    tx: DbHandle,
    documentId: string,
    userId: string,
    relations: Pick<DocumentMaterializedMetadata, "tags" | "links">,
): Promise<void> {
    await tx
        .delete(documentTags)
        .where(eq(documentTags.documentId, documentId))
        .run();
    for (let i = 0; i < relations.tags.length; i += RELATION_INSERT_CHUNK_SIZE) {
        const slice = relations.tags.slice(i, i + RELATION_INSERT_CHUNK_SIZE);
        await tx
            .insert(documentTags)
            .values(slice.map((tag) => ({ documentId, userId, tag })))
            .run();
    }

    await tx
        .delete(documentLinks)
        .where(eq(documentLinks.sourceDocumentId, documentId))
        .run();
    for (
        let i = 0;
        i < relations.links.length;
        i += RELATION_INSERT_CHUNK_SIZE
    ) {
        const slice = relations.links.slice(i, i + RELATION_INSERT_CHUNK_SIZE);
        await tx
            .insert(documentLinks)
            .values(
                slice.map((link) => ({
                    sourceDocumentId: documentId,
                    userId,
                    targetNorm: link.targetNorm,
                    rawTarget: link.rawTarget,
                })),
            )
            .run();
    }
}

/**
 * Removes materialized tag/link rows for a soft-deleted document inside an
 * active write transaction (complements the soft-delete SQLite trigger).
 */
export async function clearDocumentRelations(
    tx: DbHandle,
    documentId: string,
): Promise<void> {
    await tx
        .delete(documentTags)
        .where(eq(documentTags.documentId, documentId))
        .run();
    await tx
        .delete(documentLinks)
        .where(eq(documentLinks.sourceDocumentId, documentId))
        .run();
}

/**
 * Idempotently backfills materialized metadata, tags, and wikilinks for live
 * documents where `meta_synced = 0` or `total_task_count IS NULL`.
 * Computes all Markdown AST derivations outside the write lock.
 */
export async function backfillDocumentMaterializedData(
    store: DatabaseStore,
): Promise<number> {
    // This backfill also runs against the historical pre-lock schema.
    const lockColumns = await store.read((db) =>
        db.all(
            sql`SELECT name FROM pragma_table_info('documents') WHERE name = 'is_locked'`,
        ),
    );
    const publicOnly = lockColumns.length
        ? eq(documents.isLocked, false)
        : undefined;
    let totalBackfilled = 0;
    let afterId: string | null = null;

    while (true) {
        const batch = await store.read((db) =>
            db
                .select({
                    id: documents.id,
                    userId: documents.userId,
                    title: documents.title,
                    currentBody: documents.currentBody,
                    currentVersion: documents.currentVersion,
                })
                .from(documents)
                .where(
                    and(
                        isNull(documents.deletedAt),
                        publicOnly,
                        or(
                            eq(documents.metaSynced, 0),
                            isNull(documents.totalTaskCount),
                        ),
                        afterId !== null ? gt(documents.id, afterId) : undefined,
                    ),
                )
                .orderBy(asc(documents.id))
                .limit(BACKFILL_BATCH_SIZE)
                .all()
        );
        if (batch.length === 0) break;

        const computed = batch.map((row) => ({
            id: row.id,
            userId: row.userId,
            currentVersion: row.currentVersion,
            meta: computeDocumentMaterializedMetadata(
                row.title,
                row.currentBody,
            ),
        }));

        const updatedCount = await store.run((db) =>
            db.transaction(async (tx) => {
                let count = 0;
                for (const item of computed) {
                    const updated = await tx
                        .update(documents)
                        .set({
                            displayTitle: item.meta.displayTitle,
                            snippet: item.meta.snippet,
                            openTaskCount: item.meta.openTaskCount,
                            totalTaskCount: item.meta.totalTaskCount,
                            primaryCommand: item.meta.primaryCommand,
                            primaryCommandLang: item.meta.primaryCommandLang,
                            metaSynced: 1,
                        })
                        .where(
                            and(
                                eq(documents.id, item.id),
                                eq(documents.userId, item.userId),
                                isNull(documents.deletedAt),
                                publicOnly,
                                eq(
                                    documents.currentVersion,
                                    item.currentVersion,
                                ),
                                or(
                                    eq(documents.metaSynced, 0),
                                    isNull(documents.totalTaskCount),
                                ),
                            ),
                        )
                        .returning({ id: documents.id })
                        .all();
                    if (updated.length > 0) {
                        await syncDocumentRelations(
                            tx,
                            item.id,
                            item.userId,
                            item.meta,
                        );
                        count++;
                    }
                }
                return count;
            })
        );
        totalBackfilled += updatedCount;
        afterId = batch[batch.length - 1].id;
        if (batch.length < BACKFILL_BATCH_SIZE) break;
    }

    return totalBackfilled;
}
