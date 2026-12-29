import type { DatabaseSync } from "node:sqlite";
import type { Routes } from "@internal/hono/routes.ts";
import { param, validator, jsonFields } from "@internal/validator/hono.ts";
import * as v from "valibot";
import {
    SOURCE_LIMITS as limits,
    type SourceImport,
    type SourceSelection,
} from "@shared/ai/sources.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import type { AiService } from "./service.ts";
import { aiResponse } from "./ai-response.ts";
import { publishAiChange } from "./ai-events.ts";
import { AiServiceError } from "./errors.ts";
import {
    readAiAsset,
    withStagedAsset,
    collectAiAssets,
} from "./asset-service.ts";
import { isSafeTextContent } from "./attachments.ts";
import { verifyExtraction } from "./source-extract.ts";
import {
    availableVersions,
    freezeSources,
    listSources,
    readSourceBatch,
    missing,
    sourceHistory,
    guardSources,
} from "./source-read.ts";
import {
    stageSource,
    unlinkSource,
    discardPending,
    candidates,
    sourceImpact,
    deleteOriginal,
} from "./source-service.ts";
import { indexKind, sourceIndexer } from "./source-index.ts";
import { usageReport } from "./usage-ledger.ts";
import { requireSpaceNative } from "./space-service.ts";

const id = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(240));
const revision = v.pipe(v.number(), v.safeInteger(), v.minValue(1));
const selection = { sourceId: id, versionId: id, revision };
const fields = {
    kind: v.picklist([
        "file",
        "document",
        "text",
        "answer",
        "attachment",
        "reuse",
    ]),
    title: id,
    text: v.optional(v.pipe(v.string(), v.maxLength(limits.characters))),
    documentId: v.optional(id),
    documentVersion: v.optional(revision),
    messageId: v.optional(id),
    attachmentIndex: v.optional(
        v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
    ),
    confirmed: v.optional(v.boolean()),
    replace: v.optional(v.object(selection)),
    reuse: v.optional(v.object(selection)),
    separate: v.optional(v.boolean()),
};
const spaceId = param(id),
    sourceId = param(id),
    versionId = param(id);
const base = "/api/ai/spaces/:spaceId/sources";
const noCache = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
};
function resolve(
    db: DatabaseSync,
    userId: string,
    sourceId: string,
    versionId: string,
    spaceId: string | null,
) {
    const history = sourceHistory(db, userId, sourceId);
    const selected = history.find((v) => v.versionId === versionId);
    if (!selected) throw missing();
    const scope = freezeSources(db, userId, spaceId, [selected]);
    return { history, scope, version: scope.versions[0] };
}
export async function validateOriginal(file: File, input: SourceImport) {
    if (
        input.kind !== "file" ||
        file.size === 0 ||
        file.size > limits.file ||
        !input.text?.trim() ||
        input.text.length > limits.characters ||
        !isSafeTextContent(input.text)
    )
        throw new AiServiceError(
            "请提供有效的文件与提取文字，单文件不能超过 16 MiB",
        );
    const bytes = new Uint8Array(await file.arrayBuffer());
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    const starts = (...signature: number[]) =>
        signature.every((n, i) => bytes[i] === n);
    let mime = "application/octet-stream";
    let valid = true;
    if (extension === "pdf") {
        valid = starts(37, 80, 68, 70, 45);
        mime = "application/pdf";
        input.gaps = ["仅提取可读文字，扫描页和图片未识别，无法核实全部页码"];
    } else if (
        /^(docx|docm|pptx|pptm|ppsx|xlsx|xlsm|xlsb|odt|ods|odp|epub)$/.test(
            extension,
        )
    )
        valid = starts(80, 75, 3, 4);
    else if (/^(doc|ppt|xls)$/.test(extension))
        valid = starts(208, 207, 17, 224, 161, 177, 26, 225);
    else if (extension === "rtf") valid = starts(123, 92, 114, 116, 102);
    else {
        mime = "text/plain";
        try {
            valid =
                new TextDecoder("utf-8", { fatal: true }).decode(bytes) ===
                input.text;
        } catch {
            valid = false;
        }
    }
    if (
        !valid ||
        (mime !== "text/plain" &&
            !(await verifyExtraction(bytes, extension, input.text)))
    )
        throw new AiServiceError("原件格式无效、文件损坏或提取文本不一致");
    if (mime === "application/octet-stream")
        input.gaps = ["仅提取文档文字，不含图片识别、公式执行或原始排版"];
    return { bytes, mime };
}
export function registerSourceRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    service: AiService,
) {
    const { store } = deps;
    const now = deps.now ?? Date.now;
    service.tasks.register(indexKind, sourceIndexer(store, now));
    const enqueue = (userId: string, item: SourceSelection) =>
        service.tasks.submit(userId, {
            kind: indexKind,
            requestKey: `index:${item.versionId}:${crypto.randomUUID()}`,
            payload: item,
        });
    async function finish(userId: string, item: SourceSelection) {
        publishAiChange(userId, "source", item.sourceId, item.revision);
        const pending = await store.nativeTransaction((db) =>
            db
                .prepare(
                    "SELECT 1 FROM ai_sources WHERE user_id=? AND id=? AND pending_id=?",
                )
                .get(userId, item.sourceId, item.versionId),
        );
        if (!pending) return item;
        try {
            return { ...item, taskId: (await enqueue(userId, item)).taskId };
        } finally {
            publishAiChange(userId, "source", item.sourceId);
        }
    }
    const cleanup = () => collectAiAssets(store, service.aiBlobs);
    routes.get("/api/ai/sources", (c) => {
        c.header("Cache-Control", "private, no-store");
        return aiResponse(c, () =>
            store.nativeTransaction((db) =>
                availableVersions(db, c.get("user").id),
            ),
        );
    });
    routes.get("/api/ai/sources/candidates", (c) =>
        aiResponse(c, () =>
            store.nativeTransaction((db) => candidates(db, c.get("user").id)),
        ),
    );
    routes.get(
        "/api/ai/sources/:sourceId/history",
        validator({ sourceId }),
        (c, d) =>
            aiResponse(c, () =>
                store.nativeTransaction((db) =>
                    sourceHistory(db, c.get("user").id, d.sourceId),
                ),
            ),
    );
    routes.get(
        "/api/ai/sources/:sourceId/:versionId",
        validator({ sourceId, versionId }),
        (c, d) =>
            aiResponse(c, () =>
                store.nativeTransaction((db) => {
                    c.header("Cache-Control", "private, no-store");
                    const { version, history, scope } = resolve(
                        db,
                        c.get("user").id,
                        d.sourceId,
                        d.versionId,
                        null,
                    );
                    return {
                        version,
                        history,
                        chunks: version.chunks
                            ? readSourceBatch(
                                  db,
                                  scope,
                                  d.versionId,
                                  0,
                                  version.chunks,
                              )
                            : [],
                    };
                }),
            ),
    );
    routes.get(base, validator({ spaceId }), (c, d) =>
        aiResponse(c, () =>
            store.nativeTransaction((db) => {
                const userId = c.get("user").id;
                const list = listSources(db, userId, d.spaceId);
                const usage = usageReport(db, userId);
                return {
                    ...list,
                    storage: {
                        used: usage.storageBytes,
                        limit: usage.limits.maxStorageBytes,
                    },
                };
            }),
        ),
    );
    routes.post(base, validator({ spaceId, ...jsonFields(fields) }), (c, d) =>
        aiResponse(c, async () => {
            const userId = c.get("user").id;
            const staged = await store.nativeTransaction((db) =>
                stageSource(db, userId, d.spaceId, d, now()),
            );
            return finish(userId, staged);
        }),
    );
    routes.post(`${base}/upload`, validator({ spaceId }), (c, d) =>
        aiResponse(c, async () => {
            const userId = c.get("user").id;
            await store.nativeTransaction((db) => requireSpaceNative(db, userId, d.spaceId));
            const form = await c.req.raw.formData();
            const file = form.get("file");
            const raw = form.get("input");
            if (!(file instanceof File) || typeof raw !== "string")
                throw new AiServiceError("缺少原件或提取内容");
            const result = v.safeParse(v.object(fields), JSON.parse(raw));
            if (!result.success)
                throw new AiServiceError("资料格式无效或文字过长");
            const { bytes, mime } = await validateOriginal(file, result.output);
            const staged = await withStagedAsset(
                store,
                service.aiBlobs,
                bytes,
                mime,
                (asset) =>
                    store.nativeTransaction((db) =>
                        stageSource(
                            db,
                            userId,
                            d.spaceId,
                            result.output,
                            now(),
                            asset,
                        ),
                    ),
            );
            return finish(userId, staged);
        }),
    );
    routes.post(
        `${base}/retry`,
        validator({ spaceId, ...jsonFields(selection) }),
        (c, d) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                await store.nativeTransaction((db) => {
                    if (
                        !db
                            .prepare(
                                "SELECT 1 FROM ai_sources WHERE user_id=? AND space_id=? AND id=? AND pending_id=?",
                            )
                            .get(userId, d.spaceId, d.sourceId, d.versionId)
                    )
                        throw missing();
                });
                return enqueue(userId, {
                    sourceId: d.sourceId,
                    versionId: d.versionId,
                    revision: d.revision,
                });
            }),
    );
    routes.delete(
        `${base}/pending`,
        validator({ spaceId, ...jsonFields(selection) }),
        (c, d) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                await store.nativeTransaction((db) =>
                    discardPending(db, userId, d.spaceId, d),
                );
                publishAiChange(userId, "source", d.sourceId);
                await cleanup();
                return true;
            }),
    );
    routes.post(
        `${base}/impact`,
        validator({ spaceId, ...jsonFields(selection) }),
        (c, d) =>
            aiResponse(c, () =>
                store.nativeTransaction((db) => {
                    const userId = c.get("user").id;
                    freezeSources(db, userId, d.spaceId, [d]);
                    return sourceImpact(db, userId, d);
                }),
            ),
    );
    routes.delete(
        `${base}/original`,
        validator({ spaceId, ...jsonFields({ ...selection, token: id }) }),
        (c, d) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                const rows = await store.nativeTransaction((db) =>
                    deleteOriginal(db, userId, d.spaceId, d, d.token),
                );
                for (const row of rows)
                    publishAiChange(userId, "source", String(row.id));
                await cleanup();
                return true;
            }),
    );
    routes.delete(
        `${base}/:sourceId`,
        validator({
            spaceId,
            sourceId,
            ...jsonFields({ revision, pendingId: v.nullable(id) }),
        }),
        (c, d) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                if (Object.keys(await c.req.json()).length !== 2)
                    throw new AiServiceError("解除关联参数无效", 400);
                await store.nativeTransaction((db) =>
                    unlinkSource(db, userId, d.spaceId, d.sourceId, d.revision, d.pendingId),
                );
                publishAiChange(userId, "source", d.sourceId);
                await cleanup();
                return true;
            }),
    );
    routes.get(
        `${base}/:sourceId/:versionId/download`,
        validator({ spaceId, sourceId, versionId }),
        (c, d) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                const { version, scope } = await store.nativeTransaction((db) =>
                    resolve(db, userId, d.sourceId, d.versionId, d.spaceId),
                );
                if (!version.assetId) throw missing();
                const asset = await readAiAsset(
                    store,
                    service.aiBlobs,
                    userId,
                    version.assetId,
                    { kind: "source", id: d.versionId },
                );
                if (!asset) throw missing();
                await store.nativeTransaction((db) => guardSources(db, scope));
                return new Response(asset.bytes, {
                    headers: {
                        ...noCache,
                        "Content-Type": asset.mimeType,
                        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(version.title)}`,
                    },
                });
            }),
    );
    routes.get(`${base}/export`, validator({ spaceId }), (c, d) =>
        aiResponse(c, async () => {
            const userId = c.get("user").id;
            const versions = await store.nativeTransaction((db) =>
                listSources(db, userId, d.spaceId).items.flatMap((i) =>
                    i.current?.available ? [i.current] : [],
                ),
            );
            let index = 0;
            const encoder = new TextEncoder();
            const stream = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(encoder.encode("["));
                },
                async pull(controller) {
                    if (index === versions.length) {
                        controller.enqueue(encoder.encode("]"));
                        controller.close();
                        return;
                    }
                    const version = versions[index];
                    const record = await store.nativeTransaction((db) => {
                        const scope = freezeSources(db, userId, d.spaceId, [
                            version,
                        ]);
                        const chunks = version.chunks
                            ? readSourceBatch(
                                  db,
                                  scope,
                                  version.versionId,
                                  0,
                                  version.chunks,
                              )
                            : [];
                        return { version, chunks };
                    });
                    controller.enqueue(
                        encoder.encode(
                            (index++ ? "," : "") + JSON.stringify(record),
                        ),
                    );
                },
            });
            return new Response(stream, {
                headers: {
                    ...noCache,
                    "Content-Type": "application/json",
                    "Content-Disposition":
                        'attachment; filename="sources.json"',
                },
            });
        }),
    );
}
