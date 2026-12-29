import { AsyncLocalStorage } from "node:async_hooks";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isNotFoundError } from "@internal/fs/runtime.ts";
import { eq } from "drizzle-orm";
import type { DatabaseStore } from "../../db/database.ts";
import { preferences } from "../../db/schema.ts";
import { WALLPAPER_MAX_BYTES } from "@shared/contracts.ts";
import {
    DEFAULT_WALLPAPER_PRESENTATION,
    type WallpaperPresentation,
} from "@shared/wallpaper-presentation.ts";
import {
    normalizeWallpaperCompositions,
    parseWallpaperSource,
    type WallpaperComposition,
} from "@shared/wallpaper.ts";

export interface WallpaperRecord {
    id: string;
    userId: string;
    contentType: "image/png" | "image/jpeg" | "image/webp" | "image/avif";
    size: number;
    createdAt: number;
    focalX: number;
    focalY: number;
}

export type RasterValidationResult =
    | { valid: true; contentType: WallpaperRecord["contentType"] }
    | { valid: false; reason: string };

interface StagedWallpaper {
    id: string;
    original: string;
    staged: string;
    bytes: Uint8Array;
}

interface PrefsRollbackDelta {
    backgroundImage?: string;
    darkBackgroundImage?: string;
    compositions: Record<string, WallpaperComposition>;
    presentations: Record<string, WallpaperPresentation>;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIG = [0xff, 0xd8, 0xff] as const;
const RIFF_SIG = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_SIG = [0x57, 0x45, 0x42, 0x50] as const;
const FTYP_SIG = [0x66, 0x74, 0x79, 0x70] as const;

function hasBytes(
    bytes: Uint8Array,
    offset: number,
    sig: readonly number[],
): boolean {
    for (let i = 0; i < sig.length; i++) {
        if (bytes[offset + i] !== sig[i]) return false;
    }
    return true;
}

/**
 * Validates magic bytes for PNG, JPEG, WebP, AVIF.
 * Explicitly rejects SVG (text-based XML/SVG) and anything else.
 */
export function validateRasterMagicBytes(
    bytes: Uint8Array,
): RasterValidationResult {
    if (bytes.length < 12) {
        return { valid: false, reason: "文件内容过短，不是有效的图片" };
    }
    if (hasBytes(bytes, 0, PNG_SIG)) {
        return { valid: true, contentType: "image/png" };
    }
    if (hasBytes(bytes, 0, JPEG_SIG)) {
        return { valid: true, contentType: "image/jpeg" };
    }
    if (hasBytes(bytes, 0, RIFF_SIG) && hasBytes(bytes, 8, WEBP_SIG)) {
        return { valid: true, contentType: "image/webp" };
    }

    // AVIF: ISOBMFF box with ftyp compatible brand avif / avis
    if (hasBytes(bytes, 4, FTYP_SIG)) {
        const majorBrand = String.fromCharCode(...bytes.slice(8, 12));
        if (majorBrand === "avif" || majorBrand === "avis") {
            return { valid: true, contentType: "image/avif" };
        }
        const boxLength = (bytes[0] << 24) | (bytes[1] << 16) |
            (bytes[2] << 8) | bytes[3];
        const end = Math.min(boxLength, bytes.length, 64);
        for (let i = 16; i + 4 <= end; i += 4) {
            const brand = String.fromCharCode(...bytes.slice(i, i + 4));
            if (brand === "avif" || brand === "avis") {
                return { valid: true, contentType: "image/avif" };
            }
        }
    }

    const headerStr = new TextDecoder().decode(bytes.slice(0, 100)).trim()
        .toLowerCase();
    if (
        headerStr.includes("<svg") ||
        headerStr.includes("<?xml") ||
        headerStr.includes("<!doctype html") ||
        headerStr.includes("<html")
    ) {
        return {
            valid: false,
            reason: "不支持 SVG 格式，请上传 PNG、JPEG、WebP 或 AVIF 图片",
        };
    }

    return {
        valid: false,
        reason: "不支持的图片格式，请上传 PNG、JPEG、WebP 或 AVIF 图片",
    };
}

const ALLOWED_CONTENT_TYPES: Record<string, true> = {
    "image/png": true,
    "image/jpeg": true,
    "image/webp": true,
    "image/avif": true,
};

const UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseFocalField(value: unknown): number | null {
    if (value === undefined || value === null) return 0.5;
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    if (value < 0 || value > 1) return null;
    return value;
}

function clampFocal(value: number | undefined): number {
    return typeof value === "number" && Number.isFinite(value)
        ? Math.max(0, Math.min(1, value))
        : 0.5;
}

function isPositiveSafeInt(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) &&
        value > 0;
}

export function validateWallpaperRecord(raw: unknown): WallpaperRecord | null {
    if (typeof raw !== "object" || raw === null) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.id !== "string" || !UUID_REGEX.test(r.id)) return null;
    if (typeof r.userId !== "string" || r.userId.trim() === "") return null;
    if (
        typeof r.contentType !== "string" ||
        !ALLOWED_CONTENT_TYPES[r.contentType]
    ) return null;
    if (!isPositiveSafeInt(r.size) || !isPositiveSafeInt(r.createdAt)) {
        return null;
    }
    const focalX = parseFocalField(r.focalX);
    const focalY = parseFocalField(r.focalY);
    if (focalX === null || focalY === null) return null;

    return {
        id: r.id,
        userId: r.userId,
        contentType: r.contentType as WallpaperRecord["contentType"],
        size: r.size,
        createdAt: r.createdAt,
        focalX,
        focalY,
    };
}

/**
 * Manifest parsing error when manifest.json exists but contains invalid data.
 * Must fail closed rather than wiping existing data.
 */
export class ManifestCorruptionError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ManifestCorruptionError";
    }
}

async function removeWallpaperFile(path: string): Promise<void> {
    try {
        await rm(path);
    } catch (error) {
        if (!isNotFoundError(error)) throw error;
    }
}

async function restoreStagedWallpaper(
    payload: { original: string; staged: string; bytes: Uint8Array },
): Promise<void> {
    try {
        await rename(payload.staged, payload.original);
    } catch (error) {
        if (!isNotFoundError(error)) throw error;
        await writeFile(payload.original, payload.bytes);
    }
}

async function rollbackWallpaperMutation(
    error: unknown,
    steps: Array<() => Promise<unknown>>,
): Promise<never> {
    const failures: unknown[] = [];
    for (const step of steps) {
        try {
            await step();
        } catch (failure) {
            failures.push(failure);
        }
    }
    if (failures.length) {
        throw new AggregateError(
            [error, ...failures],
            "Wallpaper mutation failed and rollback was incomplete; staged payloads are retained",
        );
    }
    throw error;
}

function parseJsonRecord<T>(
    raw: string | null,
    normalize?: (parsed: unknown) => Record<string, T>,
): Record<string, T> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return normalize ? normalize(parsed) : (parsed as Record<string, T>);
    } catch {
        return {};
    }
}

function matchesCanonicalTarget(
    value: string | null,
    targets: ReadonlySet<string>,
): boolean {
    if (!value) return false;
    const source = parseWallpaperSource(value);
    if (source?.type === "uploaded" && targets.has(source.value)) {
        return true;
    }
    return targets.has(value.trim().toLowerCase());
}

function pruneMatchingKeys<T>(
    map: Record<string, T>,
    targets: ReadonlySet<string>,
    removed?: Record<string, T>,
): boolean {
    let changed = false;
    for (const key of Object.keys(map)) {
        if (matchesCanonicalTarget(key, targets)) {
            if (removed) removed[key] = map[key];
            delete map[key];
            changed = true;
        }
    }
    return changed;
}

export const MAX_USER_WALLPAPERS = 5;

export class WallpaperService {
    readonly #storageDir: string;
    readonly #manifestPath: string;
    readonly #maxUserWallpapers: number;
    readonly #now: () => number;
    #store?: DatabaseStore;
    readonly #lockDepth = new AsyncLocalStorage<boolean>();
    #lockTail: Promise<void> = Promise.resolve();
    #manifestCache: Map<string, WallpaperRecord> | null = null;

    constructor(
        storageDir?: string,
        maxUserWallpapers = MAX_USER_WALLPAPERS,
        now: () => number = () => Date.now(),
        store?: DatabaseStore,
    ) {
        this.#store = store;
        if (storageDir) {
            this.#storageDir = storageDir;
        } else {
            const dbPath = process.env.DATABASE_PATH ??
                "./data/searcher.sqlite";
            this.#storageDir = dbPath === ":memory:"
                ? "./data/wallpapers"
                : join(dirname(dbPath), "wallpapers");
        }
        this.#manifestPath = join(this.#storageDir, "manifest.json");
        this.#maxUserWallpapers = maxUserWallpapers;
        this.#now = now;
    }

    get storageDir(): string {
        return this.#storageDir;
    }

    setStore(store: DatabaseStore): void {
        this.#store = store;
    }

    get store(): DatabaseStore | undefined {
        return this.#store;
    }

    invalidateCache(): void {
        this.#manifestCache = null;
    }

    /**
     * Internal mutex using Promise.withResolvers to serialize operations on this instance and prevent concurrent races.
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

    /**
     * Reads and parses manifest.json from disk.
     * If not found, initializes empty file.
     * If malformed JSON or invalid schema, throws ManifestCorruptionError (fail closed).
     */
    async #readManifest(): Promise<Map<string, WallpaperRecord>> {
        await mkdir(this.#storageDir, { recursive: true });

        let content: string;
        try {
            content = await readFile(this.#manifestPath, "utf8");
        } catch (e) {
            if (isNotFoundError(e)) {
                await this.#atomicWriteManifest([]);
                return new Map<string, WallpaperRecord>();
            }
            throw e;
        }

        let parsed: unknown;
        try {
            parsed = JSON.parse(content);
        } catch {
            throw new ManifestCorruptionError(
                "壁纸清单文件损坏或格式无效，拒绝静默覆盖",
            );
        }

        if (!Array.isArray(parsed)) {
            throw new ManifestCorruptionError(
                "壁纸清单格式非法：预期为数组，拒绝静默覆盖",
            );
        }

        const map = new Map<string, WallpaperRecord>();
        for (const item of parsed) {
            const record = validateWallpaperRecord(item);
            if (!record) {
                throw new ManifestCorruptionError(
                    "壁纸清单包含非法记录或字段缺失，拒绝静默覆盖",
                );
            }
            map.set(record.id, record);
        }

        this.#manifestCache = new Map(
            Array.from(map.entries(), ([k, v]) => [k, { ...v }]),
        );
        return map;
    }

    async #getManifestCached(): Promise<Map<string, WallpaperRecord>> {
        if (this.#manifestCache) {
            return this.#manifestCache;
        }
        return await this.withLock(async () => {
            if (this.#manifestCache) {
                return this.#manifestCache;
            }
            return await this.#readManifest();
        });
    }

    async #atomicWriteManifest(records: WallpaperRecord[]): Promise<void> {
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

    async #stageDeletion(id: string): Promise<StagedWallpaper> {
        const original = join(this.#storageDir, `${id}.bin`);
        const staged = `${original}.deleting`;
        const buf = await readFile(original);
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        await rename(original, staged);
        return { id, original, staged, bytes };
    }

    async #clearWallpaperRefs(
        userId: string,
        canonicalTargets: ReadonlySet<string>,
    ): Promise<PrefsRollbackDelta | null> {
        if (!this.#store || canonicalTargets.size === 0) return null;
        let delta: PrefsRollbackDelta | null = null;
        await this.#store.run(async (db) => {
            const [row] = await db.select({
                backgroundImage: preferences.backgroundImage,
                darkBackgroundImage: preferences.darkBackgroundImage,
                wallpaperCompositions: preferences.wallpaperCompositions,
                wallpaperPresentations: preferences.wallpaperPresentations,
            })
                .from(preferences)
                .where(eq(preferences.userId, userId))
                .limit(1)
                .all();
            if (!row) return;

            let needsUpdate = false;
            let newBg = row.backgroundImage;
            let newDarkBg = row.darkBackgroundImage;
            const nextDelta: PrefsRollbackDelta = {
                compositions: {},
                presentations: {},
            };
            if (matchesCanonicalTarget(newBg, canonicalTargets)) {
                nextDelta.backgroundImage = newBg!;
                newBg = null;
                needsUpdate = true;
            }
            if (matchesCanonicalTarget(newDarkBg, canonicalTargets)) {
                nextDelta.darkBackgroundImage = newDarkBg!;
                newDarkBg = null;
                needsUpdate = true;
            }

            const comps = parseJsonRecord<WallpaperComposition>(
                row.wallpaperCompositions,
                normalizeWallpaperCompositions,
            );
            if (
                pruneMatchingKeys(
                    comps,
                    canonicalTargets,
                    nextDelta.compositions,
                )
            ) {
                needsUpdate = true;
            }
            const presentations = parseJsonRecord<WallpaperPresentation>(
                row.wallpaperPresentations,
            );
            if (
                pruneMatchingKeys(
                    presentations,
                    canonicalTargets,
                    nextDelta.presentations,
                )
            ) {
                needsUpdate = true;
            }

            if (needsUpdate) {
                delta = nextDelta;
                await db.update(preferences)
                    .set({
                        backgroundImage: newBg,
                        darkBackgroundImage: newDarkBg,
                        wallpaperCompositions: JSON.stringify(comps),
                        wallpaperPresentations: JSON.stringify(presentations),
                    })
                    .where(eq(preferences.userId, userId))
                    .run();
            }
        });
        return delta;
    }

    async #restorePreferences(
        userId: string,
        delta: PrefsRollbackDelta | null,
    ): Promise<void> {
        if (!delta || !this.#store) return;
        await this.#store.run(async (db) => {
            const [row] = await db.select({
                backgroundImage: preferences.backgroundImage,
                darkBackgroundImage: preferences.darkBackgroundImage,
                wallpaperCompositions: preferences.wallpaperCompositions,
                wallpaperPresentations: preferences.wallpaperPresentations,
            })
                .from(preferences)
                .where(eq(preferences.userId, userId))
                .limit(1)
                .all();
            if (!row) return;

            let changed = false;
            const patch: Partial<typeof preferences.$inferInsert> = {};

            if (
                row.backgroundImage === null &&
                delta.backgroundImage !== undefined
            ) {
                patch.backgroundImage = delta.backgroundImage;
                changed = true;
            }
            if (
                row.darkBackgroundImage === null &&
                delta.darkBackgroundImage !== undefined
            ) {
                patch.darkBackgroundImage = delta.darkBackgroundImage;
                changed = true;
            }

            const comps = parseJsonRecord<WallpaperComposition>(
                row.wallpaperCompositions,
                normalizeWallpaperCompositions,
            );
            let compsChanged = false;
            for (const [key, value] of Object.entries(delta.compositions)) {
                if (!(key in comps)) {
                    comps[key] = value;
                    compsChanged = true;
                }
            }
            if (compsChanged) {
                patch.wallpaperCompositions = JSON.stringify(comps);
                changed = true;
            }

            const presentations = parseJsonRecord<WallpaperPresentation>(
                row.wallpaperPresentations,
            );
            let presentationsChanged = false;
            for (const [key, value] of Object.entries(delta.presentations)) {
                if (!(key in presentations)) {
                    presentations[key] = value;
                    presentationsChanged = true;
                }
            }
            if (presentationsChanged) {
                patch.wallpaperPresentations = JSON.stringify(presentations);
                changed = true;
            }

            if (changed) {
                await db.update(preferences)
                    .set(patch)
                    .where(eq(preferences.userId, userId))
                    .run();
            }
        });
    }

    /**
     * Saves wallpaper for a user.
     * - Validates raster format & 5 MiB size limit.
     * - Enforces user quota (max wallpapers), evicting oldest after successful manifest commit.
     * - Cleans up written payload file if manifest commit fails.
     */
    async saveWallpaper(
        userId: string,
        bytes: Uint8Array,
        focal?: { focalX?: number; focalY?: number },
    ): Promise<{ id: string; url: string; record: WallpaperRecord }> {
        const validation = validateRasterMagicBytes(bytes);
        if (!validation.valid) {
            throw new Error(validation.reason);
        }
        if (bytes.length > WALLPAPER_MAX_BYTES) {
            throw new Error("壁纸文件大小不能超过 5 MB");
        }
        const focalX = clampFocal(focal?.focalX);
        const focalY = clampFocal(focal?.focalY);

        return await this.withLock(async () => {
            const manifest = await this.#readManifest();

            // Plan quota eviction strictly keeping the most recent (maxUserWallpapers - 1)
            const userRecords: WallpaperRecord[] = [];
            const otherRecords: WallpaperRecord[] = [];
            for (const r of manifest.values()) {
                (r.userId === userId ? userRecords : otherRecords).push(r);
            }
            userRecords.sort((a, b) => a.createdAt - b.createdAt);

            const toEvict: WallpaperRecord[] = [];
            while (userRecords.length >= this.#maxUserWallpapers) {
                const evicted = userRecords.shift();
                if (evicted) toEvict.push(evicted);
            }

            const id = crypto.randomUUID();
            const filePath = join(this.#storageDir, `${id}.bin`);
            const tempFilePath = `${filePath}.tmp`;

            // Step A: Write new payload to temp file and install live .bin BEFORE manifest references it
            await writeFile(tempFilePath, bytes);
            try {
                await rename(tempFilePath, filePath);
            } catch (renameErr) {
                return await rollbackWallpaperMutation(renameErr, [
                    () => removeWallpaperFile(tempFilePath),
                ]);
            }

            // Step B: Clear DB references & compositions for evicted items
            let dbRollbackDelta: PrefsRollbackDelta | null = null;
            if (toEvict.length > 0) {
                try {
                    const targets = new Set(
                        toEvict.map((e) =>
                            `/api/wallpaper/${e.id.toLowerCase()}`
                        ),
                    );
                    dbRollbackDelta = await this.#clearWallpaperRefs(
                        userId,
                        targets,
                    );
                } catch (dbErr) {
                    return await rollbackWallpaperMutation(dbErr, [
                        () => removeWallpaperFile(filePath),
                    ]);
                }
            }

            const record: WallpaperRecord = {
                id,
                userId,
                contentType: validation.contentType,
                size: bytes.length,
                createdAt: this.#now(),
                focalX,
                focalY,
            };
            userRecords.push(record);

            // Step C: Commit manifest atomically (new .bin is on disk; evicted IDs leave cache now)
            const restoreManifest = () =>
                this.#atomicWriteManifest(Array.from(manifest.values()));
            const restoreDb = () =>
                this.#restorePreferences(userId, dbRollbackDelta);

            try {
                await this.#atomicWriteManifest([
                    ...otherRecords,
                    ...userRecords,
                ]);
            } catch (manifestError) {
                return await rollbackWallpaperMutation(manifestError, [
                    restoreDb,
                    () => removeWallpaperFile(filePath),
                ]);
            }

            // Step D: Stage all evicted payloads (.bin -> .deleting) then unlink
            const evictedPayloads: StagedWallpaper[] = [];
            const restoreEvictedSteps = () =>
                evictedPayloads.map((item) => () =>
                    restoreStagedWallpaper(item)
                );
            try {
                for (const evicted of toEvict) {
                    evictedPayloads.push(await this.#stageDeletion(evicted.id));
                }
                for (const item of evictedPayloads) {
                    await rm(item.staged);
                }
            } catch (evictErr) {
                return await rollbackWallpaperMutation(evictErr, [
                    ...restoreEvictedSteps(),
                    restoreManifest,
                    restoreDb,
                    () => removeWallpaperFile(filePath),
                ]);
            }

            return { id, url: `/api/wallpaper/${id}`, record };
        });
    }

    /**
     * Retrieves wallpaper metadata by ID and verifies owner using the cached manifest.
     */
    async getWallpaperMeta(
        id: string,
        userId: string,
    ): Promise<WallpaperRecord | null> {
        if (!UUID_REGEX.test(id)) return null;
        const manifest = await this.#getManifestCached();
        const record = manifest.get(id);
        return record && record.userId === userId ? { ...record } : null;
    }

    /**
     * Reads wallpaper binary bytes from disk by ID.
     */
    async readWallpaperBytes(id: string): Promise<Uint8Array | null> {
        if (!UUID_REGEX.test(id)) return null;
        const filePath = join(this.#storageDir, `${id}.bin`);
        try {
            const buf = await readFile(filePath);
            return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        } catch (e) {
            if (isNotFoundError(e)) return null;
            throw e;
        }
    }

    /**
     * Retrieves wallpaper by ID and verifies owner.
     * Prevents cross-user reads and path traversal.
     */
    async getWallpaper(
        id: string,
        userId: string,
    ): Promise<{ record: WallpaperRecord; bytes: Uint8Array } | null> {
        const record = await this.getWallpaperMeta(id, userId);
        if (!record) return null;
        const bytes = await this.readWallpaperBytes(id);
        return bytes ? { record, bytes } : null;
    }

    /**
     * Deletes a wallpaper explicitly owned by the user.
     */
    async deleteWallpaper(id: string, userId: string): Promise<boolean> {
        if (!UUID_REGEX.test(id)) return false;

        return await this.withLock(async () => {
            const manifest = await this.#readManifest();
            const record = manifest.get(id);
            if (!record || record.userId !== userId) return false;

            // Step A: Clear DB references & compositions
            const dbRollbackDelta = await this.#clearWallpaperRefs(
                userId,
                new Set([`/api/wallpaper/${id.toLowerCase()}`]),
            );
            const restoreDb = () =>
                this.#restorePreferences(userId, dbRollbackDelta);

            // Step B: Commit manifest removing record BEFORE moving .bin so lockless reads never 404 mid-swap
            manifest.delete(id);
            try {
                await this.#atomicWriteManifest(Array.from(manifest.values()));
            } catch (manifestError) {
                return await rollbackWallpaperMutation(manifestError, [
                    restoreDb,
                ]);
            }

            const restoreManifest = () => {
                manifest.set(id, record);
                return this.#atomicWriteManifest(Array.from(manifest.values()));
            };

            // Step C: Stage payload by renaming .bin -> .deleting
            let staged: StagedWallpaper;
            try {
                staged = await this.#stageDeletion(id);
            } catch (stageErr) {
                return await rollbackWallpaperMutation(stageErr, [
                    restoreManifest,
                    restoreDb,
                ]);
            }

            // Step D: Unlink staged payload with full failure rollback
            try {
                await rm(staged.staged);
            } catch (unlinkErr) {
                return await rollbackWallpaperMutation(unlinkErr, [
                    () => restoreStagedWallpaper(staged),
                    restoreManifest,
                    restoreDb,
                ]);
            }

            return true;
        });
    }

    /**
     * Updates focal point composition of an asset record.
     */
    async updateWallpaperComposition(
        id: string,
        userId: string,
        focal: { focalX?: number; focalY?: number },
    ): Promise<WallpaperRecord | null> {
        if (!UUID_REGEX.test(id)) return null;

        return await this.withLock(async () => {
            const manifest = await this.#readManifest();
            const record = manifest.get(id);
            if (!record || record.userId !== userId) return null;

            const oldFocalX = record.focalX;
            const oldFocalY = record.focalY;
            if (focal.focalX !== undefined) {
                record.focalX = Math.max(0, Math.min(1, focal.focalX));
            }
            if (focal.focalY !== undefined) {
                record.focalY = Math.max(0, Math.min(1, focal.focalY));
            }

            await this.#atomicWriteManifest(Array.from(manifest.values()));

            if (this.#store) {
                try {
                    await this.#store.run(async (db) => {
                        const [row] = await db.select({
                            wallpaperCompositions:
                                preferences.wallpaperCompositions,
                            wallpaperPresentations:
                                preferences.wallpaperPresentations,
                        })
                            .from(preferences)
                            .where(eq(preferences.userId, userId))
                            .limit(1)
                            .all();
                        if (!row) return;

                        const targetKey = `/api/wallpaper/${id.toLowerCase()}`;
                        const composition = {
                            focalX: record.focalX,
                            focalY: record.focalY,
                        };
                        const comps = parseJsonRecord<WallpaperComposition>(
                            row.wallpaperCompositions,
                            normalizeWallpaperCompositions,
                        );
                        comps[targetKey] = composition;

                        const presentations = parseJsonRecord<
                            WallpaperPresentation
                        >(row.wallpaperPresentations);
                        presentations[targetKey] = presentations[targetKey]
                            ? { ...presentations[targetKey], composition }
                            : {
                                ...DEFAULT_WALLPAPER_PRESENTATION,
                                composition,
                            };

                        await db.update(preferences)
                            .set({
                                wallpaperCompositions: JSON.stringify(comps),
                                wallpaperPresentations: JSON.stringify(
                                    presentations,
                                ),
                            })
                            .where(eq(preferences.userId, userId))
                            .run();
                    });
                } catch (dbErr) {
                    record.focalX = oldFocalX;
                    record.focalY = oldFocalY;
                    await this.#atomicWriteManifest(
                        Array.from(manifest.values()),
                    ).catch((rollErr) => {
                        throw new AggregateError(
                            [dbErr, rollErr],
                            "Failed to rollback manifest after DB preferences sync failure",
                        );
                    });
                    throw dbErr;
                }
            }

            return record;
        });
    }

    /**
     * Lists wallpapers belonging to a user (newest first).
     */
    async listUserWallpapers(userId: string): Promise<WallpaperRecord[]> {
        const manifest = await this.#getManifestCached();
        const userList: WallpaperRecord[] = [];
        for (const r of manifest.values()) {
            if (r.userId === userId) userList.push({ ...r });
        }
        // Manifest insertion order breaks timestamp ties in favor of later uploads.
        return userList.sort((a, b) => a.createdAt - b.createdAt).reverse();
    }
}
