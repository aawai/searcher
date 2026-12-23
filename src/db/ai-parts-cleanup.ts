import { and, asc, eq, gt, inArray, isNotNull, sql } from "drizzle-orm";
import type { DatabaseStore } from "./database.ts";
import { aiBlobs, aiMessages } from "./ai-schema.ts";

const CLEANUP_BATCH_SIZE = 100;
const BLOB_LOOKUP_CHUNK_SIZE = 500;

export interface AiPartsCleanupSummary {
    scanned: number;
    cleanedMessages: number;
    strippedAttachments: number;
    freedBytes: number;
}

function isInlineImageAttachment(
    part: unknown,
): part is Record<string, unknown> & {
    type: "attachment";
    id: string;
    data: string;
} {
    if (!part || typeof part !== "object") return false;
    const candidate = part as Record<string, unknown>;
    if (candidate.type !== "attachment") return false;
    if (typeof candidate.id !== "string" || candidate.id.length === 0) {
        return false;
    }
    if (typeof candidate.data !== "string" || candidate.data.length === 0) {
        return false;
    }
    const mimeType = typeof candidate.mimeType === "string"
        ? candidate.mimeType.toLowerCase()
        : "";
    const isImageMime = mimeType.startsWith("image/");
    if (mimeType.length > 0 && !isImageMime) {
        return false;
    }
    const isImageDataUrl = candidate.data.toLowerCase().startsWith(
        "data:image/",
    );
    return isImageDataUrl || isImageMime;
}

/**
 * Idempotently strips redundant inline base64 `data` from legacy
 * `ai_messages.parts_json` image attachment entries ONLY when the referenced
 * `id` is confirmed present in `ai_blobs` (zero image loss).
 */
export async function cleanupLegacyInlineAiMessageBlobs(
    store: DatabaseStore,
): Promise<AiPartsCleanupSummary> {
    const encoder = new TextEncoder();
    let scanned = 0;
    let cleanedMessages = 0;
    let strippedAttachments = 0;
    let freedBytes = 0;
    let afterId: string | null = null;

    while (true) {
        const cursor = afterId;
        const batchResult = await store.run(async (db) => {
            const conditions = [
                isNotNull(aiMessages.partsJson),
                sql`instr(lower(${aiMessages.partsJson}), 'data:image/') > 0`,
            ];
            if (cursor !== null) {
                conditions.push(gt(aiMessages.id, cursor));
            }

            const rows = await db
                .select({
                    id: aiMessages.id,
                    partsJson: aiMessages.partsJson,
                })
                .from(aiMessages)
                .where(and(...conditions))
                .orderBy(asc(aiMessages.id))
                .limit(CLEANUP_BATCH_SIZE)
                .all();

            if (rows.length === 0) {
                return {
                    rowCount: 0,
                    nextCursor: null as string | null,
                    cleaned: 0,
                    stripped: 0,
                    freed: 0,
                };
            }

            const parsedRows: Array<{
                id: string;
                rawPartsJson: string;
                parts: unknown[];
            }> = [];
            const candidateBlobIds = new Set<string>();

            for (const row of rows) {
                if (!row.partsJson) continue;
                let parsed: unknown;
                try {
                    parsed = JSON.parse(row.partsJson);
                } catch {
                    continue;
                }
                if (!Array.isArray(parsed)) continue;
                let hasCandidate = false;
                for (const part of parsed) {
                    if (isInlineImageAttachment(part)) {
                        candidateBlobIds.add(part.id);
                        hasCandidate = true;
                    }
                }
                if (hasCandidate) {
                    parsedRows.push({
                        id: row.id,
                        rawPartsJson: row.partsJson,
                        parts: parsed,
                    });
                }
            }

            const existingBlobIds = new Set<string>();
            if (candidateBlobIds.size > 0) {
                const allIds = Array.from(candidateBlobIds);
                for (
                    let i = 0;
                    i < allIds.length;
                    i += BLOB_LOOKUP_CHUNK_SIZE
                ) {
                    const chunk = allIds.slice(i, i + BLOB_LOOKUP_CHUNK_SIZE);
                    const found = await db
                        .select({ id: aiBlobs.id })
                        .from(aiBlobs)
                        .where(inArray(aiBlobs.id, chunk))
                        .all();
                    for (const blob of found) {
                        existingBlobIds.add(blob.id);
                    }
                }
            }

            const updates: Array<{
                id: string;
                partsJson: string;
                strippedCount: number;
                freedBytes: number;
            }> = [];

            for (const row of parsedRows) {
                let rowStripped = 0;
                const nextParts = row.parts.map((part) => {
                    if (
                        isInlineImageAttachment(part) &&
                        existingBlobIds.has(part.id)
                    ) {
                        rowStripped++;
                        const copy: Record<string, unknown> = { ...part };
                        delete copy.data;
                        return copy;
                    }
                    return part;
                });
                if (rowStripped > 0) {
                    const nextPartsJson = JSON.stringify(nextParts);
                    const delta = Math.max(
                        0,
                        encoder.encode(row.rawPartsJson).byteLength -
                            encoder.encode(nextPartsJson).byteLength,
                    );
                    updates.push({
                        id: row.id,
                        partsJson: nextPartsJson,
                        strippedCount: rowStripped,
                        freedBytes: delta,
                    });
                }
            }

            let strippedInBatch = 0;
            let freedInBatch = 0;
            if (updates.length > 0) {
                await db.transaction(async (tx) => {
                    for (const update of updates) {
                        await tx
                            .update(aiMessages)
                            .set({ partsJson: update.partsJson })
                            .where(eq(aiMessages.id, update.id))
                            .run();
                        strippedInBatch += update.strippedCount;
                        freedInBatch += update.freedBytes;
                    }
                });
            }

            return {
                rowCount: rows.length,
                nextCursor: rows[rows.length - 1].id,
                cleaned: updates.length,
                stripped: strippedInBatch,
                freed: freedInBatch,
            };
        });

        scanned += batchResult.rowCount;
        cleanedMessages += batchResult.cleaned;
        strippedAttachments += batchResult.stripped;
        freedBytes += batchResult.freed;

        if (
            batchResult.rowCount < CLEANUP_BATCH_SIZE || !batchResult.nextCursor
        ) {
            break;
        }
        afterId = batchResult.nextCursor;
    }

    return { scanned, cleanedMessages, strippedAttachments, freedBytes };
}
