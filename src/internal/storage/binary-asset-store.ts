import { AsyncLocalStorage } from "node:async_hooks";
import { dirname, join } from "@std/path";
import { bufferToHex } from "../tool/encoding.ts";

export const SAFE_BINARY_ASSET_ID_RE = /^[A-Za-z0-9_-]+$/;
const FS_STORAGE_REF_RE = /^fs:([A-Za-z0-9_-]+\.bin)$/;
const SAFE_BIN_FILENAME_RE = /^[A-Za-z0-9_-]+\.bin$/;
const DATA_URL_BASE64_PREFIX_RE = /^data:[^,]*;base64$/i;
const BASE64_ALIGNED_CHUNK_BYTES = 3 * 1024 * 16; // 49,152 bytes (divisible by 3)

export function isSafeBinaryAssetId(assetId: string): boolean {
    return SAFE_BINARY_ASSET_ID_RE.test(assetId);
}

export function parseBinaryAssetFsFilename(
    storageRef: string,
): string | null {
    const match = FS_STORAGE_REF_RE.exec(storageRef);
    return match ? match[1] : null;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
    const input: Uint8Array<ArrayBuffer> =
        bytes.buffer instanceof ArrayBuffer &&
            bytes.byteOffset === 0 &&
            bytes.byteLength === bytes.buffer.byteLength
            ? bytes as Uint8Array<ArrayBuffer>
            : bytes.slice();
    const digest = await crypto.subtle.digest("SHA-256", input);
    return bufferToHex(digest);
}

export function stripBase64DataUrlPrefix(value: string): string {
    const commaIdx = value.indexOf(",");
    if (
        commaIdx !== -1 &&
        DATA_URL_BASE64_PREFIX_RE.test(value.slice(0, commaIdx).trim())
    ) {
        return value.slice(commaIdx + 1);
    }
    return value;
}

export function decodeBase64ToBytes(input: string): Uint8Array<ArrayBuffer> {
    const raw = stripBase64DataUrlPrefix(input);
    const cleaned = /\s/.test(raw) ? raw.replace(/\s+/g, "") : raw;
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
    if (bytes.byteLength === 0) return "";
    const out: string[] = [];
    for (let i = 0; i < bytes.byteLength; i += BASE64_ALIGNED_CHUNK_BYTES) {
        const slice = bytes.subarray(
            i,
            Math.min(bytes.byteLength, i + BASE64_ALIGNED_CHUNK_BYTES),
        );
        let binary = "";
        for (let j = 0; j < slice.length; j++) {
            binary += String.fromCharCode(slice[j]);
        }
        out.push(btoa(binary));
    }
    return out.join("");
}

export interface BinaryAssetStoreOptions {
    defaultSubdir?: string;
    label?: string;
    memoryOnMemoryDbPath?: boolean;
}

export class BinaryAssetStore {
    readonly #storageDir: string;
    readonly #inMemory: boolean;
    readonly #label: string;
    readonly #memory = new Map<string, Uint8Array<ArrayBuffer>>();
    readonly #lockDepth = new AsyncLocalStorage<boolean>();
    #lockTail: Promise<void> = Promise.resolve();

    constructor(storageDir?: string, options?: BinaryAssetStoreOptions) {
        const defaultSubdir = options?.defaultSubdir ?? "assets";
        const memoryOnMemoryDbPath = options?.memoryOnMemoryDbPath ?? true;
        this.#label = options?.label ?? "binary asset";

        if (storageDir === ":memory:") {
            this.#storageDir = ":memory:";
            this.#inMemory = true;
            return;
        }
        if (storageDir) {
            this.#storageDir = storageDir;
            this.#inMemory = false;
            return;
        }
        const dbPath = Deno.env.get("DATABASE_PATH") ??
            "./data/searcher.sqlite";
        if (dbPath === ":memory:") {
            if (memoryOnMemoryDbPath) {
                this.#storageDir = ":memory:";
                this.#inMemory = true;
            } else {
                this.#storageDir = join("./data", defaultSubdir);
                this.#inMemory = false;
            }
            return;
        }
        this.#storageDir = join(dirname(dbPath), defaultSubdir);
        this.#inMemory = false;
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
        if (!SAFE_BINARY_ASSET_ID_RE.test(assetId)) {
            throw new Error(`Invalid ${this.#label} ID: ${assetId}`);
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
        const filename = parseBinaryAssetFsFilename(storageRef);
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
        const filename = parseBinaryAssetFsFilename(storageRef);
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
        const filename = parseBinaryAssetFsFilename(storageRef);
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

    async listFiles(): Promise<string[]> {
        return await this.withLock(async () => {
            if (this.#inMemory) {
                return Array.from(this.#memory.keys()).sort();
            }
            const files: string[] = [];
            try {
                for await (const entry of Deno.readDir(this.#storageDir)) {
                    if (entry.isFile && SAFE_BIN_FILENAME_RE.test(entry.name)) {
                        files.push(entry.name);
                    }
                }
            } catch (error) {
                if (error instanceof Deno.errors.NotFound) {
                    return [];
                }
                throw error;
            }
            files.sort();
            return files;
        });
    }

    snapshotMemory(): Map<string, Uint8Array<ArrayBuffer>> {
        const snapshot = new Map<string, Uint8Array<ArrayBuffer>>();
        for (const [name, data] of this.#memory) {
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            snapshot.set(name, copy);
        }
        return snapshot;
    }

    restoreMemory(snapshot: Map<string, Uint8Array<ArrayBuffer>>): void {
        this.#memory.clear();
        for (const [name, data] of snapshot) {
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            this.#memory.set(name, copy);
        }
    }
}

export class AvatarAssetStore extends BinaryAssetStore {
    constructor(storageDir?: string) {
        super(storageDir, {
            defaultSubdir: "avatars",
            label: "avatar asset",
            memoryOnMemoryDbPath: true,
        });
    }
}

export class AiBlobStore extends BinaryAssetStore {
    constructor(storageDir?: string) {
        super(storageDir, {
            defaultSubdir: "ai-blobs",
            label: "AI blob",
            memoryOnMemoryDbPath: true,
        });
    }
}
