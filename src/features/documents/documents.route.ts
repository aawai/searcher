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
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import {
    DOCUMENT_ATTACHMENT_MAX_BYTES,
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_OPERATION_KINDS,
    DOCUMENT_LOCK_PASSWORD_MAX_LENGTH,
    DOCUMENT_LOCK_PASSWORD_MIN_LENGTH,
    DOCUMENT_LOCK_POLICIES,
    DOCUMENT_PAGE_DEFAULT_LIMIT,
    DOCUMENT_PAGE_MAX_LIMIT,
    DOCUMENT_MOVE_MAX_ITEMS,
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentAssetKind,
    type DocumentScope,
} from "../../shared/documents.ts";
import { isHttpInlineDispositionAllowed } from "../../shared/document-attachments.ts";
import { getClientIp } from "../auth/security.ts";
import { DocumentAssetsService } from "./assets.ts";
import {
    DocumentConflictError,
    DocumentEncryptionUnavailableError,
    DocumentHomeOrderConflictError,
    DocumentPositionConflictError,
    DocumentLockConflictError,
    DocumentLockedError,
    DocumentLockInvalidPasswordError,
    DocumentNotFoundError,
    DocumentVersionNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { DocumentOperationConflictError } from "./operations.ts";
import { normalizeTag } from "./links-tags.ts";
import {
    DocumentLockGrantStore,
    hashLockSessionToken,
} from "./lock-grants.ts";
import { DocumentLockService } from "./lock-service.ts";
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

const searchFlag = v.optional(
    v.pipe(
        v.picklist(["1", "true", "0", "false"]),
        v.transform((value) => value === "1" || value === "true"),
    ),
);
const pageQuery = queryFields({ limit: Limit, cursor: v.optional(Id) });
const entityParam = { id: param(Id) };
const assetParam = { ...entityParam, assetId: param(Id) };
const RequestId = v.pipe(
    v.string(),
    v.regex(/^[\w.-]{1,128}$/, "请求标识无效"),
);
const documentFields = {
    requestId: v.optional(RequestId),
    source: v.optional(v.picklist(["manual", "ai", "mixed"])),
    title: v.optional(Title),
    body: v.optional(Body),
    kind: v.optional(v.picklist(["doc", "snippet"])),
    isFavorite: v.optional(v.boolean()),
    isHomeFixed: v.optional(v.boolean()),
    homeSortOrder: v.optional(Integer),
};
const pathNode = v.object({ id: Id, hierarchyRevision: Version });
const pathSchema = v.pipe(v.array(pathNode), v.maxLength(2));
const documentPositionSchema = v.object({
    notebookId: v.nullable(Id),
    positionRevision: Version,
    path: pathSchema,
});
const positionFields = {
    targetPath: pathSchema,
    anchorRevision: v.optional(Version),
    beforeId: v.optional(Id),
    afterId: v.optional(Id),
};

const LockPassword = v.pipe(
    v.string("私密文档密码必须是字符串"),
    v.minLength(
        DOCUMENT_LOCK_PASSWORD_MIN_LENGTH,
        `私密文档密码长度须为 ${DOCUMENT_LOCK_PASSWORD_MIN_LENGTH}–${DOCUMENT_LOCK_PASSWORD_MAX_LENGTH} 个字符`,
    ),
    v.maxLength(
        DOCUMENT_LOCK_PASSWORD_MAX_LENGTH,
        `私密文档密码长度须为 ${DOCUMENT_LOCK_PASSWORD_MIN_LENGTH}–${DOCUMENT_LOCK_PASSWORD_MAX_LENGTH} 个字符`,
    ),
);
const LockPasswordInput = v.pipe(
    v.string("密码必须是字符串"),
    v.minLength(1, "请输入密码"),
    v.maxLength(DOCUMENT_LOCK_PASSWORD_MAX_LENGTH, "密码过长"),
);
const LockPolicy = v.picklist(DOCUMENT_LOCK_POLICIES, "自动锁定策略无效");

async function documentResponse(
    c: Context<AppEnv>,
    operation: () => Promise<Response>,
): Promise<Response> {
    try {
        return await operation();
    } catch (error) {
        if (error instanceof DocumentVersionNotFoundError) {
            return c.fail(404, error.message, { reason: "version_missing" });
        }
        if (error instanceof DocumentNotFoundError) {
            return c.fail(404, error.message);
        }
        if (error instanceof DocumentLockedError) {
            return c.fail(423, error.message);
        }
        if (error instanceof DocumentEncryptionUnavailableError) {
            return c.fail(503, error.message);
        }
        if (error instanceof DocumentLockInvalidPasswordError) {
            return c.fail(403, error.message);
        }
        if (error instanceof DocumentLockConflictError) {
            return c.fail(409, error.message);
        }
        if (error instanceof DocumentValidationError) {
            return c.fail(400, error.message);
        }
        if (
            error instanceof DocumentPositionConflictError ||
            error instanceof DocumentHomeOrderConflictError ||
            error instanceof DocumentOperationConflictError
        ) {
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
    operation: (userId: string, sessionToken?: string) => Promise<T>,
): Promise<Response> {
    return documentResponse(
        c,
        async () =>
            c.success(await operation(c.get("user").id, c.get("sessionToken"))),
    );
}

function noContent(
    c: Context<AppEnv>,
    operation: (userId: string, sessionToken?: string) => Promise<void>,
): Promise<Response> {
    return ok(c, async (userId, sessionToken) => {
        await operation(userId, sessionToken);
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

class FailedAttemptLimiter {
    readonly #windowMs: number;
    readonly #maxFailures: number;
    readonly #now: () => number;
    readonly #maxEntries: number;
    readonly #entries = new Map<string, { count: number; resetAt: number }>();

    constructor(
        windowMs: number,
        maxFailures: number,
        now: () => number,
        maxEntries = 10_000,
    ) {
        this.#windowMs = windowMs;
        this.#maxFailures = maxFailures;
        this.#now = now;
        this.#maxEntries = Math.max(1, maxEntries);
    }

    #cleanup(currentTime: number): void {
        for (const [key, entry] of this.#entries.entries()) {
            if (entry.resetAt <= currentTime) {
                this.#entries.delete(key);
            }
        }
    }

    check(key: string): { ok: boolean; retryAfter: number } {
        const currentTime = this.#now();
        const existing = this.#entries.get(key);
        if (!existing || existing.resetAt <= currentTime) {
            if (existing) this.#entries.delete(key);
            return { ok: true, retryAfter: 0 };
        }
        if (existing.count >= this.#maxFailures) {
            return {
                ok: false,
                retryAfter: Math.max(
                    1,
                    Math.ceil((existing.resetAt - currentTime) / 1000),
                ),
            };
        }
        return { ok: true, retryAfter: 0 };
    }

    recordFailure(key: string): void {
        const currentTime = this.#now();
        const existing = this.#entries.get(key);
        if (!existing || existing.resetAt <= currentTime) {
            this.#entries.delete(key);
            if (this.#entries.size >= this.#maxEntries) {
                this.#cleanup(currentTime);
            }
            while (this.#entries.size >= this.#maxEntries) {
                const oldestKey = this.#entries.keys().next().value;
                if (oldestKey === undefined) break;
                this.#entries.delete(oldestKey);
            }
            this.#entries.set(key, {
                count: 1,
                resetAt: currentTime + this.#windowMs,
            });
            return;
        }
        existing.count += 1;
    }

    reset(key: string): void {
        this.#entries.delete(key);
    }
}

export function registerDocumentsRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
): void {
    const lockGrants = deps.documentLockGrants ??
        new DocumentLockGrantStore(deps.now);
    const documents = new DocumentsService(
        deps.store,
        deps.now,
        deps.documentAssets,
        {
            lockGrants,
            events: deps.documentEvents,
        },
    );
    const lockService = new DocumentLockService({
        store: deps.store,
        grants: lockGrants,
        auth: deps.auth,
        events: documents.events,
        now: deps.now,
    });
    const lockFailureLimiter = new FailedAttemptLimiter(
        5 * 60_000,
        5,
        deps.now ?? (() => Date.now()),
    );
    const lockAttemptKey = (c: Context<AppEnv>) =>
        `${c.get("user").id}:${getClientIp(c)}`;
    const withLockFailureLimit = async (
        c: Context<AppEnv>,
        fn: () => Promise<Response>,
    ): Promise<Response> => {
        const key = lockAttemptKey(c);
        const status = lockFailureLimiter.check(key);
        if (!status.ok) {
            c.header("Retry-After", String(status.retryAfter));
            return c.fail(429, "密码尝试过于频繁，请稍后重试");
        }
        try {
            const res = await fn();
            lockFailureLimiter.reset(key);
            return res;
        } catch (error) {
            if (error instanceof DocumentLockInvalidPasswordError) {
                lockFailureLimiter.recordFailure(key);
            }
            throw error;
        }
    };
    const notebooks = new DocumentNotebooksService(deps.store, deps.now);
    const assets = new DocumentAssetsService(
        deps.store,
        deps.now,
        deps.documentAssets,
        { lockGrants },
    );
    const settings = new DocumentSettingsService(deps.store, deps.now);

    routes.get("/api/documents/events", (c) => {
        const encoder = new TextEncoder();
        const pingChunk = encoder.encode(": ping\n\n");
        const signal = c.req.raw.signal;
        let off: (() => void) | undefined;
        let offLock: (() => void) | undefined;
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
            const unsubscribeLock = offLock;
            offLock = undefined;
            unsubscribeLock?.();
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
                const sessionToken = c.get("sessionToken");
                offLock = documents.events.onLockChanged(
                    c.get("user").id,
                    (event) => {
                        send("document.lock.updated", event);
                    },
                    () => cleanup(true),
                    sessionToken
                        ? hashLockSessionToken(sessionToken)
                        : undefined,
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
                    await documents.list(
                        c.get("user").id,
                        {
                            scope,
                            limit: data.limit,
                            cursor: data.cursor,
                            includeBody: data.includeBody,
                        },
                        c.get("sessionToken"),
                    ),
                );
            }),
    );

    routes.get(
        "/api/documents/tags",
        (c) => ok(c, (u) => documents.listTags(u)),
    );
    routes.get(
        "/api/documents/search",
        validator({
            ...pageQuery,
            ...queryFields({
                q: v.pipe(v.string(), v.trim(), v.maxLength(200)),
                scope: v.optional(
                    v.picklist(["all", "tasks", "snippets", "recent"]),
                ),
                sort: v.optional(v.picklist(["relevance", "updated"])),
                notebookId: v.optional(Id),
                tag: v.optional(Id),
                favorite: searchFlag,
                descendants: searchFlag,
            }),
        }),
        (c, data) =>
            ok(c, (u, token) =>
                documents.search(
                    u,
                    data.q,
                    { ...data, includeTotal: !data.cursor },
                    token,
                ),
            ),
    );
    routes.get(
        "/api/documents/trash",
        validator(pageQuery),
        (c, data) => ok(c, (u, token) => documents.listTrash(u, data, token)),
    );
    // Lock routes must be registered before /api/documents/:id.
    routes.get(
        "/api/documents/lock/status",
        (c) => ok(c, (u, token) => lockService.getStatus(u, token)),
    );
    routes.post(
        "/api/documents/lock/setup",
        validator(
            jsonFields({
                password: LockPassword,
                autoLockPolicy: v.optional(LockPolicy),
                unlockSession: v.optional(v.boolean()),
                documentId: v.optional(Id),
            }),
        ),
        (c, data) => ok(c, (u, token) => lockService.setupPassword(u, token, data)),
    );
    routes.put(
        "/api/documents/lock/password",
        validator(
            jsonFields({
                currentPassword: v.optional(LockPasswordInput),
                accountPassword: v.optional(LockPasswordInput),
                newPassword: LockPassword,
            }),
        ),
        (c, data) =>
            documentResponse(c, async () =>
                withLockFailureLimit(c, async () => {
                    const userId = c.get("user").id;
                    const token = c.get("sessionToken");
                    if (data.accountPassword) {
                        return c.success(
                            await lockService.resetPasswordWithAccountPassword(
                                userId,
                                token,
                                {
                                    accountPassword: data.accountPassword,
                                    newPassword: data.newPassword,
                                },
                            ),
                        );
                    }
                    if (!data.currentPassword) {
                        return c.fail(400, "请输入原私密文档密码或账号登录密码");
                    }
                    return c.success(
                        await lockService.changePassword(userId, token, {
                            currentPassword: data.currentPassword,
                            newPassword: data.newPassword,
                        }),
                    );
                }),
            ),
    );
    routes.patch(
        "/api/documents/lock/policy",
        validator(jsonFields({ autoLockPolicy: LockPolicy })),
        (c, data) =>
            ok(
                c,
                (u, token) =>
                    lockService.updatePolicy(u, token, data.autoLockPolicy),
            ),
    );
    routes.post(
        "/api/documents/lock/unlock",
        validator(
            jsonFields({
                password: LockPasswordInput,
                documentId: v.optional(Id),
            }),
        ),
        (c, data) =>
            documentResponse(c, async () =>
                withLockFailureLimit(c, async () =>
                    c.success(
                        await lockService.unlock(
                            c.get("user").id,
                            c.get("sessionToken"),
                            data,
                        ),
                    ),
                ),
            ),
    );
    routes.post(
        "/api/documents/lock/relock",
        (c) => ok(c, (u, token) => lockService.relock(u, token)),
    );
    routes.post(
        "/api/documents",
        validator(
            jsonFields({
                ...documentFields,
                copyFromId: v.optional(Id),
                notebookId: v.optional(v.nullable(Id)),
            }),
        ),
        (c, data) => ok(c, (u, token) => documents.create(u, data, token)),
    );
    routes.get(
        "/api/document-operations/:kind/:requestId",
        validator({
            kind: param(v.picklist(DOCUMENT_OPERATION_KINDS)),
            requestId: param(RequestId),
        }),
        (c, data) => {
            c.header("Cache-Control", "private, no-store");
            return ok(c, (u, token) =>
                documents.operationReceipt(u, data.kind, data.requestId, token),
            );
        },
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
        (c, data) =>
            ok(c, (u, token) => documents.quickAddTask(u, data, token)),
    );
    routes.put(
        "/api/documents/:id/opened",
        validator(entityParam),
        (c, data) => noContent(c, (u) => documents.markOpened(u, data.id)),
    );
    routes.post(
        "/api/document-positions/preview",
        validator(
            jsonFields({
                ids: v.pipe(
                    v.array(Id),
                    v.minLength(1),
                    v.maxLength(DOCUMENT_MOVE_MAX_ITEMS),
                ),
            }),
        ),
        (c, data) =>
            ok(c, (u, token) => documents.readPositions(u, data.ids, token)),
    );
    routes.post(
        "/api/document-positions",
        validator(
            jsonFields({
                notebookId: v.nullable(Id),
                targetPath: pathSchema,
                items: v.pipe(
                    v.array(
                        v.object({ id: Id, source: documentPositionSchema }),
                    ),
                    v.minLength(1),
                    v.maxLength(DOCUMENT_MOVE_MAX_ITEMS),
                ),
            }),
        ),
        (c, data) => ok(c, (u, token) => documents.moveBatch(u, data, token)),
    );
    routes.post(
        "/api/documents/:id/position",
        validator({
            ...entityParam,
            ...jsonFields({
                notebookId: v.nullable(Id),
                source: documentPositionSchema,
                ...positionFields,
            }),
        }),
        (c, data) =>
            ok(c, (u, token) => documents.position(u, data.id, data, token)),
    );
    routes.post(
        "/api/documents/:id/copy-assets",
        validator({
            ...entityParam,
            ...jsonFields({ sourceId: Id, version: Version, body: Body }),
        }),
        (c, data) =>
            ok(c, (u, token) =>
                documents.copyLinkedAssets(u, data.id, data, token),
            ),
    );
    routes.get(
        "/api/documents/:id/backlinks",
        validator(entityParam),
        (c, data) =>
            ok(c, (u, token) => documents.getBacklinks(u, data.id, token)),
    );
    routes.post(
        "/api/documents/:id/lock",
        validator({
            ...entityParam,
            ...jsonFields({
                password: v.optional(LockPasswordInput),
                title: v.optional(Title),
                version: v.optional(Version),
            }),
        }),
        (c, data) =>
            documentResponse(c, async () => {
                const userId = c.get("user").id;
                const token = c.get("sessionToken");
                // Validate target before verifying password or creating an unlock grant.
                await documents.assertLockableTarget(userId, data.id, "lock");
                const status = await lockService.getStatus(userId, token);
                if (!status.hasPassword) {
                    return c.fail(400, "请先设置私密文档密码");
                }
                const alreadyUnlocked = lockGrants.isUnlocked(
                    userId,
                    token,
                    data.id,
                    { touch: true },
                );
                if (!alreadyUnlocked) {
                    if (!data.password) {
                        throw new DocumentLockedError(
                            "请输入私密文档密码以确认加锁",
                        );
                    }
                    const unlockedRes = await withLockFailureLimit(
                        c,
                        async () => {
                            await lockService.unlock(userId, token, {
                                password: data.password!,
                                documentId: data.id,
                            });
                            return c.success(
                                await documents.lockDocument(
                                    userId,
                                    data.id,
                                    { title: data.title, version: data.version },
                                    token,
                                ),
                            );
                        },
                    );
                    return unlockedRes;
                }
                return c.success(
                    await documents.lockDocument(
                        userId,
                        data.id,
                        { title: data.title, version: data.version },
                        token,
                    ),
                );
            }),
    );
    routes.delete(
        "/api/documents/:id/lock",
        validator({
            ...entityParam,
            ...jsonFields({
                password: v.optional(LockPasswordInput),
            }),
        }),
        (c, data) =>
            documentResponse(c, async () => {
                const userId = c.get("user").id;
                const token = c.get("sessionToken");
                await documents.assertLockableTarget(
                    userId,
                    data.id,
                    "unlock-permanent",
                );
                const alreadyUnlocked = lockGrants.isUnlocked(
                    userId,
                    token,
                    data.id,
                    { touch: true },
                );
                if (!alreadyUnlocked) {
                    if (!data.password) {
                        throw new DocumentLockedError(
                            "请输入私密文档密码以取消锁定",
                        );
                    }
                    return await withLockFailureLimit(c, async () => {
                        await lockService.unlock(userId, token, {
                            password: data.password!,
                            documentId: data.id,
                        });
                        return c.success(
                            await documents.unlockDocumentPermanently(
                                userId,
                                data.id,
                                token,
                            ),
                        );
                    });
                }
                return c.success(
                    await documents.unlockDocumentPermanently(
                        userId,
                        data.id,
                        token,
                    ),
                );
            }),
    );
    routes.get(
        "/api/documents/:id/revision",
        validator(entityParam),
        (c, data) => ok(c, (userId) => documents.revision(userId, data.id)),
    );
    routes.get(
        "/api/documents/:id",
        validator(entityParam),
        (c, data) => ok(c, (u, token) => documents.get(u, data.id, token, true)),
    );
    routes.patch(
        "/api/documents/:id",
        validator({
            ...entityParam,
            ...jsonFields({
                version: Version,
                position: v.optional(documentPositionSchema),
                reviewFingerprint: v.optional(
                    v.pipe(v.string(), v.regex(/^[a-f0-9]{64}$/)),
                ),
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
        (c, data) =>
            ok(c, (u, token) => documents.update(u, data.id, data, token)),
    );
    routes.delete(
        "/api/documents/:id",
        validator({ ...entityParam, version: query(NumericQuery) }),
        (c, data) =>
            noContent(
                c,
                (u, token) =>
                    documents.softDelete(u, data.id, data.version, token),
            ),
    );
    routes.post(
        "/api/documents/:id/restore",
        validator(entityParam),
        (c, data) => ok(c, (u, token) => documents.restore(u, data.id, token)),
    );
    routes.delete(
        "/api/documents/:id/permanent",
        validator({ ...entityParam, version: query(v.optional(NumericQuery)) }),
        (c, data) =>
            noContent(
                c,
                (u, token) =>
                    documents.permanentDelete(u, data.id, data.version, token),
            ),
    );
    routes.get(
        "/api/documents/:id/versions",
        validator({ ...entityParam, before: query(v.optional(NumericQuery)) }),
        (c, data) =>
            ok(c, (u, token) =>
                documents.versions(u, data.id, token, data.before),
            ),
    );
    const historyParams = {
        ...entityParam,
        targetVersion: param(NumericQuery),
    };
    routes.get(
        "/api/documents/:id/versions/:targetVersion/writing",
        validator(historyParams),
        (c, data) =>
            ok(c, (u) =>
                documents.checkWritingVersion(u, data.id, data.targetVersion),
            ),
    );
    routes.get(
        "/api/documents/:id/versions/:targetVersion/editing",
        validator(historyParams),
        (c, data) =>
            ok(c, (u, token) =>
                documents.checkWritingVersion(
                    u,
                    data.id,
                    data.targetVersion,
                    token,
                ),
            ),
    );
    routes.get(
        "/api/documents/:id/versions/:targetVersion",
        validator(historyParams),
        (c, data) =>
            ok(c, (u, token) =>
                documents.versionDetail(u, data.id, data.targetVersion, token),
            ),
    );
    routes.post(
        "/api/documents/:id/versions/:targetVersion/preview",
        validator({ ...historyParams, version: json(Version) }),
        (c, data) =>
            ok(c, (u, token) =>
                documents.previewRestore(
                    u,
                    data.id,
                    data.targetVersion,
                    data.version,
                    token,
                ),
            ),
    );
    const historyConfirmation = {
        ...historyParams,
        version: json(Version),
        fingerprint: json(v.pipe(v.string(), v.length(64))),
    };
    routes.post(
        "/api/documents/:id/versions/:targetVersion/restore",
        validator(historyConfirmation),
        (c, data) =>
            ok(c, (u, token) =>
                documents.restoreVersion(
                    u,
                    data.id,
                    data.targetVersion,
                    data.version,
                    data.fingerprint,
                    token,
                ),
            ),
    );
    routes.post(
        "/api/documents/:id/versions/:targetVersion/cleanup-preview",
        validator({ ...historyParams, version: json(Version) }),
        (c, data) =>
            ok(c, (u, token) =>
                documents.previewCleanup(
                    u,
                    data.id,
                    data.targetVersion,
                    data.version,
                    token,
                ),
            ),
    );
    routes.post(
        "/api/documents/:id/versions/:targetVersion/cleanup",
        validator(historyConfirmation),
        (c, data) =>
            noContent(c, (u, token) =>
                documents.cleanupVersion(
                    u,
                    data.id,
                    data.targetVersion,
                    data.version,
                    data.fingerprint,
                    token,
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
            ok(c, async (u, token) => ({
                items: await assets.list(u, data.id, {
                    kind: data.kind as DocumentAssetKind | undefined,
                    sessionToken: token,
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
                    await assets.upload(
                        c.get("user").id,
                        data.id,
                        {
                            bytes: new Uint8Array(await file.arrayBuffer()),
                            mimeType: file.type,
                            originalName: file.name,
                            kind,
                        },
                        c.get("sessionToken"),
                    ),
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
                const sessionToken = c.get("sessionToken");
                const ifNoneMatch = c.req.header("if-none-match");
                const result = await assets.readStream(
                    user.id,
                    data.id,
                    data.assetId,
                    sessionToken,
                );
                const etag = `"${result.asset.sha256 || result.asset.assetId}"`;
                const cacheHeaders: Record<string, string> = result.isLocked
                    ? { "Cache-Control": "no-store" }
                    : { "Cache-Control": "private, no-cache", "ETag": etag };
                if (!result.isLocked && matchesIfNoneMatch(ifNoneMatch, etag)) {
                    await result.stream.cancel();
                    cacheHeaders["X-Content-Type-Options"] = "nosniff";
                    if (result.asset.kind === "file") {
                        cacheHeaders["Content-Security-Policy"] =
                            data.disposition === "inline" &&
                            result.asset.mimeType === "application/pdf"
                                ? "default-src 'none'; object-src 'self'; frame-ancestors 'self'"
                                : "sandbox";
                    }
                    return new Response(null, {
                        status: 304,
                        headers: cacheHeaders,
                    });
                }
                if (result.asset.kind === "image") {
                    return new Response(result.stream, {
                        headers: {
                            "Content-Type": result.asset.mimeType,
                            "Content-Length": String(result.asset.byteSize),
                            ...cacheHeaders,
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
                        ...cacheHeaders,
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
            ok(c, (u, token) => assets.delete(u, data.id, data.assetId, token)),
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
                targetPath: pathSchema,
                revisions: v.array(pathNode),
            }),
        ),
        (c, data) =>
            ok(c, (u) => notebooks.reorder(u, data.parentId, data.ids, data)),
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
                sourcePath: pathSchema,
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
