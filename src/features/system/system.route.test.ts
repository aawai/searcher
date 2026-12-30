import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { STATUS_CODE } from "@std/http/status";
import * as fflate from "fflate";
import { openDatabase } from "../../db/database.ts";
import { createMigratedStore } from "../../testing/database.ts";
import { users } from "../../db/schema.ts";
import type { PreferencesDto } from "@shared/contracts.ts";
import {
    insertTestUser,
    PNG_HEADER,
    withTempDir,
    withTestApp,
    withTestStore,
} from "../../testing/helpers.ts";
import { WallpaperService } from "../wallpaper/service.ts";
import { WebAppIconService } from "../webapp-icons/service.ts";
import { SystemService } from "./service.ts";
import { SystemSettingsStore } from "./settings-store.ts";
import type {
    BackupManifest,
    ConfigExportDto,
    SystemOverviewDto,
    SystemSettingsDto,
} from "./types.ts";

function zipForm(bytes: Uint8Array, name = "backup.zip"): FormData {
    const form = new FormData();
    form.append(
        "backup",
        new File([new Uint8Array(bytes)], name, { type: "application/zip" }),
    );
    return form;
}

test("AI recovery requires explicit verification by a current administrator", async () => {
    await withTestApp(async ctx => {
        const admin = await insertTestUser(ctx.store, { username: "verifier", role: "admin" });
        const member = await insertTestUser(ctx.store, { username: "member" });
        const { token } = await ctx.auth.createSession(admin, 1);
        const session = await ctx.auth.createSession(member, 1);
        await ctx.store.nativeTransaction(db => db.exec(`INSERT INTO ai_restore_state(id,lineage,snapshot_at,blocked_at)
            VALUES(1,'incident',1000,2000)`));
        const url = "/api/admin/system/ai-recovery";
        const body = { verified: true, revision: "incident" };
        assertEquals((await ctx.request(url, { token: session.token })).status, 403);
        assertEquals((await ctx.request(url, { token: session.token, method: "POST", body })).status, 403);
        assertEquals((await ctx.request(url, { token, method: "POST", body: { ...body, verified: false } })).status, 400);
        assertEquals(await ctx.ok(url, { token }), { block: { revision: "incident", snapshotAt: 1000, blockedAt: 2000 } });
        assertEquals(await ctx.ok(url, { token, method: "POST", body }), { released: true });
        assertEquals((await ctx.request(url, { token, method: "POST", body })).status, 409);
        assertEquals(await ctx.ok(url, { token }), { block: null });
    });
});

test("system routes: permissions, overview, settings, config export/import, backup/restore", async () => {
    (process.env["DATABASE_PATH"] = ":memory:");
    await withTempDir("system_test_", async (dir) => {
        const wallpaperDir = `${dir}/wallpapers`;
        const iconDir = `${dir}/icons`;
        await mkdir(iconDir, { recursive: true });
        const wallpaper = new WallpaperService(wallpaperDir);
        const icons = new WebAppIconService(iconDir);

        await withTestApp(async (ctx) => {
            const adminId = await insertTestUser(ctx.store, {
                username: "admin_test",
                displayName: "Admin Test",
                role: "admin",
            });
            const normalId = await insertTestUser(ctx.store, {
                username: "normal_test",
                displayName: "Normal Test",
            });
            const { token: adminToken } = await ctx.auth.createSession(
                adminId,
                1,
            );
            const { token: normalToken } = await ctx.auth.createSession(
                normalId,
                1,
            );

            // 1. Forbidden for normal user
            assertEquals(
                (await ctx.request("/api/admin/system/overview", {
                    token: normalToken,
                })).status,
                STATUS_CODE.Forbidden,
            );

            // 2. Overview for admin
            const overview = await ctx.ok<SystemOverviewDto>(
                "/api/admin/system/overview",
                { token: adminToken },
            );
            assertEquals(overview.totalUsers, 2);
            assertEquals(overview.totalDocuments, 0);
            assertEquals(overview.settings.auditRetentionDays, 90);

            // 3. Settings PATCH
            const patched = await ctx.ok<SystemSettingsDto>(
                "/api/admin/system/settings",
                {
                    method: "PATCH",
                    token: adminToken,
                    body: {
                        auditRetentionDays: 60,
                        allowRegistration: false,
                        defaultEngine: "duckduckgo",
                    },
                },
            );
            assertEquals(patched.auditRetentionDays, 60);
            assertEquals(patched.allowRegistration, false);
            assertEquals(patched.defaultEngine, "duckduckgo");

            // 4. Config Export & Import
            const exportRes = await ctx.request(
                "/api/admin/system/config/export",
                { token: adminToken },
            );
            assertEquals(exportRes.status, STATUS_CODE.OK);
            const exportedConfig = await exportRes.json() as ConfigExportDto;
            assertEquals(exportedConfig.version, "1.0.0");
            assertEquals(exportedConfig.settings.auditRetentionDays, 60);

            assertEquals(
                (await ctx.request("/api/admin/system/config/import", {
                    method: "POST",
                    token: adminToken,
                    body: {
                        version: "1.0.0",
                        exportedAt: Date.now(),
                        settings: {
                            auditRetentionDays: 120,
                            allowRegistration: true,
                            defaultEngine: "google",
                            defaultTheme: "high-contrast-dark",
                            defaultSearchTarget: "new",
                        },
                        systemAiProviders: [],
                    },
                })).status,
                STATUS_CODE.OK,
            );

            const originalWallpaper = await wallpaper.saveWallpaper(
                adminId,
                PNG_HEADER,
            );
            await writeFile(`${iconDir}/original.png`, "original-icon", "utf8");
            const setAdminTheme = (theme: string) =>
                ctx.request("/api/preferences", {
                    method: "PATCH",
                    token: adminToken,
                    body: { theme },
                });
            assertEquals(
                (await setAdminTheme("high-contrast-light")).status,
                STATUS_CODE.OK,
            );

            // 6. Full Backup Export (ZIP) & mutate state
            const backupRes = await ctx.request("/api/admin/backup/export", {
                token: adminToken,
            });
            assertEquals(backupRes.status, STATUS_CODE.OK);
            const backupBytes = new Uint8Array(await backupRes.arrayBuffer());

            const mutatedPng = new Uint8Array(PNG_HEADER);
            mutatedPng[mutatedPng.length - 1] = 0x0e;
            await writeFile(`${wallpaperDir}/${originalWallpaper.id}.bin`, mutatedPng);
            await writeFile(`${iconDir}/original.png`, "mutated-icon", "utf8");
            await writeFile(`${wallpaperDir}/stale.bin`, "stale", "utf8");
            await writeFile(`${iconDir}/stale.png`, "stale", "utf8");
            assertEquals((await setAdminTheme("dark")).status, STATUS_CODE.OK);
            assertEquals(
                (await ctx.request("/api/admin/system/settings", {
                    method: "PATCH",
                    token: adminToken,
                    body: { auditRetentionDays: 30, defaultTheme: "light" },
                })).status,
                STATUS_CODE.OK,
            );

            // 7. Validate intact backup & reject path traversal
            const validated = await ctx.ok<{
                valid: boolean;
                manifest: BackupManifest;
                warnings: string[];
            }>("/api/admin/backup/validate", {
                method: "POST",
                token: adminToken,
                body: zipForm(backupBytes),
            });
            assertEquals(validated.valid, true);
            assertEquals(validated.manifest.appName, "Searcher");
            assertEquals(validated.manifest.counts.users, 2);
            assertEquals(validated.warnings, []);

            const malicious = fflate.zipSync({
                ...fflate.unzipSync(backupBytes),
                "assets/icons/../../outside.png": new TextEncoder().encode(
                    "escape",
                ),
            });
            assertEquals(
                (await ctx.request("/api/admin/backup/validate", {
                    method: "POST",
                    token: adminToken,
                    body: zipForm(malicious, "unsafe.zip"),
                })).status,
                STATUS_CODE.BadRequest,
            );

            // 8. Restore Backup ZIP & verify files, settings, preferences
            const restored = await ctx.ok<{
                manifest: BackupManifest;
                snapshotCreated: boolean;
                warnings: string[];
            }>("/api/admin/backup/restore", {
                method: "POST",
                token: adminToken,
                body: zipForm(backupBytes),
            });
            assertEquals(restored.snapshotCreated, true);
            assertEquals(restored.warnings, []);
            assertEquals(
                await readFile(`${wallpaperDir}/${originalWallpaper.id}.bin`).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
                PNG_HEADER,
            );
            assertEquals(
                await readFile(`${iconDir}/original.png`, "utf8"),
                "original-icon",
            );
            assertEquals(
                (await readdir(wallpaperDir)).some((name) =>
                    name === "stale.bin"
                ),
                false,
            );
            assertEquals(
                (await readdir(iconDir)).some((name) => name === "stale.png"),
                false,
            );

            const restoredSettings = await ctx.ok<SystemSettingsDto>(
                "/api/admin/system/settings",
                { token: adminToken },
            );
            assertEquals(restoredSettings.auditRetentionDays, 120);
            assertEquals(restoredSettings.defaultTheme, "high-contrast-dark");
            const restoredPrefs = await ctx.ok<PreferencesDto>(
                "/api/preferences",
                { token: adminToken },
            );
            assertEquals(restoredPrefs.theme, "high-contrast-light");

            // 9. Verify audit logs recorded actions
            const audit = await ctx.ok<{ items: Array<{ action: string }> }>(
                "/api/admin/audit-logs",
                { token: adminToken },
            );
            const actions = audit.items.map((i) => i.action);
            for (
                const expected of [
                    "admin.system.settings_update",
                    "admin.system.config_export",
                    "admin.system.config_import",
                    "admin.backup.create",
                    "admin.backup.restore",
                ]
            ) {
                assertEquals(actions.includes(expected), true);
            }
        }, { icons, wallpaper, store: await createMigratedStore(":memory:") });
    });
});

test("backup restore persists to SQLite file across restart", async () => {
    await withTempDir("searcher_restore_", async (dir) => {
        const path = `${dir}/searcher.sqlite`;
        await withTestStore(async (store) => {
            const service = new SystemService({
                store,
                settingsStore: new SystemSettingsStore(`${dir}/settings.json`),
            });
            await insertTestUser(store, {
                username: "original",
                displayName: "original",
            });
            const backup = await service.createFullBackupZip();
            await insertTestUser(store, {
                username: "later",
                displayName: "later",
            });
            const result = await service.restoreFromBackupZip(backup);
            assertEquals(result.snapshotCreated, true);
            assertEquals(result.snapshotPath.startsWith(dir), true);
        }, path);

        const reopened = openDatabase(path);
        try {
            const names = await reopened.run(async (db) =>
                (await db.select({ username: users.username }).from(users)
                    .all()).map((row) => row.username)
            );
            assertEquals(names, ["original"]);
        } finally {
            await reopened.close();
        }
    });
});
