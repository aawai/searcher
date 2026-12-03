import type { Context } from "hono";
import { json, param, query, validator } from "@internal/validator/hono.ts";
import type { Routes } from "@internal/hono/routes.ts";
import * as v from "@valibot/valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import {
    DOCUMENT_ASSET_MAX_BYTES,
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_PAGE_DEFAULT_LIMIT,
    DOCUMENT_PAGE_MAX_LIMIT,
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentScope,
} from "../../shared/documents.ts";
import { DocumentAssetsService } from "./assets.ts";
import {
    DocumentConflictError,
    DocumentHomeOrderConflictError,
    DocumentNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { DocumentNotebooksService } from "./notebooks.ts";
import { normalizeTag } from "./links-tags.ts";
import { DocumentsService } from "./service.ts";
import { DocumentSettingsService } from "./settings.ts";

const Id = v.pipe(v.string(), v.trim(), v.minLength(1, "ID 不能为空"));
const Version = v.pipe(
    v.number(),
    v.integer(),
    v.minValue(1),
    v.maxValue(Number.MAX_SAFE_INTEGER),
);
const NumericQuery = v.pipe(
    v.string(),
    v.regex(/^[1-9]\d*$/),
    v.transform(Number),
    Version,
);
const Title = v.nullable(
    v.pipe(
        v.string("标题必须为字符串"),
        v.maxLength(
            DOCUMENT_TITLE_MAX_LENGTH,
            `标题最多 ${DOCUMENT_TITLE_MAX_LENGTH} 个字符`,
        ),
    ),
);
const Integer = v.pipe(
    v.number("参数必须为数字"),
    v.integer("参数必须为整数"),
    v.safeInteger("参数超出有效范围"),
);
const HOME_ORDER_MAX_ITEMS = 500;
const HomeOrderIds = v.pipe(
    v.array(Id, "笔记 ID 列表必须是数组"),
    v.minLength(1, "至少需要一项首页笔记"),
    v.maxLength(
        HOME_ORDER_MAX_ITEMS,
        `一次最多排序 ${HOME_ORDER_MAX_ITEMS} 项首页笔记`,
    ),
    v.check(
        (ids) => new Set(ids).size === ids.length,
        "笔记 ID 不能重复",
    ),
);
const Body = v.pipe(
    v.string("正文必须为字符串"),
    v.maxLength(DOCUMENT_BODY_MAX_LENGTH, "笔记正文超出长度限制"),
);
const Name = v.pipe(
    v.string("笔记本名称必须为字符串"),
    v.trim(),
    v.minLength(1, "笔记本名称不能为空"),
);
const Limit = v.optional(
    v.pipe(
        NumericQuery,
        v.maxValue(
            DOCUMENT_PAGE_MAX_LIMIT,
            `每页条数不能超过 ${DOCUMENT_PAGE_MAX_LIMIT}`,
        ),
    ),
    String(DOCUMENT_PAGE_DEFAULT_LIMIT),
);
const Cursor = v.optional(Id);
const Margin = v.pipe(
    v.number("页边距必须为数字"),
    v.finite("页边距必须为有效数值"),
    v.minValue(5, "页边距需在 5–50 mm 之间"),
    v.maxValue(50, "页边距需在 5–50 mm 之间"),
);
const pageQuery = { limit: query(Limit), cursor: query(Cursor) };
const entityParam = { id: param(Id) };

async function documentResponse(
    c: Context<AppEnv>,
    operation: () => Promise<Response>,
): Promise<Response> {
    try {
        return await operation();
    } catch (error) {
        if (error instanceof DocumentNotFoundError) {
            return c.fail(404, error.message);
        }
        if (error instanceof DocumentValidationError) {
            return c.fail(400, error.message);
        }
        if (error instanceof DocumentHomeOrderConflictError) {
            return c.fail(409, error.message);
        }
        if (error instanceof DocumentConflictError) {
            return c.fail(409, error.message, {
                currentDocument: error.currentDocument,
            });
        }
        throw error;
    }
}

export function registerDocumentsRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
): void {
    const documents = new DocumentsService(deps.store, deps.now);
    const notebooks = new DocumentNotebooksService(deps.store, deps.now);
    const assets = new DocumentAssetsService(deps.store, deps.now);
    const settings = new DocumentSettingsService(deps.store, deps.now);

    routes.get("/api/documents/events", (c) => {
        const encoder = new TextEncoder();
        let off: (() => void) | undefined;
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                const send = (event: string, data: unknown) => {
                    controller.enqueue(encoder.encode(
                        `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
                    ));
                };
                send("ready", { ok: true });
                off = documents.events.on(c.get("user").id, (event) => {
                    send("document.updated", event);
                });
            },
            cancel() {
                off?.();
                off = undefined;
            },
        });
        return new Response(stream, {
            headers: {
                "Content-Type": "text/event-stream; charset=utf-8",
                "Cache-Control": "no-cache, no-transform",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        });
    });

    routes.get(
        "/api/documents",
        validator({
            ...pageQuery,
            scope: query(
                v.optional(
                    v.picklist([
                        "all",
                        "recent",
                        "favorite",
                        "home",
                        "notebook",
                        "uncategorized",
                        "tag",
                    ]),
                    "all",
                ),
            ),
            notebookId: query(v.optional(Id)),
            tag: query(v.optional(v.pipe(v.string(), v.trim()))),
            includeBody: query(
                v.optional(
                    v.pipe(
                        v.picklist(["1", "true", "0", "false"]),
                        v.transform((val) => val === "1" || val === "true"),
                    ),
                ),
            ),
        }),
        (c, data) =>
            documentResponse(c, async () => {
                if (data.scope === "notebook" && !data.notebookId) {
                    return c.fail(400, "请指定要查看的笔记本");
                }
                if (
                    data.scope === "tag" &&
                    (!data.tag || normalizeTag(data.tag).length === 0)
                ) {
                    return c.fail(400, "请指定要筛选的标签");
                }
                const scope: DocumentScope = data.scope === "notebook"
                    ? { type: "notebook", notebookId: data.notebookId! }
                    : data.scope === "tag"
                    ? { type: "tag", tag: data.tag! }
                    : { type: data.scope };
                return c.success(
                    await documents.list(c.get("user").id, {
                        scope,
                        limit: data.limit,
                        cursor: data.cursor,
                        includeBody: data.includeBody,
                    }),
                );
            }),
    );
    routes.get(
        "/api/documents/tags",
        (c) =>
            documentResponse(
                c,
                async () =>
                    c.success(await documents.listTags(c.get("user").id)),
            ),
    );
    routes.get(
        "/api/documents/search",
        validator({
            ...pageQuery,
            q: query(v.pipe(v.string(), v.trim())),
        }),
        (c, data) =>
            documentResponse(c, async () =>
                c.success(
                    await documents.search(c.get("user").id, data.q, data),
                )),
    );
    routes.get(
        "/api/documents/trash",
        validator(pageQuery),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(
                        await documents.listTrash(c.get("user").id, data),
                    ),
            ),
    );
    routes.post(
        "/api/documents",
        validator({
            title: json(v.optional(Title)),
            body: json(v.optional(Body)),
            notebookId: json(v.optional(v.nullable(Id))),
            isHomeFixed: json(v.optional(v.boolean())),
            homeSortOrder: json(v.optional(Integer)),
            isFavorite: json(v.optional(v.boolean())),
        }),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(await documents.create(c.get("user").id, data)),
            ),
    );
    routes.patch(
        "/api/documents/home-order",
        validator({ ids: json(HomeOrderIds) }),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(
                        await documents.updateHomeOrder(
                            c.get("user").id,
                            data,
                        ),
                    ),
            ),
    );
    routes.get(
        "/api/documents/last-opened",
        (c) =>
            documentResponse(
                c,
                async () =>
                    c.success(await documents.lastOpened(c.get("user").id)),
            ),
    );
    routes.put(
        "/api/documents/:id/opened",
        validator(entityParam),
        (c, data) =>
            documentResponse(c, async () => {
                await documents.markOpened(c.get("user").id, data.id);
                return c.success(null);
            }),
    );
    routes.post(
        "/api/documents/:id/position",
        validator({
            ...entityParam,
            notebookId: json(v.nullable(Id)),
            beforeId: json(v.optional(Id)),
            afterId: json(v.optional(Id)),
        }),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(
                        await documents.position(
                            c.get("user").id,
                            data.id,
                            data,
                        ),
                    ),
            ),
    );
    routes.get(
        "/api/documents/:id/backlinks",
        validator(entityParam),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(
                        await documents.getBacklinks(c.get("user").id, data.id),
                    ),
            ),
    );
    routes.get(
        "/api/documents/:id",
        validator(entityParam),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(await documents.get(c.get("user").id, data.id)),
            ),
    );
    routes.patch(
        "/api/documents/:id",
        validator({
            ...entityParam,
            version: json(Version),
            title: json(v.optional(Title)),
            body: json(v.optional(Body)),
            isFavorite: json(v.optional(v.boolean())),
            isHomeFixed: json(v.optional(v.boolean())),
            homeSortOrder: json(v.optional(Integer)),
            origin: json(
                v.optional(
                    v.picklist([
                        "autosave",
                        "manual",
                        "conflict_resolution",
                        "restore",
                    ]),
                    "autosave",
                ),
            ),
        }),
        (c, data) =>
            documentResponse(c, async () =>
                c.success(
                    await documents.update(c.get("user").id, data.id, data),
                )),
    );
    routes.delete(
        "/api/documents/:id",
        validator({ ...entityParam, version: query(NumericQuery) }),
        (c, data) =>
            documentResponse(c, async () => {
                await documents.softDelete(
                    c.get("user").id,
                    data.id,
                    data.version,
                );
                return c.success(null);
            }),
    );
    routes.post(
        "/api/documents/:id/restore",
        validator(entityParam),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(
                        await documents.restore(c.get("user").id, data.id),
                    ),
            ),
    );
    routes.delete(
        "/api/documents/:id/permanent",
        validator({ ...entityParam, version: query(v.optional(NumericQuery)) }),
        (c, data) =>
            documentResponse(c, async () => {
                await documents.permanentDelete(
                    c.get("user").id,
                    data.id,
                    data.version,
                );
                return c.success(null);
            }),
    );
    routes.get(
        "/api/documents/:id/versions",
        validator(entityParam),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(
                        await documents.versions(c.get("user").id, data.id),
                    ),
            ),
    );
    routes.post(
        "/api/documents/:id/versions/:targetVersion/restore",
        validator({
            ...entityParam,
            targetVersion: param(NumericQuery),
            version: json(Version),
        }),
        (c, data) =>
            documentResponse(c, async () =>
                c.success(
                    await documents.restoreVersion(
                        c.get("user").id,
                        data.id,
                        data.targetVersion,
                        data.version,
                    ),
                )),
    );

    routes.get(
        "/api/documents/:id/settings",
        validator(entityParam),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(await settings.get(c.get("user").id, data.id)),
            ),
    );
    routes.put(
        "/api/documents/:id/settings",
        validator({
            ...entityParam,
            paperSize: json(
                v.picklist(["a4", "letter"], "纸张大小仅支持 A4 或 Letter"),
            ),
            orientation: json(
                v.picklist(
                    ["portrait", "landscape"],
                    "纸张方向仅支持纵向或横向",
                ),
            ),
            marginTopMm: json(Margin),
            marginRightMm: json(Margin),
            marginBottomMm: json(Margin),
            marginLeftMm: json(Margin),
        }),
        (c, data) =>
            documentResponse(c, async () =>
                c.success(
                    await settings.update(c.get("user").id, data.id, data),
                )),
    );
    routes.post(
        "/api/documents/:id/assets",
        validator(entityParam),
        (c, data) =>
            documentResponse(c, async () => {
                const body = await c.req.parseBody();
                const file = body.file;
                if (!(file instanceof File)) {
                    return c.fail(400, "请选择要上传的图片文件");
                }
                if (file.size > DOCUMENT_ASSET_MAX_BYTES) {
                    return c.fail(400, "笔记图片超过 10 MB 上限");
                }
                return c.success(
                    await assets.upload(c.get("user").id, data.id, {
                        bytes: new Uint8Array(await file.arrayBuffer()),
                        mimeType: file.type,
                        originalName: file.name,
                    }),
                );
            }),
    );
    routes.get(
        "/api/documents/:id/assets/:assetId",
        validator({ ...entityParam, assetId: param(Id) }),
        (c, data) =>
            documentResponse(c, async () => {
                const result = await assets.read(
                    c.get("user").id,
                    data.id,
                    data.assetId,
                );
                return new Response(result.bytes, {
                    headers: {
                        "Content-Type": result.asset.mimeType,
                        "Content-Length": String(result.asset.byteSize),
                        "Cache-Control": "no-store",
                        "X-Content-Type-Options": "nosniff",
                    },
                });
            }),
    );
    routes.delete(
        "/api/documents/:id/assets/:assetId",
        validator({ ...entityParam, assetId: param(Id) }),
        (c, data) =>
            documentResponse(c, async () => {
                await assets.delete(c.get("user").id, data.id, data.assetId);
                return c.success(null);
            }),
    );

    routes.get(
        "/api/document-notebooks",
        (c) =>
            documentResponse(
                c,
                async () => c.success(await notebooks.list(c.get("user").id)),
            ),
    );
    routes.post(
        "/api/document-notebooks",
        validator({
            name: json(Name),
            parentId: json(v.optional(v.nullable(Id))),
        }),
        (c, data) =>
            documentResponse(
                c,
                async () =>
                    c.success(await notebooks.create(c.get("user").id, data)),
            ),
    );
    routes.put(
        "/api/document-notebooks/reorder",
        validator({
            parentId: json(v.optional(v.nullable(Id), null)),
            ids: json(v.array(Id)),
        }),
        (c, data) =>
            documentResponse(c, async () =>
                c.success(
                    await notebooks.reorder(
                        c.get("user").id,
                        data.parentId,
                        data.ids,
                    ),
                )),
    );
    routes.patch(
        "/api/document-notebooks/:id",
        validator({ ...entityParam, name: json(Name) }),
        (c, data) =>
            documentResponse(c, async () =>
                c.success(
                    await notebooks.rename(
                        c.get("user").id,
                        data.id,
                        data.name,
                    ),
                )),
    );
    routes.post(
        "/api/document-notebooks/:id/move",
        validator({
            ...entityParam,
            parentId: json(v.nullable(Id)),
            beforeId: json(v.optional(Id)),
            afterId: json(v.optional(Id)),
        }),
        (c, data) =>
            documentResponse(c, async () =>
                c.success(
                    await notebooks.move(
                        c.get("user").id,
                        data.id,
                        data.parentId,
                        { beforeId: data.beforeId, afterId: data.afterId },
                    ),
                )),
    );
    routes.delete(
        "/api/document-notebooks/:id",
        validator(entityParam),
        (c, data) =>
            documentResponse(c, async () => {
                await notebooks.delete(c.get("user").id, data.id);
                return c.success(null);
            }),
    );
}
