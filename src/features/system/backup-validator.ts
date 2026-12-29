import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { BackupManifest } from "./types.ts";
import { parseDocumentAssetFsFilename } from "../documents/asset-store.ts";
import {
    decodeBase64ToBytes,
    parseBinaryAssetFsFilename,
} from "../../internal/storage/binary-asset-store.ts";
import {
    MAX_USER_WALLPAPERS,
    validateRasterMagicBytes,
    validateWallpaperRecord,
    type WallpaperRecord,
} from "../wallpaper/service.ts";

export class BackupValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "BackupValidationError";
    }
}

export type ValidatedWallpaperRecord = WallpaperRecord;

export interface BackupValidationContext {
    files: Record<string, Uint8Array>;
    manifest: BackupManifest;
    db: DatabaseSync;
}

export interface BackupValidationResult {
    valid: true;
    wallpapers: ValidatedWallpaperRecord[];
}

const UUID_REGEX =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WALLPAPER_PREFIX = "/api/wallpaper/";

function assertOwnedWallpaperRef(
    wallpaperMap: Map<string, ValidatedWallpaperRecord>,
    userId: string,
    rawRef: string,
    label: string,
): void {
    if (!rawRef.startsWith(WALLPAPER_PREFIX)) return;
    const refId = rawRef.slice(WALLPAPER_PREFIX.length);
    if (!UUID_REGEX.test(refId)) {
        throw new BackupValidationError(
            `${label}引用的壁纸 ID 格式非法: ${refId}`,
        );
    }
    const wallpaper = wallpaperMap.get(refId);
    if (!wallpaper) {
        throw new BackupValidationError(
            `${label}引用的本地壁纸不存在: ${refId}`,
        );
    }
    if (wallpaper.userId !== userId) {
        throw new BackupValidationError(
            `${label}引用的本地壁纸不属于该用户: ${refId}`,
        );
    }
}

function validateJsonWallpaperColumn(
    db: DatabaseSync,
    column: "wallpaper_compositions" | "wallpaper_presentations",
    label: string,
    wallpaperMap: Map<string, ValidatedWallpaperRecord>,
): void {
    const rows = db
        .prepare(
            `SELECT user_id AS userId, ${column} AS rawJson FROM preferences WHERE ${column} IS NOT NULL`,
        )
        .all() as Array<{ userId: string; rawJson: string | null }>;

    for (const row of rows) {
        if (!row.rawJson) continue;
        let parsed: unknown;
        try {
            parsed = JSON.parse(row.rawJson);
        } catch {
            throw new BackupValidationError(`${label}配置不是合法的 JSON`);
        }
        if (typeof parsed === "object" && parsed !== null) {
            for (const key of Object.keys(parsed)) {
                assertOwnedWallpaperRef(wallpaperMap, row.userId, key, label);
            }
        }
    }
}

/**
 * Validates backup manifest, wallpaper payloads, per-user quotas, and preference ownership references.
 */
export function validateAiBackup({
    db,
    manifest,
    files,
}: BackupValidationContext) {
    if (db.prepare("SELECT 1 FROM ai_tasks WHERE payload_json IS NOT NULL AND NOT json_valid(payload_json) LIMIT 1").get())
        throw new BackupValidationError("AI 任务请求 JSON 无效");
    // 8. AI blob assets (fs-backed) consistency check
    const aiBlobFiles = Object.keys(files).filter((k) =>
        k.startsWith("assets/ai-blobs/"),
    );
    const expectedAiBlobPaths = new Set<string>();
    const hasAiBlobsTable =
        db
            .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='ai_blobs'",
            )
            .all().length > 0;
    if (hasAiBlobsTable) {
        const aiBlobCols = new Set(
            (
                db.prepare("PRAGMA table_info(ai_blobs)").all() as Array<{
                    name: string;
                }>
            ).map((c) => c.name),
        );
        if (aiBlobCols.has("state")) {
            const invalid = db
                .prepare(`SELECT 1 FROM ai_blobs b WHERE
                b.state NOT IN ('ready','legacy') OR NOT EXISTS(SELECT 1 FROM ai_asset_holds h WHERE h.asset_id=b.id)
                OR EXISTS(SELECT 1 FROM ai_asset_deletions d WHERE d.storage_ref=b.storage_ref)
                OR EXISTS(SELECT 1 FROM ai_asset_holds h WHERE h.asset_id=b.id AND h.conversation_id IS NOT NULL
                    AND (NOT EXISTS(SELECT 1 FROM ai_conversations c WHERE c.id=h.conversation_id AND c.user_id=b.user_id)
                        OR (h.kind='conversation' AND h.holder_id<>h.conversation_id))) LIMIT 1`)
                .get();
            if (invalid)
                throw new BackupValidationError(
                    "AI 附件持有关系或文件状态无效",
                );
            const detached = db
                .prepare(`SELECT 1 FROM ai_images i WHERE NOT EXISTS(
                SELECT 1 FROM ai_asset_holds h JOIN ai_blobs b ON b.id=h.asset_id WHERE
                h.kind='image' AND h.holder_id=i.id AND h.conversation_id=i.conversation_id AND b.id=i.asset_id AND b.user_id=i.user_id)
                UNION ALL SELECT 1 FROM ai_source_versions v WHERE v.asset_id IS NOT NULL AND NOT EXISTS(
                SELECT 1 FROM ai_asset_holds h JOIN ai_blobs b ON b.id=h.asset_id WHERE
                h.kind='source' AND h.holder_id=v.id AND b.id=v.asset_id AND b.user_id=v.user_id AND b.sha256=v.digest)
                UNION ALL SELECT 1 FROM ai_asset_holds h JOIN ai_blobs b ON b.id=h.asset_id WHERE
                (h.kind='source' AND NOT EXISTS(SELECT 1 FROM ai_source_versions v WHERE v.user_id=b.user_id AND v.asset_id=b.id AND v.id=h.holder_id)) OR
                (h.kind='image' AND NOT EXISTS(SELECT 1 FROM ai_images i WHERE i.user_id=b.user_id AND i.asset_id=b.id AND i.id=h.holder_id AND i.conversation_id=h.conversation_id)) LIMIT 1`)
                .get();
            if (detached)
                throw new BackupValidationError("AI 图片或资料原件关联无效");
            if (db.prepare(`SELECT 1 FROM ai_messages WHERE parts_json IS NOT NULL
                AND NOT json_valid(parts_json) LIMIT 1`).get())
                throw new BackupValidationError("AI 消息附件 JSON 无效");
            const unheld = db
                .prepare(`SELECT 1 FROM ai_messages m, json_each(m.parts_json) p
                WHERE p.type='object' AND p.value->>'$.type'='attachment'
                AND (json_type(p.value,'$.data') IS NOT 'text' OR p.value->>'$.data'='')
                AND NOT EXISTS(
                    SELECT 1 FROM ai_asset_holds h JOIN ai_blobs b ON b.id=h.asset_id
                    JOIN ai_conversations c ON c.id=h.conversation_id AND c.user_id=b.user_id
                    WHERE h.asset_id=p.value->>'$.id' AND h.kind='conversation'
                    AND h.holder_id=m.conversation_id AND h.conversation_id=m.conversation_id
                ) LIMIT 1`)
                .get();
            if (unheld)
                throw new BackupValidationError("AI 消息附件缺少所属会话的持有记录");
        }
        if (aiBlobCols.has("storage_ref")) {
            const aiBlobRows = db
                .prepare(
                    "SELECT id, storage_ref AS storageRef, size, sha256, data FROM ai_blobs",
                )
                .all() as Array<{
                id: string;
                storageRef: string | null;
                size: number;
                sha256: string | null;
                data: string | null;
            }>;
            for (const row of aiBlobRows) {
                let inlineHash: string | null = null;
                if (row.data !== null) {
                    let bytes: Uint8Array;
                    try {
                        bytes = decodeBase64ToBytes(row.data);
                    } catch {
                        throw new BackupValidationError(
                            `AI 附件 ${row.id} 内联数据编码无效`,
                        );
                    }
                    inlineHash = createHash("sha256")
                        .update(bytes)
                        .digest("hex");
                    if (
                        !bytes.length ||
                        bytes.length !== row.size ||
                        (row.sha256 !== null && row.sha256 !== inlineHash)
                    ) {
                        throw new BackupValidationError(
                            "AI 附件内联数据大小或校验值不一致",
                        );
                    }
                }
                if (row.storageRef === null) {
                    if (!inlineHash)
                        throw new BackupValidationError("AI 附件缺少内联数据");
                    continue;
                }
                const filename = parseBinaryAssetFsFilename(row.storageRef);
                if (!filename) {
                    throw new BackupValidationError(
                        `AI 附件 ${row.id} 的存储路径非法: ${row.storageRef}`,
                    );
                }
                const payloadPath = `assets/ai-blobs/${filename}`;
                const bytes = files[payloadPath];
                if (!bytes) {
                    throw new BackupValidationError(
                        `AI 附件 ${row.id} 对应的资源文件不存在: ${payloadPath}`,
                    );
                }
                if (bytes.length !== row.size) {
                    throw new BackupValidationError(
                        `AI 附件 ${row.id} 实际大小（${bytes.length}）与数据库记录（${row.size}）不一致`,
                    );
                }
                const digest = createHash("sha256").update(bytes).digest("hex");
                if (
                    (row.sha256 !== null && row.sha256 !== digest) ||
                    (inlineHash && inlineHash !== digest)
                ) {
                    throw new BackupValidationError(
                        `AI 附件 ${row.id} 的 SHA-256 校验值不一致`,
                    );
                }
                if (expectedAiBlobPaths.has(payloadPath))
                    throw new BackupValidationError("AI 附件存在重复存储路径");
                expectedAiBlobPaths.add(payloadPath);
            }
        }
    }
    for (const path of aiBlobFiles) {
        if (!expectedAiBlobPaths.has(path)) {
            throw new BackupValidationError(
                `备份 AI 附件目录包含未登记的文件: ${path}`,
            );
        }
    }
    if (
        typeof manifest.assets.aiBlobsCount === "number" &&
        manifest.assets.aiBlobsCount !== expectedAiBlobPaths.size
    ) {
        throw new BackupValidationError(
            `备份清单 AI 附件统计数量 (${manifest.assets.aiBlobsCount}) 与实际文件数量 (${expectedAiBlobPaths.size}) 不一致`,
        );
    }
}

export function validateBackupConsistency(
    ctx: BackupValidationContext,
): BackupValidationResult {
    const { files, manifest, db } = ctx;

    // 1. Root manifest basic schema check
    if (
        (manifest.version !== "1.0.0" && manifest.version !== "2.0.0") ||
        manifest.appName !== "Searcher"
    ) {
        throw new BackupValidationError("备份文件版本或应用标识不兼容");
    }
    if (
        typeof manifest.createdAt !== "number" ||
        !Number.isSafeInteger(manifest.createdAt) ||
        manifest.createdAt <= 0
    ) {
        throw new BackupValidationError("备份元数据创建时间无效");
    }
    if (!manifest.counts || typeof manifest.counts !== "object") {
        throw new BackupValidationError("备份元数据统计信息缺失或无效");
    }
    if (!manifest.assets || typeof manifest.assets !== "object") {
        throw new BackupValidationError("备份元数据资源统计信息缺失或无效");
    }

    // 2. Wallpaper manifest and records validation
    const wallpaperManifestPath = "assets/wallpapers/manifest.json";
    const wallpaperFiles = Object.keys(files).filter((k) =>
        k.startsWith("assets/wallpapers/"),
    );
    const wallpaperMap = new Map<string, ValidatedWallpaperRecord>();

    if (files[wallpaperManifestPath]) {
        let parsed: unknown;
        try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(
                files[wallpaperManifestPath],
            );
            parsed = JSON.parse(text);
        } catch {
            throw new BackupValidationError("壁纸清单文件损坏或格式无效");
        }
        if (!Array.isArray(parsed)) {
            throw new BackupValidationError("壁纸清单格式非法：预期为数组");
        }

        for (const item of parsed) {
            const record = validateWallpaperRecord(item);
            if (!record) {
                throw new BackupValidationError(
                    "壁纸清单包含非法记录或字段缺失",
                );
            }
            if (wallpaperMap.has(record.id)) {
                throw new BackupValidationError(
                    `壁纸清单包含重复的壁纸 ID: ${record.id}`,
                );
            }
            wallpaperMap.set(record.id, record);
        }
    } else if (wallpaperFiles.length > 0) {
        throw new BackupValidationError(
            "壁纸目录包含资源文件但缺少 manifest.json 清单",
        );
    }

    // 3. Payload presence, size, magic bytes, and per-user quota checks
    const userCounts = new Map<string, number>();
    for (const record of wallpaperMap.values()) {
        const payloadPath = `assets/wallpapers/${record.id}.bin`;
        const bytes = files[payloadPath];
        if (!bytes) {
            throw new BackupValidationError(
                `壁纸记录 ${record.id} 对应的资源文件不存在: ${payloadPath}`,
            );
        }
        if (bytes.length !== record.size) {
            throw new BackupValidationError(
                `壁纸 ${record.id} 实际大小（${bytes.length}）与清单声明大小（${record.size}）不一致`,
            );
        }
        const raster = validateRasterMagicBytes(bytes);
        if (!raster.valid) {
            throw new BackupValidationError(
                `壁纸 ${record.id} 文件内容不是有效的图片：${raster.reason}`,
            );
        }
        if (raster.contentType !== record.contentType) {
            throw new BackupValidationError(
                `壁纸 ${record.id} 实际内容类型（${raster.contentType}）与清单声明（${record.contentType}）不一致`,
            );
        }
        const count = (userCounts.get(record.userId) ?? 0) + 1;
        userCounts.set(record.userId, count);
        if (count > MAX_USER_WALLPAPERS) {
            throw new BackupValidationError(
                `用户 ${record.userId} 的壁纸数量 (${count}) 超过配额限制 (${MAX_USER_WALLPAPERS})`,
            );
        }
    }

    // 4. No extra unmanifested payload files
    for (const path of wallpaperFiles) {
        if (path === wallpaperManifestPath) continue;
        const match = /^assets\/wallpapers\/([0-9a-fA-F-]+)\.bin$/.exec(path);
        if (!match || !wallpaperMap.has(match[1])) {
            throw new BackupValidationError(
                `备份壁纸目录包含清单外的多余文件: ${path}`,
            );
        }
    }

    // 5. Preference local references exist AND owned check
    const tableExists = db
        .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='preferences'",
        )
        .all();
    if (tableExists.length > 0) {
        const prefCols = new Set(
            (
                db.prepare("PRAGMA table_info(preferences)").all() as Array<{
                    name: string;
                }>
            ).map((c) => c.name),
        );
        const prefRows = db
            .prepare(
                prefCols.has("dark_background_image")
                    ? "SELECT user_id AS userId, background_image AS backgroundImage, dark_background_image AS darkBackgroundImage FROM preferences WHERE background_image IS NOT NULL OR dark_background_image IS NOT NULL"
                    : "SELECT user_id AS userId, background_image AS backgroundImage, NULL AS darkBackgroundImage FROM preferences WHERE background_image IS NOT NULL",
            )
            .all() as Array<{
            userId: string;
            backgroundImage: string | null;
            darkBackgroundImage: string | null;
        }>;

        for (const row of prefRows) {
            for (const ref of [row.backgroundImage, row.darkBackgroundImage]) {
                if (ref) {
                    assertOwnedWallpaperRef(
                        wallpaperMap,
                        row.userId,
                        ref,
                        "用户偏好",
                    );
                }
            }
        }

        if (prefCols.has("wallpaper_compositions")) {
            validateJsonWallpaperColumn(
                db,
                "wallpaper_compositions",
                "偏好构图",
                wallpaperMap,
            );
        }
        if (prefCols.has("wallpaper_presentations")) {
            validateJsonWallpaperColumn(
                db,
                "wallpaper_presentations",
                "偏好展示",
                wallpaperMap,
            );
        }
    }

    // 6. Document assets (fs-backed) consistency check
    const docAssetFiles = Object.keys(files).filter((k) =>
        k.startsWith("assets/document-assets/"),
    );
    const expectedDocAssetPaths = new Set<string>();
    const hasDocAssetsTable =
        db
            .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='document_assets'",
            )
            .all().length > 0;
    if (hasDocAssetsTable) {
        const docAssetRows = db
            .prepare(
                "SELECT id, storage_ref AS storageRef, byte_size AS byteSize FROM document_assets",
            )
            .all() as Array<{
            id: string;
            storageRef: string;
            byteSize: number;
        }>;
        for (const row of docAssetRows) {
            const filename = parseDocumentAssetFsFilename(row.storageRef);
            if (!filename) {
                throw new BackupValidationError(
                    `文档附件 ${row.id} 的存储路径非法: ${row.storageRef}`,
                );
            }
            const payloadPath = `assets/document-assets/${filename}`;
            const bytes = files[payloadPath];
            if (!bytes) {
                throw new BackupValidationError(
                    `文档附件 ${row.id} 对应的资源文件不存在: ${payloadPath}`,
                );
            }
            if (bytes.length !== row.byteSize) {
                throw new BackupValidationError(
                    `文档附件 ${row.id} 实际大小（${bytes.length}）与数据库记录（${row.byteSize}）不一致`,
                );
            }
            expectedDocAssetPaths.add(payloadPath);
        }
    }
    for (const path of docAssetFiles) {
        if (!expectedDocAssetPaths.has(path)) {
            throw new BackupValidationError(
                `备份文档附件目录包含未登记的文件: ${path}`,
            );
        }
    }
    if (
        typeof manifest.assets.documentAssetsCount === "number" &&
        manifest.assets.documentAssetsCount !== expectedDocAssetPaths.size
    ) {
        throw new BackupValidationError(
            `备份清单文档附件统计数量 (${manifest.assets.documentAssetsCount}) 与实际文件数量 (${expectedDocAssetPaths.size}) 不一致`,
        );
    }

    // 7. Avatar assets (fs-backed) consistency check
    const avatarFiles = Object.keys(files).filter((k) =>
        k.startsWith("assets/avatars/"),
    );
    const expectedAvatarPaths = new Set<string>();
    const hasUserAvatarsTable =
        db
            .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='user_avatars'",
            )
            .all().length > 0;
    if (hasUserAvatarsTable) {
        const avatarCols = new Set(
            (
                db.prepare("PRAGMA table_info(user_avatars)").all() as Array<{
                    name: string;
                }>
            ).map((c) => c.name),
        );
        if (
            avatarCols.has("original_storage_ref") &&
            avatarCols.has("display_storage_ref")
        ) {
            const avatarRows = db
                .prepare(
                    "SELECT user_id AS userId, avatar_id AS avatarId, original_storage_ref AS originalStorageRef, original_byte_size AS originalByteSize, display_storage_ref AS displayStorageRef, display_byte_size AS displayByteSize FROM user_avatars",
                )
                .all() as Array<{
                userId: string;
                avatarId: string;
                originalStorageRef: string | null;
                originalByteSize: number;
                displayStorageRef: string | null;
                displayByteSize: number;
            }>;
            for (const row of avatarRows) {
                const refs: Array<readonly [string | null, number, string]> = [
                    [row.originalStorageRef, row.originalByteSize, "原图"],
                    [row.displayStorageRef, row.displayByteSize, "展示图"],
                ];
                for (const [storageRef, expectedSize, label] of refs) {
                    if (storageRef === null) continue;
                    const filename = parseBinaryAssetFsFilename(storageRef);
                    if (!filename) {
                        throw new BackupValidationError(
                            `用户头像 ${row.avatarId} ${label}存储路径非法: ${storageRef}`,
                        );
                    }
                    const payloadPath = `assets/avatars/${filename}`;
                    const bytes = files[payloadPath];
                    if (!bytes) {
                        throw new BackupValidationError(
                            `用户头像 ${row.avatarId} ${label}对应的资源文件不存在: ${payloadPath}`,
                        );
                    }
                    if (bytes.length !== expectedSize) {
                        throw new BackupValidationError(
                            `用户头像 ${row.avatarId} ${label}实际大小（${bytes.length}）与数据库记录（${expectedSize}）不一致`,
                        );
                    }
                    expectedAvatarPaths.add(payloadPath);
                }
            }
        }
    }
    for (const path of avatarFiles) {
        if (!expectedAvatarPaths.has(path)) {
            throw new BackupValidationError(
                `备份头像目录包含未登记的文件: ${path}`,
            );
        }
    }
    if (
        typeof manifest.assets.avatarsCount === "number" &&
        manifest.assets.avatarsCount !== expectedAvatarPaths.size
    ) {
        throw new BackupValidationError(
            `备份清单头像统计数量 (${manifest.assets.avatarsCount}) 与实际文件数量 (${expectedAvatarPaths.size}) 不一致`,
        );
    }

    validateAiBackup({ db, manifest, files });

    // 9. Root manifest assets.wallpapersCount check
    if (
        typeof manifest.assets.wallpapersCount === "number" &&
        manifest.assets.wallpapersCount !== wallpaperMap.size
    ) {
        throw new BackupValidationError(
            `备份清单壁纸统计数量 (${manifest.assets.wallpapersCount}) 与实际壁纸记录数量 (${wallpaperMap.size}) 不一致`,
        );
    }

    return { valid: true, wallpapers: Array.from(wallpaperMap.values()) };
}
