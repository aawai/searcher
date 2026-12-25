import { readFile, readdir, writeFile } from "node:fs/promises";
import { test, vi } from "vitest";

const fsStubs = vi.hoisted(() => ({
    rename: null as null | ((oldPath: string, newPath: string) => Promise<void>),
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
import { DatabaseStore } from "../../db/database.ts";
import { aiBlobs, aiConversations, aiMessages } from "../../db/ai-schema.ts";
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
            db.select().from(users).where(eq(users.id, userId)).all()
        );
        assertEquals(remainingUsers.map((u) => u.displayName), [
            "Restore User",
        ]);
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

            const documentsService = new DocumentsService(env.store);
            const assetsService = new DocumentAssetsService(env.store);
            const document = await documentsService.create(userId, {
                title: "Backup document",
                body: "Original body",
            });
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
            const validation = await env.systemService.validateBackupZip(
                zipBytes,
            );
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

            const restoreResult = await env.systemService.restoreFromBackupZip(
                zipBytes,
            );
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
                db.select({ bg: preferences.backgroundImage })
                    .from(preferences)
                    .all()
            );
            assertEquals(restoredPrefs[0]?.bg, `/api/wallpaper/${wallpaperId}`);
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

        await writeFile(`${env.wallpaperDir}/${wp1}.bin.deleting`, "transient-deleting", "utf8");
        await writeFile(`${env.wallpaperDir}/staging-upload.tmp`, "transient-upload", "utf8");

        const [backupZip, deleteResult] = await Promise.all([
            env.systemService.createFullBackupZip(),
            env.wallpaperService.deleteWallpaper(wp2, userId),
        ]);
        assertEquals(deleteResult, true);
        await env.assertValidation(backupZip, true);

        const paths = Object.keys(fflate.unzipSync(backupZip));
        assertEquals(paths.some((p) => p.includes(".deleting")), false);
        assertEquals(paths.some((p) => p.includes(".tmp")), false);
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
                legacyNative.prepare(
                    "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
                ).run(migration.hash, migration.folderMillis);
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
                "database.sqlite": await readFile(legacyPath).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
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
                "database.sqlite": await readFile(legacyPath).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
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
            assertEquals(restored.warnings, validation.warnings);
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
                    native.prepare(
                        "SELECT name FROM sqlite_master WHERE name IN ('notes', 'note_versions', 'note_layouts', 'notes_fts')",
                    ).all(),
                    [],
                );
                assertEquals(
                    native.prepare("SELECT id FROM documents").all(),
                    [{ id: "kept" }],
                );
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
            const { rename: origRename } = await vi.importActual<
                typeof import("node:fs/promises")
            >("node:fs/promises");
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
                const restorePromise = systemService.restoreFromBackupZip(
                    backupZip,
                );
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
            const validation = await env.systemService.validateBackupZip(
                zipBytes,
            );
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
                legacyNative.prepare(
                    "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
                ).run(migration.hash, migration.folderMillis);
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
                "database.sqlite": await readFile(legacyPath).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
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
                    db.select({ id: users.id }).from(users).all()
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
                db.select({ id: users.id }).from(users).all()
            );
            assertEquals(liveUsers.length, 2);
        },
        { fileDb: true },
    );
});

async function seedDiskAvatarAndAiBlob(env: BackupEnv, userId: string) {
    const avatarId = crypto.randomUUID();
    const convId = crypto.randomUUID();
    const blobId = crypto.randomUUID();
    const origBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    const dispBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 6, 7]);
    const blobBytes = new Uint8Array([
        0x89,
        0x50,
        0x4e,
        0x47,
        9,
        10,
        11,
        12,
        13,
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
            mimeType: "image/png",
            storageRef: blobRef,
            sha256: blobSha,
            data: null,
            size: blobBytes.byteLength,
            createdAt: env.now,
        });
    });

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

test("backup 2.0.0: exports avatars and AI blobs raw, validates counts, and restores disk & memory stores", async () => {
    await withBackupEnv(
        "searcher_test_backup_v2_disk_",
        async (env) => {
            const userId = await env.addUser("v2diskuser");
            const seeded = await seedDiskAvatarAndAiBlob(env, userId);
            await writeFile(`${env.avatarDir}/.tmp-ignored`, "transient", "utf8");
            await writeFile(`${env.aiBlobDir}/.tmp-ignored`, "transient", "utf8");

            const zipBytes = await env.systemService.createFullBackupZip();
            const validation = await env.systemService.validateBackupZip(
                zipBytes,
            );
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

            const restored = await env.systemService.restoreFromBackupZip(
                zipBytes,
            );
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
            assertEquals(
                await env.aiBlobStore.readBytes(seeded.blobRef),
                seeded.blobBytes,
            );
            const [avatarRow] = await env.store.read((db) =>
                db.select().from(userAvatars).all()
            );
            assertEquals(avatarRow?.originalStorageRef, seeded.origRef);
            assertEquals(avatarRow?.originalData, null);
            const [blobRow] = await env.store.read((db) =>
                db.select().from(aiBlobs).all()
            );
            assertEquals(blobRow?.storageRef, seeded.blobRef);
            assertEquals(blobRow?.data, null);
        },
        { fileDb: true },
    );

    await withBackupEnv(
        "searcher_test_backup_v2_mem_",
        async (env) => {
            const userId = await env.addUser("v2memuser");
            const seeded = await seedDiskAvatarAndAiBlob(env, userId);

            const zipBytes = await env.systemService.createFullBackupZip();
            const validation = await env.systemService.validateBackupZip(
                zipBytes,
            );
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
            assertEquals(
                await env.aiBlobStore.readBytes(seeded.blobRef),
                seeded.blobBytes,
            );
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
                            new Uint8Array(5 * 1024 * 1024 + 1),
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
                0x89,
                0x50,
                0x4e,
                0x47,
                21,
                22,
                23,
                24,
            ]);
            const dispBytes = new Uint8Array([
                0x89,
                0x50,
                0x4e,
                0x47,
                31,
                32,
                33,
            ]);
            const rawBlobBytes = new Uint8Array([
                0x89,
                0x50,
                0x4e,
                0x47,
                41,
                42,
                43,
                44,
                45,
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
                    legacyNative.prepare(
                        "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
                    ).run(migration.hash, migration.folderMillis);
                }
                legacyNative.prepare(`
                    INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
                        VALUES ('owner', 'owner', 'Owner', 'hash', 1, 1)
                `).run();
                legacyNative.prepare(`
                    INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                        VALUES ('doc-1', 'owner', 'Legacy Note', 'Hello legacy #tag', 1, 1)
                `).run();
                legacyNative.prepare(`
                    INSERT INTO user_avatars (
                        user_id, avatar_id,
                        original_mime_type, original_byte_size, original_width, original_height, original_data,
                        display_mime_type, display_byte_size, display_size, display_data,
                        crop_x, crop_y, crop_size, updated_at
                    ) VALUES (?, ?, 'image/png', ?, 64, 64, ?, 'image/png', ?, 64, ?, 0, 0, 1, 1)
                `).run(
                    "owner",
                    avatarId,
                    origBytes.byteLength,
                    origBytes,
                    dispBytes.byteLength,
                    dispBytes,
                );
                legacyNative.prepare(`
                    INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at)
                        VALUES ('conv-1', 'owner', 'Legacy Chat', 1, 1)
                `).run();
                legacyNative.prepare(`
                    INSERT INTO ai_blobs (id, user_id, conversation_id, mime_type, data, size, created_at)
                        VALUES (?, 'owner', 'conv-1', 'image/png', ?, ?, 1)
                `).run(blobId, blobBase64, rawBlobBytes.byteLength);
                legacyNative.prepare(`
                    INSERT INTO ai_messages (id, conversation_id, role, content, parts_json, created_at)
                        VALUES ('msg-1', 'conv-1', 'user', 'Look at image', ?, 1)
                `).run(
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
                const legacyDbBytes = await readFile(legacyPath).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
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

                const validation = await env.systemService.validateBackupZip(
                    v1Zip,
                );
                assertEquals(validation.valid, true);
                assertEquals(validation.manifest?.version, "1.0.0");
                assertEquals(validation.warnings, []);

                // A 2.0.0 manifest claiming an older DB migration must still fail closed.
                const wrongVersionZip = patchZip(baseFiles, {
                    "database.sqlite": legacyDbBytes,
                    "manifest.json": enc({
                        ...JSON.parse(
                            new TextDecoder().decode(legacyManifest),
                        ),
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
                    "database.sqlite": await readFile(legacyPath).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
                    "manifest.json": legacyManifest,
                });
                await env.assertValidation(
                    unknownZip,
                    false,
                    /迁移版本.*不兼容/,
                );

                // Restore valid 1.0.0 backup and confirm automatic migration, cleanup, and disk offload.
                const restored = await env.systemService.restoreFromBackupZip(
                    v1Zip,
                );
                assertEquals(restored.manifest.version, "1.0.0");
                assertEquals(restored.warnings, []);

                const [avatar] = await env.store.read((db) =>
                    db.select().from(userAvatars).all()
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
                    db.select().from(aiBlobs).all()
                );
                assertEquals(blob?.storageRef, `fs:${blobId}.bin`);
                assertEquals(
                    blob?.sha256,
                    await computeSha256Hex(rawBlobBytes),
                );
                assertEquals(blob?.data, null);
                assertEquals(
                    await env.aiBlobStore.readBytes(`fs:${blobId}.bin`),
                    rawBlobBytes,
                );

                const [msg] = await env.store.read((db) =>
                    db.select({ partsJson: aiMessages.partsJson }).from(
                        aiMessages,
                    ).all()
                );
                const parsedParts = JSON.parse(msg?.partsJson ?? "[]") as Array<
                    Record<string, unknown>
                >;
                assertEquals(parsedParts.length, 1);
                assertEquals(parsedParts[0]?.id, blobId);
                assertEquals("data" in parsedParts[0], false);

                const [doc] = await env.store.read((db) =>
                    db.select({
                        displayTitle: documents.displayTitle,
                        metaSynced: documents.metaSynced,
                    }).from(documents).all()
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
            const origUpdate = env.settingsStore.update.bind(env.settingsStore);
            env.settingsStore.update = async (patch) => {
                if (shouldFail) {
                    shouldFail = false;
                    throw new Error("simulated settings failure");
                }
                return await origUpdate(patch);
            };

            await assertRejects(
                () => env.systemService.restoreFromBackupZip(restoreZip),
                Error,
                "已自动回滚至还原前状态",
            );

            const names =
                (await env.store.read((db) =>
                    db.select({ username: users.username }).from(users).all()
                )).map((r) => r.username).sort();
            assertEquals(names, ["rollback_newer", "rollback_owner"]);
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
                (await env.wallpaperService.getWallpaper(
                    origWallpaperId,
                    ownerId,
                ))?.bytes,
                PNG_HEADER,
            );
            assertEquals(await env.settingsStore.get(), originalSettings);

            const topEntries = await readdir(env.dir);
            assertEquals(
                topEntries.some((name) =>
                    name.includes(".searcher-assets-") ||
                    name.includes(".before-restore-")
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
                    legacyNative.prepare(
                        "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
                    ).run(migration.hash, migration.folderMillis);
                }
                const inlineBytes = new Uint8Array([1, 2, 3, 4, 5]);
                legacyNative.prepare(`
                    INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
                        VALUES ('legacy-owner', 'legacy-owner', 'Legacy', 'hash', 1, 1)
                `).run();
                legacyNative.prepare(`
                    INSERT INTO user_avatars (
                        user_id, avatar_id,
                        original_mime_type, original_byte_size, original_width, original_height, original_data,
                        display_mime_type, display_byte_size, display_size, display_data,
                        crop_x, crop_y, crop_size, updated_at
                    ) VALUES ('legacy-owner', 'fail-avatar', 'image/png', 5, 1, 1, ?, 'image/png', 5, 1, ?, 0, 0, 1, 1)
                `).run(inlineBytes, inlineBytes);
                const baseFiles = await env.backupFiles();
                const v1Zip = fflate.zipSync({
                    "database.sqlite": await readFile(legacyPath).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
                    "assets/system-settings.json": baseFiles[
                        "assets/system-settings.json"
                    ],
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

                const names = (await env.store.read((db) =>
                    db.select({ username: users.username }).from(users).all()
                )).map((r) =>
                    r.username
                );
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
                    topEntries.some((name) =>
                        name.includes(".searcher-assets-") ||
                        name.includes(".before-restore-")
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
            await writeFile(`${env.avatarDir}/unregistered-avatar.bin`, new Uint8Array([1, 2, 3, 4]));
            await writeFile(`${env.aiBlobDir}/unregistered-blob.bin`, new Uint8Array([5, 6, 7, 8]));

            const zipBytes = await env.systemService.createFullBackupZip();
            const validation = await env.systemService.validateBackupZip(
                zipBytes,
            );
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
