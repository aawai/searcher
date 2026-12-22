import { assertEquals, assertMatch, assertRejects } from "@std/assert";
import * as fflate from "fflate";
import { DatabaseSync } from "node:sqlite";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { eq } from "drizzle-orm";
import { DatabaseStore } from "../../db/database.ts";
import { preferences, users } from "../../db/schema.ts";
import {
    insertTestUser,
    PNG_HEADER,
    SVG_SAMPLE,
    withTempDir,
    withTestStore,
} from "../../testing/helpers.ts";
import { SystemService } from "./service.ts";
import { SystemSettingsStore } from "./settings-store.ts";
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
    store: DatabaseStore;
    wallpaperService: WallpaperService;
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
            const wallpaperService = new WallpaperService(wallpaperDir);
            const documentAssetStore = new DocumentAssetStore(
                `${dir}/document-assets`,
            );
            const systemService = new SystemService({
                store,
                settingsStore: new SystemSettingsStore(`${dir}/settings.json`),
                wallpaperService,
                iconService: new WebAppIconService(`${dir}/icons`),
                documentAssetStore,
                now: () => now,
            });
            await fn({
                dir,
                wallpaperDir,
                store,
                wallpaperService,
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

Deno.test("backup prevalidation: focal handling supports old manifest and validates new 0..1", async () => {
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

Deno.test("backup prevalidation: payload presence and rejects extra unmanifested payloads", async () => {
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

Deno.test("backup prevalidation: enforces payload size and magic bytes content-type consistency", async () => {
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

Deno.test("backup prevalidation: enforces per-user quota limit (max 5 wallpapers)", async () => {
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

Deno.test("backup prevalidation: enforces preference local refs exist AND are owned", async () => {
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

Deno.test("backup restore: validates before restore and fails closed on corrupted backup", async () => {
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

Deno.test("backup smoke: roundtrip full backup and restore preserves wallpaper files and database", async () => {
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

Deno.test("backup prevalidation: wallpaperPresentations local references must exist and be owned by the user", async () => {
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

Deno.test("backup concurrency: concurrent backup and delete produces consistent valid backup and ignores transient .deleting files", async () => {
    await withBackupEnv("searcher_test_backup_concurrent_", async (env) => {
        const userId = await env.addUser("concurrent_user");
        const wp1 = await env.savePng(userId);
        const wp2 = await env.savePng(userId);

        await Deno.writeTextFile(
            `${env.wallpaperDir}/${wp1}.bin.deleting`,
            "transient-deleting",
        );
        await Deno.writeTextFile(
            `${env.wallpaperDir}/staging-upload.tmp`,
            "transient-upload",
        );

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

Deno.test("legacy backup: accepts old tables, preserves documents and ignores sticky data with warnings", async () => {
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
                "database.sqlite": await Deno.readFile(legacyPath),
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
                "database.sqlite": await Deno.readFile(legacyPath),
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

Deno.test("system overview and backup count only unified documents", async () => {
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

Deno.test("backup restore: serializes with iconService.saveIcon and invalidates icon cache before swap", async () => {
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
            const origRename = Deno.rename;
            const restoreStarted = Promise.withResolvers<void>();
            const releaseRestore = Promise.withResolvers<void>();
            let sawIconSwap = false;
            Deno.rename = async (oldPath, newPath) => {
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
                Deno.rename = origRename;
            }
        },
        { fileDb: true },
    );
});

Deno.test("backup prevalidation: validates fs-backed document assets presence, size, and rejects extra files", async () => {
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

Deno.test("backup prevalidation: legacy backup with notes table and sqlite: document_assets migrates before validating", async () => {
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
                "database.sqlite": await Deno.readFile(legacyPath),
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
