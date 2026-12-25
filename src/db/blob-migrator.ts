import { statfsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { dirname } from "node:path";
import { isNotFoundError } from "../internal/fs/runtime.ts";
import { and, asc, eq, gt, isNull, or } from "drizzle-orm";
import type { DatabaseStore } from "./database.ts";
import { userAvatars } from "./schema.ts";
import { aiBlobs } from "./ai-schema.ts";
import {
    type AiBlobStore,
    type AvatarAssetStore,
    computeSha256Hex,
    decodeBase64ToBytes,
    isSafeBinaryAssetId,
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
    assetStore: AvatarAssetStore | AiBlobStore,
    assetId: string,
    bytes: Uint8Array,
    label: string,
): Promise<{ storageRef: string; sha256: string }> {
    const expectedSha = await computeSha256Hex(bytes);
    const storageRef = await assetStore.write(assetId, bytes);
    const readBack = await assetStore.readBytes(storageRef);
    if (!readBack) {
        throw new Error(
            `Blob migration verification failed: ${label} (${storageRef}) missing after write`,
        );
    }
    const actualSha = await computeSha256Hex(readBack);
    if (actualSha !== expectedSha) {
        throw new Error(
            `Blob migration verification failed: SHA-256 mismatch for ${label} (${storageRef})`,
        );
    }
    return { storageRef, sha256: expectedSha };
}

function hasEnoughSpaceForVacuum(
    dbPath: string,
    dbFileSize: number,
    statfsFn: (path: string) => StatfsLike,
): { ok: true } | {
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
            const whereCond = cursor === null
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

async function migrateAiBlobs(
    store: DatabaseStore,
    aiBlobStore: AiBlobStore,
    batchSize: number,
): Promise<{ migrated: number; freedBytes: number }> {
    const encoder = new TextEncoder();
    let migrated = 0;
    let freedBytes = 0;
    let afterId: string | null = null;

    while (true) {
        const cursor: string | null = afterId;
        const rows: Array<{
            id: string;
            data: string | null;
        }> = await store.run((db) => {
            const whereCond = cursor === null
                ? isNull(aiBlobs.storageRef)
                : and(gt(aiBlobs.id, cursor), isNull(aiBlobs.storageRef));
            return db
                .select({
                    id: aiBlobs.id,
                    data: aiBlobs.data,
                })
                .from(aiBlobs)
                .where(whereCond)
                .orderBy(asc(aiBlobs.id))
                .limit(batchSize)
                .all();
        });

        if (rows.length === 0) break;

        for (const row of rows) {
            if (!isSafeBinaryAssetId(row.id)) continue;
            if (!row.data) {
                throw new Error(
                    `Cannot migrate AI blob ${row.id}: missing inline data`,
                );
            }

            const bytes = decodeBase64ToBytes(row.data);
            const written = await writeAndVerify(
                aiBlobStore,
                row.id,
                bytes,
                `ai_blob:${row.id}`,
            );
            const inlineBytes = encoder.encode(row.data).byteLength;

            const result = await store.run(async (db) => {
                const updatedRows = await db
                    .update(aiBlobs)
                    .set({
                        storageRef: written.storageRef,
                        sha256: written.sha256,
                        size: bytes.byteLength,
                        data: null,
                    })
                    .where(
                        and(eq(aiBlobs.id, row.id), isNull(aiBlobs.storageRef)),
                    )
                    .returning({ id: aiBlobs.id })
                    .all();
                if (updatedRows.length > 0) {
                    return { updated: true, stillExists: true };
                }
                const [existing] = await db
                    .select({ id: aiBlobs.id })
                    .from(aiBlobs)
                    .where(eq(aiBlobs.id, row.id))
                    .limit(1)
                    .all();
                return { updated: false, stillExists: Boolean(existing) };
            });

            if (result.updated) {
                migrated++;
                freedBytes += inlineBytes;
            } else if (!result.stillExists) {
                // Row was deleted concurrently; remove orphan file.
                await aiBlobStore.remove(written.storageRef).catch(() => {});
            }
        }

        if (rows.length < batchSize) break;
        afterId = rows[rows.length - 1].id;
    }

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
    const vacuumThresholdBytes = options.vacuumThresholdBytes ??
        DEFAULT_VACUUM_THRESHOLD_BYTES;
    const statfsFn = options.statfs ?? statfsSync;

    const avatarResult = await migrateAvatars(
        store,
        options.avatarStore,
        batchSize,
    );
    const aiBlobResult = await migrateAiBlobs(
        store,
        options.aiBlobStore,
        batchSize,
    );

    const migratedInlineBytes = avatarResult.freedBytes +
        aiBlobResult.freedBytes;
    const totalFreedBytes = migratedInlineBytes +
        Math.max(0, options.extraFreedBytes ?? 0);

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
