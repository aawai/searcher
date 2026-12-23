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

export class DocumentAssetStore extends BinaryAssetStore {
    constructor(storageDir?: string) {
        super(storageDir, {
            defaultSubdir: "document-assets",
            label: "document asset",
            memoryOnMemoryDbPath: false,
        });
    }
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
