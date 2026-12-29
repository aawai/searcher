import { and, eq, isNull, sql } from "drizzle-orm";
import { logger } from "@logger";
import type { DatabaseStore } from "../../db/database.ts";
import { documentAssetReclaims, documentAssets } from "../../db/schema.ts";
import {
    type DocumentAssetStore,
    parseDocumentAssetFsFilename,
} from "./asset-store.ts";
import type { DocumentTx } from "./operations.ts";

/** Transfer quota accounting before the document's cascading delete. */
export async function queueDocumentAssets(
    tx: DocumentTx,
    userId: string,
    id: string,
    now: number,
) {
    await tx.insert(documentAssetReclaims).select(
        tx
            .select({
                storageRef: documentAssets.storageRef,
                userId: documentAssets.userId,
                byteSize: documentAssets.byteSize,
                createdAt: sql<number>`${now}`.as("created_at"),
            })
            .from(documentAssets)
            .where(
                and(
                    eq(documentAssets.documentId, id),
                    eq(documentAssets.userId, userId),
                ),
            ),
    );
}

/** In a separate transaction only: the last hold must already have committed away. */
export async function drainAssetReclaims(
    store: DatabaseStore,
    assets: DocumentAssetStore,
    userId?: string,
) {
    try {
        await assets.withLock(() =>
            store.run((db) =>
                db.transaction(
                    async (tx) => {
                        const entries = await tx
                            .select({ ref: documentAssetReclaims.storageRef })
                            .from(documentAssetReclaims)
                            .leftJoin(
                                documentAssets,
                                eq(
                                    documentAssets.storageRef,
                                    documentAssetReclaims.storageRef,
                                ),
                            )
                            .where(
                                and(
                                    isNull(documentAssets.id),
                                    userId
                                        ? eq(
                                              documentAssetReclaims.userId,
                                              userId,
                                          )
                                        : undefined,
                                ),
                            );
                        for (const { ref } of entries) {
                            if (!parseDocumentAssetFsFilename(ref)) continue;
                            try {
                                await assets.remove(ref);
                            } catch {
                                logger.warn(
                                    "Document asset removal deferred; quota retained until retry",
                                );
                                continue;
                            }
                            await tx
                                .delete(documentAssetReclaims)
                                .where(
                                    eq(documentAssetReclaims.storageRef, ref),
                                );
                        }
                    },
                    { behavior: "immediate" },
                ),
            ),
        );
    } catch {
        // Never report an already committed removal as a failed user write.
        logger.warn("Document asset reclamation pending retry");
    }
}
