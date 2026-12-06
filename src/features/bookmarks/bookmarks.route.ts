import type { Context } from "hono";
import { STATUS_CODE } from "@std/http";
import {
    jsonFields,
    param,
    query,
    validator,
} from "@internal/validator/hono.ts";
import type { Routes } from "@internal/hono/routes.ts";
import * as v from "@valibot/valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { WebAppIconService } from "../webapp-icons/service.ts";
import {
    BookmarksService,
    normalizeWebAppUrl,
    WebAppGroupNotFoundError,
    WebAppNotFoundError,
} from "./service.ts";

const TitleSchema = v.pipe(
    v.string("名称必须为字符串"),
    v.trim(),
    v.minLength(1, "名称长度至少 1 个字符"),
    v.maxLength(80, "名称长度最多 80 个字符"),
);

const UrlSchema = v.pipe(
    v.string("URL 必须为字符串"),
    v.trim(),
    v.check((val) => {
        try {
            normalizeWebAppUrl(val);
            return true;
        } catch {
            return false;
        }
    }, "无效的 URL 格式或协议不受支持"),
);

const IdParamSchema = v.pipe(
    v.string("ID 必须为字符串"),
    v.trim(),
    v.minLength(1, "ID 不能为空"),
);
const IntegerSchema = v.pipe(
    v.number("必须为数字"),
    v.integer("必须为整数"),
);
const IconSourceSchema = v.picklist(
    ["website", "upload", "url", "ai", "default"],
    "不支持的图标来源",
);
const OpenModeSchema = v.picklist(
    ["global", "current", "new_tab"],
    "不支持的打开方式",
);
const FolderSizeSchema = v.picklist(["small", "large"], "不支持的文件夹尺寸");
const idParam = { id: param(IdParamSchema) };

async function bookmarksResponse(
    c: Context<AppEnv>,
    fn: () => Promise<Response>,
): Promise<Response> {
    try {
        return await fn();
    } catch (error) {
        if (
            error instanceof WebAppNotFoundError ||
            error instanceof WebAppGroupNotFoundError
        ) {
            return c.fail(STATUS_CODE.NotFound, error.message);
        }
        throw error;
    }
}

export function registerBookmarksRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
): void {
    const service = new BookmarksService(deps.store, deps.now);
    const icons = deps.icons ?? new WebAppIconService();

    // WebApp Groups: /api/webapp-groups
    routes.get(
        "/api/webapp-groups",
        async (c) => c.success(await service.listGroups(c.get("user").id)),
    );

    routes.post(
        "/api/webapp-groups",
        validator(jsonFields({
            name: TitleSchema,
            sortOrder: v.optional(IntegerSchema, 0),
            folderSize: v.optional(FolderSizeSchema, "small"),
            isHomeFixed: v.optional(v.boolean(), false),
            appIds: v.optional(v.array(IdParamSchema), []),
        })),
        (c, data) =>
            bookmarksResponse(c, async () =>
                c.success(
                    await service.createGroup(
                        c.get("user").id,
                        data.name,
                        data.sortOrder,
                        data.folderSize,
                        data.isHomeFixed,
                        data.appIds,
                    ),
                )),
    );

    routes.patch(
        "/api/webapp-groups/:id",
        validator({
            ...idParam,
            ...jsonFields({
                name: v.optional(TitleSchema),
                sortOrder: v.optional(IntegerSchema),
                folderSize: v.optional(FolderSizeSchema),
                isHomeFixed: v.optional(v.boolean()),
            }),
        }),
        (c, data) =>
            bookmarksResponse(c, async () =>
                c.success(
                    await service.updateGroup(
                        c.get("user").id,
                        data.id,
                        data.name,
                        data.sortOrder,
                        data.folderSize,
                        data.isHomeFixed,
                    ),
                )),
    );

    routes.delete(
        "/api/webapp-groups/:id",
        validator(idParam),
        (c, data) =>
            bookmarksResponse(c, async () => {
                await service.deleteGroup(c.get("user").id, data.id);
                return c.success(undefined);
            }),
    );

    // WebApps: /api/webapps
    routes.get(
        "/api/webapps",
        validator({ groupId: query(v.optional(v.string())) }),
        async (c, data) => {
            const groupId = data.groupId !== undefined
                ? (data.groupId === "null" || data.groupId === ""
                    ? null
                    : data.groupId)
                : undefined;
            return c.success(
                await service.listWebApps(c.get("user").id, { groupId }),
            );
        },
    );

    routes.get(
        "/api/webapps/trash",
        async (c) =>
            c.success(await service.listTrashWebApps(c.get("user").id)),
    );

    routes.post(
        "/api/webapps",
        validator(jsonFields({
            name: TitleSchema,
            url: UrlSchema,
            groupId: v.optional(v.nullable(v.string())),
            iconAssetId: v.optional(v.nullable(v.string())),
            iconSource: v.optional(IconSourceSchema, "website"),
            sortOrder: v.optional(IntegerSchema, 0),
            isHomeFixed: v.optional(v.boolean(), false),
            openMode: v.optional(OpenModeSchema, "global"),
        })),
        async (c, data) =>
            c.success(await service.createWebApp(c.get("user").id, data)),
    );

    routes.put(
        "/api/webapps/reorder",
        validator(jsonFields({
            items: v.array(v.object({
                id: IdParamSchema,
                sortOrder: v.optional(IntegerSchema),
            })),
            groups: v.optional(
                v.array(v.object({
                    id: IdParamSchema,
                    sortOrder: IntegerSchema,
                })),
                [],
            ),
        })),
        (c, data) =>
            bookmarksResponse(c, async () => {
                await service.reorderWebApps(
                    c.get("user").id,
                    data.items,
                    data.groups,
                );
                return c.success(undefined);
            }),
    );

    // Fetch outside the database queue; apply only to the unchanged icon draft.
    routes.post(
        "/api/webapps/:id/fetch-icon",
        validator(idParam),
        (c, data) =>
            bookmarksResponse(c, async () => {
                const userId = c.get("user").id;
                const app = await service.getWebAppById(userId, data.id);
                if (
                    app.iconSource !== "default" &&
                    (app.iconAssetId || app.iconSource !== "website")
                ) {
                    return c.success(app);
                }
                let asset;
                try {
                    asset = await icons.fetchAndSaveFromWebsite(
                        userId,
                        app.url,
                    );
                } catch (error) {
                    return c.fail(
                        STATUS_CODE.BadRequest,
                        error instanceof Error
                            ? error.message
                            : "获取站点图标失败",
                    );
                }
                return c.success(
                    await service.applyFetchedIcon(userId, app, asset.id),
                );
            }),
    );

    routes.get(
        "/api/webapps/:id",
        validator(idParam),
        (c, data) =>
            bookmarksResponse(c, async () =>
                c.success(
                    await service.getWebAppById(c.get("user").id, data.id),
                )),
    );

    routes.patch(
        "/api/webapps/:id",
        validator({
            ...idParam,
            ...jsonFields({
                name: v.optional(TitleSchema),
                url: v.optional(UrlSchema),
                groupId: v.optional(v.nullable(v.string())),
                iconAssetId: v.optional(v.nullable(v.string())),
                iconSource: v.optional(IconSourceSchema),
                sortOrder: v.optional(IntegerSchema),
                isHomeFixed: v.optional(v.boolean()),
                openMode: v.optional(OpenModeSchema),
            }),
        }),
        (c, data) =>
            bookmarksResponse(c, async () => {
                const { id, ...patch } = data;
                return c.success(
                    await service.updateWebApp(c.get("user").id, id, patch),
                );
            }),
    );

    routes.delete(
        "/api/webapps/:id",
        validator(idParam),
        (c, data) =>
            bookmarksResponse(c, async () => {
                await service.softDeleteWebApp(c.get("user").id, data.id);
                return c.success(undefined);
            }),
    );

    routes.post(
        "/api/webapps/:id/restore",
        validator(idParam),
        (c, data) =>
            bookmarksResponse(c, async () =>
                c.success(
                    await service.restoreWebApp(c.get("user").id, data.id),
                )),
    );

    routes.delete(
        "/api/webapps/:id/permanent",
        validator(idParam),
        (c, data) =>
            bookmarksResponse(c, async () => {
                await service.permanentDeleteWebApp(c.get("user").id, data.id);
                return c.success(undefined);
            }),
    );
}
