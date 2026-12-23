import { and, eq, isNull } from "drizzle-orm";
import type { Context } from "hono";
import { sseResponse } from "@internal/hono/middleware/response.ts";
import type { Routes } from "@internal/hono/routes.ts";
import {
    json,
    jsonFields,
    param,
    query,
    queryFields,
    validator,
} from "@internal/validator/hono.ts";
import * as v from "@valibot/valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import {
    DOCUMENT_ATTACHMENT_MAX_BYTES,
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_PAGE_DEFAULT_LIMIT,
    DOCUMENT_PAGE_MAX_LIMIT,
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentAssetKind,
    type DocumentScope,
} from "../../shared/documents.ts";
import { isHttpInlineDispositionAllowed } from "../../shared/document-attachments.ts";
import {
    documentAssets,
    documents as documentsTable,
} from "../../db/schema.ts";
import { parseDocumentAssetFsFilename } from "./asset-store.ts";
import { DocumentAssetsService } from "./assets.ts";
import {
    DocumentConflictError,
    DocumentHomeOrderConflictError,
    DocumentNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { normalizeTag } from "./links-tags.ts";
import { DocumentNotebooksService } from "./notebooks.ts";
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
    v.array(Id, "文档 ID 列表必须是数组"),
    v.minLength(1, "至少需要一项首页文档"),
    v.maxLength(
        HOME_ORDER_MAX_ITEMS,
        `一次最多排序 ${HOME_ORDER_MAX_ITEMS} 项首页文档`,
    ),
    v.check((ids) => new Set(ids).size === ids.length, "文档 ID 不能重复"),
);
const Body = v.pipe(
    v.string("正文必须为字符串"),
    v.maxLength(DOCUMENT_BODY_MAX_LENGTH, "文档正文超出长度限制"),
);
const Name = v.pipe(
    v.string("文件夹名称必须为字符串"),
    v.trim(),
    v.minLength(1, "文件夹名称不能为空"),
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
const Margin = v.pipe(
    v.number("页边距必须为数字"),
    v.finite("页边距必须为有效数值"),
    v.minValue(5, "页边距需在 5–50 mm 之间"),
    v.maxValue(50, "页边距需在 5–50 mm 之间"),
);

const pageQuery = queryFields({ limit: Limit, cursor: v.optional(Id) });
const entityParam = { id: param(Id) };
const assetParam = { ...entityParam, assetId: param(Id) };
const documentFields = {
    title: v.optional(Title),
    body: v.optional(Body),
    kind: v.optional(v.picklist(["doc", "snippet"])),
    isFavorite: v.optional(v.boolean()),
    isHomeFixed: v.optional(v.boolean()),
    homeSortOrder: v.optional(Integer),
};
const positionFields = {
    beforeId: v.optional(Id),
    afterId: v.optional(Id),
};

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

function ok<T>(
    c: Context<AppEnv>,
    operation: (userId: string) => Promise<T>,
): Promise<Response> {
    return documentResponse(
        c,
        async () => c.success(await operation(c.get("user").id)),
    );
}

function noContent(
    c: Context<AppEnv>,
    operation: (userId: string) => Promise<void>,
): Promise<Response> {
    return ok(c, async (userId) => {
        await operation(userId);
        return null;
    });
}

const SSE_HEARTBEAT_INTERVAL_MS = 25_000;

function matchesIfNoneMatch(
    header: string | undefined,
    etag: string,
): boolean {
    if (!header) return false;
    return header.split(",").some((part) => {
        const candidate = part.trim();
        return candidate === "*" || candidate === etag ||
            candidate === `W/${etag}`;
    });
}

function buildContentDisposition(
    disposition: "inline" | "attachment",
    originalName: string,
): string {
    const cleaned = originalName
        .replace(/[\r\n\0]/g, " ")
        .replace(/[/\\]/g, "_")
        .trim() || "attachment";
    const asciiFallback = cleaned
        .replace(/[^\x20-\x7e]/g, "_")
        .replace(/["\\;]/g, "_");
    const encoded = encodeURIComponent(cleaned)
        .replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

export function registerDocumentsRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
): void {
    const documents = new DocumentsService(
        deps.store,
        deps.now,
        deps.documentAssets,
    );
    const notebooks = new DocumentNotebooksService(deps.store, deps.now);
    const assets = new DocumentAssetsService(
        deps.store,
        deps.now,
        deps.documentAssets,
    );
    const settings = new DocumentSettingsService(deps.store, deps.now);

    routes.get("/api/documents/events", (c) => {
        const encoder = new TextEncoder();
        const pingChunk = encoder.encode(": ping\n\n");
        const signal = c.req.raw.signal;
        let off: (() => void) | undefined;
        let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
        let closed = false;
        let streamController:
            | ReadableStreamDefaultController<Uint8Array>
            | undefined;

        const cleanup = (closeController: boolean) => {
            if (closed) return;
            closed = true;
            if (heartbeatTimer !== undefined) {
                clearInterval(heartbeatTimer);
                heartbeatTimer = undefined;
            }
            signal.removeEventListener("abort", onAbort);
            const unsubscribe = off;
            off = undefined;
            unsubscribe?.();
            if (closeController && streamController) {
                try {
                    streamController.close();
                } catch {
                    // Stream may already be closed or cancelled.
                }
            }
            streamController = undefined;
        };

        const onAbort = () => cleanup(true);

        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                streamController = controller;
                if (signal.aborted) {
                    cleanup(true);
                    return;
                }
                const send = (event: string, data: unknown) => {
                    if (closed) return;
                    controller.enqueue(
                        encoder.encode(
                            `event: ${event}\ndata: ${
                                JSON.stringify(data)
                            }\n\n`,
                        ),
                    );
                };
                try {
                    send("ready", { ok: true });
                } catch {
                    cleanup(true);
                    return;
                }
                off = documents.events.on(
                    c.get("user").id,
                    (event) => {
                        send("document.updated", event);
                    },
                    () => cleanup(true),
                );
                heartbeatTimer = setInterval(() => {
                    if (closed) return;
                    try {
                        controller.enqueue(pingChunk);
                    } catch {
                        cleanup(true);
                    }
                }, SSE_HEARTBEAT_INTERVAL_MS);
                signal.addEventListener("abort", onAbort, { once: true });
            },
            cancel() {
                cleanup(false);
            },
        });
        return sseResponse(stream);
    });

    routes.get(
        "/api/documents",
        validator({
            ...pageQuery,
            ...queryFields({
                scope: v.optional(
                    v.picklist([
                        "all",
                        "recent",
                        "favorite",
                        "home",
                        "notebook",
                        "uncategorized",
                        "tag",
                        "tasks",
                        "snippets",
                    ]),
                    "all",
                ),
                notebookId: v.optional(Id),
                tag: v.optional(v.pipe(v.string(), v.trim())),
                lang: v.optional(
                    v.pipe(v.string(), v.trim(), v.maxLength(32)),
                ),
                includeBody: v.optional(
                    v.pipe(
                        v.picklist(["1", "true", "0", "false"]),
                        v.transform((val) => val === "1" || val === "true"),
                    ),
                ),
            }),
        }),
        (c, data) =>
            documentResponse(c, async () => {
                if (data.scope === "notebook" && !data.notebookId) {
                    return c.fail(400, "请指定要查看的文件夹");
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
                    : data.scope === "snippets"
                    ? {
                        type: "snippets",
                        ...(data.lang ? { lang: data.lang } : {}),
                    }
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
        (c) => ok(c, (u) => documents.listTags(u)),
    );
    routes.get(
        "/api/documents/search",
        validator({ ...pageQuery, q: query(v.pipe(v.string(), v.trim())) }),
        (c, data) => ok(c, (u) => documents.search(u, data.q, data)),
    );
    routes.get(
        "/api/documents/trash",
        validator(pageQuery),
        (c, data) => ok(c, (u) => documents.listTrash(u, data)),
    );
    routes.post(
        "/api/documents",
        validator(
            jsonFields({
                ...documentFields,
                notebookId: v.optional(v.nullable(Id)),
            }),
        ),
        (c, data) => ok(c, (u) => documents.create(u, data)),
    );
    routes.patch(
        "/api/documents/home-order",
        validator({ ids: json(HomeOrderIds) }),
        (c, data) => ok(c, (u) => documents.updateHomeOrder(u, data)),
    );
    routes.get(
        "/api/documents/last-opened",
        (c) => ok(c, (u) => documents.lastOpened(u)),
    );
    routes.get(
        "/api/documents/inbox",
        (c) => ok(c, (u) => documents.getInbox(u)),
    );
    routes.post(
        "/api/documents/inbox/ensure",
        (c) => ok(c, (u) => documents.ensureInbox(u)),
    );
    routes.post(
        "/api/documents/inbox/clear-completed",
        validator(jsonFields({ version: Version })),
        (c, data) =>
            ok(c, (u) => documents.clearCompletedInboxTasks(u, data.version)),
    );
    routes.get(
        "/api/documents/tasks/overview",
        (c) => ok(c, (u) => documents.tasksOverview(u)),
    );
    routes.get(
        "/api/documents/tasks/summary",
        (c) => ok(c, (u) => documents.tasksSummary(u)),
    );
    routes.get(
        "/api/documents/snippets/langs",
        (c) => ok(c, (u) => documents.snippetLangs(u)),
    );
    routes.post(
        "/api/documents/tasks/quick-add",
        validator(
            jsonFields({
                text: v.pipe(
                    v.string("待办内容必须为字符串"),
                    v.maxLength(2000, "待办内容过长"),
                ),
                targetDocumentId: v.optional(Id),
            }),
        ),
        (c, data) => ok(c, (u) => documents.quickAddTask(u, data)),
    );
    routes.put(
        "/api/documents/:id/opened",
        validator(entityParam),
        (c, data) => noContent(c, (u) => documents.markOpened(u, data.id)),
    );
    routes.post(
        "/api/documents/:id/position",
        validator({
            ...entityParam,
            ...jsonFields({
                notebookId: v.nullable(Id),
                ...positionFields,
            }),
        }),
        (c, data) => ok(c, (u) => documents.position(u, data.id, data)),
    );
    routes.get(
        "/api/documents/:id/backlinks",
        validator(entityParam),
        (c, data) => ok(c, (u) => documents.getBacklinks(u, data.id)),
    );
    routes.get(
        "/api/documents/:id",
        validator(entityParam),
        (c, data) => ok(c, (u) => documents.get(u, data.id)),
    );
    routes.patch(
        "/api/documents/:id",
        validator({
            ...entityParam,
            ...jsonFields({
                version: Version,
                ...documentFields,
                origin: v.optional(
                    v.picklist([
                        "autosave",
                        "manual",
                        "conflict_resolution",
                        "restore",
                    ]),
                    "autosave",
                ),
            }),
        }),
        (c, data) => ok(c, (u) => documents.update(u, data.id, data)),
    );
    routes.delete(
        "/api/documents/:id",
        validator({ ...entityParam, version: query(NumericQuery) }),
        (c, data) =>
            noContent(c, (u) => documents.softDelete(u, data.id, data.version)),
    );
    routes.post(
        "/api/documents/:id/restore",
        validator(entityParam),
        (c, data) => ok(c, (u) => documents.restore(u, data.id)),
    );
    routes.delete(
        "/api/documents/:id/permanent",
        validator({ ...entityParam, version: query(v.optional(NumericQuery)) }),
        (c, data) =>
            noContent(
                c,
                (u) => documents.permanentDelete(u, data.id, data.version),
            ),
    );
    routes.get(
        "/api/documents/:id/versions",
        validator(entityParam),
        (c, data) => ok(c, (u) => documents.versions(u, data.id)),
    );
    routes.post(
        "/api/documents/:id/versions/:targetVersion/restore",
        validator({
            ...entityParam,
            targetVersion: param(NumericQuery),
            version: json(Version),
        }),
        (c, data) =>
            ok(
                c,
                (u) =>
                    documents.restoreVersion(
                        u,
                        data.id,
                        data.targetVersion,
                        data.version,
                    ),
            ),
    );

    routes.get(
        "/api/documents/:id/settings",
        validator(entityParam),
        (c, data) => ok(c, (u) => settings.get(u, data.id)),
    );
    routes.put(
        "/api/documents/:id/settings",
        validator({
            ...entityParam,
            ...jsonFields({
                paperSize: v.picklist(
                    ["a4", "letter"],
                    "纸张大小仅支持 A4 或 Letter",
                ),
                orientation: v.picklist(
                    ["portrait", "landscape"],
                    "纸张方向仅支持纵向或横向",
                ),
                marginTopMm: Margin,
                marginRightMm: Margin,
                marginBottomMm: Margin,
                marginLeftMm: Margin,
            }),
        }),
        (c, data) => ok(c, (u) => settings.update(u, data.id, data)),
    );

    routes.get(
        "/api/documents/:id/assets",
        validator({
            ...entityParam,
            ...queryFields({
                kind: v.optional(v.picklist(["image", "file"])),
            }),
        }),
        (c, data) =>
            ok(c, async (u) => ({
                items: await assets.list(u, data.id, {
                    kind: data.kind as DocumentAssetKind | undefined,
                }),
            })),
    );
    routes.post(
        "/api/documents/:id/assets",
        validator(entityParam),
        (c, data) =>
            documentResponse(c, async () => {
                const body = await c.req.parseBody();
                const file = body.file;
                if (!(file instanceof File)) {
                    return c.fail(400, "请选择要上传的文件");
                }
                if (file.size > DOCUMENT_ATTACHMENT_MAX_BYTES) {
                    return c.fail(400, "上传文件超过 25 MB 上限");
                }
                const rawKind = body.kind;
                const kind: DocumentAssetKind | undefined =
                    rawKind === "image" || rawKind === "file"
                        ? rawKind
                        : undefined;
                return c.success(
                    await assets.upload(c.get("user").id, data.id, {
                        bytes: new Uint8Array(await file.arrayBuffer()),
                        mimeType: file.type,
                        originalName: file.name,
                        kind,
                    }),
                );
            }),
    );
    routes.get(
        "/api/documents/:id/assets/:assetId",
        validator({
            ...assetParam,
            ...queryFields({
                disposition: v.optional(v.picklist(["inline", "attachment"])),
            }),
        }),
        (c, data) =>
            documentResponse(c, async () => {
                const user = c.get("user");
                const ifNoneMatch = c.req.header("if-none-match");
                if (ifNoneMatch) {
                    const meta = await deps.store.read(async (db) => {
                        const [liveDoc] = await db
                            .select({ id: documentsTable.id })
                            .from(documentsTable)
                            .where(and(
                                eq(documentsTable.id, data.id),
                                eq(documentsTable.userId, user.id),
                                isNull(documentsTable.deletedAt),
                            ))
                            .limit(1)
                            .all();
                        if (!liveDoc) return null;
                        const [found] = await db
                            .select({
                                id: documentAssets.id,
                                kind: documentAssets.kind,
                                mimeType: documentAssets.mimeType,
                                sha256: documentAssets.sha256,
                                storageRef: documentAssets.storageRef,
                            })
                            .from(documentAssets)
                            .where(and(
                                eq(documentAssets.id, data.assetId),
                                eq(documentAssets.documentId, data.id),
                                eq(documentAssets.userId, user.id),
                            ))
                            .limit(1)
                            .all();
                        return found ?? null;
                    });
                    if (
                        !meta || !parseDocumentAssetFsFilename(meta.storageRef)
                    ) {
                        return c.fail(404, "附件不存在");
                    }
                    const etag = `"${meta.sha256 || meta.id}"`;
                    if (matchesIfNoneMatch(ifNoneMatch, etag)) {
                        const headers: Record<string, string> = {
                            "Cache-Control": "private, no-cache",
                            "ETag": etag,
                            "X-Content-Type-Options": "nosniff",
                        };
                        if (meta.kind === "file") {
                            const allowInline = data.disposition === "inline" &&
                                isHttpInlineDispositionAllowed(meta.mimeType);
                            headers["Content-Security-Policy"] = allowInline &&
                                    meta.mimeType === "application/pdf"
                                ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'"
                                : "sandbox";
                        }
                        return new Response(null, { status: 304, headers });
                    }
                }
                const result = await assets.readStream(
                    user.id,
                    data.id,
                    data.assetId,
                );
                const etag = `"${result.asset.sha256 || result.asset.assetId}"`;
                if (result.asset.kind === "image") {
                    return new Response(result.stream, {
                        headers: {
                            "Content-Type": result.asset.mimeType,
                            "Content-Length": String(result.asset.byteSize),
                            "Cache-Control": "private, no-cache",
                            "ETag": etag,
                            "X-Content-Type-Options": "nosniff",
                        },
                    });
                }
                const allowInline = data.disposition === "inline" &&
                    isHttpInlineDispositionAllowed(result.asset.mimeType);
                const disposition = allowInline ? "inline" : "attachment";
                const csp = allowInline &&
                        result.asset.mimeType === "application/pdf"
                    ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'"
                    : "sandbox";
                return new Response(result.stream, {
                    headers: {
                        "Content-Type": allowInline
                            ? result.asset.mimeType
                            : "application/octet-stream",
                        "Content-Length": String(result.asset.byteSize),
                        "Content-Disposition": buildContentDisposition(
                            disposition,
                            result.asset.originalName,
                        ),
                        "Cache-Control": "private, no-cache",
                        "ETag": etag,
                        "X-Content-Type-Options": "nosniff",
                        "Content-Security-Policy": csp,
                    },
                });
            }),
    );
    routes.delete(
        "/api/documents/:id/assets/:assetId",
        validator(assetParam),
        (c, data) =>
            noContent(c, (u) => assets.delete(u, data.id, data.assetId)),
    );

    routes.get(
        "/api/document-notebooks",
        (c) => ok(c, (u) => notebooks.list(u)),
    );
    routes.post(
        "/api/document-notebooks",
        validator(
            jsonFields({ name: Name, parentId: v.optional(v.nullable(Id)) }),
        ),
        (c, data) => ok(c, (u) => notebooks.create(u, data)),
    );
    routes.put(
        "/api/document-notebooks/reorder",
        validator(
            jsonFields({
                parentId: v.optional(v.nullable(Id), null),
                ids: v.array(Id),
            }),
        ),
        (c, data) =>
            ok(c, (u) => notebooks.reorder(u, data.parentId, data.ids)),
    );
    routes.patch(
        "/api/document-notebooks/:id",
        validator({ ...entityParam, name: json(Name) }),
        (c, data) => ok(c, (u) => notebooks.rename(u, data.id, data.name)),
    );
    routes.post(
        "/api/document-notebooks/:id/move",
        validator({
            ...entityParam,
            ...jsonFields({
                parentId: v.nullable(Id),
                ...positionFields,
            }),
        }),
        (c, data) =>
            ok(c, (u) => notebooks.move(u, data.id, data.parentId, data)),
    );
    routes.delete(
        "/api/document-notebooks/:id",
        validator(entityParam),
        (c, data) => noContent(c, (u) => notebooks.delete(u, data.id)),
    );
}
