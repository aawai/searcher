import { collectAiAssets, reserveAiFile, withAiRestoreLock } from "../../db/ai-asset-cleanup.ts";
import { freezeBackupTasks, installAiBackup, prepareAiBackup } from "./ai-backup.ts";
import { markAiSnapshot, reconcileAiRestore } from "./ai-recovery.ts";
import { backup, DatabaseSync } from "node:sqlite";
import {
    mkdir,
    readdir,
    readFile,
    rename,
    rm,
    stat,
    writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import {
    isNotFoundError,
    makeTempDir,
    makeTempFile,
} from "@internal/fs/runtime.ts";
import * as fflate from "fflate";
import { logger } from "@logger";
import { DatabaseStore } from "../../db/database.ts";
import { SOURCE_LIMITS } from "../../shared/ai/sources.ts";
import { migrateDatabase } from "../../db/migrate-runner.ts";
import { backfillDocumentMaterializedData } from "../../db/m4-backfill.ts";
import { migrateInlineBlobsToDisk } from "../../db/blob-migrator.ts";
import { aiModels, aiProviders } from "../../db/ai-schema.ts";
import { auditLogs, documents, users, webapps } from "../../db/schema.ts";
import {
    AiBlobStore,
    AvatarAssetStore,
    parseBinaryAssetFsFilename,
} from "../../internal/storage/binary-asset-store.ts";
import { and, count, eq, isNull, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import * as v from "valibot";
import { encryptApiKey } from "../ai/crypto.ts";
import type {
    BackupManifest,
    ConfigExportDto,
    ConfigImportResultDto,
    SystemOverviewDto,
    SystemSettingsDto,
} from "./types.ts";
import { SystemSettingsStore } from "./settings-store.ts";
import {
    BackupValidationError,
    validateAiBackup,
    validateBackupConsistency,
} from "./backup-validator.ts";
import {
    type ConfigImportPreviewDto,
    isThemeId,
    THEME_IDS,
    WALLPAPER_MAX_BYTES,
} from "../../shared/contracts.ts";

const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 1024 * 1024 * 1024;

function entryLimit(path: string): number {
    if (path === "database.sqlite") return 100 * 1024 * 1024;
    if (path.startsWith("assets/wallpapers/")) return WALLPAPER_MAX_BYTES;
    if (path.startsWith("assets/icons/")) return 2 * 1024 * 1024;
    if (path.startsWith("assets/document-assets/")) return 25 * 1024 * 1024;
    if (path.startsWith("assets/avatars/")) return 10 * 1024 * 1024;
    if (path.startsWith("assets/ai-blobs/")) return SOURCE_LIMITS.file;
    return 1024 * 1024;
}

const ConfigExportImportSchema = v.object({
    version: v.literal("1.0.0", "不兼容的配置文件版本"),
    exportedAt: v.optional(v.number("导出的时间戳必须为数字")),
    settings: v.object({
        auditRetentionDays: v.pipe(
            v.number("审计日志保留天数必须为数字"),
            v.integer("审计日志保留天数必须为整数"),
            v.minValue(1, "审计日志保留天数最少为 1 天"),
            v.maxValue(3650, "审计日志保留天数最多为 3650 天"),
        ),
        allowRegistration: v.boolean("开放注册必须为布尔值"),
        defaultEngine: v.picklist(
            ["google", "bing", "baidu", "duckduckgo"],
            "不支持的默认搜索引擎",
        ),
        defaultTheme: v.picklist(THEME_IDS, "不支持的主题"),
        defaultSearchTarget: v.picklist(
            ["same", "new"],
            "不支持的搜索打开方式",
        ),
    }),
    systemAiProviders: v.optional(
        v.array(
            v.object({
                name: v.pipe(
                    v.string("服务商名称必须为字符串"),
                    v.trim(),
                    v.minLength(1, "服务商名称不能为空"),
                ),
                baseUrl: v.pipe(
                    v.string("Base URL 必须为有效网址"),
                    v.trim(),
                    v.url("Base URL 必须是合法的 URL 格式"),
                ),
                enabled: v.optional(v.boolean("启用状态格式无效"), true),
                models: v.optional(
                    v.array(
                        v.object({
                            modelId: v.pipe(
                                v.string("模型 ID 必须为字符串"),
                                v.trim(),
                                v.minLength(1, "模型 ID 不能为空"),
                            ),
                            displayName: v.pipe(
                                v.string("模型显示名称必须为字符串"),
                                v.trim(),
                                v.minLength(1, "模型显示名称不能为空"),
                            ),
                            enabled: v.optional(
                                v.boolean("启用状态格式无效"),
                                true,
                            ),
                            visibleToUsers: v.optional(
                                v.boolean("用户可见性格式无效"),
                                true,
                            ),
                            isDefault: v.optional(
                                v.boolean("默认模型标记格式无效"),
                                false,
                            ),
                        }),
                    ),
                    [],
                ),
            }),
        ),
        [],
    ),
});
import type { WallpaperService } from "../wallpaper/service.ts";
import type { WebAppIconService } from "../webapp-icons/service.ts";
import type { DocumentAssetStore } from "../documents/asset-store.ts";
import type { DocumentLockGrantStore } from "../documents/lock-grants.ts";
import type { AuthService } from "../auth/service.ts";

export interface SystemServiceDeps {
    store: DatabaseStore;
    settingsStore?: SystemSettingsStore;
    wallpaperService?: WallpaperService;
    iconService?: WebAppIconService;
    documentAssetStore?: DocumentAssetStore;
    documentLockGrants?: DocumentLockGrantStore;
    avatarAssetStore?: AvatarAssetStore;
    aiBlobStore?: AiBlobStore;
    auth?: AuthService;
    now?: () => number;
}

type AssetKind =
    | "wallpapers"
    | "icons"
    | "document-assets"
    | "avatars"
    | "ai-blobs";

type MemoryAssetKind = "avatars" | "ai-blobs";

interface StagedAssetDir {
    dir: string;
    stage: string;
    old: string;
    moved: boolean;
    installed: boolean;
}

interface MemoryAssetSnapshot {
    kind: MemoryAssetKind;
    store: AvatarAssetStore | AiBlobStore;
    previous: Map<string, Uint8Array<ArrayBuffer>>;
}

export class SystemService {
    readonly #store: DatabaseStore;
    readonly #settingsStore: SystemSettingsStore;
    readonly #wallpaperService?: WallpaperService;
    readonly #iconService?: WebAppIconService;
    readonly #documentAssetStore?: DocumentAssetStore;
    readonly #documentLockGrants?: DocumentLockGrantStore;
    readonly #avatarAssetStore: AvatarAssetStore;
    readonly #aiBlobStore: AiBlobStore;
    readonly #auth?: AuthService;
    readonly #now: () => number;
    #lockTail: Promise<void> = Promise.resolve();

    constructor(deps: SystemServiceDeps) {
        this.#store = deps.store;
        this.#settingsStore = deps.settingsStore ?? new SystemSettingsStore();
        this.#wallpaperService = deps.wallpaperService;
        this.#iconService = deps.iconService;
        this.#documentAssetStore = deps.documentAssetStore;
        this.#documentLockGrants = deps.documentLockGrants;
        this.#auth = deps.auth;
        this.#avatarAssetStore =
            deps.avatarAssetStore ??
            new AvatarAssetStore(
                this.#store.storagePath === ":memory:"
                    ? ":memory:"
                    : join(dirname(this.#store.storagePath), "avatars"),
            );
        this.#aiBlobStore =
            deps.aiBlobStore ??
            new AiBlobStore(
                this.#store.storagePath === ":memory:"
                    ? ":memory:"
                    : join(dirname(this.#store.storagePath), "ai-blobs"),
            );
        this.#now = deps.now ?? (() => Date.now());
    }

    get settingsStore(): SystemSettingsStore {
        return this.#settingsStore;
    }

    async #withLock<T>(fn: () => Promise<T>): Promise<T> {
        const prev = this.#lockTail;
        const { promise, resolve } = Promise.withResolvers<void>();
        this.#lockTail = promise;
        await prev;
        try {
            return await fn();
        } finally {
            resolve();
        }
    }

    #assetDirs(): Array<readonly [AssetKind, string]> {
        const dirs: Array<readonly [AssetKind, string]> = [];
        if (this.#wallpaperService?.storageDir) {
            dirs.push(["wallpapers", this.#wallpaperService.storageDir]);
        }
        if (this.#iconService?.storageDir) {
            dirs.push(["icons", this.#iconService.storageDir]);
        }
        if (
            this.#documentAssetStore &&
            !this.#documentAssetStore.isMemory &&
            this.#documentAssetStore.storageDir
        ) {
            dirs.push(["document-assets", this.#documentAssetStore.storageDir]);
        }
        if (
            !this.#avatarAssetStore.isMemory &&
            this.#avatarAssetStore.storageDir
        ) {
            dirs.push(["avatars", this.#avatarAssetStore.storageDir]);
        }
        if (!this.#aiBlobStore.isMemory && this.#aiBlobStore.storageDir) {
            dirs.push(["ai-blobs", this.#aiBlobStore.storageDir]);
        }
        return dirs;
    }

    #memoryAssetStores(): Array<
        readonly [MemoryAssetKind, AvatarAssetStore | AiBlobStore]
    > {
        const stores: Array<
            readonly [MemoryAssetKind, AvatarAssetStore | AiBlobStore]
        > = [];
        if (this.#avatarAssetStore.isMemory) {
            stores.push(["avatars", this.#avatarAssetStore]);
        }
        if (this.#aiBlobStore.isMemory) {
            stores.push(["ai-blobs", this.#aiBlobStore]);
        }
        return stores;
    }

    #withAssetLock<T>(fn: () => Promise<T>): Promise<T> {
        return this.#withLock(() => {
            const runWithAiBlobs = () => this.#aiBlobStore.withLock(fn);
            const runWithAvatars = () =>
                this.#avatarAssetStore.withLock(runWithAiBlobs);
            const runWithDocAssets = () =>
                this.#documentAssetStore
                    ? this.#documentAssetStore.withLock(runWithAvatars)
                    : runWithAvatars();
            const runWithIcon = () =>
                this.#iconService
                    ? this.#iconService.withLock(runWithDocAssets)
                    : runWithDocAssets();
            return this.#wallpaperService
                ? this.#wallpaperService.withLock(runWithIcon)
                : runWithIcon();
        });
    }

    updateSettings(
        patch: Partial<SystemSettingsDto>,
    ): Promise<SystemSettingsDto> {
        return this.#withLock(() => this.#settingsStore.update(patch));
    }

    async getOverview(): Promise<SystemOverviewDto> {
        const settings = await this.#settingsStore.get();
        return await this.#store.read(async (db) => {
            const countOf = async (table: SQLiteTable, cond?: SQL) => {
                const [row] = await db
                    .select({ count: count() })
                    .from(table)
                    .where(cond)
                    .all();
                return row?.count ?? 0;
            };
            const [
                totalUsers,
                activeUsers,
                disabledUsers,
                totalWebApps,
                totalDocuments,
                totalAiProviders,
                totalAiModels,
                totalAuditLogs,
            ] = await Promise.all([
                countOf(users, isNull(users.softDeletedAt)),
                countOf(users, eq(users.disabled, false)),
                countOf(users, eq(users.disabled, true)),
                countOf(webapps, isNull(webapps.deletedAt)),
                countOf(documents, isNull(documents.deletedAt)),
                countOf(aiProviders),
                countOf(aiModels),
                countOf(auditLogs),
            ]);
            return {
                totalUsers,
                activeUsers,
                disabledUsers,
                totalWebApps,
                totalDocuments,
                totalAiProviders,
                totalAiModels,
                totalAuditLogs,
                settings,
            };
        });
    }

    async exportConfig(): Promise<ConfigExportDto> {
        const settings = await this.#settingsStore.get();
        return await this.#store.read(async (db) => {
            const providers = await db
                .select()
                .from(aiProviders)
                .where(eq(aiProviders.scope, "system"))
                .all();

            const models = await db.select().from(aiModels).all();

            const systemAiProviders = providers.map((p) => {
                const providerModels = models
                    .filter((m) => m.providerId === p.id)
                    .map((m) => ({
                        modelId: m.modelId,
                        displayName: m.displayName,
                        enabled: Boolean(m.enabled),
                        visibleToUsers: Boolean(m.visibleToUsers),
                        isDefault: Boolean(m.isDefault),
                    }));
                return {
                    name: p.name,
                    baseUrl: p.baseUrl,
                    enabled: Boolean(p.enabled),
                    models: providerModels,
                };
            });

            return {
                version: "1.0.0",
                exportedAt: this.#now(),
                settings,
                systemAiProviders,
            };
        });
    }

    #parseConfig(
        config: unknown,
    ): v.InferOutput<typeof ConfigExportImportSchema> {
        const parseResult = v.safeParse(ConfigExportImportSchema, config);
        if (!parseResult.success) {
            const firstIssue = parseResult.issues[0];
            const issueMsg = firstIssue?.message ?? "配置文件格式错误";
            throw new Error(`配置数据验证失败: ${issueMsg}`);
        }
        return parseResult.output;
    }

    /** Validates a configuration and counts what importing it would change, without writing. */
    async previewConfigImport(
        config: unknown,
    ): Promise<ConfigImportPreviewDto> {
        const cfg = this.#parseConfig(config);
        const current = await this.#settingsStore.get();
        const changedSettingsCount = (
            Object.keys(cfg.settings) as (keyof SystemSettingsDto)[]
        ).filter((key) => cfg.settings[key] !== current[key]).length;
        let createdProvidersCount = 0;
        let updatedProvidersCount = 0;
        let skippedProvidersCount = 0;
        let importedModelsCount = 0;
        const providers = cfg.systemAiProviders ?? [];
        if (providers.length > 0) {
            await this.#store.read(async (db) => {
                // A name created earlier in the same file is updated by later entries.
                const createdNames = new Set<string>();
                for (const p of providers) {
                    const existingRows = await db
                        .select({ scope: aiProviders.scope })
                        .from(aiProviders)
                        .where(eq(aiProviders.name, p.name))
                        .limit(1)
                        .all();
                    const existing = existingRows[0];
                    if (existing && existing.scope !== "system") {
                        skippedProvidersCount++;
                        continue;
                    }
                    if (existing || createdNames.has(p.name)) {
                        updatedProvidersCount++;
                    } else {
                        createdNames.add(p.name);
                        createdProvidersCount++;
                    }
                    importedModelsCount += p.models?.length ?? 0;
                }
            });
        }
        return {
            changedSettingsCount,
            createdProvidersCount,
            updatedProvidersCount,
            skippedProvidersCount,
            importedModelsCount,
        };
    }

    async importConfig(config: unknown): Promise<ConfigImportResultDto> {
        const cfg = this.#parseConfig(config);
        return await this.#withLock(async () => {
            const providersToImport = cfg.systemAiProviders;
            let createdProvidersCount = 0;
            let updatedProvidersCount = 0;
            let importedModelsCount = 0;

            if (providersToImport && providersToImport.length > 0) {
                // 缺少主加密密钥时严格 Fail Closed，禁止使用伪造字符串
                const emptyKeyCipher = await encryptApiKey("");
                const now = this.#now();

                await this.#store.run((db) =>
                    db.transaction(async (tx) => {
                        for (const p of providersToImport) {
                            const existingRows = await tx
                                .select()
                                .from(aiProviders)
                                .where(eq(aiProviders.name, p.name))
                                .limit(1)
                                .all();

                            const existing = existingRows[0];
                            if (existing && existing.scope !== "system") {
                                // 永远不覆盖或冲突同名的用户私有 Provider
                                continue;
                            }

                            let providerId: string;
                            if (existing) {
                                providerId = existing.id;
                                await tx
                                    .update(aiProviders)
                                    .set({
                                        baseUrl: p.baseUrl,
                                        enabled: p.enabled,
                                        updatedAt: now,
                                    })
                                    .where(eq(aiProviders.id, providerId))
                                    .run();
                                updatedProvidersCount++;
                            } else {
                                providerId = crypto.randomUUID();
                                await tx
                                    .insert(aiProviders)
                                    .values({
                                        id: providerId,
                                        ownerUserId: null,
                                        scope: "system",
                                        name: p.name,
                                        baseUrl: p.baseUrl,
                                        encryptedApiKey: emptyKeyCipher,
                                        enabled: false, // 强制新导入的 Provider 处于禁用状态，直到管理员配置 API Key 并刷新模型
                                        createdAt: now,
                                        updatedAt: now,
                                    })
                                    .run();
                                createdProvidersCount++;
                            }

                            // 同步该 Provider 下的模型定义
                            if (p.models && p.models.length > 0) {
                                for (const m of p.models) {
                                    const existingModelRows = await tx
                                        .select()
                                        .from(aiModels)
                                        .where(
                                            and(
                                                eq(
                                                    aiModels.providerId,
                                                    providerId,
                                                ),
                                                eq(aiModels.modelId, m.modelId),
                                            ),
                                        )
                                        .limit(1)
                                        .all();

                                    const existingModel = existingModelRows[0];
                                    if (existingModel) {
                                        await tx
                                            .update(aiModels)
                                            .set({
                                                displayName: m.displayName,
                                                enabled: m.enabled,
                                                visibleToUsers:
                                                    m.visibleToUsers,
                                                isDefault: m.isDefault,
                                                updatedAt: now,
                                            })
                                            .where(
                                                eq(
                                                    aiModels.id,
                                                    existingModel.id,
                                                ),
                                            )
                                            .run();
                                    } else {
                                        await tx
                                            .insert(aiModels)
                                            .values({
                                                id: crypto.randomUUID(),
                                                providerId,
                                                modelId: m.modelId,
                                                displayName: m.displayName,
                                                enabled: m.enabled,
                                                visibleToUsers:
                                                    m.visibleToUsers,
                                                isDefault: m.isDefault,
                                                supportsText: true,
                                                supportsVision: false,
                                                supportsTools: false,
                                                supportsStreaming: true,
                                                metadataJson: null,
                                                updatedAt: now,
                                            })
                                            .run();
                                    }
                                    importedModelsCount++;
                                }
                            }
                        }
                    }),
                );
            }

            // 仅在加密密钥检查与数据库持久化全部成功后更新系统设置，杜绝部分应用
            const updatedSettings = await this.#settingsStore.update(
                cfg.settings,
            );

            return {
                settings: updatedSettings,
                importedProvidersCount:
                    createdProvidersCount + updatedProvidersCount,
                createdProvidersCount,
                updatedProvidersCount,
                importedModelsCount,
            };
        });
    }

    async #snapshotNative(
        native: DatabaseSync,
    ): Promise<Uint8Array<ArrayBuffer>> {
        const path = await makeTempFile({
            prefix: "searcher-snapshot-",
            suffix: ".sqlite",
        });
        try {
            await backup(native, path);
            const copy = new DatabaseSync(path);
            try {
                copy.exec("PRAGMA journal_mode=DELETE");
            } finally {
                copy.close();
            }
            const buf = await readFile(path);
            return new Uint8Array(
                buf.buffer,
                buf.byteOffset,
                buf.byteLength,
            ) as Uint8Array<ArrayBuffer>;
        } finally {
            await rm(path);
        }
    }

    async #captureSnapshotAndCounts(native: DatabaseSync): Promise<{
        snapshotPath: string;
        snapshotAt: number;
        counts: BackupManifest["counts"];
    }> {
        const snapshotPath = await makeTempFile({
            prefix: "searcher-snapshot-",
            suffix: ".sqlite",
        });
        try {
            markAiSnapshot(native);
            const snapshotAt = this.#now();
            await backup(native, snapshotPath);
            const countTable = (name: string) =>
                Number(
                    native
                        .prepare(`SELECT count(*) AS total FROM ${name}`)
                        .all()[0]?.total ?? 0,
                );
            return {
                snapshotPath,
                snapshotAt,
                counts: {
                    users: countTable("users"),
                    webapps: countTable("webapps"),
                    documents: countTable("documents"),
                    auditLogs: countTable("audit_logs"),
                    aiProviders: countTable("ai_providers"),
                    aiModels: countTable("ai_models"),
                },
            };
        } catch (error) {
            await rm(snapshotPath, { force: true }).catch(() => {});
            throw error;
        }
    }

    #collectReferencedBinaryAssets(
        db: DatabaseSync,
    ): Record<"document-assets" | "avatars" | "ai-blobs", Set<string>> {
        const referenced: Record<
            "document-assets" | "avatars" | "ai-blobs",
            Set<string>
        > = {
            "document-assets": new Set<string>(),
            avatars: new Set<string>(),
            "ai-blobs": new Set<string>(),
        };
        const hasTable = (name: string) =>
            db
                .prepare(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?",
                )
                .all(name).length > 0;
        const getColumns = (table: string) =>
            new Set(
                (
                    db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
                        name: string;
                    }>
                ).map((c) => c.name),
            );
        const recordRef = (
            bucket: Set<string>,
            ref: string | null | undefined,
        ) => {
            if (typeof ref !== "string") return;
            const filename = parseBinaryAssetFsFilename(ref);
            if (filename) bucket.add(filename);
        };

        if (hasTable("document_assets")) {
            const cols = getColumns("document_assets");
            if (cols.has("storage_ref")) {
                const rows = db
                    .prepare(
                        "SELECT storage_ref AS storageRef FROM document_assets WHERE storage_ref IS NOT NULL",
                    )
                    .all() as Array<{ storageRef: string | null }>;
                for (const row of rows) {
                    recordRef(referenced["document-assets"], row.storageRef);
                }
            }
        }
        if (hasTable("user_avatars")) {
            const cols = getColumns("user_avatars");
            const hasOrig = cols.has("original_storage_ref");
            const hasDisp = cols.has("display_storage_ref");
            if (hasOrig || hasDisp) {
                const rows = db
                    .prepare(
                        `SELECT ${
                            hasOrig ? "original_storage_ref" : "NULL"
                        } AS origRef, ${
                            hasDisp ? "display_storage_ref" : "NULL"
                        } AS dispRef FROM user_avatars`,
                    )
                    .all() as Array<{
                    origRef: string | null;
                    dispRef: string | null;
                }>;
                for (const row of rows) {
                    recordRef(referenced.avatars, row.origRef);
                    recordRef(referenced.avatars, row.dispRef);
                }
            }
        }
        if (hasTable("ai_blobs")) {
            const cols = getColumns("ai_blobs");
            if (cols.has("storage_ref")) {
                const rows = db
                    .prepare(
                        "SELECT storage_ref AS storageRef FROM ai_blobs WHERE storage_ref IS NOT NULL",
                    )
                    .all() as Array<{ storageRef: string | null }>;
                for (const row of rows) {
                    recordRef(referenced["ai-blobs"], row.storageRef);
                }
            }
        }
        return referenced;
    }

    async #packageArchive(
        snapshotPath: string,
        snapshotAt: number,
        counts: BackupManifest["counts"],
        rescueWarnings?: string[],
    ): Promise<Uint8Array> {
        try {
            let referencedFiles: Record<
                "document-assets" | "avatars" | "ai-blobs",
                Set<string>
            >;
            const copy = new DatabaseSync(snapshotPath);
            try {
                copy.exec("PRAGMA journal_mode=DELETE");
                prepareAiBackup(copy, this.#now());
                referencedFiles = this.#collectReferencedBinaryAssets(copy);
            } finally {
                copy.close();
            }
            if (!rescueWarnings && (await stat(snapshotPath)).size > entryLimit("database.sqlite"))
                throw new BackupValidationError("备份数据库超过大小限制");
            const dbBuf = await readFile(snapshotPath);
            const dbBytes = new Uint8Array(
                dbBuf.buffer,
                dbBuf.byteOffset,
                dbBuf.byteLength,
            );
            const zipFiles: fflate.AsyncZippable = {
                "database.sqlite": [dbBytes, { level: 6 }],
            };
            const assets = {
                wallpapersCount: 0,
                iconsCount: 0,
                documentAssetsCount: 0,
                avatarsCount: 0,
                aiBlobsCount: 0,
            };
            for (const [kind, dir] of this.#assetDirs()) {
                try {
                    for (const entry of await readdir(dir, {
                        withFileTypes: true,
                    })) {
                        if (!entry.isFile()) continue;
                        if (
                            kind === "wallpapers" &&
                            entry.name !== "manifest.json" &&
                            !/^[0-9a-fA-F-]+\.bin$/.test(entry.name)
                        ) {
                            continue;
                        }
                        if (
                            (kind === "document-assets" ||
                                kind === "avatars" ||
                                kind === "ai-blobs") &&
                            (!/^[A-Za-z0-9_-]+\.bin$/.test(entry.name) ||
                                !referencedFiles[kind].has(entry.name))
                        ) {
                            continue;
                        }
                        const storeRaw =
                            kind === "document-assets" ||
                            kind === "avatars" ||
                            kind === "ai-blobs";
                        const assetBuf = await readFile(join(dir, entry.name));
                        zipFiles[`assets/${kind}/${entry.name}`] = [
                            new Uint8Array(
                                assetBuf.buffer,
                                assetBuf.byteOffset,
                                assetBuf.byteLength,
                            ),
                            { level: storeRaw ? 0 : 6 },
                        ];
                        if (entry.name !== "manifest.json") {
                            if (kind === "wallpapers") assets.wallpapersCount++;
                            else if (kind === "icons") assets.iconsCount++;
                            else if (kind === "document-assets") {
                                assets.documentAssetsCount++;
                            } else if (kind === "avatars") {
                                assets.avatarsCount++;
                            } else assets.aiBlobsCount++;
                        }
                    }
                } catch (error) {
                    if (!isNotFoundError(error)) throw error;
                }
            }
            for (const [kind, memStore] of this.#memoryAssetStores()) {
                for (const filename of await memStore.listFiles()) {
                    if (!referencedFiles[kind].has(filename)) continue;
                    const bytes = await memStore.readBytes(`fs:${filename}`);
                    if (!bytes) continue;
                    zipFiles[`assets/${kind}/${filename}`] = [
                        bytes,
                        { level: 0 },
                    ];
                    if (kind === "avatars") assets.avatarsCount++;
                    else assets.aiBlobsCount++;
                }
            }
            const manifest: BackupManifest = {
                version: "2.0.0",
                createdAt: snapshotAt,
                appName: "Searcher",
                counts,
                assets,
            };
            // Verify the packaged bytes against the snapshot, not the live DB.
            const aiFiles: Record<string, Uint8Array> = {};
            for (const name of referencedFiles["ai-blobs"]) {
                const path = `assets/ai-blobs/${name}`;
                const entry = zipFiles[path];
                if (Array.isArray(entry) && entry[0] instanceof Uint8Array)
                    aiFiles[path] = entry[0];
            }
            const snapshot = new DatabaseSync(snapshotPath, { readOnly: true });
            try {
                validateAiBackup({ db: snapshot, manifest, files: aiFiles });
            } catch (error) {
                // Never relax validation for downloads or incoming archives. A
                // rescue copy preserves damaged bytes and records what is absent.
                if (!rescueWarnings || !(error instanceof BackupValidationError))
                    throw error;
                const missing = [...referencedFiles["ai-blobs"]].filter(
                    (name) => !aiFiles[`assets/ai-blobs/${name}`],
                );
                const unavailable = snapshot
                    .prepare("SELECT id FROM ai_blobs WHERE state='missing'")
                    .all()
                    .map((row) => row.id);
                Object.assign(manifest, {
                    rescue: { error: error.message, missing, unavailable },
                });
                rescueWarnings.push(`恢复前快照中的 AI 附件不完整：${error.message}`);
            } finally {
                snapshot.close();
            }
            zipFiles["manifest.json"] = [
                new TextEncoder().encode(JSON.stringify(manifest)),
                { level: 6 },
            ];
            zipFiles["assets/system-settings.json"] = [
                new TextEncoder().encode(
                    JSON.stringify(await this.#settingsStore.get()),
                ),
                { level: 6 },
            ];
            if (!rescueWarnings) {
                let expanded = 0;
                for (const [path, entry] of Object.entries(zipFiles)) {
                    const bytes = Array.isArray(entry) ? entry[0] : entry;
                    if (!(bytes instanceof Uint8Array)) throw new Error("备份资源无效");
                    expanded += bytes.length;
                    if (bytes.length > entryLimit(path) || expanded > MAX_EXPANDED_BYTES)
                        throw new BackupValidationError(`备份资源超过大小限制：${path}`);
                }
            }
            const archive = await new Promise<Uint8Array>((resolve, reject) => {
                fflate.zip(zipFiles, (error, output) =>
                    error ? reject(error) : resolve(output),
                );
            });
            if (!rescueWarnings && archive.length > MAX_ARCHIVE_BYTES)
                throw new BackupValidationError("备份文件不能超过 500 MB");
            return archive;
        } finally {
            await rm(snapshotPath).catch((error) => {
                if (!isNotFoundError(error)) {
                    logger.warn({
                        event: "backup-snapshot-cleanup-failed",
                        snapshotPath,
                        error: String(error),
                    });
                }
            });
        }
    }

    async #rescueArchive(native: DatabaseSync, warnings: string[]): Promise<Uint8Array> {
        const { snapshotPath, snapshotAt, counts } =
            await this.#captureSnapshotAndCounts(native);
        return await this.#packageArchive(snapshotPath, snapshotAt, counts, warnings);
    }

    async createFullBackupZip(): Promise<Uint8Array> {
        return await this.#withAssetLock(async () => {
            // Hold the DB exclusive window only for the online snapshot and table counts;
            // journal normalization, asset reads, and zip compression run outside the DB lock.
            const { snapshotPath, snapshotAt, counts } = await this.#store.exclusiveNative(
                (native) => this.#captureSnapshotAndCounts(native),
            );
            return await this.#packageArchive(snapshotPath, snapshotAt, counts);
        });
    }

    async #unpack(zipBytes: Uint8Array): Promise<{
        files: fflate.Unzipped;
        preTasks: boolean;
        manifest: BackupManifest;
        settings: SystemSettingsDto;
        warnings: string[];
    }> {
        if (zipBytes.length > MAX_ARCHIVE_BYTES) {
            throw new Error("备份文件不能超过 500 MB");
        }
        const files: fflate.Unzipped = {};
        let total = 0;
        let pending = 0;
        const unzip = new fflate.Unzip((file) => {
            const path = file.name;
            const asset =
                /^assets\/(wallpapers|icons|document-assets|avatars|ai-blobs)\/([A-Za-z0-9_.-]+)$/.exec(
                    path,
                );
            if (
                ![
                    "database.sqlite",
                    "manifest.json",
                    "assets/system-settings.json",
                ].includes(path) &&
                (!asset || asset[2] === "." || asset[2] === "..")
            ) {
                throw new Error("备份包含无效资源路径");
            }
            if (path in files) throw new Error("备份包含重复路径");
            const limit = entryLimit(path);
            if (file.originalSize !== undefined && file.originalSize > limit) {
                throw new Error("备份资源超过大小限制");
            }
            const chunks: Uint8Array[] = [];
            let length = 0;
            pending++;
            file.ondata = (error, chunk, final) => {
                if (error) throw error;
                length += chunk.length;
                total += chunk.length;
                if (length > limit || total > MAX_EXPANDED_BYTES) {
                    throw new Error("备份解压后超过大小限制");
                }
                chunks.push(chunk.slice());
                if (final) {
                    const bytes = new Uint8Array(length);
                    let offset = 0;
                    for (const part of chunks) {
                        bytes.set(part, offset);
                        offset += part.length;
                    }
                    files[path] = bytes;
                    pending--;
                }
            };
            file.start();
        });
        unzip.register(fflate.UnzipInflate);
        for (let offset = 0; offset < zipBytes.length; offset += 64 * 1024) {
            const end = Math.min(zipBytes.length, offset + 64 * 1024);
            unzip.push(zipBytes.subarray(offset, end), end === zipBytes.length);
        }
        if (pending || !Object.keys(files).length) {
            throw new Error("备份 ZIP 未完整解包");
        }
        if (
            !files["manifest.json"] ||
            !files["database.sqlite"] ||
            !files["assets/system-settings.json"]
        ) {
            throw new Error("备份文件不完整，缺少必要的数据或配置文件");
        }
        const decodeJson = <T>(bytes: Uint8Array): T =>
            JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        const manifest = decodeJson<BackupManifest>(files["manifest.json"]);
        if (
            (manifest.version !== "1.0.0" && manifest.version !== "2.0.0") ||
            manifest.appName !== "Searcher"
        ) {
            throw new Error("备份文件版本或应用标识不兼容");
        }
        const settings = decodeJson<SystemSettingsDto>(
            files["assets/system-settings.json"],
        );
        if (
            !Number.isInteger(settings.auditRetentionDays) ||
            settings.auditRetentionDays < 1 ||
            settings.auditRetentionDays > 3650 ||
            typeof settings.allowRegistration !== "boolean" ||
            !["google", "bing", "baidu", "duckduckgo"].includes(
                settings.defaultEngine,
            ) ||
            !isThemeId(settings.defaultTheme) ||
            !["same", "new"].includes(settings.defaultSearchTarget)
        ) {
            throw new Error("备份中的系统设置无效");
        }
        const testDb = new DatabaseSync(":memory:");
        const warnings: string[] = [];
        let preTasks: boolean;
        try {
            testDb.deserialize(files["database.sqlite"]);
            preTasks = !testDb.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='ai_tasks'").get();
            if (
                testDb.prepare("PRAGMA quick_check").all()[0]?.quick_check !==
                    "ok" ||
                testDb.prepare("PRAGMA foreign_key_check").all().length
            ) {
                throw new Error("备份中的 SQLite 数据库完整性校验失败");
            }
            const backupMigration = testDb
                .prepare(
                    "SELECT hash, created_at FROM __drizzle_migrations ORDER BY id DESC LIMIT 1",
                )
                .all()[0];
            // deno-lint-ignore require-await
            const currentMigrations = await this.#store.exclusiveNative(
                async (native) =>
                    native
                        .prepare(
                            "SELECT hash, created_at FROM __drizzle_migrations ORDER BY id",
                        )
                        .all(),
            );
            const currentHash = currentMigrations.at(-1)?.hash;
            const hasLegacyData =
                testDb
                    .prepare(
                        "SELECT name FROM sqlite_master WHERE type='table' AND name='notes'",
                    )
                    .all().length > 0;
            const knownMigration = currentMigrations.some(
                (migration) =>
                    migration.hash === backupMigration?.hash &&
                    migration.created_at === backupMigration?.created_at,
            );
            const isOlderKnownMigration = Boolean(
                knownMigration && backupMigration?.hash !== currentHash,
            );
            // Version 2 introduced external binary storage. A known older v2
            // snapshot must already have that schema before we upgrade its copy.
            const externalStorage = testDb
                .prepare(
                    "SELECT 1 FROM pragma_table_info('ai_blobs') WHERE name='storage_ref'",
                )
                .get();
            if (
                !backupMigration ||
                !knownMigration ||
                (isOlderKnownMigration &&
                    manifest.version !== "1.0.0" &&
                    !hasLegacyData &&
                    !externalStorage)
            ) {
                throw new Error("备份数据库迁移版本与当前服务不兼容");
            }
            if (hasLegacyData) {
                await migrateDatabase(new DatabaseStore(testDb));
                testDb.exec(`
                    DROP TABLE IF EXISTS note_layouts;
                    DROP TABLE IF EXISTS note_versions;
                    DROP TABLE IF EXISTS notes_fts;
                    DROP TABLE IF EXISTS notes;
                `);
                validateBackupConsistency({ files, manifest, db: testDb });
                manifest.counts = {
                    users: manifest.counts.users,
                    webapps: manifest.counts.webapps,
                    documents: Number(
                        testDb
                            .prepare("SELECT count(*) AS total FROM documents")
                            .all()[0]?.total ?? 0,
                    ),
                    auditLogs: manifest.counts.auditLogs,
                    aiProviders: manifest.counts.aiProviders,
                    aiModels: manifest.counts.aiModels,
                };
                warnings.push(
                    "备份包含旧版便签数据；便签、便签版本历史与旧首页布局已忽略，不会恢复。现有文档数据已保留。",
                );
            } else if (isOlderKnownMigration) {
                await migrateDatabase(new DatabaseStore(testDb));
                validateBackupConsistency({ files, manifest, db: testDb });
            } else {
                validateBackupConsistency({ files, manifest, db: testDb });
            }
            // Older archives may contain live queue rows. Freeze before installation.
            const frozen = freezeBackupTasks(testDb, this.#now());
            if (frozen || hasLegacyData || isOlderKnownMigration)
                files["database.sqlite"] = await this.#snapshotNative(testDb);
        } finally {
            testDb.close();
        }
        return { files, manifest, settings, warnings, preTasks };
    }

    async validateBackupZip(zipBytes: Uint8Array): Promise<{
        valid: boolean;
        manifest?: BackupManifest;
        error?: string;
        warnings?: string[];
    }> {
        try {
            const { manifest, warnings } = await this.#unpack(zipBytes);
            return { valid: true, manifest, warnings };
        } catch (error) {
            return {
                valid: false,
                error: error instanceof Error ? error.message : String(error),
            };
        }
    }

    async #rollbackRestore(
        error: unknown,
        replace: (bytes: Uint8Array) => Promise<void>,
        ctx: {
            currentBytes: Uint8Array;
            previousSettings: SystemSettingsDto;
            snapshotPath: string;
            staged: StagedAssetDir[];
            memSnapshots: MemoryAssetSnapshot[];
            installedAi: string[];
        },
    ): Promise<never> {
        const failures: unknown[] = [];
        try {
            // Preserve the retry journal across rollback, even if unlink fails.
            if (ctx.installedAi.length) {
                const previous = new DatabaseSync(":memory:");
                try {
                    previous.deserialize(ctx.currentBytes);
                    for (const ref of ctx.installedAi) reserveAiFile(previous, ref);
                    ctx.currentBytes = previous.serialize();
                } finally {
                    previous.close();
                }
            }
            await replace(ctx.currentBytes);
            for (const ref of ctx.installedAi)
                await this.#aiBlobStore.remove(ref).catch(() => {});
        } catch (cause) {
            failures.push(cause);
        }
        this.#auth?.clearSessionCache();
        this.#documentLockGrants?.clearAll();
        for (const item of [...ctx.staged].reverse()) {
            try {
                if (item.installed) {
                    await rm(item.dir, { recursive: true, force: true });
                    item.installed = false;
                }
                if (item.moved) {
                    await rename(item.old, item.dir);
                    item.moved = false;
                }
            } catch (cause) {
                failures.push(cause);
            }
        }
        for (const mem of ctx.memSnapshots) {
            try {
                mem.store.restoreMemory(mem.previous);
            } catch (cause) {
                failures.push(cause);
            }
        }
        try {
            await this.#settingsStore.update(ctx.previousSettings);
        } catch (cause) {
            failures.push(cause);
        }
        if (failures.length) {
            logger.error({
                event: "backup-restore-rollback-incomplete",
                snapshotPath: ctx.snapshotPath,
                error: String(error),
                failures: failures.map(String),
            });
            throw new AggregateError(
                [error, ...failures],
                "数据还原失败且自动回滚未完全成功，请查看服务端日志并使用还原前快照处理",
            );
        }
        logger.error({
            event: "backup-restore-rolled-back",
            snapshotPath: ctx.snapshotPath,
            error: String(error),
        });
        throw new Error(
            "数据还原失败，已自动回滚至还原前状态（备份快照已保留在服务器数据目录）",
        );
    }

    async restoreFromBackupZip(zipBytes: Uint8Array): Promise<{
        manifest: BackupManifest;
        snapshotCreated: boolean;
        snapshotPath: string;
        warnings: string[];
    }> {
        const { files, manifest, settings, warnings, preTasks } =
            await this.#unpack(zipBytes);
        const runRestore = async () => {
            const install = () => this.#store.exclusiveRestore(
                async (native, replace) => {
                    const currentBytes = await this.#snapshotNative(native);
                    const previousSettings = await this.#settingsStore.get();
                    const snapshot = await this.#rescueArchive(native, warnings);
                    const snapshotPath = await makeTempFile({
                        ...(this.#store.storagePath === ":memory:"
                            ? {}
                            : { dir: dirname(this.#store.storagePath) }),
                        prefix: "searcher-before-restore-",
                        suffix: ".zip",
                    });
                    await writeFile(snapshotPath, snapshot);

                    const staged: StagedAssetDir[] = [];
                    const installedAi: string[] = [];
                    const memSnapshots: MemoryAssetSnapshot[] =
                        this.#memoryAssetStores().filter(([kind]) => kind !== "ai-blobs").map(([kind, store]) => ({
                            kind,
                            store,
                            previous: store.snapshotMemory(),
                        }));
                    try {
                        for (const [kind, dir] of this.#assetDirs()) {
                            if (kind === "ai-blobs") continue;
                            await mkdir(dirname(dir), { recursive: true });
                            const stage = await makeTempDir({
                                dir: dirname(dir),
                                prefix: ".searcher-assets-",
                            });
                            const old = `${dir}.before-restore-${crypto.randomUUID()}`;
                            const item: StagedAssetDir = {
                                dir,
                                stage,
                                old,
                                moved: false,
                                installed: false,
                            };
                            staged.push(item);
                            const prefix = `assets/${kind}/`;
                            for (const [path, bytes] of Object.entries(files)) {
                                if (path.startsWith(prefix)) {
                                    await writeFile(
                                        join(stage, path.slice(prefix.length)),
                                        bytes,
                                    );
                                }
                            }
                        }
                        // Invalidate caches before swapping directories so lockless reads miss and wait on withLock.
                        this.#wallpaperService?.invalidateCache();
                        this.#iconService?.invalidateCache();
                        for (const item of staged) {
                            try {
                                await rename(item.dir, item.old);
                                item.moved = true;
                            } catch (error) {
                                if (!isNotFoundError(error)) {
                                    throw error;
                                }
                            }
                            await rename(item.stage, item.dir);
                            item.installed = true;
                        }
                        for (const mem of memSnapshots) {
                            const next = new Map<
                                string,
                                Uint8Array<ArrayBuffer>
                            >();
                            const prefix = `assets/${mem.kind}/`;
                            for (const [path, bytes] of Object.entries(files)) {
                                if (path.startsWith(prefix)) {
                                    const copy = new Uint8Array(
                                        bytes.byteLength,
                                    );
                                    copy.set(bytes);
                                    next.set(path.slice(prefix.length), copy);
                                }
                            }
                            mem.store.restoreMemory(next);
                        }
                        const incoming = new DatabaseSync(":memory:");
                        try {
                            incoming.deserialize(files["database.sqlite"]);
                            const boundary = reconcileAiRestore(native, incoming, manifest.createdAt, this.#now(), preTasks);
                            if (boundary !== null)
                                warnings.push(`AI 记录只能确认到备份时间 ${new Date(boundary).toISOString()}。其后的派发、用量、删除和预占可能缺失，已隔离未核实的任务正文并暂停调用。请管理员核对服务商账单、未决请求和限额后在备份页放行。`);
                            await installAiBackup(native, incoming, files, this.#aiBlobStore, installedAi);
                            // Finish verification before any reader or queued write
                            // can see the candidate database.
                            const candidate = new DatabaseStore(incoming);
                            await migrateDatabase(candidate);
                            await backfillDocumentMaterializedData(candidate);
                            await migrateInlineBlobsToDisk(candidate, {
                                avatarStore: this.#avatarAssetStore,
                                aiBlobStore: this.#aiBlobStore,
                                restoring: true,
                            });
                            await replace(incoming.serialize());
                        } finally {
                            incoming.close();
                        }
                        this.#auth?.clearSessionCache();
                        this.#documentLockGrants?.clearAll();
                        await this.#settingsStore.update(settings);
                    } catch (error) {
                        for (const item of staged) {
                            await rm(item.stage, {
                                recursive: true,
                                force: true,
                            }).catch(() => {});
                        }
                        await this.#rollbackRestore(error, replace, {
                            currentBytes,
                            previousSettings,
                            snapshotPath,
                            staged,
                            installedAi,
                            memSnapshots,
                        });
                    } finally {
                        this.#wallpaperService?.invalidateCache();
                        this.#iconService?.invalidateCache();
                        for (const item of staged) {
                            await rm(item.stage, {
                                recursive: true,
                                force: true,
                            }).catch(() => {});
                        }
                    }
                    return { snapshotPath, staged };
                },
            );
            const committed = await withAiRestoreLock(this.#store, this.#aiBlobStore, install);

            for (const item of committed.staged) {
                if (item.moved) {
                    await rm(item.old, {
                        recursive: true,
                        force: true,
                    }).catch(() => {});
                }
            }
            try {
                await collectAiAssets(this.#store, this.#aiBlobStore);
            } catch (error) {
                logger.warn({ event: "backup-restore-ai-cleanup-deferred", error: String(error) });
                warnings.push("数据已还原，旧 AI 文件清理未完成，将在后续清理时重试。");
            }
            return {
                manifest,
                snapshotCreated: true,
                snapshotPath: committed.snapshotPath,
                warnings,
            };
        };
        return await this.#withAssetLock(runRestore);
    }
}
