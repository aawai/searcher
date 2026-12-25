import { Buffer } from "node:buffer";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { and, eq } from "drizzle-orm";
import {
    AVATAR_DISPLAY_SIZE,
    AVATAR_MAX_INPUT_PIXELS,
    AVATAR_UPLOAD_MAX_BYTES,
    AVATAR_UPLOAD_MAX_MIB,
    type AvatarCrop,
    avatarDisplayUrl,
    type AvatarMetaDto,
    type AvatarOriginalMimeType,
    avatarOriginalUrl,
    computePixelCropRect,
    normalizeAvatarCrop,
} from "@shared/avatar.ts";
import type { DatabaseStore } from "../../db/database.ts";
import { userAvatars } from "../../db/schema.ts";
import {
    AvatarAssetStore,
    computeSha256Hex,
} from "../../internal/storage/binary-asset-store.ts";
import { validateRasterMagicBytes } from "../wallpaper/service.ts";

export class AvatarValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AvatarValidationError";
    }
}

export class AvatarNotFoundError extends Error {
    constructor(message = "头像不存在") {
        super(message);
        this.name = "AvatarNotFoundError";
    }
}

const META_COLUMNS = {
    avatarId: userAvatars.avatarId,
    originalMimeType: userAvatars.originalMimeType,
    originalWidth: userAvatars.originalWidth,
    originalHeight: userAvatars.originalHeight,
    displaySize: userAvatars.displaySize,
    cropX: userAvatars.cropX,
    cropY: userAvatars.cropY,
    cropSize: userAvatars.cropSize,
    updatedAt: userAvatars.updatedAt,
};

function toUint8Array(data: Buffer): Uint8Array<ArrayBuffer> {
    if (data.buffer instanceof ArrayBuffer) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    return new Uint8Array(data);
}

function defaultAvatarAssetStore(store: DatabaseStore): AvatarAssetStore {
    return store.storagePath === ":memory:"
        ? new AvatarAssetStore(":memory:")
        : new AvatarAssetStore(join(dirname(store.storagePath), "avatars"));
}

function matchesIfNoneMatch(
    header: string | undefined,
    etag: string,
): boolean {
    if (!header) return false;
    return header.split(",").some((part) => {
        const candidate = part.trim();
        return candidate === "*" || candidate === etag ||
            candidate === `W/${etag}`;
    });
}

async function removeAvatarRefs(
    store: AvatarAssetStore,
    refs: Array<string | null | undefined>,
): Promise<void> {
    const unique = Array.from(
        new Set(refs.filter((ref): ref is string => Boolean(ref))),
    );
    await Promise.all(unique.map((ref) => store.remove(ref).catch(() => {})));
}

export type AvatarReadResult =
    | {
        notModified: true;
        etag: string;
    }
    | {
        notModified: false;
        bytes: Uint8Array<ArrayBuffer>;
        contentType: string;
        etag: string;
    };

export interface RenderedAvatarResult {
    originalMimeType: AvatarOriginalMimeType;
    originalWidth: number;
    originalHeight: number;
    displayBuffer: Buffer;
    displayMimeType: "image/webp";
    crop: AvatarCrop;
}

/**
 * Validates raster image bytes, auto-orients EXIF once, extracts the requested
 * square crop, and renders a 256×256 WebP display avatar.
 */
export async function renderAvatarFromOriginal(
    originalBytes: Uint8Array,
    cropInput?: Partial<AvatarCrop> | null,
): Promise<RenderedAvatarResult> {
    if (!(originalBytes instanceof Uint8Array) || originalBytes.length < 1) {
        throw new AvatarValidationError("无效的头像文件内容");
    }
    if (originalBytes.length > AVATAR_UPLOAD_MAX_BYTES) {
        throw new AvatarValidationError(
            `头像图片大小不能超过 ${AVATAR_UPLOAD_MAX_MIB} MiB`,
        );
    }

    const raster = validateRasterMagicBytes(originalBytes);
    if (!raster.valid) throw new AvatarValidationError(raster.reason);

    let oriented: {
        data: Buffer;
        info: { width: number; height: number; channels: 1 | 2 | 3 | 4 };
    };
    try {
        oriented = await sharp(originalBytes, {
            limitInputPixels: AVATAR_MAX_INPUT_PIXELS,
        })
            .rotate()
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
    } catch {
        throw new AvatarValidationError(
            "无法解析图片文件，请上传有效的 PNG、JPEG、WebP 或 AVIF 图片",
        );
    }

    const { width, height, channels } = oriented.info;
    if (width < 1 || height < 1) {
        throw new AvatarValidationError("图片尺寸无效");
    }

    const crop = normalizeAvatarCrop(cropInput, width, height);
    const rect = computePixelCropRect(crop, width, height);

    const displayBuffer = await sharp(oriented.data, {
        raw: { width, height, channels },
    })
        .extract(rect)
        .resize(AVATAR_DISPLAY_SIZE, AVATAR_DISPLAY_SIZE, {
            fit: "cover",
            kernel: "lanczos3",
        })
        .webp({ quality: 86 })
        .toBuffer();

    return {
        originalMimeType: raster.contentType,
        originalWidth: width,
        originalHeight: height,
        displayBuffer,
        displayMimeType: "image/webp",
        crop,
    };
}

function toMetaDto(row: {
    avatarId: string;
    originalMimeType: AvatarOriginalMimeType;
    originalWidth: number;
    originalHeight: number;
    displaySize: number;
    cropX: number;
    cropY: number;
    cropSize: number;
    updatedAt: number;
}): AvatarMetaDto {
    return {
        avatarId: row.avatarId,
        avatarUrl: avatarDisplayUrl(row.avatarId),
        originalUrl: avatarOriginalUrl(row.avatarId),
        originalMimeType: row.originalMimeType,
        originalWidth: row.originalWidth,
        originalHeight: row.originalHeight,
        displaySize: row.displaySize,
        crop: { x: row.cropX, y: row.cropY, size: row.cropSize },
        updatedAt: row.updatedAt,
    };
}

export class AvatarService {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #avatarAssets: AvatarAssetStore;

    constructor(
        store: DatabaseStore,
        now: () => number = () => Date.now(),
        avatarAssets?: AvatarAssetStore,
    ) {
        this.#store = store;
        this.#now = now;
        this.#avatarAssets = avatarAssets ?? defaultAvatarAssetStore(store);
    }

    async getMeta(userId: string): Promise<AvatarMetaDto | null> {
        return await this.#store.read(async (db) => {
            const [row] = await db
                .select(META_COLUMNS)
                .from(userAvatars)
                .where(eq(userAvatars.userId, userId))
                .limit(1)
                .all();
            return row ? toMetaDto(row) : null;
        });
    }

    async upload(
        userId: string,
        bytes: Uint8Array,
        cropInput?: Partial<AvatarCrop> | null,
    ): Promise<AvatarMetaDto> {
        const rendered = await renderAvatarFromOriginal(bytes, cropInput);
        const avatarId = crypto.randomUUID();
        const [originalSha256, displaySha256] = await Promise.all([
            computeSha256Hex(bytes),
            computeSha256Hex(rendered.displayBuffer),
        ]);

        let originalStorageRef: string | undefined;
        let displayStorageRef: string | undefined;
        try {
            originalStorageRef = await this.#avatarAssets.write(
                `${avatarId}-orig`,
                bytes,
            );
            displayStorageRef = await this.#avatarAssets.write(
                `${avatarId}-disp`,
                rendered.displayBuffer,
            );
        } catch (error) {
            await removeAvatarRefs(this.#avatarAssets, [
                originalStorageRef,
                displayStorageRef,
            ]);
            throw error;
        }

        const payload = {
            avatarId,
            originalMimeType: rendered.originalMimeType,
            originalByteSize: bytes.length,
            originalWidth: rendered.originalWidth,
            originalHeight: rendered.originalHeight,
            originalStorageRef,
            originalSha256,
            originalData: null,
            displayMimeType: rendered.displayMimeType,
            displayByteSize: rendered.displayBuffer.length,
            displaySize: AVATAR_DISPLAY_SIZE,
            displayStorageRef,
            displaySha256,
            displayData: null,
            cropX: rendered.crop.x,
            cropY: rendered.crop.y,
            cropSize: rendered.crop.size,
            updatedAt: this.#now(),
        };

        let prevRefs: Array<string | null> = [];
        try {
            prevRefs = await this.#store.run(async (db) => {
                const [prev] = await db
                    .select({
                        originalStorageRef: userAvatars.originalStorageRef,
                        displayStorageRef: userAvatars.displayStorageRef,
                    })
                    .from(userAvatars)
                    .where(eq(userAvatars.userId, userId))
                    .limit(1)
                    .all();
                await db
                    .insert(userAvatars)
                    .values({ userId, ...payload })
                    .onConflictDoUpdate({
                        target: userAvatars.userId,
                        set: payload,
                    })
                    .run();
                return prev
                    ? [prev.originalStorageRef, prev.displayStorageRef]
                    : [];
            });
        } catch (error) {
            await removeAvatarRefs(this.#avatarAssets, [
                originalStorageRef,
                displayStorageRef,
            ]);
            throw error;
        }

        await removeAvatarRefs(
            this.#avatarAssets,
            prevRefs.filter((ref) =>
                ref !== originalStorageRef && ref !== displayStorageRef
            ),
        );

        return toMetaDto(payload);
    }

    async recrop(
        userId: string,
        cropInput: AvatarCrop,
    ): Promise<AvatarMetaDto> {
        const existing = await this.#store.read(async (db) => {
            const [row] = await db
                .select({
                    avatarId: userAvatars.avatarId,
                    originalStorageRef: userAvatars.originalStorageRef,
                    originalSha256: userAvatars.originalSha256,
                    displayStorageRef: userAvatars.displayStorageRef,
                })
                .from(userAvatars)
                .where(eq(userAvatars.userId, userId))
                .limit(1)
                .all();
            return row ?? null;
        });

        if (!existing) {
            throw new AvatarNotFoundError("尚未上传头像，无法重新裁剪");
        }

        let originalBytes: Uint8Array<ArrayBuffer> | null = null;
        if (existing.originalStorageRef) {
            originalBytes = await this.#avatarAssets.readBytes(
                existing.originalStorageRef,
            );
        } else {
            const legacy = await this.#store.read(async (db) => {
                const [row] = await db
                    .select({ originalData: userAvatars.originalData })
                    .from(userAvatars)
                    .where(and(
                        eq(userAvatars.userId, userId),
                        eq(userAvatars.avatarId, existing.avatarId),
                    ))
                    .limit(1)
                    .all();
                return row ?? null;
            });
            if (legacy?.originalData) {
                originalBytes = toUint8Array(legacy.originalData);
            }
        }

        if (!originalBytes) {
            throw new AvatarNotFoundError("头像原图不存在，请重新上传");
        }

        const rendered = await renderAvatarFromOriginal(
            originalBytes,
            cropInput,
        );
        const newAvatarId = crypto.randomUUID();
        const displaySha256 = await computeSha256Hex(rendered.displayBuffer);
        const originalSha256 = existing.originalSha256 ??
            await computeSha256Hex(originalBytes);

        const newlyWrittenRefs: string[] = [];
        let displayStorageRef: string;
        let originalStorageRef = existing.originalStorageRef;
        try {
            if (!originalStorageRef) {
                originalStorageRef = await this.#avatarAssets.write(
                    `${newAvatarId}-orig`,
                    originalBytes,
                );
                newlyWrittenRefs.push(originalStorageRef);
            }
            displayStorageRef = await this.#avatarAssets.write(
                `${newAvatarId}-disp`,
                rendered.displayBuffer,
            );
            newlyWrittenRefs.push(displayStorageRef);
        } catch (error) {
            await removeAvatarRefs(this.#avatarAssets, newlyWrittenRefs);
            throw error;
        }

        let updated: Parameters<typeof toMetaDto>[0] | null = null;
        try {
            updated = await this.#store.run(async (db) => {
                const [row] = await db
                    .update(userAvatars)
                    .set({
                        avatarId: newAvatarId,
                        originalStorageRef,
                        originalSha256,
                        originalData: null,
                        displayMimeType: rendered.displayMimeType,
                        displayByteSize: rendered.displayBuffer.length,
                        displaySize: AVATAR_DISPLAY_SIZE,
                        displayStorageRef,
                        displaySha256,
                        displayData: null,
                        cropX: rendered.crop.x,
                        cropY: rendered.crop.y,
                        cropSize: rendered.crop.size,
                        updatedAt: this.#now(),
                    })
                    .where(and(
                        eq(userAvatars.userId, userId),
                        eq(userAvatars.avatarId, existing.avatarId),
                    ))
                    .returning(META_COLUMNS)
                    .all();
                return row ?? null;
            });
        } catch (error) {
            await removeAvatarRefs(this.#avatarAssets, newlyWrittenRefs);
            throw error;
        }

        if (!updated) {
            await removeAvatarRefs(this.#avatarAssets, newlyWrittenRefs);
            throw new AvatarNotFoundError();
        }

        if (
            existing.displayStorageRef &&
            existing.displayStorageRef !== displayStorageRef
        ) {
            await removeAvatarRefs(this.#avatarAssets, [
                existing.displayStorageRef,
            ]);
        }

        return toMetaDto(updated);
    }

    async remove(userId: string): Promise<void> {
        const deleted = await this.#store.run(async (db) => {
            const [row] = await db
                .delete(userAvatars)
                .where(eq(userAvatars.userId, userId))
                .returning({
                    originalStorageRef: userAvatars.originalStorageRef,
                    displayStorageRef: userAvatars.displayStorageRef,
                })
                .all();
            return row ?? null;
        });
        if (deleted) {
            await removeAvatarRefs(this.#avatarAssets, [
                deleted.originalStorageRef,
                deleted.displayStorageRef,
            ]);
        }
    }

    async readDisplay(
        avatarId: string,
        requester: { id: string; role: string },
        ifNoneMatch?: string,
    ): Promise<AvatarReadResult | null> {
        const meta = await this.#store.read(async (db) => {
            const [row] = await db
                .select({
                    userId: userAvatars.userId,
                    avatarId: userAvatars.avatarId,
                    contentType: userAvatars.displayMimeType,
                    storageRef: userAvatars.displayStorageRef,
                    sha256: userAvatars.displaySha256,
                })
                .from(userAvatars)
                .where(eq(userAvatars.avatarId, avatarId))
                .limit(1)
                .all();
            return row ?? null;
        });
        if (
            !meta ||
            (meta.userId !== requester.id && requester.role !== "admin")
        ) {
            return null;
        }
        const etag = `"${meta.sha256 ?? meta.avatarId}"`;
        if (matchesIfNoneMatch(ifNoneMatch, etag)) {
            return { notModified: true, etag };
        }
        if (meta.storageRef) {
            const bytes = await this.#avatarAssets.readBytes(meta.storageRef);
            return bytes
                ? {
                    notModified: false,
                    bytes,
                    contentType: meta.contentType,
                    etag,
                }
                : null;
        }
        const legacy = await this.#store.read(async (db) => {
            const [row] = await db
                .select({ data: userAvatars.displayData })
                .from(userAvatars)
                .where(eq(userAvatars.avatarId, avatarId))
                .limit(1)
                .all();
            return row ?? null;
        });
        return legacy?.data
            ? {
                notModified: false,
                bytes: toUint8Array(legacy.data),
                contentType: meta.contentType,
                etag,
            }
            : null;
    }

    async readOriginal(
        avatarId: string,
        requesterUserId: string,
        ifNoneMatch?: string,
    ): Promise<AvatarReadResult | null> {
        const meta = await this.#store.read(async (db) => {
            const [row] = await db
                .select({
                    userId: userAvatars.userId,
                    avatarId: userAvatars.avatarId,
                    contentType: userAvatars.originalMimeType,
                    storageRef: userAvatars.originalStorageRef,
                    sha256: userAvatars.originalSha256,
                })
                .from(userAvatars)
                .where(eq(userAvatars.avatarId, avatarId))
                .limit(1)
                .all();
            return row ?? null;
        });
        if (!meta || meta.userId !== requesterUserId) return null;
        const etag = `"${meta.sha256 ?? meta.avatarId}"`;
        if (matchesIfNoneMatch(ifNoneMatch, etag)) {
            return { notModified: true, etag };
        }
        if (meta.storageRef) {
            const bytes = await this.#avatarAssets.readBytes(meta.storageRef);
            return bytes
                ? {
                    notModified: false,
                    bytes,
                    contentType: meta.contentType,
                    etag,
                }
                : null;
        }
        const legacy = await this.#store.read(async (db) => {
            const [row] = await db
                .select({ data: userAvatars.originalData })
                .from(userAvatars)
                .where(eq(userAvatars.avatarId, avatarId))
                .limit(1)
                .all();
            return row ?? null;
        });
        return legacy?.data
            ? {
                notModified: false,
                bytes: toUint8Array(legacy.data),
                contentType: meta.contentType,
                etag,
            }
            : null;
    }
}
