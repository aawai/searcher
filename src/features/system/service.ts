import { backup, DatabaseSync } from "node:sqlite";
import { dirname, join } from "@std/path";
import * as fflate from "fflate";
import { logger } from "@logger";
import { DatabaseStore } from "../../db/database.ts";
import { migrateDatabase } from "../../db/migrate.ts";
import { aiModels, aiProviders } from "../../db/ai-schema.ts";
import { auditLogs, documents, users, webapps } from "../../db/schema.ts";
import { and, count, eq, isNull, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import * as v from "@valibot/valibot";
import { encryptApiKey } from "../ai/crypto.ts";
import type {
    BackupManifest,
    ConfigExportDto,
    ConfigImportResultDto,
    SystemOverviewDto,
    SystemSettingsDto,
} from "./types.ts";
import { SystemSettingsStore } from "./settings-store.ts";
import { validateBackupConsistency } from "./backup-validator.ts";
import {
    type ConfigImportPreviewDto,
    isThemeId,
    THEME_IDS,
} from "../../shared/contracts.ts";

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

export interface SystemServiceDeps {
    store: DatabaseStore;
    settingsStore?: SystemSettingsStore;
    wallpaperService?: WallpaperService;
    iconService?: WebAppIconService;
    documentAssetStore?: DocumentAssetStore;
    now?: () => number;
}

export class SystemService {
    readonly #store: DatabaseStore;
    readonly #settingsStore: SystemSettingsStore;
    readonly #wallpaperService?: WallpaperService;
    readonly #iconService?: WebAppIconService;
    readonly #documentAssetStore?: DocumentAssetStore;
    readonly #now: () => number;
    #lockTail: Promise<void> = Promise.resolve();

    constructor(deps: SystemServiceDeps) {
        this.#store = deps.store;
        this.#settingsStore = deps.settingsStore ?? new SystemSettingsStore();
        this.#wallpaperService = deps.wallpaperService;
        this.#iconService = deps.iconService;
        this.#documentAssetStore = deps.documentAssetStore;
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

    #assetDirs(): Array<
        readonly ["wallpapers" | "icons" | "document-assets", string]
    > {
        const dirs: Array<
            readonly ["wallpapers" | "icons" | "document-assets", string]
        > = [];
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
        return dirs;
    }

    #withAssetLock<T>(fn: () => Promise<T>): Promise<T> {
        return this.#withLock(() => {
            const runWithDocAssets = () =>
                this.#documentAssetStore
                    ? this.#documentAssetStore.withLock(fn)
                    : fn();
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
        return await this.#store.run(async (db) => {
            const countOf = async (table: SQLiteTable, cond?: SQL) => {
                const [row] = await db.select({ count: count() }).from(table)
                    .where(cond).all();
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
        return await this.#store.run(async (db) => {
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
            await this.#store.run(async (db) => {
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

    async importConfig(
        config: unknown,
    ): Promise<ConfigImportResultDto> {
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
                    })
                );
            }

            // 仅在加密密钥检查与数据库持久化全部成功后更新系统设置，杜绝部分应用
            const updatedSettings = await this.#settingsStore.update(
                cfg.settings,
            );

            return {
                settings: updatedSettings,
                importedProvidersCount: createdProvidersCount +
                    updatedProvidersCount,
                createdProvidersCount,
                updatedProvidersCount,
                importedModelsCount,
            };
        });
    }

    async #snapshotNative(native: DatabaseSync): Promise<Uint8Array> {
        const path = await Deno.makeTempFile({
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
            return await Deno.readFile(path);
        } finally {
            await Deno.remove(path);
        }
    }

    async #archive(native: DatabaseSync): Promise<Uint8Array> {
        const zipFiles: fflate.AsyncZippable = {
            "database.sqlite": [await this.#snapshotNative(native), {
                level: 6,
            }],
        };
        const assets = {
            wallpapersCount: 0,
            iconsCount: 0,
            documentAssetsCount: 0,
        };
        for (const [kind, dir] of this.#assetDirs()) {
            try {
                for await (const entry of Deno.readDir(dir)) {
                    if (!entry.isFile) continue;
                    if (
                        kind === "wallpapers" &&
                        entry.name !== "manifest.json" &&
                        !/^[0-9a-fA-F-]+\.bin$/.test(entry.name)
                    ) {
                        continue;
                    }
                    if (
                        kind === "document-assets" &&
                        !/^[A-Za-z0-9_-]+\.bin$/.test(entry.name)
                    ) {
                        continue;
                    }
                    zipFiles[`assets/${kind}/${entry.name}`] = [
                        await Deno.readFile(join(dir, entry.name)),
                        { level: kind === "document-assets" ? 0 : 6 },
                    ];
                    if (entry.name !== "manifest.json") {
                        if (kind === "wallpapers") assets.wallpapersCount++;
                        else if (kind === "icons") assets.iconsCount++;
                        else assets.documentAssetsCount++;
                    }
                }
            } catch (error) {
                if (!(error instanceof Deno.errors.NotFound)) throw error;
            }
        }
        const countTable = (name: string) =>
            Number(
                native.prepare(`SELECT count(*) AS total FROM ${name}`).all()[0]
                    ?.total ?? 0,
            );
        const manifest: BackupManifest = {
            version: "1.0.0",
            createdAt: this.#now(),
            appName: "Searcher",
            counts: {
                users: countTable("users"),
                webapps: countTable("webapps"),
                documents: countTable("documents"),
                auditLogs: countTable("audit_logs"),
                aiProviders: countTable("ai_providers"),
                aiModels: countTable("ai_models"),
            },
            assets,
        };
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
        return await new Promise<Uint8Array>((resolve, reject) => {
            fflate.zip(
                zipFiles,
                (error, output) => error ? reject(error) : resolve(output),
            );
        });
    }

    async createFullBackupZip(): Promise<Uint8Array> {
        return await this.#withAssetLock(() =>
            this.#store.exclusiveNative((native) => this.#archive(native))
        );
    }

    async #unpack(zipBytes: Uint8Array): Promise<{
        files: fflate.Unzipped;
        manifest: BackupManifest;
        settings: SystemSettingsDto;
        warnings: string[];
    }> {
        if (zipBytes.length > 500 * 1024 * 1024) {
            throw new Error("备份文件不能超过 500 MB");
        }
        const files: fflate.Unzipped = {};
        let total = 0;
        let pending = 0;
        const unzip = new fflate.Unzip((file) => {
            const path = file.name;
            const asset =
                /^assets\/(wallpapers|icons|document-assets)\/([A-Za-z0-9_.-]+)$/
                    .exec(path);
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
            const limit = path === "database.sqlite"
                ? 100 * 1024 * 1024
                : asset?.[1] === "wallpapers"
                ? 5 * 1024 * 1024
                : asset?.[1] === "icons"
                ? 2 * 1024 * 1024
                : asset?.[1] === "document-assets"
                ? 25 * 1024 * 1024
                : 1024 * 1024;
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
                if (length > limit || total > 1024 * 1024 * 1024) {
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
            !files["manifest.json"] || !files["database.sqlite"] ||
            !files["assets/system-settings.json"]
        ) {
            throw new Error("备份文件不完整，缺少必要的数据或配置文件");
        }
        const decodeJson = <T>(bytes: Uint8Array): T =>
            JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        const manifest = decodeJson<BackupManifest>(files["manifest.json"]);
        if (manifest.version !== "1.0.0" || manifest.appName !== "Searcher") {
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
        try {
            testDb.deserialize(files["database.sqlite"]);
            if (
                testDb.prepare("PRAGMA quick_check").all()[0]?.quick_check !==
                    "ok" ||
                testDb.prepare("PRAGMA foreign_key_check").all().length
            ) {
                throw new Error("备份中的 SQLite 数据库完整性校验失败");
            }
            const backupMigration = testDb.prepare(
                "SELECT hash, created_at FROM __drizzle_migrations ORDER BY id DESC LIMIT 1",
            ).all()[0];
            // deno-lint-ignore require-await
            const currentMigrations = await this.#store.exclusiveNative(async (
                native,
            ) => native.prepare(
                "SELECT hash, created_at FROM __drizzle_migrations ORDER BY id",
            ).all());
            const currentHash = currentMigrations.at(-1)?.hash;
            const hasLegacyData = testDb.prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='notes'",
            ).all().length > 0;
            const knownMigration = currentMigrations.some((migration) =>
                migration.hash === backupMigration?.hash &&
                migration.created_at === backupMigration?.created_at
            );
            if (
                !backupMigration || !knownMigration ||
                (backupMigration.hash !== currentHash && !hasLegacyData)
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
                files["database.sqlite"] = await this.#snapshotNative(testDb);
                manifest.counts = {
                    users: manifest.counts.users,
                    webapps: manifest.counts.webapps,
                    documents: Number(
                        testDb.prepare(
                            "SELECT count(*) AS total FROM documents",
                        ).all()[0]?.total ?? 0,
                    ),
                    auditLogs: manifest.counts.auditLogs,
                    aiProviders: manifest.counts.aiProviders,
                    aiModels: manifest.counts.aiModels,
                };
                warnings.push(
                    "备份包含旧版便签数据；便签、便签版本历史与旧首页布局已忽略，不会恢复。现有笔记数据已保留。",
                );
            } else {
                validateBackupConsistency({ files, manifest, db: testDb });
            }
        } finally {
            testDb.close();
        }
        return { files, manifest, settings, warnings };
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

    async restoreFromBackupZip(zipBytes: Uint8Array): Promise<{
        manifest: BackupManifest;
        snapshotCreated: boolean;
        snapshotPath: string;
        warnings: string[];
    }> {
        const { files, manifest, settings, warnings } = await this.#unpack(
            zipBytes,
        );
        const runRestore = () =>
            this.#store.exclusiveNative(async (native, replace) => {
                const currentBytes = await this.#snapshotNative(native);
                const previousSettings = await this.#settingsStore.get();
                const snapshot = await this.#archive(native);
                const snapshotPath = await Deno.makeTempFile({
                    ...(this.#store.storagePath === ":memory:"
                        ? {}
                        : { dir: dirname(this.#store.storagePath) }),
                    prefix: "searcher-before-restore-",
                    suffix: ".zip",
                });
                await Deno.writeFile(snapshotPath, snapshot);

                const staged: Array<{
                    dir: string;
                    stage: string;
                    old: string;
                    moved: boolean;
                    installed: boolean;
                }> = [];
                try {
                    for (const [kind, dir] of this.#assetDirs()) {
                        await Deno.mkdir(dirname(dir), { recursive: true });
                        const stage = await Deno.makeTempDir({
                            dir: dirname(dir),
                            prefix: ".searcher-assets-",
                        });
                        const old =
                            `${dir}.before-restore-${crypto.randomUUID()}`;
                        const item = {
                            dir,
                            stage,
                            old,
                            moved: false,
                            installed: false,
                        };
                        staged.push(item);
                        for (const [path, bytes] of Object.entries(files)) {
                            const prefix = `assets/${kind}/`;
                            if (path.startsWith(prefix)) {
                                await Deno.writeFile(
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
                            await Deno.rename(item.dir, item.old);
                            item.moved = true;
                        } catch (error) {
                            if (!(error instanceof Deno.errors.NotFound)) {
                                throw error;
                            }
                        }
                        await Deno.rename(item.stage, item.dir);
                        item.installed = true;
                    }
                    await replace(files["database.sqlite"]);
                    await this.#settingsStore.update(settings);
                } catch (error) {
                    const failures: unknown[] = [];
                    try {
                        await replace(currentBytes);
                    } catch (cause) {
                        failures.push(cause);
                    }
                    for (const item of staged.reverse()) {
                        try {
                            if (item.installed) {
                                await Deno.remove(item.dir, {
                                    recursive: true,
                                });
                            }
                            if (item.moved) {
                                await Deno.rename(item.old, item.dir);
                            }
                        } catch (cause) {
                            failures.push(cause);
                        }
                    }
                    try {
                        await this.#settingsStore.update(previousSettings);
                    } catch (cause) {
                        failures.push(cause);
                    }
                    if (failures.length) {
                        logger.error({
                            event: "backup-restore-rollback-incomplete",
                            snapshotPath,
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
                        snapshotPath,
                        error: String(error),
                    });
                    throw new Error(
                        "数据还原失败，已自动回滚至还原前状态（备份快照已保留在服务器数据目录）",
                    );
                } finally {
                    this.#wallpaperService?.invalidateCache();
                    this.#iconService?.invalidateCache();
                    for (const item of staged) {
                        await Deno.remove(item.stage, { recursive: true })
                            .catch(() => {});
                    }
                }
                for (const item of staged) {
                    if (item.moved) {
                        await Deno.remove(item.old, { recursive: true });
                    }
                }
                return {
                    manifest,
                    snapshotCreated: true,
                    snapshotPath,
                    warnings,
                };
            });
        return await this.#withAssetLock(runRestore);
    }
}
