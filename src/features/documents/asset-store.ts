import { AsyncLocalStorage } from "node:async_hooks";
import { dirname, join } from "@std/path";
import type { DatabaseStore } from "../../db/database.ts";

const SAFE_ASSET_ID_RE = /^[A-Za-z0-9_-]+$/;
const FS_STORAGE_REF_RE = /^fs:([A-Za-z0-9_-]+\.bin)$/;

export function parseDocumentAssetFsFilename(
    storageRef: string,
): string | null {
    const match = FS_STORAGE_REF_RE.exec(storageRef);
    return match ? match[1] : null;
}

export class DocumentAssetStore {
    readonly #storageDir: string;
    readonly #inMemory: boolean;
    readonly #memory = new Map<string, Uint8Array<ArrayBuffer>>();
    readonly #lockDepth = new AsyncLocalStorage<boolean>();
    #lockTail: Promise<void> = Promise.resolve();

    constructor(storageDir?: string) {
        if (storageDir === ":memory:") {
            this.#storageDir = ":memory:";
            this.#inMemory = true;
            return;
        }
        this.#inMemory = false;
        if (storageDir) {
            this.#storageDir = storageDir;
        } else {
            const dbPath = Deno.env.get("DATABASE_PATH") ??
                "./data/searcher.sqlite";
            this.#storageDir = dbPath === ":memory:"
                ? "./data/document-assets"
                : join(dirname(dbPath), "document-assets");
        }
    }

    get storageDir(): string {
        return this.#storageDir;
    }

    get isMemory(): boolean {
        return this.#inMemory;
    }

    /** Reentrant mutex serializing filesystem mutations against backup/restore. */
    async withLock<T>(fn: () => Promise<T>): Promise<T> {
        if (this.#lockDepth.getStore()) {
            return await fn();
        }
        const prev = this.#lockTail;
        const { promise, resolve } = Promise.withResolvers<void>();
        this.#lockTail = promise;
        await prev;
        try {
            return await this.#lockDepth.run(true, fn);
        } finally {
            resolve();
        }
    }

    #resolveFilePath(filename: string): string {
        return join(this.#storageDir, filename);
    }

    async write(assetId: string, bytes: Uint8Array): Promise<string> {
        if (!SAFE_ASSET_ID_RE.test(assetId)) {
            throw new Error(`Invalid document asset ID: ${assetId}`);
        }
        const filename = `${assetId}.bin`;
        const storageRef = `fs:${filename}`;
        return await this.withLock(async () => {
            if (this.#inMemory) {
                const copy = new Uint8Array(bytes.byteLength);
                copy.set(bytes);
                this.#memory.set(filename, copy);
                return storageRef;
            }
            await Deno.mkdir(this.#storageDir, { recursive: true });
            const targetPath = this.#resolveFilePath(filename);
            const tempPath = join(
                this.#storageDir,
                `.tmp-${crypto.randomUUID()}`,
            );
            try {
                await Deno.writeFile(tempPath, bytes, { createNew: true });
                await Deno.rename(tempPath, targetPath);
            } catch (error) {
                await Deno.remove(tempPath).catch(() => {});
                throw error;
            }
            return storageRef;
        });
    }

    async readBytes(
        storageRef: string,
    ): Promise<Uint8Array<ArrayBuffer> | null> {
        const filename = parseDocumentAssetFsFilename(storageRef);
        if (!filename) return null;
        if (this.#inMemory) {
            const data = this.#memory.get(filename);
            if (!data) return null;
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            return copy;
        }
        try {
            const data = await Deno.readFile(this.#resolveFilePath(filename));
            return data as Uint8Array<ArrayBuffer>;
        } catch (error) {
            if (error instanceof Deno.errors.NotFound) return null;
            throw error;
        }
    }

    async openStream(
        storageRef: string,
    ): Promise<{ stream: ReadableStream<Uint8Array>; size: number } | null> {
        const filename = parseDocumentAssetFsFilename(storageRef);
        if (!filename) return null;
        if (this.#inMemory) {
            const data = this.#memory.get(filename);
            if (!data) return null;
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            return {
                size: copy.byteLength,
                stream: new ReadableStream<Uint8Array>({
                    start(controller) {
                        controller.enqueue(copy);
                        controller.close();
                    },
                }),
            };
        }
        const path = this.#resolveFilePath(filename);
        let file: Deno.FsFile;
        try {
            file = await Deno.open(path, { read: true });
        } catch (error) {
            if (error instanceof Deno.errors.NotFound) return null;
            throw error;
        }
        try {
            const stat = await file.stat();
            return {
                stream: file.readable,
                size: stat.size,
            };
        } catch (error) {
            file.close();
            throw error;
        }
    }

    async remove(storageRef: string): Promise<void> {
        const filename = parseDocumentAssetFsFilename(storageRef);
        if (!filename) return;
        await this.withLock(async () => {
            if (this.#inMemory) {
                this.#memory.delete(filename);
                return;
            }
            await Deno.remove(this.#resolveFilePath(filename)).catch(
                (error) => {
                    if (!(error instanceof Deno.errors.NotFound)) throw error;
                },
            );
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
        if (!SAFE_ASSET_ID_RE.test(row.id)) continue;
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
