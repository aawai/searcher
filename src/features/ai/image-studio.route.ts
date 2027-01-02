import type { Routes } from "@internal/hono/routes.ts";
import {
    jsonFields,
    queryFields,
    param,
    validator,
} from "@internal/validator/hono.ts";
import * as v from "valibot";
import sharp from "sharp";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import type { AiService } from "./service.ts";
import { aiResponse } from "./ai-response.ts";
import { AiServiceError } from "./errors.ts";
import {
    imageExecutor,
    imageTargets,
    parseImageRequest,
    resolveImageTarget,
} from "./image-executor.ts";
import {
    deleteImage,
    imageImpact,
    readGallery,
    versions,
} from "./image-gallery.ts";
import {
    createImageConversation,
    saveVerifiedImageSource,
    sourceOf,
    guardReferenceUpload,
    missing,
    requireImage,
} from "./image-store.ts";
import {
    collectAiAssets,
    insertAsset,
    readAiAsset,
    withStagedAsset,
} from "./asset-service.ts";
import { publishAiChange } from "./ai-events.ts";
import { maxImageBytes, validateOriginal } from "./image-protocol.ts";
import { assertVisible } from "./task-state.ts";

const id = v.pipe(v.string(), v.minLength(1), v.maxLength(200));
const opt = v.optional(id);
const time = v.optional(
    v.pipe(v.string(), v.regex(/^\d{1,15}$/), v.toNumber()),
);
const byId = validator({ id: param(id) });
const number = v.pipe(v.number(), v.integer(), v.minValue(0));
export function registerImageStudioRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    service: AiService,
) {
    // Acquire before reading the original: queued previews should not retain large files.
    const previews = new Set<() => void>();
    let available = 2;
    const cancelled = () => new AiServiceError("图片预览已取消", 499);
    async function withPreviewSlot<T>(signal: AbortSignal, work: () => Promise<T>) {
        if (available) available--;
        else {
            if (signal.aborted) throw cancelled();
            const { promise, resolve, reject } = Promise.withResolvers<void>();
            const abort = () => {
                if (previews.delete(resolve)) reject(cancelled());
            };
            previews.add(resolve);
            signal.addEventListener("abort", abort, { once: true });
            try {
                await promise;
            } finally {
                signal.removeEventListener("abort", abort);
            }
        }
        try {
            // Hand the slot on even if cancellation raced with the wake-up.
            if (signal.aborted) throw cancelled();
            return await work();
        } finally {
            const next = previews.values().next().value;
            if (next) {
                previews.delete(next);
                next();
            } else available++;
        }
    }
    const { store } = deps;
    const now = deps.now ?? Date.now;
    service.tasks.register(
        "image-generation",
        imageExecutor(store, service, false, now),
    );
    service.tasks.register(
        "image-editing",
        imageExecutor(store, service, true, now),
    );
    routes.get(
        "/api/ai/images/targets",
        validator(
            queryFields({ spaceId: opt, edit: v.picklist(["true", "false"]) }),
        ),
        (c, q) =>
            aiResponse(c, () =>
                imageTargets(
                    service,
                    c.get("user").id,
                    q.spaceId ?? null,
                    q.edit === "true",
                ),
            ),
    );
    routes.get(
        "/api/ai/images",
        validator(
            queryFields({
                q: opt,
                from: time,
                to: time,
                cursor: opt,
                model: opt,
                conversation: opt,
                spaceId: opt,
            }),
        ),
        (c, q) => aiResponse(c, () => readGallery(store, c.get("user").id, q)),
    );
    routes.get(
        "/api/ai/images/references",
        validator(queryFields({ conversationId: id })),
        (c, q) =>
            aiResponse(c, () =>
                store.nativeTransaction((db) => {
                    const userId = c.get("user").id;
                    assertVisible(db, userId, q.conversationId, now());
                    return db
                        .prepare(
                            `SELECT 'attachment:' || b.id AS id,b.created_at AS createdAt,NULL AS position FROM ai_asset_holds h JOIN ai_blobs b ON b.id=h.asset_id WHERE b.user_id=? AND h.kind='conversation' AND h.holder_id=? AND b.mime_type IN ('image/png','image/webp','image/jpeg') UNION ALL SELECT i.id,i.created_at,i.position FROM ai_images i WHERE i.user_id=? AND i.conversation_id=? ORDER BY createdAt DESC`,
                        )
                        .all(
                            userId,
                            q.conversationId,
                            userId,
                            q.conversationId,
                        );
                }),
            ),
    );
    routes.post("/api/ai/images/references", (c) =>
        aiResponse(c, async () => {
            const userId = c.get("user").id;
            if (c.req.header("X-Expected-User-Id") !== userId)
                throw new AiServiceError("账户已变更，请重新登录", 401);
            if (Number(c.req.header("Content-Length")) > maxImageBytes + 64000)
                throw new AiServiceError("图片过大", 413);
            const data = await c.req.formData();
            const file = data.get("file");
            let payload: unknown;
            try {
                payload = JSON.parse(String(data.get("payload")));
            } catch {
                throw new AiServiceError("参考图参数无效");
            }
            if (!payload || typeof payload !== "object" || Array.isArray(payload))
                throw new AiServiceError("参考图参数无效");
            const p = parseImageRequest({ spaceId: null, ...payload });
            if (
                !(file instanceof File) ||
                file.size > maxImageBytes ||
                !p.edit ||
                p.sourceId !== "upload" ||
                data.get("confirmed") !== "true"
            )
                throw new AiServiceError("请确认要保存的参考图");
            await resolveImageTarget(service, userId, true, p);
            const conversationId = p.conversationId ?? crypto.randomUUID();
            await store.nativeTransaction((db) =>
                guardReferenceUpload(db, userId, conversationId, p, now()),
            );
            const original = await validateOriginal(
                new Uint8Array(await file.arrayBuffer()),
            );
            const result = await withStagedAsset(
                store,
                service.aiBlobs,
                original.bytes,
                original.mimeType,
                (asset) =>
                    store.nativeTransaction((db) => {
                        guardReferenceUpload(db, userId, conversationId, p, now());
                        if (!p.conversationId)
                            createImageConversation(
                                db,
                                userId,
                                conversationId,
                                p,
                                now(),
                            );
                        insertAsset(db, userId, asset, {
                            kind: "conversation",
                            id: conversationId,
                        });
                        return {
                            conversationId,
                            sourceId: "attachment:" + asset.id,
                        };
                    }),
            );
            publishAiChange(userId, "conversation", conversationId);
            return result;
        }),
    );
    routes.get(
        "/api/ai/images/:id/file",
        validator({
            id: param(id),
            ...queryFields({
                reference: v.optional(v.literal("true")),
                conversationId: opt,
                spaceId: opt,
                view: v.optional(
                    v.picklist(["thumb", "grid", "icon", "original", "download"]),
                ),
            }),
        }),
        (c, q) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                const source = await store.nativeTransaction((db) =>
                    q.reference
                        ? sourceOf(
                              db,
                              userId,
                              {
                                  conversationId: q.conversationId ?? null,
                                  spaceId: q.spaceId ?? null,
                                  sourceId: q.id,
                              },
                              now(),
                          )
                        : requireImage(db, userId, q.id, now()),
                );
                if (!source || (q.reference && q.view !== "thumb"))
                    return missing();
                const preview = q.view === "thumb" || q.view === "grid" || q.view === "icon";
                const load = async () => {
                    const file = await readAiAsset(
                        store,
                        service.aiBlobs,
                        userId,
                        source.assetId,
                        source.holder,
                    );
                    if (!file) return missing();
                    if (!preview) return file;
                    const icon = q.view === "icon";
                    const edge = icon ? 512 : q.view === "grid" ? 640 : 360;
                    const bytes = await sharp(file.bytes, {
                        limitInputPixels: 4096 ** 2,
                    })
                        .rotate()
                        .resize(edge, edge, {
                            fit: icon ? "cover" : "inside",
                            withoutEnlargement: !icon,
                        })
                        .webp({ quality: 85 })
                        .toBuffer();
                    return { bytes, mimeType: "image/webp" };
                };
                const { bytes, mimeType } = await (preview
                    ? withPreviewSlot(c.req.raw.signal, load)
                    : load());
                const headers = new Headers({
                    "Content-Type": mimeType,
                    "Cache-Control": "private, no-store",
                    "X-Content-Type-Options": "nosniff",
                });
                if (q.view === "download")
                    headers.set(
                        "Content-Disposition",
                        'attachment; filename="image-' +
                            q.id +
                            "." +
                            mimeType.split("/")[1] +
                            '"',
                    );
                return new Response(bytes, { headers });
            }),
    );
    routes.get("/api/ai/images/:id/versions", byId, (c, q) =>
        aiResponse(c, () =>
            store.nativeTransaction((db) =>
                versions(db, c.get("user").id, q.id, now()),
            ),
        ),
    );
    routes.get("/api/ai/images/:id/impact", byId, (c, q) =>
        aiResponse(c, () =>
            store.nativeTransaction((db) =>
                imageImpact(db, c.get("user").id, q.id, now()),
            ),
        ),
    );
    routes.post(
        "/api/ai/images/:id/remove",
        validator({
            id: param(id),
            ...jsonFields({
                confirmed: v.literal(true),
                copies: number,
                children: number,
            }),
        }),
        (c, q) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                const conversationId = await store.nativeTransaction((db) =>
                    deleteImage(db, userId, q.id, now(), q),
                );
                publishAiChange(userId, "conversation", conversationId);
                await collectAiAssets(store, service.aiBlobs);
                return null;
            }),
    );
    routes.post(
        "/api/ai/images/:id/source",
        validator({
            id: param(id),
            ...jsonFields({
                spaceId: id,
                title: id,
                confirmed: v.literal(true),
            }),
        }),
        (c, q) =>
            aiResponse(c, async () => {
                const userId = c.get("user").id;
                const result = await saveVerifiedImageSource(
                    store,
                    service.aiBlobs,
                    userId,
                    q,
                    now,
                );
                publishAiChange(
                    userId,
                    "source",
                    result.sourceId,
                    result.revision,
                );
                return result;
            }),
    );
}
