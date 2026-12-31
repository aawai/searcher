import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { SOURCE_LIMITS } from "../../shared/ai/sources.ts";
import { test, vi } from "vitest";

const fsStubs = vi.hoisted(() => ({
    rename: null as
        | null
        | ((oldPath: string, newPath: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...actual,
        rename: (oldPath: string, newPath: string) =>
            fsStubs.rename
                ? fsStubs.rename(String(oldPath), String(newPath))
                : actual.rename(oldPath, newPath),
    };
});
import { assertEquals, assertMatch, assertRejects } from "@std/assert";
import * as fflate from "fflate";
import { DatabaseSync } from "node:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { eq } from "drizzle-orm";
import { DatabaseStore, openDatabase } from "../../db/database.ts";
import { migrateInlineBlobsToDisk } from "../../db/blob-migrator.ts";
import { configurationId } from "../ai/capability-policy.ts";
import { guardDispatchModel } from "../ai/dispatch-model.ts";
import { discardPending, stageSource, unlinkSource } from "../ai/source-service.ts";
import { bindSourceBlobs } from "../ai/source-read.ts";
import { sourceIndexer, indexKind } from "../ai/source-index.ts";
import { aiBlobs, aiConversations, aiMessages, aiModels, aiProviders } from "../../db/ai-schema.ts";
import { documents, preferences, userAvatars, users } from "../../db/schema.ts";
import {
    AiBlobStore,
    AvatarAssetStore,
    computeSha256Hex,
    encodeBytesToBase64,
} from "../../internal/storage/binary-asset-store.ts";
import {
    insertTestUser,
    PNG_HEADER,
    SVG_SAMPLE,
    withTempDir,
    withTestStore,
} from "../../testing/helpers.ts";
import {
    collectAiAssets,
    holdAsset,
    insertAsset,
    readAiAsset,
    releaseAsset,
    withStagedAsset,
} from "../ai/asset-service.ts";
import { parseChatRequest } from "../ai/chat-request.ts";
import { BackupValidationError } from "./backup-validator.ts";
import { AiTaskService } from "../ai/task-service.ts";
import { readLimits, updateLimits, usageReport } from "../ai/usage-ledger.ts";
import { digest, retentionMs } from "../ai/task-state.ts";
import { aiRestoreBlock, assertAiDispatchAllowed, releaseAiRestore } from "../../db/ai-restore.ts";
import { SystemService } from "./service.ts";
import { SystemSettingsStore } from "./settings-store.ts";
import { AuthService } from "../auth/service.ts";
import { WallpaperService } from "../wallpaper/service.ts";
import { WebAppIconService } from "../webapp-icons/service.ts";
import { DocumentsService } from "../documents/service.ts";
import { DocumentAssetsService } from "../documents/assets.ts";
import { DocumentAssetStore } from "../documents/asset-store.ts";

const enc = (value: unknown): Uint8Array =>
    new TextEncoder().encode(JSON.stringify(value));

const patchZip = (
    base: fflate.Unzipped,
    updates: Record<string, Uint8Array | null>,
): Uint8Array => {
    const files: Record<string, Uint8Array> = { ...base };
    for (const [k, v] of Object.entries(updates)) {
        if (v === null) delete files[k];
        else files[k] = v;
    }
    return fflate.zipSync(files);
};

interface BackupEnv {
    dir: string;
    wallpaperDir: string;
    avatarDir: string;
    aiBlobDir: string;
    store: DatabaseStore;
    wallpaperService: WallpaperService;
    documentAssetStore: DocumentAssetStore;
    avatarAssetStore: AvatarAssetStore;
    aiBlobStore: AiBlobStore;
    settingsStore: SystemSettingsStore;
    systemService: SystemService;
    now: number;
    addUser: (
        username: string,
        overrides?: Partial<typeof users.$inferInsert>,
    ) => Promise<string>;
    savePng: (userId: string) => Promise<string>;
    backupFiles: () => Promise<fflate.Unzipped>;
    assertValidation: (
        zip: Uint8Array,
        expectedValid: boolean,
        pattern?: RegExp,
    ) => Promise<void>;
}

async function withBackupEnv(
    prefix: string,
    fn: (env: BackupEnv) => Promise<void>,
    opts: { fileDb?: boolean } = {},
) {
    await withTempDir(prefix, async (dir) => {
        const dbPath = opts.fileDb ? `${dir}/searcher.sqlite` : ":memory:";
        await withTestStore(async (store) => {
            const now = Date.now();
            const wallpaperDir = `${dir}/wallpapers`;
            const avatarDir = opts.fileDb ? `${dir}/avatars` : ":memory:";
            const aiBlobDir = opts.fileDb ? `${dir}/ai-blobs` : ":memory:";
            const wallpaperService = new WallpaperService(wallpaperDir);
            const documentAssetStore = new DocumentAssetStore(
                `${dir}/document-assets`,
            );
            const avatarAssetStore = new AvatarAssetStore(avatarDir);
            const aiBlobStore = new AiBlobStore(aiBlobDir);
            const settingsStore = new SystemSettingsStore(
                `${dir}/settings.json`,
            );
            const systemService = new SystemService({
                store,
                settingsStore,
                wallpaperService,
                iconService: new WebAppIconService(`${dir}/icons`),
                documentAssetStore,
                avatarAssetStore,
                aiBlobStore,
                now: () => now,
            });
            await fn({
                dir,
                wallpaperDir,
                avatarDir,
                aiBlobDir,
                store,
                wallpaperService,
                documentAssetStore,
                avatarAssetStore,
                aiBlobStore,
                settingsStore,
                systemService,
                now,
                addUser: (username, overrides) =>
                    insertTestUser(store, {
                        username,
                        createdAt: now,
                        ...overrides,
                    }),
                savePng: async (userId) =>
                    (await wallpaperService.saveWallpaper(userId, PNG_HEADER))
                        .id,
                backupFiles: async () =>
                    fflate.unzipSync(await systemService.createFullBackupZip()),
                assertValidation: async (zip, expectedValid, pattern) => {
                    const res = await systemService.validateBackupZip(zip);
                    assertEquals(res.valid, expectedValid);
                    if (pattern) assertMatch(res.error ?? "", pattern);
                },
            });
        }, dbPath);
    });
}

test("backup prevalidation: focal handling supports old manifest and validates new 0..1", async () => {
    await withBackupEnv("searcher_test_backup_focal_", async (env) => {
        const userId = await env.addUser("focaluser");
        const id = await env.savePng(userId);
        const unzipped = await env.backupFiles();
        const base = {
            id,
            userId,
            contentType: "image/png",
            size: PNG_HEADER.length,
            createdAt: env.now,
        };
        const cases: Array<[Record<string, unknown>, boolean, RegExp?]> = [
            [base, true],
            [{ ...base, focalX: 0.2, focalY: 0.8 }, true],
            [{ ...base, focalX: 1.5, focalY: 0.8 }, false, /非法记录|字段缺失/],
            [{ ...base, focalX: 0.5 }, true],
        ];
        for (const [entry, valid, pattern] of cases) {
            await env.assertValidation(
                patchZip(unzipped, {
                    "assets/wallpapers/manifest.json": enc([entry]),
                }),
                valid,
                pattern,
            );
        }
    });
});

test("backup prevalidation: payload presence and rejects extra unmanifested payloads", async () => {
    await withBackupEnv("searcher_test_backup_payload_", async (env) => {
        const userId = await env.addUser("payloaduser");
        const id = await env.savePng(userId);
        const unzipped = await env.backupFiles();
        const cases: Array<[Record<string, Uint8Array | null>, RegExp]> = [
            [{ [`assets/wallpapers/${id}.bin`]: null }, /资源文件不存在/],
            [
                { "assets/wallpapers/extra-unmanifested.bin": PNG_HEADER },
                /多余文件/,
            ],
            [
                { "assets/wallpapers/manifest.json": null },
                /缺少 manifest\.json 清单/,
            ],
        ];
        for (const [patch, pattern] of cases) {
            await env.assertValidation(
                patchZip(unzipped, patch),
                false,
                pattern,
            );
        }
    });
});

test("backup prevalidation: enforces payload size and magic bytes content-type consistency", async () => {
    await withBackupEnv("searcher_test_backup_magic_", async (env) => {
        const userId = await env.addUser("magicuser");
        const id = await env.savePng(userId);
        const unzipped = await env.backupFiles();
        const base = {
            id,
            userId,
            contentType: "image/png",
            size: PNG_HEADER.length,
            createdAt: env.now,
        };
        const cases: Array<[Record<string, Uint8Array | null>, RegExp]> = [
            [
                {
                    "assets/wallpapers/manifest.json": enc([
                        { ...base, size: 99999 },
                    ]),
                },
                /大小/,
            ],
            [
                {
                    [`assets/wallpapers/${id}.bin`]: SVG_SAMPLE,
                    "assets/wallpapers/manifest.json": enc([
                        { ...base, size: SVG_SAMPLE.length },
                    ]),
                },
                /不是有效的图片/,
            ],
            [
                {
                    "assets/wallpapers/manifest.json": enc([
                        { ...base, contentType: "image/jpeg" },
                    ]),
                },
                /实际内容类型/,
            ],
        ];
        for (const [patch, pattern] of cases) {
            await env.assertValidation(
                patchZip(unzipped, patch),
                false,
                pattern,
            );
        }
    });
});

test("backup prevalidation: enforces per-user quota limit (max 5 wallpapers)", async () => {
    await withBackupEnv("searcher_test_backup_quota_", async (env) => {
        const userId = await env.addUser("quotauser");
        const unzipped = await env.backupFiles();
        const records = [];
        const patch: Record<string, Uint8Array> = {};
        for (let i = 0; i < 6; i++) {
            const id = crypto.randomUUID();
            records.push({
                id,
                userId,
                contentType: "image/png",
                size: PNG_HEADER.length,
                createdAt: env.now + i,
            });
            patch[`assets/wallpapers/${id}.bin`] = PNG_HEADER;
        }
        patch["assets/wallpapers/manifest.json"] = enc(records);
        patch["manifest.json"] = enc({
            ...JSON.parse(new TextDecoder().decode(unzipped["manifest.json"])),
            assets: { wallpapersCount: 6, iconsCount: 0 },
        });
        await env.assertValidation(
            patchZip(unzipped, patch),
            false,
            /配额限制/,
        );
    });
});

test("backup prevalidation: enforces preference local refs exist AND are owned", async () => {
    await withBackupEnv("searcher_test_backup_pref_", async (env) => {
        const userAlice = await env.addUser("alice");
        const userBob = await env.addUser("bob");
        const aliceWp = await env.savePng(userAlice);
        const bobWp = await env.savePng(userBob);
        await env.store.run(async (db) => {
            await db.insert(preferences).values({
                userId: userAlice,
                backgroundImage: `/api/wallpaper/${aliceWp}`,
            });
        });

        await env.assertValidation(
            await env.systemService.createFullBackupZip(),
            true,
        );

        const danglingId = crypto.randomUUID();
        const cases: Array<
            [Partial<typeof preferences.$inferInsert>, boolean, RegExp?]
        > = [
            [
                { backgroundImage: `/api/wallpaper/${danglingId}` },
                false,
                /不存在/,
            ],
            [
                { backgroundImage: `/api/wallpaper/${bobWp}` },
                false,
                /不属于该用户/,
            ],
            [{ backgroundImage: "https://example.com/pic.jpg" }, true],
            [
                {
                    backgroundImage: `/api/wallpaper/${aliceWp}`,
                    darkWallpaperMode: "custom",
                    darkBackgroundImage: `/api/wallpaper/${danglingId}`,
                },
                false,
                /不存在/,
            ],
            [
                { darkBackgroundImage: `/api/wallpaper/${bobWp}` },
                false,
                /不属于该用户/,
            ],
        ];
        for (const [update, valid, pattern] of cases) {
            await env.store.run(async (db) => {
                await db.update(preferences).set(update);
            });
            await env.assertValidation(
                await env.systemService.createFullBackupZip(),
                valid,
                pattern,
            );
        }
    });
});

test("backup restore: validates before restore and fails closed on corrupted backup", async () => {
    await withBackupEnv("searcher_test_restore_fail_", async (env) => {
        const userId = await env.addUser("restoreuser", {
            displayName: "Restore User",
        });
        const wallpaperId = await env.savePng(userId);
        const corruptedZip = patchZip(await env.backupFiles(), {
            [`assets/wallpapers/${wallpaperId}.bin`]: null,
        });

        await assertRejects(
            () => env.systemService.restoreFromBackupZip(corruptedZip),
            Error,
            "资源文件不存在",
        );
        const remainingUsers = await env.store.run((db) =>
            db.select().from(users).where(eq(users.id, userId)).all(),
        );
        assertEquals(
            remainingUsers.map((u) => u.displayName),
            ["Restore User"],
        );
        assertEquals(
            (await env.wallpaperService.getWallpaper(wallpaperId, userId))
                ?.record.id,
            wallpaperId,
        );
    });
});

test("backup smoke: roundtrip full backup and restore preserves wallpaper files and database", async () => {
    await withBackupEnv(
        "searcher_test_smoke_",
        async (env) => {
            const userId = await env.addUser("smokeuser");
            const wallpaperId = await env.savePng(userId);
            await env.store.run(async (db) => {
                await db.insert(preferences).values({
                    userId,
                    backgroundImage: `/api/wallpaper/${wallpaperId}`,
                });
            });

            const documentsService = new DocumentsService(env.store, () => env.now, env.documentAssetStore);
            const assetsService = new DocumentAssetsService(env.store, () => env.now, env.documentAssetStore);
            const requestId = crypto.randomUUID();
            const input = {
                requestId,
                title: "Backup document",
                body: "Original body",
            };
            const document = await documentsService.create(userId, input);
            const asset = await assetsService.upload(userId, document.id, {
                bytes: PNG_HEADER,
                mimeType: "image/png",
                originalName: "backup.png",
            });
            const saved = await documentsService.update(userId, document.id, {
                version: document.version,
                body: `![backup](asset://${asset.assetId})`,
                origin: "manual",
            });

            const zipBytes = await env.systemService.createFullBackupZip();
            const validation =
                await env.systemService.validateBackupZip(zipBytes);
            assertEquals(validation.valid, true);
            assertEquals(validation.manifest?.assets.wallpapersCount, 1);

            await env.wallpaperService.deleteWallpaper(wallpaperId, userId);
            await env.store.run(async (db) => {
                await db.update(preferences).set({ backgroundImage: null });
            });
            await documentsService.permanentDelete(
                userId,
                document.id,
                saved.version,
            );
            assertEquals(
                await env.wallpaperService.getWallpaper(wallpaperId, userId),
                null,
            );

            const restoreResult =
                await env.systemService.restoreFromBackupZip(zipBytes);
            assertEquals(restoreResult.snapshotCreated, true);
            assertEquals(restoreResult.manifest.appName, "Searcher");
            assertEquals(restoreResult.warnings, []);

            const restoredWallpaper = await env.wallpaperService.getWallpaper(
                wallpaperId,
                userId,
            );
            assertEquals(restoredWallpaper !== null, true);
            assertEquals(restoredWallpaper?.bytes, PNG_HEADER);

            const restoredPrefs = await env.store.run((db) =>
                db
                    .select({ bg: preferences.backgroundImage })
                    .from(preferences)
                    .all(),
            );
            assertEquals(restoredPrefs[0]?.bg, `/api/wallpaper/${wallpaperId}`);
            const restarted = new DocumentsService(env.store, () => env.now, env.documentAssetStore);
            const replay = await restarted.create(userId, input);
            assertEquals(replay.id, document.id);
            assertEquals(replay.receipt, {
                requestId,
                kind: "create",
                documentId: document.id,
                version: 1,
            });
            assertEquals(replay.body, saved.body);
            assertEquals(
                (await restarted.list(userId)).items.map(({ id }) => id),
                [document.id],
            );
            assertEquals(
                (await documentsService.get(userId, document.id)).body,
                saved.body,
            );
            assertEquals(
                (await assetsService.read(userId, document.id, asset.assetId))
                    .bytes,
                PNG_HEADER,
            );
            assertEquals(
                (await documentsService.versions(userId, document.id)).map(
                    (v) => v.reason,
                ),
                ["manual", "snapshot"],
            );
        },
        { fileDb: true },
    );
});

test("backup prevalidation: wallpaperPresentations local references must exist and be owned by the user", async () => {
    await withBackupEnv("searcher_test_backup_comp_", async (env) => {
        const userAlice = await env.addUser("alice_comp");
        const userBob = await env.addUser("bob_comp");
        const aliceWp = await env.savePng(userAlice);
        const bobWp = await env.savePng(userBob);

        await env.store.run(async (db) => {
            await db.insert(preferences).values({
                userId: userAlice,
                wallpaperPresentations: JSON.stringify({
                    [`/api/wallpaper/${aliceWp}`]: { focalX: 0.3, focalY: 0.7 },
                    "https://example.com/remote.jpg": {
                        focalX: 0.5,
                        focalY: 0.5,
                    },
                }),
            });
        });

        await env.assertValidation(
            await env.systemService.createFullBackupZip(),
            true,
        );

        const cases: Array<[Record<string, unknown>, RegExp]> = [
            [
                { [`/api/wallpaper/${bobWp}`]: { focalX: 0.1, focalY: 0.9 } },
                /不属于该用户/,
            ],
            [
                {
                    [`/api/wallpaper/${crypto.randomUUID()}`]: {
                        focalX: 0.5,
                        focalY: 0.5,
                    },
                },
                /不存在/,
            ],
        ];
        for (const [presentations, pattern] of cases) {
            await env.store.run(async (db) => {
                await db.update(preferences).set({
                    wallpaperPresentations: JSON.stringify(presentations),
                });
            });
            await env.assertValidation(
                await env.systemService.createFullBackupZip(),
                false,
                pattern,
            );
        }
    });
});

test("backup concurrency: concurrent backup and delete produces consistent valid backup and ignores transient .deleting files", async () => {
    await withBackupEnv("searcher_test_backup_concurrent_", async (env) => {
        const userId = await env.addUser("concurrent_user");
        const wp1 = await env.savePng(userId);
        const wp2 = await env.savePng(userId);

        await writeFile(
            `${env.wallpaperDir}/${wp1}.bin.deleting`,
            "transient-deleting",
            "utf8",
        );
        await writeFile(
            `${env.wallpaperDir}/staging-upload.tmp`,
            "transient-upload",
            "utf8",
        );

        const [backupZip, deleteResult] = await Promise.all([
            env.systemService.createFullBackupZip(),
            env.wallpaperService.deleteWallpaper(wp2, userId),
        ]);
        assertEquals(deleteResult, true);
        await env.assertValidation(backupZip, true);

        const paths = Object.keys(fflate.unzipSync(backupZip));
        assertEquals(
            paths.some((p) => p.includes(".deleting")),
            false,
        );
        assertEquals(
            paths.some((p) => p.includes(".tmp")),
            false,
        );
    });
});

test("legacy backup: accepts old tables, preserves documents and ignores sticky data with warnings", async () => {
    await withBackupEnv("searcher_legacy_backup_", async (env) => {
        const legacyPath = `${env.dir}/legacy.sqlite`;
        const legacyNative = new DatabaseSync(legacyPath);
        const legacyStore = new DatabaseStore(legacyNative);
        try {
            // The last pre-unification release ends at migration 0023.
            const migrations = readMigrationFiles({
                migrationsFolder: "./drizzle",
            }).slice(0, 24);
            legacyNative.exec(
                "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)",
            );
            for (const migration of migrations) {
                legacyStore.migrate(migration.sql);
                legacyNative
                    .prepare(
                        "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
                    )
                    .run(migration.hash, migration.folderMillis);
            }
            legacyNative.exec(`
                INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
                    VALUES ('owner', 'owner', 'Owner', 'hash', 1, 1);
                INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                    VALUES ('kept', 'owner', 'Preserved document', 'quartz reference', 1, 1);
                INSERT INTO document_versions (id, document_id, user_id, version, title, body, reason, created_at)
                    VALUES ('version', 'kept', 'owner', 1, 'Preserved document', 'quartz reference', 'snapshot', 1);
                INSERT INTO notes (id, user_id, title, current_body, content, created_at, updated_at)
                    VALUES ('discarded', 'owner', 'Legacy paper', 'must not migrate', 'must not migrate', 1, 1);
                INSERT INTO note_versions (id, note_id, user_id, version, body, created_at)
                    VALUES ('legacy-version', 'discarded', 'owner', 1, 'must not migrate', 1);
                INSERT INTO note_layouts (id, note_id, user_id, device_class, x, y, updated_at)
                    VALUES ('legacy-layout', 'discarded', 'owner', 'desktop', 10, 20, 1);
            `);
            const baseFiles = await env.backupFiles();
            const legacyManifest = enc({
                version: "1.0.0",
                createdAt: 1,
                appName: "Searcher",
                counts: {
                    users: 1,
                    webapps: 0,
                    notes: 1,
                    auditLogs: 0,
                    aiProviders: 0,
                    aiModels: 0,
                },
                assets: { wallpapersCount: 0, iconsCount: 0 },
            });
            const zip = patchZip(baseFiles, {
                "database.sqlite": await readFile(legacyPath).then(
                    (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength),
                ),
                "manifest.json": legacyManifest,
            });
            const validation = await env.systemService.validateBackupZip(zip);
            assertEquals(validation.valid, true);
            assertEquals(validation.manifest?.counts.documents, 1);
            assertEquals(validation.warnings?.length, 1);
            assertMatch(
                validation.warnings?.[0] ?? "",
                /便签.*已忽略.*不会恢复/,
            );

            legacyNative.exec(
                "UPDATE __drizzle_migrations SET hash='unknown-release' WHERE id=(SELECT max(id) FROM __drizzle_migrations)",
            );
            const incompatible = patchZip(baseFiles, {
                "database.sqlite": await readFile(legacyPath).then(
                    (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength),
                ),
                "manifest.json": legacyManifest,
            });
            await env.assertValidation(incompatible, false, /迁移版本.*不兼容/);
            await assertRejects(
                () => env.systemService.restoreFromBackupZip(incompatible),
                Error,
                "迁移版本与当前服务不兼容",
            );
            assertEquals(
                (await env.systemService.getOverview()).totalDocuments,
                0,
            );

            const restored = await env.systemService.restoreFromBackupZip(zip);
            assertEquals(restored.warnings[0], validation.warnings?.[0]);
            assertMatch(restored.warnings.join(""), /暂停调用/);
            const document = await new DocumentsService(env.store).get(
                "owner",
                "kept",
            );
            assertEquals(document.body, "quartz reference");
            assertEquals(document.displayTitle, "Preserved document");
            assertEquals(
                (await env.systemService.getOverview()).totalDocuments,
                1,
            );
            await env.store.exclusiveNative((native) => {
                assertEquals(
                    native
                        .prepare(
                            "SELECT name FROM sqlite_master WHERE name IN ('notes', 'note_versions', 'note_layouts', 'notes_fts')",
                        )
                        .all(),
                    [],
                );
                assertEquals(native.prepare("SELECT id FROM documents").all(), [
                    { id: "kept" },
                ]);
                assertEquals(
                    native.prepare("SELECT body FROM document_versions").all(),
                    [{ body: "quartz reference" }],
                );
                return Promise.resolve();
            });
        } finally {
            await legacyStore.close();
        }
    });
});

test("system overview and backup count only unified documents", async () => {
    await withBackupEnv("searcher_document_stats_", async (env) => {
        await env.addUser("owner", {
            id: "owner",
            displayName: "Owner",
            createdAt: 1,
        });
        const documents = new DocumentsService(env.store);
        await documents.create("owner", {
            title: null,
            body: "Home paper",
            isHomeFixed: true,
        });
        await documents.create("owner", {
            title: "Library document",
            body: "",
        });
        const deleted = await documents.create("owner", {
            title: "Deleted",
            body: "",
        });
        await documents.softDelete("owner", deleted.id, deleted.version);

        assertEquals((await env.systemService.getOverview()).totalDocuments, 2);
        const validation = await env.systemService.validateBackupZip(
            await env.systemService.createFullBackupZip(),
        );
        assertEquals(validation.valid, true);
        assertEquals(validation.manifest?.counts.documents, 3);
        assertEquals(validation.warnings, []);
    });
});

test("backup restore: serializes with iconService.saveIcon and invalidates icon cache before swap", async () => {
    await withBackupEnv(
        "searcher_test_backup_icon_lock_",
        async (env) => {
            const iconService = new WebAppIconService(`${env.dir}/icons`);
            const systemService = new SystemService({
                store: env.store,
                settingsStore: new SystemSettingsStore(
                    `${env.dir}/settings.json`,
                ),
                wallpaperService: env.wallpaperService,
                iconService,
                now: () => env.now,
            });
            const backupZip = await systemService.createFullBackupZip();
            const validPng = Uint8Array.from(
                atob(
                    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
                ),
                (ch) => ch.charCodeAt(0),
            );

            const events: string[] = [];
            const { rename: origRename } =
                await vi.importActual<typeof import("node:fs/promises")>(
                    "node:fs/promises",
                );
            const restoreStarted = Promise.withResolvers<void>();
            const releaseRestore = Promise.withResolvers<void>();
            let sawIconSwap = false;
            fsStubs.rename = async (oldPath, newPath) => {
                if (
                    !sawIconSwap &&
                    String(oldPath) === `${env.dir}/icons` &&
                    String(newPath).includes(".before-restore-")
                ) {
                    sawIconSwap = true;
                    events.push("restore-swap-icons");
                    restoreStarted.resolve();
                    await releaseRestore.promise;
                }
                return await origRename(oldPath, newPath);
            };
            try {
                const restorePromise =
                    systemService.restoreFromBackupZip(backupZip);
                await restoreStarted.promise;

                const saveIconPromise = iconService
                    .saveIcon(null, validPng)
                    .then(() => {
                        events.push("icon-saved");
                    });

                // Give saveIcon a chance to sneak in if it isn't blocked by #withAssetLock.
                await new Promise((resolve) => setTimeout(resolve, 40));
                events.push("restore-finishing");
                releaseRestore.resolve();

                await Promise.all([restorePromise, saveIconPromise]);
                assertEquals(events, [
                    "restore-swap-icons",
                    "restore-finishing",
                    "icon-saved",
                ]);
            } finally {
                fsStubs.rename = null;
            }
        },
        { fileDb: true },
    );
});

test("backup prevalidation: validates fs-backed document assets presence, size, and rejects extra files", async () => {
    await withBackupEnv(
        "searcher_test_backup_doc_assets_",
        async (env) => {
            const userId = await env.addUser("docassetuser");
            const docAssetStore = new DocumentAssetStore(
                `${env.dir}/document-assets`,
            );
            const docsService = new DocumentsService(
                env.store,
                () => env.now,
                docAssetStore,
            );
            const assetsService = new DocumentAssetsService(
                env.store,
                () => env.now,
                docAssetStore,
            );
            const doc = await docsService.create(userId, {
                title: "PDF Note",
                body: "Body",
            });
            const pdfBytes = new TextEncoder().encode("%PDF-1.7\nhello\n");
            const pdf = await assetsService.upload(userId, doc.id, {
                bytes: pdfBytes,
                mimeType: "application/pdf",
                originalName: "guide.pdf",
            });

            const zipBytes = await env.systemService.createFullBackupZip();
            const validation =
                await env.systemService.validateBackupZip(zipBytes);
            assertEquals(validation.valid, true);
            assertEquals(validation.manifest?.assets.documentAssetsCount, 1);

            const files = fflate.unzipSync(zipBytes);
            assertEquals(
                files[`assets/document-assets/${pdf.assetId}.bin`],
                pdfBytes,
            );

            // Missing payload rejected
            const missing = { ...files };
            delete missing[`assets/document-assets/${pdf.assetId}.bin`];
            await env.assertValidation(
                fflate.zipSync(missing),
                false,
                /资源文件不存在/,
            );

            // Extra unregistered file rejected
            const extra = {
                ...files,
                "assets/document-assets/rogue.bin": new Uint8Array([1, 2, 3]),
            };
            await env.assertValidation(
                fflate.zipSync(extra),
                false,
                /未登记的文件/,
            );

            // Roundtrip restore brings file back after permanentDelete
            await docsService.permanentDelete(userId, doc.id, doc.version);
            assertEquals(
                await docAssetStore.readBytes(`fs:${pdf.assetId}.bin`),
                null,
            );
            await env.systemService.restoreFromBackupZip(zipBytes);
            assertEquals(
                await docAssetStore.readBytes(`fs:${pdf.assetId}.bin`),
                pdfBytes,
            );
        },
        { fileDb: true },
    );
});

test("backup prevalidation: legacy backup with notes table and sqlite: document_assets migrates before validating", async () => {
    await withBackupEnv("searcher_legacy_sqlite_asset_", async (env) => {
        const legacyPath = `${env.dir}/legacy-assets.sqlite`;
        const legacyNative = new DatabaseSync(legacyPath);
        const legacyStore = new DatabaseStore(legacyNative);
        try {
            const migrations = readMigrationFiles({
                migrationsFolder: "./drizzle",
            }).slice(0, 24);
            legacyNative.exec(
                "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)",
            );
            for (const migration of migrations) {
                legacyStore.migrate(migration.sql);
                legacyNative
                    .prepare(
                        "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
                    )
                    .run(migration.hash, migration.folderMillis);
            }
            legacyNative.exec(`
                INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
                    VALUES ('owner', 'owner', 'Owner', 'hash', 1, 1);
                INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                    VALUES ('kept', 'owner', 'Preserved', 'hello', 1, 1);
                INSERT INTO document_assets (
                    id, document_id, user_id, mime_type, byte_size, sha256,
                    original_name, storage_ref, data, created_at
                ) VALUES (
                    'legacy-img', 'kept', 'owner', 'image/png', 4, 'abc',
                    'old.png', 'sqlite:legacy-img', X'89504E47', 1
                );
                INSERT INTO notes (id, user_id, title, current_body, content, created_at, updated_at)
                    VALUES ('discarded', 'owner', 'Legacy paper', 'x', 'x', 1, 1);
            `);
            const baseFiles = await env.backupFiles();
            const zip = patchZip(baseFiles, {
                "database.sqlite": await readFile(legacyPath).then(
                    (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength),
                ),
                "manifest.json": enc({
                    version: "1.0.0",
                    createdAt: 1,
                    appName: "Searcher",
                    counts: {
                        users: 1,
                        webapps: 0,
                        notes: 1,
                        auditLogs: 0,
                        aiProviders: 0,
                        aiModels: 0,
                    },
                    assets: { wallpapersCount: 0, iconsCount: 0 },
                }),
            });
            const validation = await env.systemService.validateBackupZip(zip);
            assertEquals(validation.valid, true);
            assertEquals(validation.warnings?.length, 1);
        } finally {
            await legacyStore.close();
        }
    });
});

test("backup export: database remains readable and writable during archive packaging", async () => {
    await withBackupEnv(
        "searcher_test_backup_lock_release_",
        async (env) => {
            await env.addUser("snapshot_owner");
            const settingsStore = new SystemSettingsStore(
                `${env.dir}/settings-concurrent.json`,
            );
            const origGet = settingsStore.get.bind(settingsStore);
            let concurrentReadCount = -1;
            let concurrentWriteDone = false;
            settingsStore.get = async () => {
                // Runs inside #packageArchive, strictly after exclusiveNative has been released.
                const existing = await env.store.read((db) =>
                    db.select({ id: users.id }).from(users).all(),
                );
                concurrentReadCount = existing.length;
                await insertTestUser(env.store, {
                    username: "during_packaging_user",
                    createdAt: env.now + 1,
                });
                concurrentWriteDone = true;
                return await origGet();
            };

            const systemService = new SystemService({
                store: env.store,
                settingsStore,
                wallpaperService: env.wallpaperService,
                now: () => env.now,
            });

            const zipBytes = await systemService.createFullBackupZip();
            assertEquals(concurrentReadCount, 1);
            assertEquals(concurrentWriteDone, true);

            const validation = await systemService.validateBackupZip(zipBytes);
            assertEquals(validation.valid, true);
            assertEquals(validation.manifest?.counts.users, 1);

            const liveUsers = await env.store.read((db) =>
                db.select({ id: users.id }).from(users).all(),
            );
            assertEquals(liveUsers.length, 2);
        },
        { fileDb: true },
    );
});

async function restoredRef(env: BackupEnv, id: string) {
    const [row] = await env.store.read((db) =>
        db.select().from(aiBlobs).where(eq(aiBlobs.id, id)).all(),
    );
    assertMatch(row.storageRef ?? "", /^fs:[\da-f-]{36}\.bin$/);
    assertEquals(row.storageRef === `fs:${id}.bin`, false);
    return row.storageRef!;
}

async function seedDiskAvatarAndAiBlob(env: BackupEnv, userId: string) {
    const avatarId = crypto.randomUUID();
    const convId = crypto.randomUUID();
    const blobId = crypto.randomUUID();
    const origBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const dispBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 6, 7]);
    const blobBytes = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 9, 10, 11, 12, 13,
    ]);
    const origRef = await env.avatarAssetStore.write(
        `${avatarId}-orig`,
        origBytes,
    );
    const dispRef = await env.avatarAssetStore.write(
        `${avatarId}-disp`,
        dispBytes,
    );
    const blobRef = await env.aiBlobStore.write(blobId, blobBytes);
    const origSha = await computeSha256Hex(origBytes);
    const dispSha = await computeSha256Hex(dispBytes);
    const blobSha = await computeSha256Hex(blobBytes);

    await env.store.run(async (db) => {
        await db.insert(userAvatars).values({
            userId,
            avatarId,
            originalMimeType: "image/png",
            originalByteSize: origBytes.byteLength,
            originalWidth: 64,
            originalHeight: 64,
            originalStorageRef: origRef,
            originalSha256: origSha,
            originalData: null,
            displayMimeType: "image/png",
            displayByteSize: dispBytes.byteLength,
            displaySize: 64,
            displayStorageRef: dispRef,
            displaySha256: dispSha,
            displayData: null,
            cropX: 0,
            cropY: 0,
            cropSize: 1,
            updatedAt: env.now,
        });
        await db.insert(aiConversations).values({
            id: convId,
            userId,
            title: "Backup AI Chat",
            createdAt: env.now,
            updatedAt: env.now,
        });
        await db.insert(aiBlobs).values({
            id: blobId,
            userId,
            conversationId: convId,
            state: "ready",
            mimeType: "image/png",
            storageRef: blobRef,
            sha256: blobSha,
            data: null,
            size: blobBytes.byteLength,
            createdAt: env.now,
        });
    });
    await env.store.nativeTransaction((db) => db.prepare(
        "INSERT INTO ai_asset_holds(asset_id,kind,holder_id,conversation_id) VALUES(?,'conversation',?,?)",
    ).run(blobId, convId, convId));

    return {
        avatarId,
        convId,
        blobId,
        origBytes,
        dispBytes,
        blobBytes,
        origRef,
        dispRef,
        blobRef,
        origSha,
        dispSha,
        blobSha,
    };
}

test("backup 2.0.0: pre-custody disk originals retain their IDs and verified holds on isolated restore", async () => {
    await withBackupEnv("searcher_backup_before_custody_", async (env) => {
        const native = new DatabaseSync(":memory:");
        const legacy = new DatabaseStore(native);
        try {
            native.exec(
                "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT,hash TEXT NOT NULL,created_at NUMERIC)",
            );
            for (const migration of readMigrationFiles({
                migrationsFolder: "./drizzle",
            }).slice(0, 62)) {
                legacy.migrate(migration.sql);
                native
                    .prepare(
                        "INSERT INTO __drizzle_migrations(hash,created_at) VALUES(?,?)",
                    )
                    .run(migration.hash, migration.folderMillis);
            }
            native.exec(`INSERT INTO users(id,username,display_name,password_hash,created_at,updated_at) VALUES('owner','owner','owner','hash',1,1);
                INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('chat','owner','Chat',1,1);
                INSERT INTO ai_blobs(id,user_id,conversation_id,mime_type,storage_ref,size,created_at) VALUES('old','owner','chat','image/png','fs:old.bin',3,1);`);
            const files = await env.backupFiles();
            const manifest = JSON.parse(
                new TextDecoder().decode(files["manifest.json"]),
            );
            manifest.counts.users = 1;
            manifest.assets.aiBlobsCount = 1;
            const bytes = new Uint8Array([1, 2, 3]);
            const zip = patchZip(files, {
                "database.sqlite": native.serialize(),
                "manifest.json": enc(manifest),
                "assets/ai-blobs/old.bin": bytes,
            });
            await env.assertValidation(zip, true);
            assertEquals(
                await readAiAsset(env.store, env.aiBlobStore, "owner", "old"),
                null,
            );
            const local = await seedDiskAvatarAndAiBlob(env, await env.addUser("previous"));
            await withTestStore(async (sibling) => {
                const shared = new AiBlobStore(env.aiBlobDir);
                const siblingOwner = await insertTestUser(sibling, { username: "sibling" });
                const other = await seedDiskAvatarAndAiBlob({ ...env, store: sibling, aiBlobStore: shared, avatarAssetStore: new AvatarAssetStore(":memory:") }, siblingOwner);
                const collision = await shared.write("old", other.blobBytes);
                await env.systemService.restoreFromBackupZip(zip);
                assertEquals(await shared.readBytes(local.blobRef), null);
                assertEquals(await shared.readBytes(collision), other.blobBytes);
                const original = await shared.readBytes(other.blobRef);
                assertEquals(original, other.blobBytes);
                assertEquals(await computeSha256Hex(original!), other.blobSha);
            }, env.dir + "/sibling.sqlite");
            const asset = await readAiAsset(
                env.store,
                env.aiBlobStore,
                "owner",
                "old",
                { kind: "conversation", id: "chat" },
            );
            assertEquals(asset?.bytes, bytes);
            assertEquals(asset?.sha256, await computeSha256Hex(bytes));
            // An imported legacy path is no longer borrowed once installation
            // has assigned a private file. The next restore can retire it.
            const first = await restoredRef(env, "old");
            await env.systemService.restoreFromBackupZip(zip);
            assertEquals(await env.aiBlobStore.readBytes(first), null);
            assertEquals(await env.aiBlobStore.readBytes(await restoredRef(env, "old")), bytes);
        } finally {
            await legacy.close();
        }
    }, { fileDb: true });
});

test("backup freezes image slots and removes only the copy's empty image conversations", async () => {
    await withBackupEnv("searcher_backup_image_", async (env) => {
        const owner = await env.addUser("drawer");
        await env.store.nativeTransaction(db => {
            for (const id of ["empty", "partial", "pending"]) {
                db.prepare("INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES(?,?,'image',1,1)")
                    .run(id, owner);
                const payload = { conversationId: null, expectedRevision: 0, expectedBranchRevision: 0,
                    expectedActiveLeafMessageId: null, modelPk: "m", sourceId: null, edit: false };
                db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,kind,payload_json,provider_id,model_id,conversation_id,
                    budget_json,confirmed,status,created_at,updated_at) VALUES(?,?,?,'image-generation',?,'p','m',?,'{}',1,?,1,1)`)
                    .run(id, owner, digest(id), JSON.stringify(payload), id, id === "empty" ? "queued" : "running");
                if (id === "empty") continue;
                const parts = [{ type: "image-pending", position: id === "partial" ? 2 : 1, taskId: id, prompt: "PC", size: "16:9" }];
                db.prepare(`INSERT INTO ai_messages(id,conversation_id,task_id,role,content,status,parts_json,created_at)
                    VALUES(?,?,?,'assistant','','streaming',?,2)`)
                    .run(id, id, id, JSON.stringify(id === "partial" ? [{ type: "image-deleted", position: 1 }, ...parts] : parts));
                db.prepare(`INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,prepared_at,dispatched_at)
                    VALUES(?,?,?,1,'p','m','dispatching','USD',1,1,1)`).run(id, id, owner);
            }
        });
        const files = await env.backupFiles();
        const snapshot = new DatabaseSync(":memory:");
        try {
            snapshot.deserialize(files["database.sqlite"]);
            assertEquals(snapshot.prepare("SELECT id FROM ai_conversations WHERE id='empty'").get(), undefined);
            assertEquals(snapshot.prepare(`SELECT m.status,c.active_leaf_message_id,m.parts_json->>'$[#-1].type',m.parts_json->>'$[#-1].uncertain'
                FROM ai_messages m JOIN ai_conversations c ON m.conversation_id=c.id ORDER BY m.id`).all().map(r => Object.values(r)),
                [["complete", "partial", "image-failed", 1], ["interrupted", null, "image-failed", 1]]);
        } finally { snapshot.close(); }
        await env.store.nativeTransaction(db => {
            assertEquals(db.prepare("SELECT count(*) n FROM ai_messages WHERE status='streaming'").get()?.n, 2);
            assertEquals(db.prepare("SELECT count(*) n FROM ai_conversations").get()?.n, 3);
        });
    });
});

test("backup and legacy restore freeze paid work before the queue reopens", async () => {
    await withBackupEnv("searcher_backup_queue_", async (env) => {
        const owner = await env.addUser("queueowner");
        const target = { providerId: "local", modelId: "model", authorizationVersion: "v1" };
        const request = (key: string) => ({
            kind: "probe", requestKey: key, payload: { key }, confirmUnknownCost: true,
        });
        const legacy = await env.store.exclusiveNative(async (db) => {
            const scope = `user:${owner}`;
            updateLimits(db, scope, { ...readLimits(db, scope).limits, maxCostMicros: 500 }, 0);
            for (const key of ["queued", "prepared", "dispatching"]) {
                db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,request_hash,kind,payload_json,target_json,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                    VALUES(?,?,?,?,'probe',?,?,'local','model','{}',1,?,?,?)`)
                    .run(key, owner, digest(key), digest(request(key)), JSON.stringify(request(key).payload), JSON.stringify(target), key === "queued" ? "queued" : "running", env.now, env.now);
                if (key !== "queued")
                    db.prepare(`INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,upper_micros,currency,images,prepared_at,dispatched_at)
                        VALUES(?,?,?,1,'local','model',?,100,'USD',1,?,?)`)
                        .run(key, key, owner, key, env.now, key === "dispatching" ? env.now : null);
            }
            return db.serialize();
        });
        const zip = await env.systemService.createFullBackupZip();
        const files = fflate.unzipSync(zip);
        const rows = (db: DatabaseSync) => db.prepare("SELECT status FROM ai_tasks ORDER BY id").all().map(r => r.status);
        assertEquals(await env.store.nativeTransaction(rows), ["running", "running", "queued"]);
        const snapshot = new DatabaseSync(":memory:");
        try {
            snapshot.deserialize(files["database.sqlite"]);
            assertEquals(rows(snapshot), ["unknown", "cancelled", "cancelled"]);
        } finally {
            snapshot.close();
        }
        for (const archive of [zip, patchZip(files, { "database.sqlite": legacy })]) {
            await env.systemService.restoreFromBackupZip(archive);
            const sent: string[] = [];
            const tasks = new AiTaskService({ store: env.store });
            tasks.register("probe", {
                async authorize() { return target; },
                async execute(ctx) {
                    const id = await ctx.reserve({
                        upperMicros: 100,
                        currency: "USD",
                        priceVersion: "v1",
                    });
                    await ctx.dispatch(id);
                    sent.push(ctx.taskId);
                    return { finalAttempt: { attemptId: id, usage: { costMicros: 50 } } };
                },
            });
            await tasks.recover();
            if (archive !== zip) {
                await assertRejects(() => tasks.submit(owner, request("fresh")), Error, "已过期");
                await assertRejects(() => tasks.submit(owner, request("new-operation")), Error, "已暂停");
                assertEquals(sent, []);
                assertEquals(await env.store.nativeTransaction(db => db.prepare(
                    "SELECT count(*) n FROM ai_tasks WHERE payload_json IS NOT NULL").get()?.n), 0);
                continue;
            }
            const fresh = await tasks.submit(owner, request("fresh"));
            assertEquals((await tasks.wait(owner, fresh.taskId)).status, "succeeded");
            for (const key of ["queued", "prepared", "dispatching"]) {
                const prior = await tasks.submit(owner, request(key));
                assertEquals(prior.taskId, key);
                assertEquals(prior.status, key === "dispatching" ? "unknown" : "cancelled");
                if (key !== "queued") assertEquals(prior.attempts[0].status, key === "prepared" ? "released" : "unknown");
            }
            assertEquals(sent, [fresh.taskId]);
            const usage = await tasks.usage(owner);
            assertEquals(usage.holds, [{ currency: "USD", reservedMicros: 100 }]);
            assertEquals(usage.totals.map(({ currency, reservedMicros, settledMicros }) => ({ currency, reservedMicros, settledMicros })), [
                { currency: "USD", reservedMicros: 100, settledMicros: 50 },
            ]);
        }
    });
});

test("restoring an older snapshot keeps newer receipts, holds, owners and limits without reviving content", async () => {
    await withBackupEnv("searcher_ai_delta_", async (env) => {
        const owner = await env.addUser("owner");
        const insert = (db: DatabaseSync, user: string, key: string, status: string) => {
            db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,request_hash,kind,payload_json,target_json,
                provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                VALUES(?,?,?,?,'probe','{"text":"private question"}','{"authorizationVersion":"v1"}','p','m','{}',1,?,?,?)`)
                .run(key, user, digest(key), digest(key), status, env.now, env.now);
        };
        await env.store.nativeTransaction(db => {
            insert(db, owner, "first", "queued");
            insert(db, owner, "expired", "unknown");
            db.prepare("UPDATE ai_tasks SET terminal_at=? WHERE id='expired'").run(env.now-retentionMs);
            db.exec(`INSERT INTO ai_usage_limits VALUES('system','{"maxCalls":100}',1)`);
            db.prepare("INSERT INTO ai_cost_consents VALUES(?,'risk',?)").run(owner,env.now);
        });
        const archive = await env.systemService.createFullBackupZip();
        const snapshot = new DatabaseSync(":memory:");
        try {
            snapshot.deserialize(fflate.unzipSync(archive)["database.sqlite"]);
            assertEquals(snapshot.prepare("SELECT payload_json FROM ai_tasks WHERE id='expired'").get()?.payload_json, null);
        } finally { snapshot.close(); }
        const late = await env.addUser("later", { role: "admin" });
        await env.store.nativeTransaction(db => {
            assertEquals(db.prepare("SELECT payload_json FROM ai_tasks WHERE id='expired'").get()?.payload_json, '{"text":"private question"}');
            db.exec(`UPDATE ai_usage_limits SET limits_json='{"maxCalls":2}', revision=2;
                UPDATE ai_tasks SET status='succeeded',payload_json=NULL,request_hash=NULL WHERE id='first'`);
            insert(db, late, "late", "running");
            for (const [key,user] of [["first",owner],["late",late]]) {
                db.prepare(`INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,
                    currency,images,prepared_at,dispatched_at,upper_micros,cost_micros,input_tokens,upstream_id)
                    VALUES(?,?,?,1,'p','m',?,'USD',1,?,?,100,?,12,?)`)
                    .run(key,key,user,key === "first" ? "settled" : "dispatching",env.now,env.now,key === "first" ? 40 : null,key);
            }
        });
        for (let i=0; i<2; i++) {
            await env.systemService.restoreFromBackupZip(archive);
            await env.store.nativeTransaction(db => {
                assertAiDispatchAllowed(db);
                assertEquals(db.prepare("PRAGMA foreign_key_check").all(), []);
                assertEquals(db.prepare("SELECT * FROM ai_cost_consents").all(), []);
                assertEquals(db.prepare("SELECT limits_json FROM ai_usage_limits WHERE scope='system'").get()?.limits_json, '{"maxCalls":2}');
                assertEquals(db.prepare("SELECT disabled FROM users WHERE id=? AND role='user'").get(late)?.disabled, 1);
                assertEquals(db.prepare("SELECT id FROM ai_tasks WHERE payload_json IS NOT NULL").all(), []);
                assertEquals(db.prepare("SELECT key_hash FROM ai_tasks WHERE user_id=? AND status='unknown'").get(late)?.key_hash,digest("late"));
                assertEquals(db.prepare("SELECT status,cost_micros,upper_micros,input_tokens FROM ai_task_attempts ORDER BY id").all().map(r=>Object.values(r)),
                    [["settled",40,100,12],["unknown",null,100,12]]);
            });
        }
    }, { fileDb: true });
});

test("restore removes obsolete billing grants and retains only unresolved recipients", async () => {
    await withBackupEnv("searcher_ai_grants_", async env => {
        const owner = await env.addUser("grants");
        const seed = (db: DatabaseSync, id: string) => {
            db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,kind,payload_json,target_json,
                provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                VALUES(?,?,?,'probe','{}',?,'p','m','{}',1,'unknown',?,?)`)
                .run(id, owner, digest(id), JSON.stringify({ authorizationVersion: "v1",
                    recipients: [{ providerId: "unused", modelId: "other" }, { providerId: "p", modelId: "m", extra: "omit" }] }), env.now, env.now);
            db.prepare(`INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,
                currency,images,prepared_at,dispatched_at) VALUES(?,?,?,1,'p','m','unknown','USD',0,?,?)`)
                .run(id, id, owner, env.now, env.now);
        };
        await env.store.nativeTransaction(db => {
            seed(db, "invoiced");
            db.prepare("UPDATE ai_tasks SET terminal_at=?").run(env.now - retentionMs);
        });
        const archive = await env.systemService.createFullBackupZip();
        await env.store.nativeTransaction(db => {
            db.exec("UPDATE ai_task_attempts SET cost_micros=5,status='settled'");
            seed(db, "pending");
        });
        await env.systemService.restoreFromBackupZip(archive);
        await env.store.nativeTransaction(db => {
            assertEquals(db.prepare("SELECT target_json FROM ai_tasks WHERE id='invoiced'").get()?.target_json, null);
            const target = db.prepare("SELECT target_json FROM ai_tasks WHERE id='pending'").get()?.target_json;
            assertEquals(JSON.parse(String(target)), { authorizationVersion: "v1", providerId: "p", modelId: "m", recipients: [{ providerId: "p", modelId: "m" }] });
        });
    });
});

test("old soft-deleted accounts lose active prompts on backup without losing dispatched holds", async () => {
    await withBackupEnv("searcher_ai_retired_", async env => {
        const owner = await env.addUser("retired");
        await env.store.nativeTransaction(db => {
            db.prepare("UPDATE users SET soft_deleted_at=?,disabled=1 WHERE id=?").run(env.now, owner);
            db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,kind,payload_json,target_json,
                provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                VALUES('retired',?,?,'probe','{"prompt":"retired-original"}',
                '{"authorizationVersion":"v1"}','p','m','{}',1,'running',?,?)`)
                .run(owner, digest("retired"), env.now, env.now);
            db.prepare(`INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,
                currency,images,prepared_at,dispatched_at,upper_micros)
                VALUES('sent','retired',?,1,'p','m','dispatching','USD',0,?,?,100)`)
                .run(owner, env.now, env.now);
        });
        const files = fflate.unzipSync(await env.systemService.createFullBackupZip());
        assertEquals(Buffer.from(files["database.sqlite"]).includes("retired-original"), false);
        const snapshot = new DatabaseSync(":memory:");
        try {
            snapshot.deserialize(files["database.sqlite"]);
            assertEquals(snapshot.prepare("SELECT key_hash FROM ai_tasks WHERE payload_json IS NULL").get()?.key_hash, digest("retired"));
            assertEquals(snapshot.prepare("SELECT upper_micros FROM ai_task_attempts WHERE status='unknown'").get()?.upper_micros, 100);
        } finally { snapshot.close(); }
    });
});

test.each([false, true])("restore keeps revoked owners out without dropping costs or holds (repeat foreign: %s)", async repeat => {
    await withBackupEnv("searcher_revoked_", async env => {
        const auth = new AuthService({ store: env.store, origin: "http://localhost:8080", now: () => env.now });
        const disabled = await env.addUser("disabled");
        const deleted = await env.addUser("deleted");
        const active = await env.addUser("active");
        const sessions = await Promise.all([disabled, deleted, active].map(id => auth.createSession(id, 1)));
        const archive = await env.systemService.createFullBackupZip();
        if (repeat) {
            await env.store.nativeTransaction(db => db.exec("DELETE FROM ai_restore_state"));
            await env.systemService.restoreFromBackupZip(archive);
        }
        await env.store.nativeTransaction(db => {
            db.prepare("UPDATE users SET disabled=1 WHERE id=?").run(disabled);
            db.prepare("UPDATE users SET soft_deleted_at=? WHERE id=?").run(env.now, deleted);
            db.exec("DELETE FROM sessions");
            for (const id of [disabled, deleted]) {
                db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                    VALUES(?,?,?,'probe','p','m','{}',1,'unknown',1,1)`).run(id,id,digest(id));
                db.prepare(`INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,prepared_at,dispatched_at,upper_micros,cost_micros)
                    VALUES(?,?,?,1,'p','m',?,'USD',1,1,1,100,?)`).run(id,id,id,id === disabled ? "settled" : "unknown",id === disabled ? 40 : null);
            }
        });
        await env.systemService.restoreFromBackupZip(archive);
        for (const [i,id] of [disabled, deleted].entries()) {
            assertEquals(await auth.authenticateSessionToken(sessions[i].token), null);
            assertEquals(await auth.createSessionIfUserActive(id, 1), null);
        }
        assertEquals((await auth.authenticateSessionToken(sessions[2].token))?.id, active);
        await env.store.nativeTransaction(db => {
            assertEquals(db.prepare("SELECT user_id FROM sessions").all().map(r => r.user_id), [active]);
            assertEquals(db.prepare("SELECT soft_deleted_at FROM users WHERE id=?").get(deleted)?.soft_deleted_at, env.now);
            assertEquals(db.prepare("SELECT key_hash,a.status,cost_micros,upper_micros FROM ai_tasks t JOIN ai_task_attempts a ON t.id=a.task_id ORDER BY a.status").all().map(r => Object.values(r)),
                [[digest(disabled),"settled",40,100],[digest(deleted),"unknown",null,100]]);
        });
    });
});

test("restore releases originals when a version moved exclusively to a post-snapshot space", async () => {
    await withBackupEnv("searcher_moved_source_", async env => {
        const user = await env.addUser("reader");
        bindSourceBlobs(env.store, () => env.aiBlobStore);
        const insertSpace = "INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES(?,?,?,1,1)";
        const moved = await withStagedAsset(env.store, env.aiBlobStore, new TextEncoder().encode("original"), "text/plain", asset =>
            env.store.nativeTransaction(db => {
                db.prepare(insertSpace).run("A", user, "A");
                return stageSource(db, user, "A", { kind: "file", title: "Moved", text: "original" }, env.now, asset);
            }),
        );
        const kept = await env.store.nativeTransaction(db => {
            const kept = stageSource(db, user, "A", { kind: "text", title: "Kept", text: "kept" }, env.now);
            db.exec(`UPDATE ai_sources SET current_id=pending_id,pending_id=NULL,revision=2;
                INSERT INTO ai_source_chunks(id,version_id,ordinal,start,location,body)
                    SELECT id,id,0,0,'text',staging FROM ai_source_versions;
                UPDATE ai_source_versions SET staging=NULL,chunks=1`);
            return kept;
        });
        const archive = await env.systemService.createFullBackupZip();
        await env.store.nativeTransaction(db => {
            db.prepare(insertSpace).run("B", user, "B");
            const reuse = { ...moved, revision: 2 };
            stageSource(db, user, "B", { kind: "reuse", title: "Moved", reuse }, env.now);
            unlinkSource(db, user, "A", reuse.sourceId, reuse.revision, null);
        });
        await env.systemService.restoreFromBackupZip(archive);
        await env.store.nativeTransaction(db => {
            assertEquals(db.prepare("SELECT id FROM ai_source_versions").all().map(r => r.id), [kept.versionId]);
            assertEquals(db.prepare("SELECT version_id,body FROM ai_source_chunks").all().map(r => Object.values(r)), [[kept.versionId, "kept"]]);
            assertEquals(db.prepare("SELECT source_id,version_id FROM ai_source_links").all().map(r => Object.values(r)), [[kept.sourceId, kept.versionId]]);
            assertEquals(db.prepare("SELECT asset_id FROM ai_asset_holds").all(), []);
            assertEquals(db.prepare("SELECT id FROM ai_blobs").all(), []);
            assertEquals(usageReport(db, user).storageBytes, 4);
        });
    }, { fileDb: true });
});

test("restore drops abandoned imports and allows replacing the still readable current version", async () => {
    await withBackupEnv("searcher_discard_", async env => {
        const user = await env.addUser("reader");
        const [current, update, initial] = await env.store.nativeTransaction(db => {
            db.prepare("INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('space',?,'Library',1,1)").run(user);
            const first = stageSource(db,user,"space",{ kind:"text", title:"Old", text:"old" },env.now);
            db.exec(`UPDATE ai_sources SET current_id=pending_id,pending_id=NULL,revision=2;
                INSERT INTO ai_source_chunks(id,version_id,ordinal,start,location,body) SELECT 'chunk',id,0,0,'text',staging FROM ai_source_versions;
                UPDATE ai_source_versions SET staging=NULL,chunks=1`);
            const current = { ...first, revision: 2 };
            const update = stageSource(db,user,"space",{ kind:"text", title:"Update", text:"changed", replace:current },env.now);
            const initial = stageSource(db,user,"space",{ kind:"text", title:"New", text:"new" },env.now);
            return [current,update,initial];
        });
        const archive = await env.systemService.createFullBackupZip();
        await env.store.nativeTransaction(db => {
            discardPending(db,user,"space",update);
            discardPending(db,user,"space",initial);
        });
        await env.systemService.restoreFromBackupZip(archive);
        await env.store.nativeTransaction(db => {
            assertEquals(db.prepare("SELECT current_id,pending_id,body FROM ai_sources JOIN ai_source_chunks ON current_id=version_id").all().map(r => Object.values(r)), [[current.versionId,null,"old"]]);
            assertEquals(db.prepare("SELECT id FROM ai_sources").all().map(r => r.id), [current.sourceId]);
            const next = stageSource(db,user,"space",{ kind:"text", title:"Next", text:"next", replace:current },env.now);
            assertEquals(next.sourceId,current.sourceId);
        });
    });
});

test("restore interrupts a later successful index and allows an explicit rebuild", async () => {
    await withBackupEnv("searcher_index_", async env => {
        const user = await env.addUser("indexuser");
        const payload = { sourceId: "source", versionId: "version", revision: 1 };
        await env.store.nativeTransaction(db => {
            db.prepare("INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('space',?,'Library',1,1)").run(user);
            db.prepare("INSERT INTO ai_sources(id,user_id,space_id,title,revision,pending_id,updated_at) VALUES('source',?,'space','Notes',1,'version',1)").run(user);
            db.prepare(`INSERT INTO ai_source_versions(id,user_id,title,kind,digest,size,characters,gaps,extractor,staging,task_id,created_at)
                VALUES('version',?,'Notes','text','digest',5,5,'[]','text','hello','old',1)`).run(user);
            db.exec("INSERT INTO ai_source_links(source_id,version_id,version) VALUES('source','version',1)");
            db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,request_hash,kind,payload_json,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                VALUES('old',?,?,?,'source-index',?,'local','index','{}',1,'running',?,?)`).run(user,digest("old"),digest(payload),JSON.stringify(payload),env.now,env.now);
        });
        const archive = await env.systemService.createFullBackupZip();
        await env.store.nativeTransaction(db => db.exec(`UPDATE ai_tasks SET status='succeeded',result_id='version';
            UPDATE ai_sources SET current_id='version',pending_id=NULL,revision=2;
            UPDATE ai_source_versions SET staging=NULL`));
        await env.systemService.restoreFromBackupZip(archive);
        const tasks = new AiTaskService({ store: env.store });
        tasks.register(indexKind, sourceIndexer(env.store, () => env.now));
        await tasks.recover();
        assertEquals(await env.store.nativeTransaction(db => db.prepare("SELECT status FROM ai_tasks WHERE id='old'").get()?.status), "cancelled");
        const fresh = await tasks.submit(user, { kind: indexKind, requestKey: "manual-rebuild", payload, confirmUnknownCost: true });
        assertEquals((await tasks.wait(user, fresh.taskId)).status, "succeeded");
        assertEquals(await env.store.nativeTransaction(db => db.prepare("SELECT body FROM ai_source_chunks WHERE version_id=(SELECT current_id FROM ai_sources)").get()?.body), "hello");
    });
});

test.each([false, true])("same configuration keeps a failed check across restore until explicit revalidation (repeat foreign: %s)", async repeat => {
    await withBackupEnv("searcher_checks_", async env => {
        const user = await env.addUser("checks", { role: "admin" });
        const restore = async (archive: Uint8Array) => {
            await env.systemService.restoreFromBackupZip(archive);
            if (repeat) await env.store.nativeTransaction(db => {
                assertEquals(releaseAiRestore(db, aiRestoreBlock(db)!.revision, user, env.now), true);
                assertAiDispatchAllowed(db);
            });
        };
        const [provider, model] = await env.store.run(async db => {
            const [p] = await db.insert(aiProviders).values({ id: "p", ownerUserId: user, scope: "user", name: "Provider", baseUrl: "https://example.invalid", encryptedApiKey: "opaque", createdAt: 1, updatedAt: 1 }).returning();
            const [m] = await db.insert(aiModels).values({ id: "m", providerId: "p", modelId: "model", displayName: "Model", updatedAt: 1 }).returning();
            return [p,m] as const;
        });
        const guard = (db: DatabaseSync, probe = false) => guardDispatchModel(db,user,"m",configurationId(provider,model),"chat",probe);
        const before = await env.systemService.createFullBackupZip();
        if (repeat) {
            await env.store.nativeTransaction(db => db.exec("DELETE FROM ai_restore_state"));
            await restore(before);
        }
        await env.store.nativeTransaction(db => db.prepare("INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at,reason) VALUES('m','chat',?,1,'unsupported')").run(configurationId(provider,model,"chat")));
        for (const archive of repeat ? [before] : [await env.systemService.createFullBackupZip(), before]) {
            await restore(archive);
            await assertRejects(() => env.store.nativeTransaction(db => guard(db)), Error, "模型配置已变更");
        }
        await env.store.nativeTransaction(db => {
            guard(db,true);
            db.exec("UPDATE ai_capability_checks SET reason=NULL,checked_at=2");
            guard(db);
        });
    });
});

test("restore does not transfer restrictions across account incarnations or a changed configuration", async () => {
    await withBackupEnv("searcher_identity_", async env => {
        const user = await env.addUser("original");
        const [provider, model] = await env.store.run(async db => {
            const [p] = await db.insert(aiProviders).values({ id: "p", ownerUserId: user, scope: "user", name: "Provider", baseUrl: "https://example.invalid", encryptedApiKey: "opaque", createdAt: 1, updatedAt: 1 }).returning();
            const [m] = await db.insert(aiModels).values({ id: "m", providerId: "p", modelId: "model", displayName: "Model", updatedAt: 1 }).returning();
            return [p,m] as const;
        });
        const archive = await env.systemService.createFullBackupZip();
        for (const differentOwner of [true,false]) {
            await env.store.nativeTransaction(db => {
                if (differentOwner) db.exec("UPDATE users SET created_at=created_at+1,disabled=1");
                const config = differentOwner ? provider : { ...provider, encryptedApiKey: "other" };
                db.prepare("INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at,reason) VALUES('m','chat',?,1,'unsupported')").run(configurationId(config,model,"chat"));
            });
            await env.systemService.restoreFromBackupZip(archive);
            await env.store.nativeTransaction(db => {
                guardDispatchModel(db,user,"m",configurationId(provider,model),"chat");
                assertEquals(db.prepare("SELECT reason FROM ai_capability_checks").all(), []);
            });
        }
    });
});

test("external restore quarantines missing history until a current administrator verifies the exact incident", async () => {
    await withBackupEnv("searcher_ai_origin_", async origin => {
        const admin = await origin.addUser("admin", { role: "admin" });
        const user = await origin.addUser("user");
        await origin.store.nativeTransaction(db => db.prepare(`INSERT INTO ai_tasks(
            id,user_id,key_hash,request_hash,kind,payload_json,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
            VALUES('old',?,?,?,'probe','{"private":1}','p','m','{}',1,'queued',?,?)`)
            .run(user,digest("old"),digest("request"),origin.now,origin.now));
        await origin.store.nativeTransaction(db => {
            db.prepare("INSERT INTO documents(id,user_id,title,current_body,current_version,created_at,updated_at) VALUES('note',?,'Notes','handwritten plus answer',2,1,2)").run(user);
            db.prepare("INSERT INTO document_versions(id,document_id,user_id,version,title,body,reason,created_at) VALUES('v1','note',?,1,'Notes','handwritten','snapshot',1)").run(user);
            db.prepare("INSERT INTO ai_artifact_receipts(id,user_id,digest,document_id,version,created_at) VALUES('append',?,'digest','note',2,2)").run(user);
        });
        let clock = origin.now;
        const service = new SystemService({ ...origin, now: () => clock });
        const list = origin.aiBlobStore.listFiles.bind(origin.aiBlobStore);
        vi.spyOn(origin.aiBlobStore, "listFiles").mockImplementationOnce(async () => {
            clock += 100;
            await origin.store.nativeTransaction(db => db.prepare(`INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,prepared_at,dispatched_at)
                VALUES('late','old',?,1,'p','m','dispatching','USD',1,?,?)`).run(user,clock,clock));
            clock += 100;
            return list();
        });
        const archive = await service.createFullBackupZip();
        assertEquals(clock, origin.now + 200);
        await withBackupEnv("searcher_ai_target_", async env => {
            const result = await env.systemService.restoreFromBackupZip(archive);
            assertMatch(result.warnings.join(""), /暂停调用/);
            const block = await env.store.nativeTransaction(aiRestoreBlock);
            assertEquals(block?.snapshotAt, result.manifest.createdAt);
            assertEquals(block?.snapshotAt, origin.now);
            await env.store.nativeTransaction(db => {
                assertEquals(db.prepare("SELECT current_body FROM documents WHERE id='note'").get()?.current_body, "handwritten plus answer");
                assertEquals(db.prepare("SELECT body FROM document_versions WHERE document_id='note' AND version=1").get()?.body, "handwritten");
                assertEquals(db.prepare("SELECT id FROM ai_task_attempts").all(), []);
            });
            await assertRejects(() => env.store.nativeTransaction(assertAiDispatchAllowed), Error, "暂停");
            await env.store.nativeTransaction(db => {
                assertEquals(db.prepare("SELECT payload_json FROM ai_tasks WHERE id='old'").get()?.payload_json,null);
                assertEquals(releaseAiRestore(db, block!.revision,user,env.now), false);
            });
            await env.systemService.restoreFromBackupZip(archive);
            await env.store.nativeTransaction(db => {
                assertEquals(releaseAiRestore(db, block!.revision,admin,env.now), false);
                assertEquals(releaseAiRestore(db, aiRestoreBlock(db)!.revision,admin,env.now), true);
                assertEquals(aiRestoreBlock(db), null);
                assertEquals(db.prepare("SELECT key_hash FROM ai_tasks WHERE status='cancelled'").get()?.key_hash, digest("old"));
            });
        });
    });
});

test("a missing dispatched delta blocks release and deleted conversations and artifacts stay absent", async () => {
    await withBackupEnv("searcher_ai_gap_", async env => {
        const owner = await env.addUser("gap");
        await env.store.nativeTransaction(db => {
            db.prepare("INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('chat',?,'Private',1,1)").run(owner);
            db.exec("INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES('msg','chat','user','private',1)");
            for (const id of ["deleted", "retained", "trashed"]) {
                db.prepare(`INSERT INTO documents(id,user_id,title,current_body,created_at,updated_at)
                    VALUES(?,?,'Saved','independent answer',1,1)`).run(id,owner);
                db.prepare(`INSERT INTO ai_artifact_receipts(id,user_id,digest,document_id,version,created_at)
                    VALUES(?,?,'digest',?,1,1)`).run(id,owner,id);
            }
        });
        await env.store.nativeTransaction(db => {
            db.prepare("INSERT INTO document_versions(id,document_id,user_id,version,title,body,reason,created_at) VALUES('v1','trashed',?,1,'Saved','handwritten','snapshot',1)").run(owner);
            db.exec("UPDATE documents SET deleted_at=3,current_version=3 WHERE id='trashed'");
        });
        const archive = await env.systemService.createFullBackupZip();
        await env.store.nativeTransaction(db => {
            db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,kind,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                VALUES('lost',?,?,'probe','p','m','{}',1,'unknown',1,1)`).run(owner,digest("lost"));
            db.prepare(`INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,status,currency,images,prepared_at,dispatched_at)
                VALUES('lost','lost',?,1,'p','m','unknown','USD',1,1,1)`).run(owner);
            db.exec(`DELETE FROM ai_tasks WHERE id='lost'; DELETE FROM ai_conversations WHERE id='chat';
                DELETE FROM documents WHERE id='deleted'`);
        });
        await env.systemService.restoreFromBackupZip(archive);
        await env.store.nativeTransaction(db => {
            assertEquals(aiRestoreBlock(db)?.snapshotAt, env.now);
            assertEquals(db.prepare("SELECT id FROM ai_messages").all(), []);
            assertEquals(db.prepare("SELECT id FROM documents WHERE deleted_at IS NULL").all().map(r=>r.id), ["retained"]);
            assertEquals(db.prepare("SELECT deleted_at FROM documents WHERE id='trashed'").get()?.deleted_at, 3);
            assertEquals(db.prepare("PRAGMA foreign_key_check").all(), []);
        });
        await new DocumentsService(env.store, () => env.now).restore(owner,"trashed");
        await env.store.nativeTransaction(db => {
            assertEquals(db.prepare("SELECT current_body FROM documents WHERE id='trashed' AND deleted_at IS NULL").get()?.current_body, "independent answer");
            assertEquals(db.prepare("SELECT body FROM document_versions WHERE document_id='trashed' AND version=1").get()?.body, "handwritten");
        });
    });
});

test("backup refuses to export a resource that exceeds the restore limit", async () => {
    await withBackupEnv("searcher_backup_limit_", async (env) => {
        await mkdir(env.dir + "/icons", { recursive: true });
        await writeFile(env.dir + "/icons/icon.png", new Uint8Array(2 * 1024 * 1024 + 1));
        await assertRejects(() => env.systemService.createFullBackupZip(), BackupValidationError, "超过大小限制");
    });
});

test("backup compacts frozen image-only requests without altering live payloads or idempotency", async () => {
    await withBackupEnv("searcher_backup_payload_", async (env) => {
        const owner = await env.addUser("payloadowner");
        const data = "data:image/png;base64," + "A".repeat(128 * 1024);
        const request = { attachments: [{ id: "a", type: "image", name: "a.png", mimeType: "image/png", data }] };
        const hash = digest(request);
        await env.store.nativeTransaction((db) => {
            db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,request_hash,kind,payload_json,target_json,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                VALUES('chat',?,?,?,'chat',?,'{}','local','model','{}',1,'succeeded',?,?)`)
                .run(owner, digest("chat"), hash, JSON.stringify(request), env.now, env.now);
        });
        const read = () => env.store.nativeTransaction((db) =>
            db.prepare("SELECT request_hash,payload_json FROM ai_tasks WHERE id='chat'").get()!);
        const zip = await env.systemService.createFullBackupZip();
        assertEquals((await read()).payload_json, JSON.stringify(request));
        assertEquals(Buffer.from(fflate.unzipSync(zip)["database.sqlite"]).includes(data), false);
        await env.assertValidation(zip, true);
        await env.systemService.restoreFromBackupZip(zip);
        const row = await read();
        assertEquals(row.request_hash, hash);
        assertEquals(parseChatRequest(JSON.parse(String(row.payload_json))).attachments?.[0].data, "");
    });
});

test("backup strips temporary text, unbound prompts and exclusive files but keeps independent holds", async () => {
    await withBackupEnv("searcher_backup_private_", async (env) => {
        const owner = await env.addUser("privateowner");
        const secret = "temporary-private-marker";
        await env.store.nativeTransaction((db) => {
            db.prepare("INSERT INTO ai_conversations(id,user_id,title,history_enabled,created_at,updated_at) VALUES('tmp',?,?,0,1,1)").run(owner, secret);
            db.prepare("INSERT INTO ai_temporary_leases(id,conversation_id,user_id,expires_at) VALUES('lease','tmp',?,?)").run(owner, env.now + 60000);
            db.prepare("INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES('msg','tmp','user',?,1)").run(secret);
            for (const id of ["tmp", "unbound"]) {
                db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,request_hash,kind,payload_json,target_json,provider_id,model_id,conversation_id,budget_json,confirmed,status,created_at,updated_at)
                    VALUES(?,?,?,'hash','image',?,?,'local','model',?,'{}',1,'queued',1,1)`)
                    .run(id, owner, digest(id), JSON.stringify({ historyEnabled: id !== "unbound", prompt: secret }), JSON.stringify({ secret }), id === "tmp" ? id : null);
            }
        });
        const saved = { kind: "saved", id: "saved" } as const;
        const temp = { kind: "conversation", id: "tmp" } as const;
        const stage = (share: boolean) => withStagedAsset(env.store, env.aiBlobStore, enc(share ? "kept" : secret), "text/plain", (asset) =>
            env.store.nativeTransaction((db) => {
                insertAsset(db, owner, asset, temp);
                if (share) holdAsset(db, owner, asset.id, saved, temp);
                return asset.id;
            }));
        const exclusive = await stage(false);
        const shared = await stage(true);
        const zip = await env.systemService.createFullBackupZip();
        const files = fflate.unzipSync(zip);
        assertEquals(files[`assets/ai-blobs/${exclusive}.bin`], undefined);
        assertEquals(Buffer.from(files["database.sqlite"]).includes(secret), false);
        assertEquals((await readAiAsset(env.store, env.aiBlobStore, owner, exclusive, temp))?.bytes, enc(secret));
        await env.systemService.restoreFromBackupZip(zip);
        assertEquals((await readAiAsset(env.store, env.aiBlobStore, owner, shared, saved))?.bytes, enc("kept"));
        await env.store.nativeTransaction((db) => {
            assertEquals(db.prepare("SELECT id FROM ai_conversations").all(), []);
            assertEquals(db.prepare("SELECT key_hash FROM ai_tasks WHERE payload_json IS NULL ORDER BY id").all().map(r => r.key_hash), [digest("tmp"), digest("unbound")]);
        });
    }, { fileDb: true });
});

test("backup preserves a space original until its owner is deleted and excludes pending garbage", async () => {
    await withBackupEnv("searcher_backup_source_", async (env) => {
        const userId = await env.addUser("sourceowner");
        const holder = { kind: "source", id: "version" } as const;
        const bytes = new TextEncoder().encode("source original");
        const id = await withStagedAsset(
            env.store,
            env.aiBlobStore,
            bytes,
            "text/plain",
            (asset) =>
                env.store.nativeTransaction((db) => {
                    insertAsset(db, userId, asset, holder);
                    db.prepare(
                        "INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('space',?,'Space',1,1)",
                    ).run(userId);
                    db.prepare(
                        "INSERT INTO ai_sources(id,user_id,space_id,title,revision,current_id,updated_at) VALUES('source',?,'space','Source',1,'version',1)",
                    ).run(userId);
                    db.prepare(
                        "INSERT INTO ai_source_versions(id,user_id,title,kind,asset_id,digest,size,characters,gaps,extractor,created_at) VALUES('version',?,'Source','file',?,?,?,?,'[]','markdown-v1',1)",
                    ).run(
                        userId,
                        asset.id,
                        asset.sha256,
                        asset.size,
                        bytes.length,
                    );
                    db.exec(
                        "INSERT INTO ai_source_links(source_id,version_id,version) VALUES('source','version',1)",
                    );
                    return asset.id;
                }),
        );
        await env.store.nativeTransaction((db) => db.exec("UPDATE ai_source_versions SET digest='wrong'"));
        await assertRejects(() => env.systemService.createFullBackupZip(), BackupValidationError, "资料原件");
        const sha = await computeSha256Hex(bytes);
        await env.store.nativeTransaction((db) => db.prepare("UPDATE ai_source_versions SET digest=?").run(sha));
        const deleted = await withStagedAsset(
            env.store,
            env.aiBlobStore,
            bytes,
            "text/plain",
            (asset) =>
                env.store.nativeTransaction((db) => {
                    const unused = { kind: "saved", id: "unused" } as const;
                    insertAsset(db, userId, asset, unused);
                    releaseAsset(db, userId, unused);
                    return asset.id;
                }),
        );
        const backup = await env.systemService.createFullBackupZip();
        assertEquals(
            fflate.unzipSync(backup)[`assets/ai-blobs/${deleted}.bin`],
            undefined,
        );
        await env.systemService.restoreFromBackupZip(backup);
        assertEquals((await readAiAsset(env.store, env.aiBlobStore, userId, id, holder))?.bytes, bytes);
        await env.store.nativeTransaction((db) =>
            db.prepare("DELETE FROM users WHERE id=?").run(userId),
        );
        await collectAiAssets(env.store, env.aiBlobStore);
        assertEquals(await env.aiBlobStore.listFiles(), []);
        await env.systemService.restoreFromBackupZip(backup);
        assertEquals(
            await readAiAsset(env.store, env.aiBlobStore, userId, id),
            null,
        );
        assertEquals(await readAiAsset(env.store, env.aiBlobStore, userId, id, holder), null);
    });
});

test("backup 2.0.0: exports avatars and AI blobs raw, validates counts, and restores disk & memory stores", async () => {
    await withBackupEnv(
        "searcher_test_backup_v2_disk_",
        async (env) => {
            const userId = await env.addUser("v2diskuser");
            const seeded = await seedDiskAvatarAndAiBlob(env, userId);
            await writeFile(
                `${env.avatarDir}/.tmp-ignored`,
                "transient",
                "utf8",
            );
            await writeFile(
                `${env.aiBlobDir}/.tmp-ignored`,
                "transient",
                "utf8",
            );

            const zipBytes = await env.systemService.createFullBackupZip();
            const validation =
                await env.systemService.validateBackupZip(zipBytes);
            assertEquals(validation.valid, true);
            assertEquals(validation.manifest?.version, "2.0.0");
            assertEquals(validation.manifest?.assets.avatarsCount, 2);
            assertEquals(validation.manifest?.assets.aiBlobsCount, 1);
            assertEquals(validation.warnings, []);

            const files = fflate.unzipSync(zipBytes);
            assertEquals(
                files[`assets/avatars/${seeded.avatarId}-orig.bin`],
                seeded.origBytes,
            );
            assertEquals(
                files[`assets/avatars/${seeded.avatarId}-disp.bin`],
                seeded.dispBytes,
            );
            assertEquals(
                files[`assets/ai-blobs/${seeded.blobId}.bin`],
                seeded.blobBytes,
            );
            assertEquals(
                Object.keys(files).some((p) => p.includes(".tmp-")),
                false,
            );

            await env.avatarAssetStore.remove(seeded.origRef);
            await env.avatarAssetStore.remove(seeded.dispRef);
            await env.aiBlobStore.remove(seeded.blobRef);
            await env.store.run(async (db) => {
                await db.delete(userAvatars);
                await db.delete(aiBlobs);
            });
            assertEquals(
                await env.avatarAssetStore.readBytes(seeded.origRef),
                null,
            );
            assertEquals(await env.aiBlobStore.readBytes(seeded.blobRef), null);

            const restored =
                await env.systemService.restoreFromBackupZip(zipBytes);
            assertEquals(restored.manifest.version, "2.0.0");
            assertEquals(restored.warnings, []);
            assertEquals(
                await env.avatarAssetStore.readBytes(seeded.origRef),
                seeded.origBytes,
            );
            assertEquals(
                await env.avatarAssetStore.readBytes(seeded.dispRef),
                seeded.dispBytes,
            );
            assertEquals(await env.aiBlobStore.listFiles(), []);
            const [avatarRow] = await env.store.read((db) =>
                db.select().from(userAvatars).all(),
            );
            assertEquals(avatarRow?.originalStorageRef, seeded.origRef);
            assertEquals(avatarRow?.originalData, null);
            const [blobRow] = await env.store.read((db) =>
                db.select().from(aiBlobs).all(),
            );
            assertEquals(blobRow, undefined);
        },
        { fileDb: true },
    );

    await withBackupEnv(
        "searcher_test_backup_v2_mem_",
        async (env) => {
            const userId = await env.addUser("v2memuser");
            const seeded = await seedDiskAvatarAndAiBlob(env, userId);

            const zipBytes = await env.systemService.createFullBackupZip();
            const validation =
                await env.systemService.validateBackupZip(zipBytes);
            assertEquals(validation.valid, true);
            assertEquals(validation.manifest?.version, "2.0.0");
            assertEquals(validation.manifest?.assets.avatarsCount, 2);
            assertEquals(validation.manifest?.assets.aiBlobsCount, 1);

            env.avatarAssetStore.restoreMemory(new Map());
            env.aiBlobStore.restoreMemory(new Map());
            await env.store.run(async (db) => {
                await db.delete(userAvatars);
                await db.delete(aiBlobs);
            });
            assertEquals(
                await env.avatarAssetStore.readBytes(seeded.origRef),
                null,
            );
            assertEquals(await env.aiBlobStore.readBytes(seeded.blobRef), null);

            await env.systemService.restoreFromBackupZip(zipBytes);
            assertEquals(
                await env.avatarAssetStore.readBytes(seeded.origRef),
                seeded.origBytes,
            );
            assertEquals(
                await env.avatarAssetStore.readBytes(seeded.dispRef),
                seeded.dispBytes,
            );
            assertEquals(await env.aiBlobStore.listFiles(), []);
        },
        { fileDb: false },
    );
});

test("backup 2.0.0 validation: rejects missing, mismatched, extra, count-mismatch, invalid ref, and oversized avatars/AI blobs", async () => {
    await withBackupEnv(
        "searcher_test_backup_v2_validate_",
        async (env) => {
            const userId = await env.addUser("v2valuser");
            const seeded = await seedDiskAvatarAndAiBlob(env, userId);
            const baseFiles = await env.backupFiles();
            const baseManifest = JSON.parse(
                new TextDecoder().decode(baseFiles["manifest.json"]),
            );

            const cases: Array<[Record<string, Uint8Array | null>, RegExp]> = [
                [
                    { [`assets/avatars/${seeded.avatarId}-orig.bin`]: null },
                    /资源文件不存在/,
                ],
                [
                    { [`assets/avatars/${seeded.avatarId}-disp.bin`]: null },
                    /资源文件不存在/,
                ],
                [
                    {
                        [`assets/avatars/${seeded.avatarId}-disp.bin`]:
                            new Uint8Array([1, 2]),
                    },
                    /大小/,
                ],
                [
                    { "assets/avatars/extra.bin": new Uint8Array([1, 2, 3]) },
                    /未登记的文件/,
                ],
                [
                    {
                        "manifest.json": enc({
                            ...baseManifest,
                            assets: {
                                ...baseManifest.assets,
                                avatarsCount: 99,
                            },
                        }),
                    },
                    /头像统计数量/,
                ],
                [
                    { [`assets/ai-blobs/${seeded.blobId}.bin`]: null },
                    /资源文件不存在/,
                ],
                [
                    {
                        [`assets/ai-blobs/${seeded.blobId}.bin`]:
                            new Uint8Array([1]),
                    },
                    /大小/,
                ],
                [
                    {
                        [`assets/ai-blobs/${seeded.blobId}.bin`]:
                            seeded.blobBytes.map((value) => value ^ 1),
                    },
                    /SHA-256/,
                ],
                [
                    { "assets/ai-blobs/extra.bin": new Uint8Array([1, 2, 3]) },
                    /未登记的文件/,
                ],
                [
                    {
                        "manifest.json": enc({
                            ...baseManifest,
                            assets: {
                                ...baseManifest.assets,
                                aiBlobsCount: 42,
                            },
                        }),
                    },
                    /AI 附件统计数量/,
                ],
                [
                    {
                        [`assets/ai-blobs/${seeded.blobId}.bin`]:
                            new Uint8Array(SOURCE_LIMITS.file + 1),
                    },
                    /超过大小限制/,
                ],
            ];
            for (const [patch, pattern] of cases) {
                await env.assertValidation(
                    patchZip(baseFiles, patch),
                    false,
                    pattern,
                );
            }

            // Invalid non-null storage_ref in DB rejected
            const mutatedDb = new DatabaseSync(":memory:");
            try {
                mutatedDb.deserialize(baseFiles["database.sqlite"]);
                mutatedDb.exec(
                    "UPDATE user_avatars SET original_storage_ref = 'fs:../bad.bin'",
                );
                const badAvatarRefDb = mutatedDb.serialize();
                await env.assertValidation(
                    patchZip(baseFiles, { "database.sqlite": badAvatarRefDb }),
                    false,
                    /存储路径非法/,
                );
            } finally {
                mutatedDb.close();
            }

            const mutatedBlobDb = new DatabaseSync(":memory:");
            try {
                mutatedBlobDb.deserialize(baseFiles["database.sqlite"]);
                mutatedBlobDb.exec(
                    "UPDATE ai_blobs SET storage_ref = 'fs:../bad.bin'",
                );
                const badBlobRefDb = mutatedBlobDb.serialize();
                await env.assertValidation(
                    patchZip(baseFiles, { "database.sqlite": badBlobRefDb }),
                    false,
                    /存储路径非法/,
                );
            } finally {
                mutatedBlobDb.close();
            }
        },
        { fileDb: true },
    );
});

test("backup 1.0.0 compatibility: migrates pre-0057 DB, strips inline parts_json, and offloads avatars and AI blobs to disk", async () => {
    await withBackupEnv(
        "searcher_test_backup_v1_legacy_",
        async (env) => {
            const legacyPath = `${env.dir}/legacy-v1.sqlite`;
            const legacyNative = new DatabaseSync(legacyPath);
            const legacyStore = new DatabaseStore(legacyNative);
            const origBytes = new Uint8Array([
                0x89, 0x50, 0x4e, 0x47, 21, 22, 23, 24,
            ]);
            const dispBytes = new Uint8Array([
                0x89, 0x50, 0x4e, 0x47, 31, 32, 33,
            ]);
            const rawBlobBytes = new Uint8Array([
                0x89, 0x50, 0x4e, 0x47, 41, 42, 43, 44, 45,
            ]);
            const blobBase64 = encodeBytesToBase64(rawBlobBytes);
            const avatarId = "legacy-avatar-1";
            const blobId = "legacy-blob-1";

            try {
                // Migrate strictly up through 0055 (before 0056 materialization & 0057 blob offload).
                const migrations = readMigrationFiles({
                    migrationsFolder: "./drizzle",
                }).slice(0, 56);
                legacyNative.exec(
                    "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)",
                );
                for (const migration of migrations) {
                    legacyStore.migrate(migration.sql);
                    legacyNative
                        .prepare(
                            "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
                        )
                        .run(migration.hash, migration.folderMillis);
                }
                legacyNative
                    .prepare(`
                    INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
                        VALUES ('owner', 'owner', 'Owner', 'hash', 1, 1)
                `)
                    .run();
                legacyNative
                    .prepare(`
                    INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                        VALUES ('doc-1', 'owner', 'Legacy Note', 'Hello legacy #tag', 1, 1)
                `)
                    .run();
                legacyNative
                    .prepare(`
                    INSERT INTO user_avatars (
                        user_id, avatar_id,
                        original_mime_type, original_byte_size, original_width, original_height, original_data,
                        display_mime_type, display_byte_size, display_size, display_data,
                        crop_x, crop_y, crop_size, updated_at
                    ) VALUES (?, ?, 'image/png', ?, 64, 64, ?, 'image/png', ?, 64, ?, 0, 0, 1, 1)
                `)
                    .run(
                        "owner",
                        avatarId,
                        origBytes.byteLength,
                        origBytes,
                        dispBytes.byteLength,
                        dispBytes,
                    );
                legacyNative
                    .prepare(`
                    INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at)
                        VALUES ('conv-1', 'owner', 'Legacy Chat', 1, 1)
                `)
                    .run();
                legacyNative
                    .prepare(`
                    INSERT INTO ai_blobs (id, user_id, conversation_id, mime_type, data, size, created_at)
                        VALUES (?, 'owner', 'conv-1', 'image/png', ?, ?, 1)
                `)
                    .run(blobId, blobBase64, rawBlobBytes.byteLength);
                legacyNative
                    .prepare(`
                    INSERT INTO ai_messages (id, conversation_id, role, content, parts_json, created_at)
                        VALUES ('msg-1', 'conv-1', 'user', 'Look at image', ?, 1)
                `)
                    .run(
                        JSON.stringify([
                            {
                                type: "attachment",
                                id: blobId,
                                name: "shot.png",
                                mimeType: "image/png",
                                size: rawBlobBytes.byteLength,
                                url: `/api/ai/blobs/${blobId}`,
                                data: `data:image/png;base64,${blobBase64}`,
                            },
                        ]),
                    );

                const baseFiles = await env.backupFiles();
                const legacyDbBytes = await readFile(legacyPath).then(
                    (b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength),
                );
                const legacyManifest = enc({
                    version: "1.0.0",
                    createdAt: 1,
                    appName: "Searcher",
                    counts: {
                        users: 1,
                        webapps: 0,
                        documents: 1,
                        auditLogs: 0,
                        aiProviders: 0,
                        aiModels: 0,
                    },
                    assets: { wallpapersCount: 0, iconsCount: 0 },
                });
                const v1Zip = patchZip(baseFiles, {
                    "database.sqlite": legacyDbBytes,
                    "manifest.json": legacyManifest,
                });

                const validation =
                    await env.systemService.validateBackupZip(v1Zip);
                assertEquals(validation.valid, true);
                assertEquals(validation.manifest?.version, "1.0.0");
                assertEquals(validation.warnings, []);

                // A 2.0.0 manifest claiming an older DB migration must still fail closed.
                const wrongVersionZip = patchZip(baseFiles, {
                    "database.sqlite": legacyDbBytes,
                    "manifest.json": enc({
                        ...JSON.parse(new TextDecoder().decode(legacyManifest)),
                        version: "2.0.0",
                    }),
                });
                await env.assertValidation(
                    wrongVersionZip,
                    false,
                    /迁移版本.*不兼容/,
                );

                // An unknown/future migration hash on 1.0.0 must still fail closed.
                legacyNative.exec(
                    "UPDATE __drizzle_migrations SET hash='unknown-future' WHERE id=(SELECT max(id) FROM __drizzle_migrations)",
                );
                const unknownZip = patchZip(baseFiles, {
                    "database.sqlite": await readFile(legacyPath).then(
                        (b) =>
                            new Uint8Array(
                                b.buffer,
                                b.byteOffset,
                                b.byteLength,
                            ),
                    ),
                    "manifest.json": legacyManifest,
                });
                await env.assertValidation(
                    unknownZip,
                    false,
                    /迁移版本.*不兼容/,
                );

                // Restore valid 1.0.0 backup and confirm automatic migration, cleanup, and disk offload.
                const restored =
                    await env.systemService.restoreFromBackupZip(v1Zip);
                assertEquals(restored.manifest.version, "1.0.0");
                assertMatch(restored.warnings.join(""), /暂停调用/);

                const [avatar] = await env.store.read((db) =>
                    db.select().from(userAvatars).all(),
                );
                assertEquals(
                    avatar?.originalStorageRef,
                    `fs:${avatarId}-orig.bin`,
                );
                assertEquals(
                    avatar?.displayStorageRef,
                    `fs:${avatarId}-disp.bin`,
                );
                assertEquals(
                    avatar?.originalSha256,
                    await computeSha256Hex(origBytes),
                );
                assertEquals(
                    avatar?.displaySha256,
                    await computeSha256Hex(dispBytes),
                );
                assertEquals(avatar?.originalData, null);
                assertEquals(avatar?.displayData, null);
                assertEquals(
                    await env.avatarAssetStore.readBytes(
                        `fs:${avatarId}-orig.bin`,
                    ),
                    origBytes,
                );
                assertEquals(
                    await env.avatarAssetStore.readBytes(
                        `fs:${avatarId}-disp.bin`,
                    ),
                    dispBytes,
                );

                const [blob] = await env.store.read((db) =>
                    db.select().from(aiBlobs).all(),
                );
                assertEquals(blob?.storageRef, await restoredRef(env, blobId));
                assertEquals(
                    blob?.sha256,
                    await computeSha256Hex(rawBlobBytes),
                );
                assertEquals(blob?.data, null);
                assertEquals(
                    await env.aiBlobStore.readBytes(blob.storageRef!),
                    rawBlobBytes,
                );

                const [msg] = await env.store.read((db) =>
                    db
                        .select({ partsJson: aiMessages.partsJson })
                        .from(aiMessages)
                        .all(),
                );
                const parsedParts = JSON.parse(msg?.partsJson ?? "[]") as Array<
                    Record<string, unknown>
                >;
                assertEquals(parsedParts.length, 1);
                assertEquals(parsedParts[0]?.id, blobId);
                assertEquals("data" in parsedParts[0], false);

                const [doc] = await env.store.read((db) =>
                    db
                        .select({
                            displayTitle: documents.displayTitle,
                            metaSynced: documents.metaSynced,
                        })
                        .from(documents)
                        .all(),
                );
                assertEquals(doc?.displayTitle, "Legacy Note");
                assertEquals(doc?.metaSynced, 1);
            } finally {
                await legacyStore.close();
            }
        },
        { fileDb: true },
    );
});

test("backup restore rollback: leaves previous DB, disk dirs, and memory stores untouched with zero orphan files on failure", async () => {
    await withBackupEnv(
        "searcher_test_backup_rollback_disk_",
        async (env) => {
            const ownerId = await env.addUser("rollback_owner", {
                displayName: "Original Owner",
            });
            const origWallpaperId = await env.savePng(ownerId);
            const seeded = await seedDiskAvatarAndAiBlob(env, ownerId);
            const originalSettings = await env.settingsStore.get();
            const restoreZip = await env.systemService.createFullBackupZip();

            // Mutate live state before failing restore during settings update (after dir swap + DB replace).
            const nextOwnerId = await env.addUser("rollback_newer", {
                displayName: "Newer Owner",
            });
            const keepAvatarBytes = new Uint8Array([9, 8, 7, 6]);
            await env.avatarAssetStore.write("keep-avatar", keepAvatarBytes);
            const keepBlobBytes = new Uint8Array([5, 4, 3, 2, 1]);
            await env.aiBlobStore.write("keep-blob", keepBlobBytes);

            let shouldFail = true;
            let bindingBlocked = false;
            const origUpdate = env.settingsStore.update.bind(env.settingsStore);
            env.settingsStore.update = async (patch) => {
                if (shouldFail) {
                    shouldFail = false;
                    // The new database is provisional until settings commit. A new
                    // connection must not observe it or obstruct the second swap.
                    await assertRejects(async () => {
                        const other = openDatabase(env.store.storagePath);
                        try {
                            await collectAiAssets(other, new AiBlobStore(env.aiBlobDir));
                        } finally {
                            await other.close();
                        }
                    }, Error, "database is locked");
                    bindingBlocked = true;
                    throw new Error("simulated settings failure");
                }
                return await origUpdate(patch);
            };

            await assertRejects(
                () => env.systemService.restoreFromBackupZip(restoreZip),
                Error,
                "已自动回滚至还原前状态",
            );

            const names = (
                await env.store.read((db) =>
                    db.select({ username: users.username }).from(users).all(),
                )
            )
                .map((r) => r.username)
                .sort();
            assertEquals(bindingBlocked, true);
            assertEquals(names, ["rollback_newer", "rollback_owner"]);
            const reopened = openDatabase(env.store.storagePath);
            try {
                const restored = await reopened.read((db) => db.select({ id: users.id }).from(users).all());
                assertEquals(restored.some((row) => row.id === nextOwnerId), true);
            } finally {
                await reopened.close();
            }
            assertEquals(nextOwnerId.length > 0, true);
            assertEquals(
                await env.avatarAssetStore.readBytes("fs:keep-avatar.bin"),
                keepAvatarBytes,
            );
            assertEquals(
                await env.avatarAssetStore.readBytes(seeded.origRef),
                seeded.origBytes,
            );
            assertEquals(
                await env.aiBlobStore.readBytes("fs:keep-blob.bin"),
                keepBlobBytes,
            );
            assertEquals(
                await env.aiBlobStore.readBytes(seeded.blobRef),
                seeded.blobBytes,
            );
            assertEquals(
                (
                    await env.wallpaperService.getWallpaper(
                        origWallpaperId,
                        ownerId,
                    )
                )?.bytes,
                PNG_HEADER,
            );
            assertEquals(await env.settingsStore.get(), originalSettings);

            const topEntries = await readdir(env.dir);
            assertEquals(
                topEntries.some(
                    (name) =>
                        name.includes(".searcher-assets-") ||
                        name.includes(".before-restore-"),
                ),
                false,
            );
        },
        { fileDb: true },
    );

    await withBackupEnv(
        "searcher_test_backup_rollback_post_",
        async (env) => {
            const ownerId = await env.addUser("post_rollback_owner");
            const seeded = await seedDiskAvatarAndAiBlob(env, ownerId);

            // Build a 1.0.0 legacy backup containing an inline avatar that will trigger disk write post-restore.
            const legacyPath = `${env.dir}/post-fail-v1.sqlite`;
            const legacyNative = new DatabaseSync(legacyPath);
            const legacyStore = new DatabaseStore(legacyNative);
            try {
                const migrations = readMigrationFiles({
                    migrationsFolder: "./drizzle",
                }).slice(0, 56);
                legacyNative.exec(
                    "CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL, created_at NUMERIC)",
                );
                for (const migration of migrations) {
                    legacyStore.migrate(migration.sql);
                    legacyNative
                        .prepare(
                            "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
                        )
                        .run(migration.hash, migration.folderMillis);
                }
                const inlineBytes = new Uint8Array([1, 2, 3, 4, 5]);
                legacyNative
                    .prepare(`
                    INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
                        VALUES ('legacy-owner', 'legacy-owner', 'Legacy', 'hash', 1, 1)
                `)
                    .run();
                legacyNative
                    .prepare(`
                    INSERT INTO user_avatars (
                        user_id, avatar_id,
                        original_mime_type, original_byte_size, original_width, original_height, original_data,
                        display_mime_type, display_byte_size, display_size, display_data,
                        crop_x, crop_y, crop_size, updated_at
                    ) VALUES ('legacy-owner', 'fail-avatar', 'image/png', 5, 1, 1, ?, 'image/png', 5, 1, ?, 0, 0, 1, 1)
                `)
                    .run(inlineBytes, inlineBytes);
                const baseFiles = await env.backupFiles();
                const v1Zip = fflate.zipSync({
                    "database.sqlite": await readFile(legacyPath).then(
                        (b) =>
                            new Uint8Array(
                                b.buffer,
                                b.byteOffset,
                                b.byteLength,
                            ),
                    ),
                    "assets/system-settings.json":
                        baseFiles["assets/system-settings.json"],
                    "manifest.json": enc({
                        version: "1.0.0",
                        createdAt: 1,
                        appName: "Searcher",
                        counts: {
                            users: 1,
                            webapps: 0,
                            documents: 0,
                            auditLogs: 0,
                            aiProviders: 0,
                            aiModels: 0,
                        },
                        assets: { wallpapersCount: 0, iconsCount: 0 },
                    }),
                });

                const origWrite = env.avatarAssetStore.write.bind(
                    env.avatarAssetStore,
                );
                env.avatarAssetStore.write = () => {
                    return Promise.reject(new Error("simulated disk full"));
                };
                try {
                    await assertRejects(
                        () => env.systemService.restoreFromBackupZip(v1Zip),
                        Error,
                        "已自动回滚至还原前状态",
                    );
                } finally {
                    env.avatarAssetStore.write = origWrite;
                }

                const names = (
                    await env.store.read((db) =>
                        db
                            .select({ username: users.username })
                            .from(users)
                            .all(),
                    )
                ).map((r) => r.username);
                assertEquals(names, ["post_rollback_owner"]);
                assertEquals(
                    await env.avatarAssetStore.readBytes(seeded.origRef),
                    seeded.origBytes,
                );
                assertEquals(
                    await env.avatarAssetStore.readBytes(
                        "fs:fail-avatar-orig.bin",
                    ),
                    null,
                );
                assertEquals(
                    await env.aiBlobStore.readBytes(seeded.blobRef),
                    seeded.blobBytes,
                );
                const topEntries = await readdir(env.dir);
                assertEquals(
                    topEntries.some(
                        (name) =>
                            name.includes(".searcher-assets-") ||
                            name.includes(".before-restore-"),
                    ),
                    false,
                );
            } finally {
                await legacyStore.close();
            }
        },
        { fileDb: true },
    );

    await withBackupEnv(
        "searcher_test_backup_rollback_mem_",
        async (env) => {
            const ownerId = await env.addUser("mem_rollback_owner");
            const seeded = await seedDiskAvatarAndAiBlob(env, ownerId);
            const restoreZip = await env.systemService.createFullBackupZip();

            const keepAvatar = new Uint8Array([3, 3, 3, 3]);
            const keepBlob = new Uint8Array([4, 4, 4, 4]);
            await env.avatarAssetStore.write("mem-keep-avatar", keepAvatar);
            await env.aiBlobStore.write("mem-keep-blob", keepBlob);

            const origUpdate = env.settingsStore.update.bind(env.settingsStore);
            let shouldFail = true;
            env.settingsStore.update = async (patch) => {
                if (shouldFail) {
                    shouldFail = false;
                    throw new Error("simulated memory restore failure");
                }
                return await origUpdate(patch);
            };
            await assertRejects(
                () => env.systemService.restoreFromBackupZip(restoreZip),
                Error,
                "已自动回滚至还原前状态",
            );
            assertEquals(
                await env.avatarAssetStore.readBytes("fs:mem-keep-avatar.bin"),
                keepAvatar,
            );
            assertEquals(
                await env.avatarAssetStore.readBytes(seeded.origRef),
                seeded.origBytes,
            );
            assertEquals(
                await env.aiBlobStore.readBytes("fs:mem-keep-blob.bin"),
                keepBlob,
            );
            assertEquals(
                await env.aiBlobStore.readBytes(seeded.blobRef),
                seeded.blobBytes,
            );
        },
        { fileDb: false },
    );
});

test("backup export: excludes unregistered .bin files in avatars and ai-blobs and passes validation", async () => {
    await withBackupEnv(
        "searcher_test_backup_unregistered_bins_",
        async (env) => {
            const userId = await env.addUser("unreg_owner");
            const seeded = await seedDiskAvatarAndAiBlob(env, userId);
            await writeFile(
                `${env.avatarDir}/unregistered-avatar.bin`,
                new Uint8Array([1, 2, 3, 4]),
            );
            await writeFile(
                `${env.aiBlobDir}/unregistered-blob.bin`,
                new Uint8Array([5, 6, 7, 8]),
            );

            const zipBytes = await env.systemService.createFullBackupZip();
            const validation =
                await env.systemService.validateBackupZip(zipBytes);
            assertEquals(validation.valid, true);
            assertEquals(validation.manifest?.assets.avatarsCount, 2);
            assertEquals(validation.manifest?.assets.aiBlobsCount, 1);

            const paths = Object.keys(fflate.unzipSync(zipBytes));
            assertEquals(
                paths.includes("assets/avatars/unregistered-avatar.bin"),
                false,
            );
            assertEquals(
                paths.includes("assets/ai-blobs/unregistered-blob.bin"),
                false,
            );
            assertEquals(
                paths.includes(`assets/avatars/${seeded.avatarId}-orig.bin`),
                true,
            );
            assertEquals(
                paths.includes(`assets/avatars/${seeded.avatarId}-disp.bin`),
                true,
            );
            assertEquals(
                paths.includes(`assets/ai-blobs/${seeded.blobId}.bin`),
                true,
            );
        },
        { fileDb: true },
    );
});

test("backup restore: clears cached auth sessions immediately on commit and rollback", async () => {
    await withBackupEnv(
        "searcher_test_backup_clear_session_cache_",
        async (env) => {
            const auth = new AuthService({
                store: env.store,
                origin: "http://localhost:8080",
                now: () => env.now,
            });
            const systemService = new SystemService({
                store: env.store,
                settingsStore: env.settingsStore,
                wallpaperService: env.wallpaperService,
                avatarAssetStore: env.avatarAssetStore,
                aiBlobStore: env.aiBlobStore,
                auth,
                now: () => env.now,
            });
            const userId = await env.addUser("cache_user", {
                displayName: "Before Session",
            });
            // Snapshot taken before the session exists.
            const backupZip = await systemService.createFullBackupZip();

            const session = await auth.createSession(userId, 1);
            const beforeRestore = await auth.authenticateSessionToken(
                session.token,
            );
            assertEquals(beforeRestore?.id, userId);

            // Test rollback path explicitly invokes clearSessionCache().
            let clearCalls = 0;
            const origClear = auth.clearSessionCache.bind(auth);
            auth.clearSessionCache = () => {
                clearCalls += 1;
                origClear();
            };
            const origUpdate = env.settingsStore.update.bind(env.settingsStore);
            let failOnce = true;
            env.settingsStore.update = async (patch) => {
                if (failOnce) {
                    failOnce = false;
                    throw new Error("simulated settings failure for rollback");
                }
                return await origUpdate(patch);
            };
            await assertRejects(
                () => systemService.restoreFromBackupZip(backupZip),
                Error,
                "已自动回滚至还原前状态",
            );
            assertEquals(clearCalls >= 2, true);
            const afterRollback = await auth.authenticateSessionToken(
                session.token,
            );
            assertEquals(afterRollback?.id, userId);

            clearCalls = 0;
            await systemService.restoreFromBackupZip(backupZip);
            assertEquals(clearCalls, 1);
            // Same timestamp (0ms elapsed): cached session MUST be invalidated immediately.
            const afterRestore = await auth.authenticateSessionToken(
                session.token,
            );
            assertEquals(afterRestore, null);
        },
        { fileDb: true },
    );
});


test("restore keeps damaged local AI bytes in a rescue snapshot without weakening downloads", async () => {
    await withBackupEnv("searcher_rescue_ai_", async (env) => {
        const owner = await env.addUser("rescueowner");
        const seeded = await seedDiskAvatarAndAiBlob(env, owner);
        const good = await env.systemService.createFullBackupZip();
        const path = "assets/ai-blobs/" + seeded.blobId + ".bin";
        const damaged = new Uint8Array(seeded.blobBytes.length);
        await env.aiBlobStore.write(seeded.blobId, damaged);
        await assertRejects(() => env.systemService.createFullBackupZip(), Error, "SHA-256");
        const result = await env.systemService.restoreFromBackupZip(good);
        assertMatch(result.warnings.join(""), /SHA-256/);
        const rescue = await readFile(result.snapshotPath);
        assertEquals(fflate.unzipSync(rescue)[path], damaged);
        assertEquals((await env.systemService.validateBackupZip(rescue)).valid, false);
        const recovered = await restoredRef(env, seeded.blobId);
        assertEquals(await env.aiBlobStore.readBytes(recovered), seeded.blobBytes);
        assertEquals(await env.aiBlobStore.readBytes(seeded.blobRef), null);

        await env.aiBlobStore.remove(recovered);
        await env.store.nativeTransaction((db) => db.exec("UPDATE ai_blobs SET state='missing'"));
        await assertRejects(() => env.systemService.createFullBackupZip(), Error, "文件状态无效");
        const restored = await env.systemService.restoreFromBackupZip(good);
        const files = fflate.unzipSync(await readFile(restored.snapshotPath));
        const manifest = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
        assertEquals(manifest.rescue.missing, [recovered.slice(3)]);
        assertEquals(manifest.rescue.unavailable, [seeded.blobId]);
        assertEquals(await env.aiBlobStore.readBytes(await restoredRef(env, seeded.blobId)), seeded.blobBytes);
    }, { fileDb: true });
});

test("a second connection cannot sweep a verified install before publication or from a retired database", async () => {
    await withBackupEnv("searcher_restore_lock_", async (env) => {
        const seeded = await seedDiskAvatarAndAiBlob(env, await env.addUser("owner"));
        const zip = await env.systemService.createFullBackupZip();
        const other = openDatabase(env.store.storagePath);
        const files = new AiBlobStore(env.aiBlobDir);
        const read = env.aiBlobStore.readBytes.bind(env.aiBlobStore);
        let verified = "";
        env.aiBlobStore.readBytes = async (ref) => {
            const bytes = await read(ref);
            if (ref !== seeded.blobRef) {
                verified = ref;
                assertEquals(await collectAiAssets(other, files), 0);
                await assertRejects(() => other.nativeTransaction(assertAiDispatchAllowed), Error, "locked");
            }
            return bytes;
        };
        try {
            await env.systemService.restoreFromBackupZip(zip);
            assertEquals(verified, await restoredRef(env, seeded.blobId));
            await assertRejects(() => other.nativeTransaction(assertAiDispatchAllowed), Error, "replaced");
            assertEquals(await collectAiAssets(other, files), 0);
        } finally {
            await other.close();
        }
        assertEquals(await files.readBytes(verified), seeded.blobBytes);
    }, { fileDb: true });
});

test("recovered legacy files stay isolated across restore, including before takeover and after a cascade", async () => {
    await withBackupEnv("searcher_missing_shared_", async (env) => {
        const empty = await env.systemService.createFullBackupZip();
        const bytes = new Uint8Array([1, 2, 3]);
        const sha = await computeSha256Hex(bytes);
        const migrate = (store: DatabaseStore) => migrateInlineBlobsToDisk(store, {
            aiBlobStore: new AiBlobStore(env.aiBlobDir), avatarStore: env.avatarAssetStore,
        });
        await withTestStore(async (sibling) => {
            for (const store of [env.store, sibling]) {
                const user = await insertTestUser(store, { username: "legacy" });
                await store.nativeTransaction((db) => db.prepare(
                    "INSERT INTO ai_blobs(id,user_id,mime_type,storage_ref,sha256,size,created_at) VALUES('old',?,'image/png','fs:old.bin',?,3,1)",
                ).run(user, sha));
                await migrate(store);
                const [missing] = await store.read((db) => db.select().from(aiBlobs).all());
                assertEquals(missing.state, "missing");
            }
            await env.aiBlobStore.write("old", bytes);
            for (const store of [env.store, sibling]) await migrate(store);
            const mine = await restoredRef(env, "old");
            const [other] = await sibling.read((db) => db.select().from(aiBlobs).all());
            assertEquals(other.storageRef === mine, false);
            assertEquals(other.storageRef === "fs:old.bin", false);
            await env.systemService.restoreFromBackupZip(empty);
            assertEquals(await env.aiBlobStore.readBytes(other.storageRef!), bytes);
            assertEquals(await env.aiBlobStore.readBytes(mine), null);
        }, env.dir + "/sibling.sqlite");
        for (const cascade of [false, true]) {
            const user = await env.addUser("unclaimed");
            await env.store.nativeTransaction((db) => db.prepare(
                "INSERT INTO ai_blobs(id,user_id,mime_type,storage_ref,sha256,size,created_at) VALUES('old',?,'image/png','fs:old.bin',?,3,1)",
            ).run(user, sha));
            await env.aiBlobStore.remove("fs:old.bin");
            await migrate(env.store);
            await env.aiBlobStore.write("old", bytes);
            if (cascade) {
                await env.store.nativeTransaction((db) => db.exec("DELETE FROM users"));
                await collectAiAssets(env.store, env.aiBlobStore);
            } else {
                const retired = openDatabase(env.store.storagePath);
                try {
                    await env.systemService.restoreFromBackupZip(empty);
                    assertEquals(await collectAiAssets(retired, new AiBlobStore(env.aiBlobDir)), 0);
                } finally {
                    await retired.close();
                }
            }
            assertEquals(await env.aiBlobStore.readBytes("fs:old.bin"), bytes);
        }
    }, { fileDb: true });
});

test("upgraded databases take private copies of the same legacy disk original", async () => {
    await withBackupEnv("searcher_shared_ai_", async (env) => {
        const empty = await env.systemService.createFullBackupZip();
        const bytes = new Uint8Array([1, 2, 3]);
        const sha = await computeSha256Hex(bytes);
        await env.aiBlobStore.write("old", bytes);
        await withTestStore(async (sibling) => {
            for (const store of [env.store, sibling]) {
                const user = await insertTestUser(store, { username: "legacy" });
                await store.nativeTransaction((db) => db.prepare(
                    "INSERT INTO ai_blobs(id,user_id,mime_type,storage_ref,sha256,size,created_at) VALUES('old',?,'image/png','fs:old.bin',?,3,1)",
                ).run(user, sha));
                await migrateInlineBlobsToDisk(store, {
                    aiBlobStore: new AiBlobStore(env.aiBlobDir),
                    avatarStore: env.avatarAssetStore,
                });
                assertEquals(await env.aiBlobStore.readBytes("fs:old.bin"), bytes);
            }
            await env.systemService.restoreFromBackupZip(empty);
            const [other] = await sibling.read((db) => db.select().from(aiBlobs).all());
            const retained = await env.aiBlobStore.readBytes(other.storageRef!);
            assertEquals(retained, bytes);
            assertEquals(await computeSha256Hex(retained!), sha);
        }, env.dir + "/sibling.sqlite");
    }, { fileDb: true });
});

test("restore defers a failed deletion acknowledgement without failing the commit", async () => {
    await withBackupEnv("searcher_ai_ack_", async (env) => {
        const empty = await env.systemService.createFullBackupZip();
        const seeded = await seedDiskAvatarAndAiBlob(env, await env.addUser("retired"));
        const remove = env.aiBlobStore.remove.bind(env.aiBlobStore);
        env.aiBlobStore.remove = async (ref) => {
            await remove(ref);
            await env.store.nativeTransaction((db) => db.exec(
                "CREATE TEMP TRIGGER reject_ack BEFORE DELETE ON ai_asset_deletions BEGIN SELECT raise(ABORT,'ack failed'); END",
            ));
        };
        const result = await env.systemService.restoreFromBackupZip(empty);
        assertMatch(result.warnings.join(""), /清理未完成/);
        assertEquals(await env.store.read((db) => db.select().from(users).all()), []);
        assertEquals(await env.aiBlobStore.readBytes(seeded.blobRef), null);
        await env.store.nativeTransaction((db) => db.exec("DROP TRIGGER reject_ack"));
        const reopened = new AiBlobStore(env.aiBlobDir);
        assertEquals(await collectAiAssets(env.store, reopened), 1);
        assertEquals(await collectAiAssets(env.store, reopened), 0);
    }, { fileDb: true });
});

test("installed AI corruption rolls back both the DB and the original files", async () => {
    await withBackupEnv("searcher_strict_ai_", async (env) => {
        const seeded = await seedDiskAvatarAndAiBlob(env, await env.addUser("restoreowner"));
        const good = await env.systemService.createFullBackupZip();
        const newer = await env.addUser("newer");
        const read = env.aiBlobStore.readBytes.bind(env.aiBlobStore);
        const verifying = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        env.aiBlobStore.readBytes = async (ref) => {
            if (ref === seeded.blobRef) return await read(ref);
            verifying.resolve();
            await resume.promise;
            return new Uint8Array(seeded.blobBytes.length);
        };
        const restore = env.systemService.restoreFromBackupZip(good);
        await verifying.promise;
        const queued = env.addUser("duringrestore");
        resume.resolve();
        await assertRejects(() => restore, Error, "已自动回滚");
        const queuedId = await queued;
        const retained = await env.store.read((db) => db.select().from(users).where(eq(users.id, queuedId)).all());
        assertEquals(retained[0]?.username, "duringrestore");
        assertEquals(await env.aiBlobStore.listFiles(), [seeded.blobId + ".bin"]);
        assertEquals(await read(seeded.blobRef), seeded.blobBytes);
        const rows = await env.store.read((db) => db.select().from(users).where(eq(users.id, newer)).all());
        assertEquals(rows[0]?.username, "newer");
    }, { fileDb: true });
});

test("malformed task JSON blocks downloads and incoming archives but preserves rescue data", async () => {
    await withBackupEnv("searcher_rescue_tasks_", async (env) => {
        const owner = await env.addUser("taskowner");
        const good = await env.systemService.createFullBackupZip();
        await env.store.nativeTransaction((db) => {
            db.prepare(`INSERT INTO ai_tasks(id,user_id,key_hash,request_hash,kind,payload_json,target_json,provider_id,model_id,budget_json,confirmed,status,created_at,updated_at)
                VALUES('chat',?,?,?,'chat','[broken','{}','local','model','{}',1,'succeeded',?,?)`)
                .run(owner, digest("chat"), digest("request"), env.now, env.now);
        });
        await assertRejects(() => env.systemService.createFullBackupZip(), BackupValidationError, "任务请求 JSON");
        const result = await env.systemService.restoreFromBackupZip(good);
        assertMatch(result.warnings.join(""), /任务请求 JSON/);
        const rescue = await readFile(result.snapshotPath);
        await env.assertValidation(rescue, false, /任务请求 JSON/);
        assertEquals(Buffer.from(fflate.unzipSync(rescue)["database.sqlite"]).includes("[broken"), true);
        await env.assertValidation(await env.systemService.createFullBackupZip(), true);
    }, { fileDb: true });
});

test("malformed message JSON blocks downloads but permits a rescue snapshot", async () => {
    await withBackupEnv("searcher_rescue_parts_", async (env) => {
        const owner = await env.addUser("partsowner");
        const good = await env.systemService.createFullBackupZip();
        await env.store.nativeTransaction((db) => {
            db.prepare("INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('chat',?,'Chat',1,1)").run(owner);
            db.exec("INSERT INTO ai_messages(id,conversation_id,role,content,parts_json,created_at) VALUES('msg','chat','user','text','[broken',1)");
        });
        await assertRejects(() => env.systemService.createFullBackupZip(), BackupValidationError, "JSON");
        const result = await env.systemService.restoreFromBackupZip(good);
        assertMatch(result.warnings.join(""), /JSON/);
        const rescue = await readFile(result.snapshotPath);
        await env.assertValidation(rescue, false, /JSON/);
        assertEquals(Buffer.from(fflate.unzipSync(rescue)["database.sqlite"]).includes("[broken"), true);
    }, { fileDb: true });
});

test("backup rejects a message original held only by an independent save", async () => {
    await withBackupEnv("searcher_message_hold_", async (env) => {
        const owner = await env.addUser("messageowner");
        const seeded = await seedDiskAvatarAndAiBlob(env, owner);
        await env.store.nativeTransaction((db) => {
            db.prepare("INSERT INTO ai_messages(id,conversation_id,role,content,parts_json,created_at) VALUES('txt',?,'user','question',?,1)").run(
                seeded.convId, JSON.stringify([{ type: "attachment", id: "text", data: "hello" }]),
            );
            db.prepare("INSERT INTO ai_messages(id,conversation_id,role,content,parts_json,created_at) VALUES('msg',?,'user','',?,1)").run(
                seeded.convId,
                JSON.stringify([{ type: "attachment", id: seeded.blobId }, { type: "attachment", id: "text", data: "hello" }]),
            );
        });
        await env.store.nativeTransaction(db => db.exec("UPDATE ai_conversations SET active_leaf_message_id='msg'; UPDATE ai_messages SET parent_message_id='txt' WHERE id='msg'"));
        const files = await env.backupFiles();
        await env.systemService.restoreFromBackupZip(fflate.zipSync(files));
        await env.store.nativeTransaction(db => {
            const branch = db.prepare(`SELECT parent.content,parent.parts_json,leaf.parts_json AS mixed FROM ai_conversations c
                JOIN ai_messages leaf ON leaf.id=c.active_leaf_message_id JOIN ai_messages parent ON parent.id=leaf.parent_message_id`).get();
            assertEquals(branch?.content,"question");
            assertEquals(JSON.parse(String(branch?.parts_json))[0].data,"hello");
            assertEquals(JSON.parse(String(branch?.mixed)).map((p: { id: string }) => p.id),[seeded.blobId,"text"]);
        });
        const db = new DatabaseSync(":memory:");
        try {
            db.deserialize(files["database.sqlite"]);
            db.exec("UPDATE ai_blobs SET state='ready'; INSERT INTO ai_asset_holds(asset_id,kind,holder_id) SELECT id,'saved','save' FROM ai_blobs; DELETE FROM ai_asset_holds WHERE kind='conversation'");
            await env.assertValidation(patchZip(files, { "database.sqlite": db.serialize() }), false, /消息附件/);
        } finally {
            db.close();
        }
    });
});

test("restore interrupts a streaming message without a task", async () => {
    await withBackupEnv("searcher_orphan_stream_", async (env) => {
        const owner = await env.addUser("streamowner");
        const legacy = await env.store.exclusiveNative(async (db) => {
            db.prepare("INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('chat',?,'Chat',1,1)").run(owner);
            db.exec("INSERT INTO ai_messages(id,conversation_id,role,content,status,created_at) VALUES('msg','chat','assistant','partial','streaming',1)");
            return db.serialize();
        });
        const files = await env.backupFiles();
        await env.systemService.restoreFromBackupZip(patchZip(files, { "database.sqlite": legacy }));
        const [message] = await env.store.read((db) => db.select().from(aiMessages).all());
        assertEquals(message.status, "interrupted");
        assertEquals(message.content, "partial");
    });
});
