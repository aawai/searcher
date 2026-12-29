import { readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { logger } from "@logger";
import { documentAssetReclaims, documentAssets } from "../../db/schema.ts";
import type { DatabaseStore } from "../../db/database.ts";
import {
    BinaryAssetStore,
    isSafeBinaryAssetId,
    parseBinaryAssetFsFilename,
} from "../../internal/storage/binary-asset-store.ts";

export function parseDocumentAssetFsFilename(
    storageRef: string,
): string | null {
    return parseBinaryAssetFsFilename(storageRef);
}

function directoryForDatabase(path: string) {
    return path === ":memory:" ? path : path + ".document-assets";
}

export class DocumentAssetStore extends BinaryAssetStore {
    static forDatabase(path: string) {
        return new DocumentAssetStore(directoryForDatabase(path));
    }

    constructor(
        storageDir = directoryForDatabase(
            process.env.DATABASE_PATH ?? "./data/searcher.sqlite",
        ),
    ) {
        super(storageDir, { label: "document asset" });
    }
}

/** All writers take the SQLite write lock before staging, including other processes. */
export async function sweepDocumentAssetFiles(
    store: DatabaseStore,
    assets: DocumentAssetStore,
): Promise<void> {
    // Custom paths and the old sibling directory may serve multiple databases.
    if (
        !assets.isMemory &&
        assets.storageDir !== directoryForDatabase(store.storagePath)
    )
        return;
    await assets.withLock(() =>
        store.run((db) =>
            db.transaction(
                async (tx) => {
                    const held = new Set(
                        (
                            await tx
                                .select({ ref: documentAssets.storageRef })
                                .from(documentAssets)
                        ).map(({ ref }) => ref),
                    );
                    const files = new Set(await assets.listFiles());
                    if (!assets.isMemory) {
                        const legacy = new DocumentAssetStore(
                            join(dirname(store.storagePath), "document-assets"),
                        );
                        // Never move or sweep the legacy directory: another database might still use it.
                        for (const ref of held) {
                            const file = parseDocumentAssetFsFilename(ref);
                            if (!file || files.has(file)) continue;
                            const bytes = await legacy.readBytes(ref);
                            if (bytes)
                                await assets.write(file.slice(0, -4), bytes);
                        }
                    }
                    for (const row of await tx
                        .select({ ref: documentAssetReclaims.storageRef })
                        .from(documentAssetReclaims)) {
                        held.add(row.ref);
                    }
                    let failures = 0;
                    for (const file of files) {
                        const ref = `fs:${file}`;
                        if (held.has(ref)) continue;
                        try {
                            await assets.remove(ref);
                        } catch {
                            failures++;
                        }
                    }
                    if (assets.storageDir !== ":memory:") {
                        let entries;
                        try {
                            entries = await readdir(assets.storageDir, {
                                withFileTypes: true,
                            });
                        } catch (error) {
                            if (
                                (error as NodeJS.ErrnoException).code !==
                                "ENOENT"
                            )
                                throw error;
                        }
                        for (const entry of entries ?? []) {
                            if (
                                !entry.isFile() ||
                                !/^\.tmp-[0-9a-f-]{36}$/.test(entry.name)
                            )
                                continue;
                            try {
                                await rm(join(assets.storageDir, entry.name), {
                                    force: true,
                                });
                            } catch {
                                failures++;
                            }
                        }
                    }
                    if (failures)
                        logger.warn(
                            { failures },
                            "Document asset cleanup pending next startup",
                        );
                },
                { behavior: "immediate" },
            ),
        ),
    );
}

/**
 * Migrates legacy SQLite BLOB rows in `document_assets` to disk before
 * migration 0053 drops the `data` column and enforces `fs:` storage refs.
 */
export async function backfillLegacySqliteDocumentAssets(
    store: DatabaseStore,
    assetStore: DocumentAssetStore,
): Promise<number> {
    const legacyRows = await store.exclusiveNative((native) => {
        const hasTable = native.prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='document_assets'",
        ).all().length > 0;
        if (!hasTable) return Promise.resolve([]);
        const cols = native.prepare("PRAGMA table_info(document_assets)")
            .all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === "data")) {
            return Promise.resolve([]);
        }
        const rows = native.prepare(
            "SELECT id, storage_ref AS storageRef, data FROM document_assets WHERE storage_ref NOT LIKE 'fs:%' AND data IS NOT NULL",
        ).all() as Array<{ id: string; storageRef: string; data: unknown }>;
        return Promise.resolve(rows);
    });

    if (legacyRows.length === 0) return 0;

    let migrated = 0;
    for (const row of legacyRows) {
        if (!isSafeBinaryAssetId(row.id)) continue;
        let bytes: Uint8Array | null = null;
        if (row.data instanceof Uint8Array) {
            bytes = new Uint8Array(
                row.data.buffer,
                row.data.byteOffset,
                row.data.byteLength,
            );
        } else if (row.data instanceof ArrayBuffer) {
            bytes = new Uint8Array(row.data);
        }
        if (!bytes || bytes.byteLength === 0) continue;
        const storageRef = await assetStore.write(row.id, bytes);
        await store.exclusiveNative((native) => {
            native.prepare(
                "UPDATE document_assets SET storage_ref = ? WHERE id = ?",
            ).run(storageRef, row.id);
            return Promise.resolve();
        });
        migrated++;
    }
    return migrated;
}
