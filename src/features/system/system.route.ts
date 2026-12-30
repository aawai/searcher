import type { Context } from "hono";
import { jsonFields, validator } from "@internal/validator/hono.ts";
import * as v from "valibot";
import type { Routes } from "@internal/hono/routes.ts";
import { failResponse } from "@internal/hono/middleware/response.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { SystemService } from "./service.ts";
import { AuditService } from "../audit/service.ts";
import { withAdmin } from "../auth/middleware.ts";
import type { SystemSettingsDto } from "./types.ts";
import { users } from "../../db/schema.ts";
import { aiRestoreBlock, releaseAiRestore } from "../../db/ai-restore.ts";
import { eq } from "drizzle-orm";
import { THEME_IDS } from "../../shared/contracts.ts";

const SystemSettingsPatchFields = {
    auditRetentionDays: v.optional(
        v.pipe(
            v.number("审计保留天数必须为数字"),
            v.integer("审计保留天数必须为整数"),
            v.minValue(1, "审计保留天数最少为 1 天"),
            v.maxValue(3650, "审计保留天数最多为 3650 天"),
        ),
    ),
    allowRegistration: v.optional(v.boolean("允许访客注册格式无效")),
    defaultEngine: v.optional(
        v.picklist(
            ["google", "bing", "baidu", "duckduckgo"],
            "不支持的默认搜索引擎",
        ),
    ),
    defaultTheme: v.optional(v.picklist(THEME_IDS, "不支持的默认主题")),
    defaultSearchTarget: v.optional(
        v.picklist(["same", "new"], "不支持的搜索打开方式"),
    ),
};

async function readJsonConfigBody(
    c: Context<AppEnv>,
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
    try {
        return { ok: true, body: await c.req.json() };
    } catch {
        return {
            ok: false,
            response: failResponse(c, 400, "无法解析 JSON 配置"),
        };
    }
}

async function readBackupZipBytes(
    c: Context<AppEnv>,
): Promise<
    { ok: true; bytes: Uint8Array } | { ok: false; response: Response }
> {
    let formData: FormData;
    try {
        formData = await c.req.formData();
    } catch {
        return {
            ok: false,
            response: failResponse(c, 400, "无法解析的表单数据"),
        };
    }
    const file = formData.get("backup");
    if (!file || !(file instanceof File)) {
        return {
            ok: false,
            response: failResponse(c, 400, "请上传有效的 ZIP 备份文件"),
        };
    }
    return { ok: true, bytes: new Uint8Array(await file.arrayBuffer()) };
}

export function registerSystemRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    systemService?: SystemService,
    auditService?: AuditService,
): void {
    const service = systemService ??
        new SystemService({
            store: deps.store,
            wallpaperService: deps.wallpaper,
            iconService: deps.icons,
            now: deps.now,
        });
    const audit = auditService ??
        new AuditService({ store: deps.store, now: deps.now });

    // 1. GET /api/admin/system/overview
    routes.get(
        "/api/admin/system/overview",
        (c) => withAdmin(c, async () => c.success(await service.getOverview())),
    );

    // 2. GET /api/admin/system/settings
    routes.get(
        "/api/admin/system/settings",
        (c) =>
            withAdmin(
                c,
                async () => c.success(await service.settingsStore.get()),
            ),
    );

    // 3. PATCH /api/admin/system/settings
    routes.patch(
        "/api/admin/system/settings",
        validator(jsonFields(SystemSettingsPatchFields)),
        (c, data) =>
            withAdmin(c, async () => {
                if (Object.values(data).every((val) => val === undefined)) {
                    return failResponse(c, 400, "至少修改一项系统设置");
                }
                const updated = await service.updateSettings(
                    data as Partial<SystemSettingsDto>,
                );
                if (typeof data.auditRetentionDays === "number") {
                    await audit.cleanup(data.auditRetentionDays);
                }
                await audit.log({
                    actorUserId: c.get("user").id,
                    action: "admin.system.settings_update",
                    targetType: "system",
                    targetId: "settings",
                    metadata: { ...data },
                });
                return c.success(updated);
            }),
    );

    // 4. GET /api/admin/system/config/export
    routes.get(
        "/api/admin/system/config/export",
        (c) =>
            withAdmin(c, async () => {
                const config = await service.exportConfig();
                await audit.log({
                    actorUserId: c.get("user").id,
                    action: "admin.system.config_export",
                    targetType: "system",
                    targetId: "config",
                });
                const date = new Date().toISOString().slice(0, 10);
                c.header("Content-Type", "application/json; charset=utf-8");
                c.header(
                    "Content-Disposition",
                    `attachment; filename="searcher-config-${date}.json"`,
                );
                return c.text(JSON.stringify(config, null, 2));
            }),
    );

    // POST /api/admin/system/config/preview (dry run before import, writes nothing)
    routes.post(
        "/api/admin/system/config/preview",
        (c) =>
            withAdmin(c, async () => {
                const parsed = await readJsonConfigBody(c);
                if (!parsed.ok) return parsed.response;
                try {
                    return c.success(
                        await service.previewConfigImport(parsed.body),
                    );
                } catch (err) {
                    return failResponse(c, 400, (err as Error).message);
                }
            }),
    );

    // 5. POST /api/admin/system/config/import
    routes.post(
        "/api/admin/system/config/import",
        (c) =>
            withAdmin(c, async () => {
                const parsed = await readJsonConfigBody(c);
                if (!parsed.ok) return parsed.response;
                try {
                    const result = await service.importConfig(parsed.body);
                    await audit.log({
                        actorUserId: c.get("user").id,
                        action: "admin.system.config_import",
                        targetType: "system",
                        targetId: "config",
                        metadata: {
                            importedProvidersCount:
                                result.importedProvidersCount,
                        },
                    });
                    return c.success(result);
                } catch (err) {
                    return failResponse(c, 400, (err as Error).message);
                }
            }),
    );

    // 6. GET /api/admin/backup/export (Full ZIP backup download)
    routes.get(
        "/api/admin/backup/export",
        (c) =>
            withAdmin(c, async () => {
                await audit.log({
                    actorUserId: c.get("user").id,
                    action: "admin.backup.create",
                    targetType: "system",
                    targetId: "backup",
                });
                const zipBytes = await service.createFullBackupZip();
                const date = new Date().toISOString().slice(0, 10);
                c.header("Content-Type", "application/zip");
                c.header(
                    "Content-Disposition",
                    `attachment; filename="searcher-backup-${date}.zip"`,
                );
                c.header("Content-Length", String(zipBytes.length));
                return new Response(zipBytes as unknown as BodyInit, {
                    status: 200,
                    headers: c.res.headers,
                });
            }),
    );

    routes.get("/api/admin/system/ai-recovery", (c) =>
        withAdmin(c, async () => c.success({ block: await deps.store.nativeTransaction(aiRestoreBlock) })));
    routes.post("/api/admin/system/ai-recovery",
        validator(jsonFields({ revision: v.string(), verified: v.literal(true) })),
        (c, data) => withAdmin(c, async () => {
            const actor = c.get("user").id;
            const released = await deps.store.nativeTransaction(db =>
                releaseAiRestore(db, data.revision, actor, deps.now?.() ?? Date.now()));
            if (!released) return failResponse(c, 409, "恢复状态或管理员权限已变更，请刷新页面重新核实");
            await audit.log({ actorUserId: actor, action: "admin.system.settings_update",
                targetType: "system", targetId: "ai-recovery", metadata: { verified: true } });
            return c.success({ released });
        }),
    );

    // 7. POST /api/admin/backup/validate (Pre-check ZIP backup before restore)
    routes.post(
        "/api/admin/backup/validate",
        (c) =>
            withAdmin(c, async () => {
                const parsed = await readBackupZipBytes(c);
                if (!parsed.ok) return parsed.response;
                const check = await service.validateBackupZip(parsed.bytes);
                if (!check.valid) {
                    return failResponse(
                        c,
                        400,
                        check.error ?? "备份文件校验失败",
                    );
                }
                return c.success({
                    valid: true,
                    manifest: check.manifest,
                    warnings: check.warnings ?? [],
                });
            }),
    );

    // 8. POST /api/admin/backup/restore (Full ZIP restore with snapshot rollback)
    routes.post(
        "/api/admin/backup/restore",
        (c) =>
            withAdmin(c, async () => {
                const parsed = await readBackupZipBytes(c);
                if (!parsed.ok) return parsed.response;
                const userId = c.get("user").id;
                try {
                    const result = await service.restoreFromBackupZip(
                        parsed.bytes,
                    );
                    const [actor] = await deps.store.run((db) =>
                        db.select({ id: users.id }).from(users)
                            .where(eq(users.id, userId)).limit(1).all()
                    );
                    await audit.log({
                        actorUserId: actor ? userId : null,
                        action: "admin.backup.restore",
                        targetType: "system",
                        targetId: "backup",
                        metadata: {
                            manifestCreatedAt: result.manifest.createdAt,
                            snapshotCreated: result.snapshotCreated,
                            snapshotPath: result.snapshotPath,
                        },
                    });
                    return c.success(result);
                } catch (err) {
                    return failResponse(c, 400, (err as Error).message);
                }
            }),
    );
}
