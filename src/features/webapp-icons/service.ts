/**
 * WebAppIconService:
 * Manages fetching, validation, local storage, and retrieval of Web App icons.
 * Adheres to Spec 01 §10 (apple-touch-icon -> manifest -> link rel=icon -> favicon)
 * and Spec 03 §9/§10 (SHA-256 deduplication and local file assets).
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isNotFoundError } from "@internal/fs/runtime.ts";
import { bufferToHex } from "@internal/tool/encoding.ts";
import { ManifestCorruptionError } from "../wallpaper/service.ts";
import {
    extractCandidateIconsFromHtml,
    extractSiteNameFromHtml,
    fetchWithSafeLimit,
} from "./fetcher.ts";
import { validateImageBytes } from "./validator.ts";
import { validateUrlForSafeFetch } from "./ssrf.ts";
import { normalizeIcon } from "./presentation.ts";
import {
    buildWebAppIconUrl,
    CURRENT_ICON_PRESENTATION_VERSION,
    type IconPresentationMeta,
} from "@shared/webapp-icon-presentation.ts";

export const CURRENT_PRESENTATION_VERSION = CURRENT_ICON_PRESENTATION_VERSION;

export interface IconRecord {
    id: string;
    ownerUserId: string | null;
    contentType: string;
    size: number;
    sha256: string;
    relativePath: string;
    createdAt: number;
    presentationVersion?: 1 | 2 | 3;
    presentation?: IconPresentationMeta;
}

export class WebAppIconService {
    readonly #storageDir: string;
    readonly #manifestPath: string;
    readonly #now: () => number;
    readonly #lockDepth = new AsyncLocalStorage<boolean>();
    #lockTail: Promise<void> = Promise.resolve();
    #manifestCache: Map<string, IconRecord> | null = null;

    constructor(
        storageDir?: string,
        now: () => number = () => Date.now(),
    ) {
        if (storageDir) {
            this.#storageDir = storageDir;
        } else {
            const dbPath = process.env.DATABASE_PATH ??
                "./data/searcher.sqlite";
            if (dbPath === ":memory:") {
                this.#storageDir = "./data/icons";
            } else {
                this.#storageDir = join(dirname(dbPath), "icons");
            }
        }
        this.#manifestPath = join(this.#storageDir, "manifest.json");
        this.#now = now;
    }

    get storageDir(): string {
        return this.#storageDir;
    }

    invalidateCache(): void {
        this.#manifestCache = null;
    }

    /**
     * Reentrant mutex serializing icon manifest and file mutations on this instance.
     */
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

    async #readManifest(): Promise<Map<string, IconRecord>> {
        await mkdir(this.#storageDir, { recursive: true });

        let content: string;
        try {
            content = await readFile(this.#manifestPath, "utf8");
        } catch (e) {
            if (isNotFoundError(e)) {
                await this.#atomicWriteManifest([]);
                return new Map<string, IconRecord>();
            }
            throw e;
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(content);
        } catch {
            throw new ManifestCorruptionError("图标清单文件损坏，拒绝静默覆盖");
        }

        if (!Array.isArray(parsed)) {
            throw new ManifestCorruptionError("图标清单格式非法：预期为数组");
        }

        const map = new Map<string, IconRecord>();
        for (const item of parsed) {
            if (
                item && typeof item === "object" && typeof item.id === "string"
            ) {
                map.set(item.id, item as IconRecord);
            }
        }

        this.#manifestCache = new Map(
            Array.from(map.entries(), ([k, v]) => [k, { ...v }]),
        );
        return map;
    }

    async #atomicWriteManifest(records: IconRecord[]): Promise<void> {
        const tmpPath = `${this.#manifestPath}.${crypto.randomUUID()}.tmp`;
        const payload = JSON.stringify(records, null, 2);
        try {
            await writeFile(tmpPath, payload, "utf8");
            await rename(tmpPath, this.#manifestPath);
            this.#manifestCache = new Map(
                records.map((r) => [r.id, { ...r }]),
            );
        } catch (err) {
            await rm(tmpPath, { force: true }).catch(() => {});
            throw err;
        }
    }

    /**
     * Compute SHA-256 hex string for given bytes.
     */
    async #computeSha256(bytes: Uint8Array): Promise<string> {
        const input = bytes.buffer instanceof ArrayBuffer
            ? bytes as Uint8Array<ArrayBuffer>
            : new Uint8Array(bytes);
        return bufferToHex(await crypto.subtle.digest("SHA-256", input));
    }

    /**
     * Saves raw or validated icon bytes to disk.
     * Deduplicates identical file content by SHA-256.
     */
    async saveIcon(
        userId: string | null,
        rawBytes: Uint8Array,
        options?: { forceFullBleed?: boolean },
    ): Promise<IconRecord & { url: string }> {
        const validation = validateImageBytes(rawBytes);
        if (!validation.valid) {
            throw new Error(validation.reason);
        }

        const normalized = await normalizeIcon(
            validation.sanitizedBytes ?? rawBytes,
            validation.contentType,
            options,
        );
        const finalBytes = normalized.bytes;
        const sha256 = await this.#computeSha256(finalBytes);

        return await this.withLock(async () => {
            const manifest = await this.#readManifest();

            // Check if existing asset with same sha256 exists
            for (const existing of manifest.values()) {
                if (existing.sha256 === sha256) {
                    if (
                        existing.presentationVersion !==
                            CURRENT_PRESENTATION_VERSION ||
                        !existing.presentation
                    ) {
                        existing.presentationVersion =
                            CURRENT_PRESENTATION_VERSION;
                        existing.presentation = normalized.meta;
                        await this.#atomicWriteManifest(
                            Array.from(manifest.values()),
                        );
                    }
                    return {
                        ...existing,
                        url: buildWebAppIconUrl(existing.id),
                    };
                }
            }

            const id = crypto.randomUUID();
            const ext = "webp";

            const fileName = `${id}.${ext}`;
            const relativePath = fileName;
            const fullPath = join(this.#storageDir, fileName);

            // Write image file
            await writeFile(fullPath, finalBytes);

            const record: IconRecord = {
                id,
                ownerUserId: userId,
                contentType: "image/webp",
                size: finalBytes.length,
                sha256,
                relativePath,
                createdAt: this.#now(),
                presentationVersion: CURRENT_PRESENTATION_VERSION,
                presentation: normalized.meta,
            };

            manifest.set(id, record);
            await this.#atomicWriteManifest(Array.from(manifest.values()));

            return {
                ...record,
                url: buildWebAppIconUrl(id),
            };
        });
    }

    async #ensureUpgradedLocked(
        record: IconRecord,
    ): Promise<{ bytes: Uint8Array; mutated: boolean }> {
        const fullPath = join(this.#storageDir, record.relativePath);
        const rawBuf = await readFile(fullPath);
        const rawBytes: Uint8Array = new Uint8Array(
            rawBuf.buffer,
            rawBuf.byteOffset,
            rawBuf.byteLength,
        );
        if (
            record.presentationVersion === CURRENT_PRESENTATION_VERSION &&
            record.presentation
        ) {
            return { bytes: rawBytes, mutated: false };
        }
        const normalized = await normalizeIcon(rawBytes, record.contentType);
        const nextRelativePath = `${record.id}.webp`;
        const nextFullPath = join(this.#storageDir, nextRelativePath);
        await writeFile(nextFullPath, normalized.bytes);
        const oldRelativePath = record.relativePath;
        record.relativePath = nextRelativePath;
        record.contentType = "image/webp";
        record.size = normalized.bytes.length;
        record.sha256 = await this.#computeSha256(normalized.bytes);
        record.presentationVersion = CURRENT_PRESENTATION_VERSION;
        record.presentation = normalized.meta;
        if (oldRelativePath !== nextRelativePath) {
            await rm(join(this.#storageDir, oldRelativePath), { force: true })
                .catch(() => {});
        }
        return { bytes: normalized.bytes, mutated: true };
    }

    /**
     * Gets icon binary by id.
     * Cache hits for current-version icons bypass the write lock for concurrent file reads.
     */
    async getIcon(
        id: string,
    ): Promise<{ record: IconRecord; bytes: Uint8Array } | null> {
        const cached = this.#manifestCache?.get(id);
        if (
            cached &&
            cached.presentationVersion === CURRENT_PRESENTATION_VERSION &&
            cached.presentation
        ) {
            const fullPath = join(this.#storageDir, cached.relativePath);
            try {
                const buf = await readFile(fullPath);
                const bytes = new Uint8Array(
                    buf.buffer,
                    buf.byteOffset,
                    buf.byteLength,
                );
                return { record: { ...cached }, bytes };
            } catch {
                return null;
            }
        }

        return await this.withLock(async () => {
            const manifest = await this.#readManifest();
            const record = manifest.get(id);
            if (!record) return null;

            try {
                const { bytes, mutated } = await this.#ensureUpgradedLocked(
                    record,
                );
                if (mutated) {
                    await this.#atomicWriteManifest([...manifest.values()]);
                }
                return { record: { ...record }, bytes };
            } catch {
                return null;
            }
        });
    }

    /**
     * Returns icon presentation metadata map for a list of icon asset IDs.
     * Cache hits for current-version records avoid disk I/O; legacy records are upgraded on demand.
     */
    async getPresentations(
        ids: readonly string[],
    ): Promise<Map<string, IconPresentationMeta>> {
        const result = new Map<string, IconPresentationMeta>();
        const uniqueIds = Array.from(
            new Set(ids.filter((id): id is string => Boolean(id))),
        );
        if (uniqueIds.length === 0) return result;

        const missingIds: string[] = [];
        if (this.#manifestCache) {
            for (const id of uniqueIds) {
                const cached = this.#manifestCache.get(id);
                if (!cached) continue;
                if (
                    cached.presentationVersion ===
                        CURRENT_PRESENTATION_VERSION &&
                    cached.presentation
                ) {
                    result.set(id, { ...cached.presentation });
                } else {
                    missingIds.push(id);
                }
            }
            if (missingIds.length === 0) return result;
        } else {
            missingIds.push(...uniqueIds);
        }

        await this.withLock(async () => {
            const manifest = await this.#readManifest();
            let mutated = false;
            for (const id of missingIds) {
                const record = manifest.get(id);
                if (!record) continue;
                try {
                    if (
                        record.presentationVersion !==
                            CURRENT_PRESENTATION_VERSION ||
                        !record.presentation
                    ) {
                        const upgraded = await this.#ensureUpgradedLocked(
                            record,
                        );
                        if (upgraded.mutated) mutated = true;
                    }
                    if (record.presentation) {
                        result.set(id, { ...record.presentation });
                    }
                } catch {
                    // Missing/corrupt icon asset should not break the apps list API.
                }
            }
            if (mutated) {
                await this.#atomicWriteManifest([...manifest.values()]);
            }
        });

        return result;
    }

    /**
     * Automatically fetches website icon following priority:
     * apple-touch-icon -> manifest icons -> link rel=icon -> favicon.ico
     */
    async fetchAndSaveFromWebsite(
        userId: string | null,
        targetUrl: string,
    ): Promise<IconRecord & { url: string; siteName: string | null }> {
        const validatedUrl = await validateUrlForSafeFetch(targetUrl);

        // Never follow unbounded redirects or buffer unbounded remote HTML.
        let html = "";
        let resolvedBaseUrl = validatedUrl.toString();
        try {
            const { bytes, finalUrl } = await fetchWithSafeLimit(
                validatedUrl.toString(),
                {
                    timeoutMs: 6000,
                    maxBytes: 512 * 1024,
                    accept: "text/html,application/xhtml+xml",
                },
            );
            html = new TextDecoder().decode(bytes);
            resolvedBaseUrl = finalUrl;
        } catch {
            // Fall back to /favicon.ico directly if HTML cannot be read.
        }

        const siteName = extractSiteNameFromHtml(html);
        const candidates = extractCandidateIconsFromHtml(
            html,
            resolvedBaseUrl,
        );

        let lastError: Error | null = null;
        for (const candidate of candidates) {
            try {
                if (candidate.type === "manifest") {
                    // Try parsing webmanifest
                    try {
                        const { bytes: manifestBytes } =
                            await fetchWithSafeLimit(candidate.url, {
                                timeoutMs: 5000,
                                maxBytes: 128 * 1024,
                                accept:
                                    "application/manifest+json,application/json",
                            });
                        const manifestJson: unknown = JSON.parse(
                            new TextDecoder().decode(manifestBytes),
                        );
                        if (
                            manifestJson && typeof manifestJson === "object" &&
                            "icons" in manifestJson &&
                            Array.isArray(manifestJson.icons)
                        ) {
                            const icons = manifestJson.icons.filter(
                                (
                                    icon,
                                ): icon is { src: string; sizes?: unknown } =>
                                    Boolean(icon) && typeof icon === "object" &&
                                    "src" in icon &&
                                    typeof icon.src === "string",
                            ).sort((a, b) =>
                                (Number.parseInt(String(b.sizes ?? "")) || 0) -
                                (Number.parseInt(String(a.sizes ?? "")) || 0)
                            );
                            for (const icon of icons) {
                                try {
                                    const iconAbs = new URL(
                                        icon.src,
                                        candidate.url,
                                    ).toString();
                                    const { bytes } = await fetchWithSafeLimit(
                                        iconAbs,
                                    );
                                    return {
                                        ...await this.saveIcon(userId, bytes),
                                        siteName,
                                    };
                                } catch {
                                    // A broken large candidate must not hide another manifest icon.
                                }
                            }
                        }
                    } catch {
                        continue;
                    }
                } else {
                    const { bytes } = await fetchWithSafeLimit(candidate.url);
                    return { ...await this.saveIcon(userId, bytes), siteName };
                }
            } catch (err) {
                lastError = err instanceof Error ? err : new Error(String(err));
                continue;
            }
        }

        throw lastError ?? new Error("未能抓取到有效的站点图标");
    }

    /**
     * Fetches an icon directly from an image URL and saves locally.
     */
    async fetchAndSaveFromUrl(
        userId: string | null,
        imageUrl: string,
    ): Promise<IconRecord & { url: string }> {
        const { bytes } = await fetchWithSafeLimit(imageUrl);
        return await this.saveIcon(userId, bytes);
    }
}
