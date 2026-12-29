import { statfsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import { isNotFoundError } from "../internal/fs/runtime.ts";
import { and, asc, eq, gt, isNull, or } from "drizzle-orm";
import type { DatabaseStore } from "./database.ts";
import { userAvatars } from "./schema.ts";
import { claimAiFile, collectAiAssets, discardAiStage, stageAiFile } from "./ai-asset-cleanup.ts";
import { cleanupLegacyInlineAiMessageBlobs } from "./ai-parts-cleanup.ts";
import { aiBlobs } from "./ai-schema.ts";
import {
    type AiBlobStore,
    type AvatarAssetStore,
    computeSha256Hex,
    decodeBase64ToBytes,
    isSafeBinaryAssetId,
    parseBinaryAssetFsFilename,
} from "../internal/storage/binary-asset-store.ts";

const DEFAULT_BATCH_SIZE = 50;
const DEFAULT_VACUUM_THRESHOLD_BYTES = 5 * 1024 * 1024; // 5 MiB

export interface StatfsLike {
    bavail: number | bigint;
    bsize: number | bigint;
}

export interface BlobMigrationOptions {
    avatarStore: AvatarAssetStore;
    aiBlobStore: AiBlobStore;
    // Restore must abort on damage and defer retirement of the previous files.
    restoring?: boolean;
    batchSize?: number;
    extraFreedBytes?: number;
    vacuumThresholdBytes?: number;
    statfs?: (path: string) => StatfsLike;
}

export type VacuumSkippedReason =
    | "memory_db"
    | "nothing_freed"
    | "below_threshold"
    | "insufficient_disk_space"
    | "statfs_failed";

export interface BlobMigrationResult {
    migratedAvatars: number;
    migratedAiBlobs: number;
    migratedInlineBytes: number;
    totalFreedBytes: number;
    checkpointed: boolean;
    vacuumed: boolean;
    vacuumSkippedReason?: VacuumSkippedReason;
}

function toUint8Array(data: unknown): Uint8Array<ArrayBuffer> | null {
    if (data instanceof Uint8Array) {
        const copy = new Uint8Array(data.byteLength);
        copy.set(data);
        return copy;
    }
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data.slice(0));
    }
    return null;
}

async function statSizeOrZero(path: string): Promise<number> {
    try {
        const fileStat = await stat(path);
        return fileStat.size;
    } catch (error) {
        if (isNotFoundError(error)) return 0;
        throw error;
    }
}

async function writeAndVerify(
    assetStore: AvatarAssetStore,
    assetId: string,
    bytes: Uint8Array,
    label: string,
): Promise<{ storageRef: string; sha256: string }> {
    const sha256 = await computeSha256Hex(bytes);
    // A sibling database can use the same directory and even the same legacy id.
    let storageRef: string;
    try {
        storageRef = await assetStore.write(assetId, bytes, true);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        storageRef = await assetStore.write(crypto.randomUUID(), bytes, true);
    }
    try {
        const readBack = await assetStore.readBytes(storageRef);
        if (!readBack || (await computeSha256Hex(readBack)) !== sha256)
            throw new Error(
                `Blob migration verification failed: SHA-256 mismatch for ${label} (${storageRef})`,
            );
        return { storageRef, sha256 };
    } catch (error) {
        await assetStore.remove(storageRef).catch(() => {});
        throw error;
    }
}

function hasEnoughSpaceForVacuum(
    dbPath: string,
    dbFileSize: number,
    statfsFn: (path: string) => StatfsLike,
):
    | { ok: true }
    | {
          ok: false;
          reason: "insufficient_disk_space" | "statfs_failed";
      } {
    let stats: StatfsLike;
    try {
        stats = statfsFn(dirname(dbPath));
    } catch {
        return { ok: false, reason: "statfs_failed" };
    }
    try {
        const bavail = BigInt(stats.bavail);
        const bsize = BigInt(stats.bsize);
        if (bavail < 0n || bsize <= 0n) {
            return { ok: false, reason: "statfs_failed" };
        }
        const freeBytes = bavail * bsize;
        const requiredBytes = BigInt(Math.max(0, Math.ceil(dbFileSize))) * 2n;
        return freeBytes >= requiredBytes
            ? { ok: true }
            : { ok: false, reason: "insufficient_disk_space" };
    } catch {
        return { ok: false, reason: "statfs_failed" };
    }
}

async function migrateAvatars(
    store: DatabaseStore,
    avatarStore: AvatarAssetStore,
    batchSize: number,
): Promise<{ migrated: number; freedBytes: number }> {
    let migrated = 0;
    let freedBytes = 0;
    let afterUserId: string | null = null;

    while (true) {
        const cursor: string | null = afterUserId;
        const rows: Array<{
            userId: string;
            avatarId: string;
            originalStorageRef: string | null;
            originalData: Uint8Array | null;
            displayStorageRef: string | null;
            displayData: Uint8Array | null;
        }> = await store.run((db) => {
            const pendingCond = or(
                isNull(userAvatars.originalStorageRef),
                isNull(userAvatars.displayStorageRef),
            );
            const whereCond =
                cursor === null
                    ? pendingCond
                    : and(gt(userAvatars.userId, cursor), pendingCond);
            return db
                .select({
                    userId: userAvatars.userId,
                    avatarId: userAvatars.avatarId,
                    originalStorageRef: userAvatars.originalStorageRef,
                    originalData: userAvatars.originalData,
                    displayStorageRef: userAvatars.displayStorageRef,
                    displayData: userAvatars.displayData,
                })
                .from(userAvatars)
                .where(whereCond)
                .orderBy(asc(userAvatars.userId))
                .limit(batchSize)
                .all();
        });

        if (rows.length === 0) break;

        for (const row of rows) {
            if (!isSafeBinaryAssetId(row.avatarId)) continue;

            const updates: Partial<typeof userAvatars.$inferInsert> = {};
            const writtenRefs: string[] = [];
            let rowFreed = 0;

            if (row.originalStorageRef === null) {
                const origBytes = toUint8Array(row.originalData);
                if (!origBytes || origBytes.byteLength === 0) {
                    throw new Error(
                        `Cannot migrate avatar ${row.avatarId}: missing original inline data`,
                    );
                }
                const orig = await writeAndVerify(
                    avatarStore,
                    `${row.avatarId}-orig`,
                    origBytes,
                    `avatar:${row.avatarId}:orig`,
                );
                writtenRefs.push(orig.storageRef);
                updates.originalStorageRef = orig.storageRef;
                updates.originalSha256 = orig.sha256;
                updates.originalData = null;
                rowFreed += origBytes.byteLength;
            }

            if (row.displayStorageRef === null) {
                const dispBytes = toUint8Array(row.displayData);
                if (!dispBytes || dispBytes.byteLength === 0) {
                    for (const ref of writtenRefs) {
                        await avatarStore.remove(ref).catch(() => {});
                    }
                    throw new Error(
                        `Cannot migrate avatar ${row.avatarId}: missing display inline data`,
                    );
                }
                const disp = await writeAndVerify(
                    avatarStore,
                    `${row.avatarId}-disp`,
                    dispBytes,
                    `avatar:${row.avatarId}:disp`,
                );
                writtenRefs.push(disp.storageRef);
                updates.displayStorageRef = disp.storageRef;
                updates.displaySha256 = disp.sha256;
                updates.displayData = null;
                rowFreed += dispBytes.byteLength;
            }

            if (writtenRefs.length === 0) continue;

            const pendingCheck = or(
                isNull(userAvatars.originalStorageRef),
                isNull(userAvatars.displayStorageRef),
            );
            const result = await store.run(async (db) => {
                const updatedRows = await db
                    .update(userAvatars)
                    .set(updates)
                    .where(
                        and(
                            eq(userAvatars.userId, row.userId),
                            eq(userAvatars.avatarId, row.avatarId),
                            pendingCheck,
                        ),
                    )
                    .returning({ userId: userAvatars.userId })
                    .all();
                if (updatedRows.length > 0) {
                    return { updated: true, stillExists: true };
                }
                const [existing] = await db
                    .select({ userId: userAvatars.userId })
                    .from(userAvatars)
                    .where(
                        and(
                            eq(userAvatars.userId, row.userId),
                            eq(userAvatars.avatarId, row.avatarId),
                        ),
                    )
                    .limit(1)
                    .all();
                return { updated: false, stillExists: Boolean(existing) };
            });

            if (result.updated) {
                migrated++;
                freedBytes += rowFreed;
            } else if (!result.stillExists) {
                // Row was replaced (new avatarId) or deleted concurrently; avoid orphan files.
                for (const ref of writtenRefs) {
                    await avatarStore.remove(ref).catch(() => {});
                }
            }
        }

        if (rows.length < batchSize) break;
        afterUserId = rows[rows.length - 1].userId;
    }

    return { migrated, freedBytes };
}

// Run while holding the binary store lock, before serving requests or reopening a restore.
// Never overwrite another row's path, including a tombstone awaiting an unlink retry.
async function migrateAiBlobs(
    store: DatabaseStore,
    blobs: AiBlobStore,
    batchSize: number,
    restoring: boolean,
) {
    let migrated = 0;
    let freedBytes = 0;
    let cursor: string | undefined;
    for (;;) {
        const rows: (typeof aiBlobs.$inferSelect)[] = await store.run((db) =>
            db
                .select()
                .from(aiBlobs)
                .where(
                    cursor === undefined ? undefined : gt(aiBlobs.id, cursor),
                )
                .orderBy(asc(aiBlobs.id))
                .limit(batchSize)
                .all(),
        );
        for (const row of rows) {
            cursor = row.id;
            if (row.storageRef !== null) {
                const filename = parseBinaryAssetFsFilename(row.storageRef);
                if (!filename)
                    throw new Error(`Invalid AI blob storage path: ${row.id}`);
            }
            if (row.state === "pending" || row.state === "deleting") continue;
            let inline: Uint8Array | null = null;
            if (row.data !== null) {
                try {
                    inline = decodeBase64ToBytes(row.data);
                } catch {
                    // Keep the damaged original and any message-level copy.
                    inline = null;
                }
            }
            const bytes = row.storageRef
                ? await blobs.readBytes(row.storageRef)
                : inline;
            const sha256 = bytes && (await computeSha256Hex(bytes));
            if (
                !bytes?.length ||
                !sha256 ||
                (row.data !== null && !inline) ||
                (row.storageRef !== null && bytes.length !== row.size) ||
                (row.sha256 !== null && row.sha256 !== sha256) ||
                (inline &&
                    inline !== bytes &&
                    (await computeSha256Hex(inline)) !== sha256)
            ) {
                if (restoring) throw new Error(`AI blob verification failed: ${row.id}`);
                if (row.state !== "missing")
                    await store.run((db) =>
                        db
                            .update(aiBlobs)
                            .set({ state: "missing" })
                            .where(
                                and(
                                    eq(aiBlobs.id, row.id),
                                    eq(aiBlobs.version, row.version),
                                ),
                            )
                            .run(),
                    );
                continue;
            }
            if (row.state === "ready" && !inline) continue;
            // Pre-upgrade files may also be referenced by another database.
            // Copy rather than move; only the new private path can be retired.
            const stage = !row.storageRef || row.state === "legacy" || row.state === "missing"
                ? await stageAiFile(store, blobs, crypto.randomUUID(), bytes)
                : null;
            const ref = stage?.ref ?? row.storageRef!;
            try {
                if (stage) {
                    const stored = await blobs.readBytes(ref);
                    if (!stored || (await computeSha256Hex(stored)) !== sha256)
                        throw new Error(`Blob migration verification failed: SHA-256 mismatch for ai_blob:${row.id}`);
                }
                const updated = await store.nativeTransaction((db) => {
                    const result = db.prepare(
                        "UPDATE ai_blobs SET storage_ref=?,sha256=?,size=?,data=NULL,state='ready' WHERE id=? AND version=? AND state=?",
                    ).run(ref, sha256, bytes.length, row.id, row.version, row.state);
                    if (result.changes && stage) claimAiFile(db, ref);
                    return result.changes;
                });
                if (!updated) {
                    if (restoring) throw new Error(`AI blob changed: ${row.id}`);
                    if (stage) await discardAiStage(store, blobs, ref);
                    continue;
                }
                if (row.data !== null) {
                    migrated++;
                    freedBytes += Buffer.byteLength(row.data);
                }
            } catch (error) {
                if (stage) await discardAiStage(store, blobs, ref);
                throw error;
            } finally {
                stage?.release();
            }
        }
        if (rows.length < batchSize) break;
    }
    // Absence from this database is not proof of ownership. Only retry
    // tombstones and explicit deletion records from this database.
    if (!restoring) await collectAiAssets(store, blobs);
    return { migrated, freedBytes };
}

/**
 * Idempotently migrates inline `user_avatars` BLOBs and base64 `ai_blobs` rows
 * onto disk with SHA-256 readback verification before nulling inline columns.
 * Reclaims space with `VACUUM` only when freed bytes exceed the threshold and
 * `node:fs` `statfsSync` confirms at least 2x the DB+WAL footprint is free.
 */
export async function migrateInlineBlobsToDisk(
    store: DatabaseStore,
    options: BlobMigrationOptions,
): Promise<BlobMigrationResult> {
    const batchSize = Math.max(1, options.batchSize ?? DEFAULT_BATCH_SIZE);
    const vacuumThresholdBytes =
        options.vacuumThresholdBytes ?? DEFAULT_VACUUM_THRESHOLD_BYTES;
    const statfsFn = options.statfs ?? statfsSync;

    const avatarResult = await migrateAvatars(
        store,
        options.avatarStore,
        batchSize,
    );
    const { aiBlobResult, cleaned } = await options.aiBlobStore.withLock(async () => {
        const aiBlobResult = await migrateAiBlobs(store, options.aiBlobStore, batchSize, !!options.restoring);
        const cleaned = await cleanupLegacyInlineAiMessageBlobs(store, options.aiBlobStore);
        return { aiBlobResult, cleaned };
    });

    const migratedInlineBytes =
        avatarResult.freedBytes + aiBlobResult.freedBytes;
    const totalFreedBytes =
        migratedInlineBytes + cleaned.freedBytes + Math.max(0, options.extraFreedBytes ?? 0);

    if (store.storagePath === ":memory:") {
        return {
            migratedAvatars: avatarResult.migrated,
            migratedAiBlobs: aiBlobResult.migrated,
            migratedInlineBytes,
            totalFreedBytes,
            checkpointed: false,
            vacuumed: false,
            vacuumSkippedReason: "memory_db",
        };
    }

    if (totalFreedBytes <= 0) {
        return {
            migratedAvatars: avatarResult.migrated,
            migratedAiBlobs: aiBlobResult.migrated,
            migratedInlineBytes,
            totalFreedBytes,
            checkpointed: false,
            vacuumed: false,
            vacuumSkippedReason: "nothing_freed",
        };
    }

    if (totalFreedBytes <= vacuumThresholdBytes) {
        await store.exclusiveNative((native) => {
            native.exec("PRAGMA wal_checkpoint(TRUNCATE)");
            return Promise.resolve();
        });
        return {
            migratedAvatars: avatarResult.migrated,
            migratedAiBlobs: aiBlobResult.migrated,
            migratedInlineBytes,
            totalFreedBytes,
            checkpointed: true,
            vacuumed: false,
            vacuumSkippedReason: "below_threshold",
        };
    }

    const sqliteBytes = await statSizeOrZero(store.storagePath);
    const walBytes = await statSizeOrZero(`${store.storagePath}-wal`);
    const spaceCheck = hasEnoughSpaceForVacuum(
        store.storagePath,
        sqliteBytes + walBytes,
        statfsFn,
    );

    if (!spaceCheck.ok) {
        await store.exclusiveNative((native) => {
            native.exec("PRAGMA wal_checkpoint(TRUNCATE)");
            return Promise.resolve();
        });
        return {
            migratedAvatars: avatarResult.migrated,
            migratedAiBlobs: aiBlobResult.migrated,
            migratedInlineBytes,
            totalFreedBytes,
            checkpointed: true,
            vacuumed: false,
            vacuumSkippedReason: spaceCheck.reason,
        };
    }

    await store.exclusiveNative((native) => {
        native.exec("VACUUM");
        native.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        return Promise.resolve();
    });

    return {
        migratedAvatars: avatarResult.migrated,
        migratedAiBlobs: aiBlobResult.migrated,
        migratedInlineBytes,
        totalFreedBytes,
        checkpointed: true,
        vacuumed: true,
    };
}
