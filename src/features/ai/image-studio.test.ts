import { expect, test, vi } from "vitest";
vi.mock("node:dns/promises", () => ({
    resolve4: async (host: string) =>
        host === "images.example" ? ["93.184.216.34"] : [],
    resolve6: async () => [],
}));
import sharp from "sharp";
import { Hono } from "hono";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { registerImageStudioRoutes } from "./image-studio.route.ts";
import { registerTaskRoutes } from "./task.route.ts";
import { createImageConversation, finishImageTurn } from "./image-store.ts";
import type { DatabaseStore } from "../../db/database.ts";
import type { ImageRequest } from "../../shared/ai/image-studio.ts";
import { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import { AiService } from "./service.ts";
import { imageExecutor, imageTargets } from "./image-executor.ts";
import { requireImage, saveVerifiedImageSource } from "./image-store.ts";
import {
    readGallery,
    deleteImage,
    imageImpact,
    versions,
} from "./image-gallery.ts";
import { collectAiAssets, readAiAsset } from "./asset-service.ts";
import { AiSpaceService } from "./space-service.ts";
import { TEMP_LEASE_TTL_MS } from "./temporary-lease-service.ts";
import { imageProposalPart } from "./image-proposal.ts";
import { aiEventStream } from "./ai-events.ts";
import { managePrice } from "./pricing.ts";
import { protocolImageSize } from "./image-protocol.ts";
import {
    TEST_USER,
    SECOND_USER,
    ADMIN_USER,
    TEST_KEY,
    createTestProvider,
    withAiTestStore,
    createOpenAIMockFetch,
    openaiImageResponse,
    type OpenAIMockOptions,
} from "./test-helpers.ts";
const owner = TEST_USER.id;
async function png(color: string) {
    return new Uint8Array(
        await sharp({
            create: { width: 500, height: 300, channels: 3, background: color },
        })
            .png()
            .toBuffer(),
    );
}
async function setup(
    store: DatabaseStore,
    onRequest: OpenAIMockOptions["onRequest"],
    now = Date.now,
    shared = false,
) {
    const service = new AiService({
        store,
        now,
        aiBlobs: new AiBlobStore(":memory:"),
        encryptionKey: TEST_KEY,
        fetchFn: createOpenAIMockFetch({
            models: ["draw"],
            onRequest: (url, init) =>
                url.endsWith("/models") ? null : onRequest!(url, init),
        }),
    });
    service.tasks.register(
        "image-generation",
        imageExecutor(store, service, false),
    );
    service.tasks.register(
        "image-editing",
        imageExecutor(store, service, true),
    );
    const actor = shared ? ADMIN_USER.id : owner;
    const provider = await createTestProvider(service, actor, { scope: shared ? "system" : "user" });
    const [model] = await service.refreshProviderModels(actor, provider.id, shared);
    await service.updateModel(actor, model.id, {
        supportsText: false,
        supportsTools: false,
        supportsVision: false,
        supportsImageGeneration: true,
        supportsImageEditing: true,
    }, shared);
    const [target] = await imageTargets(service, owner, null, false);
    const payload: ImageRequest = {
        conversationId: null,
        spaceId: null,
        expectedBranchRevision: 0,
        expectedRevision: 0,
        historyEnabled: true,
        expectedActiveLeafMessageId: null,
        prompt: "paint",
        edit: false,
        sourceId: null,
        modelPk: model.id,
        configurationId: target.configurationId,
        size: "1024x1024",
        count: 1,
    };
    const run = async (
        input: ImageRequest,
        key: string = crypto.randomUUID(),
    ) => {
        const task = await service.tasks.submit(owner, {
            requestKey: key,
            kind: input.edit ? "image-editing" : "image-generation",
            payload: input,
        });
        return service.tasks.wait(owner, task.taskId);
    };
    return { service, payload, run };
}
test("多规格建议以 items 为准，并严格限制比例、张数和尺寸", () => {
    const items = [{ prompt: " PC ", aspectRatio: "16:9" }, { aspectRatio: "9:16" }];
    for (const name of ["generate_image", "edit_image"]) {
        expect(imageProposalPart(name, { prompt: "壁纸", count: 4, aspectRatio: "1:1", items }))
            .toMatchObject({ count: 2, items: [{ prompt: "PC", size: "16:9" }, { size: "9:16" }] });
        for (const invalid of [[], [...items, ...items, ...items], [{ aspectRatio: "1024x1024" }]])
            expect(imageProposalPart(name, { prompt: "壁纸", items: invalid })).toBeNull();
    }
    for (const bad of ["255x256", "4097x256", "256X256", "21:9"])
        expect(() => protocolImageSize("openai", bad)).toThrow();
    expect(protocolImageSize("openai", "256x4096")).toBe("256x4096");
    expect(protocolImageSize("gemini", "21:9")).toBe("21:9");
    expect(() => protocolImageSize("gemini", "1024x1024")).toThrow();
});

test("第二轮窗口保留占位和全败卡，逐格发送、计价、落库并广播终态", () =>
    withAiTestStore(async (store) => {
        const data = (await png("red")).toBase64();
        const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<Response>();
        const bodies: Record<string, unknown>[] = [];
        const { service, payload, run } = await setup(store, (_, init) => {
            bodies.push(JSON.parse(String(init?.body)));
            if (bodies.length < 3) return openaiImageResponse(1, data);
            entered.resolve();
            return finish.promise;
        }, Date.now, true);
        const controller = new AbortController();
        try {
            await store.nativeTransaction((db) => {
                const at = Date.now();
                const { revision } = managePrice(db, ADMIN_USER, payload.modelPk, at);
                managePrice(db, ADMIN_USER, payload.modelPk, at, { revision, manual: {
                    kind: "metered", currency: "USD", unit: "1M", prices: { image: "1", call: "0.1" },
                    rules: [{ size: "1536x1024", prices: { image: "2" } }],
                } });
            });
            const batch = await run({ ...payload, items: [{ size: "16:9", prompt: "PC" }, { size: "auto" }] });
            expect(batch.attempts).toMatchObject([
                { estimatePartial: false, estimatedPicos: "2100000000000" },
                { estimatePartial: true, estimatedPicos: "100000000000" },
            ]);
            expect(batch.budget).toMatchObject({ maxCalls: 2, maxImages: 2 });
            expect(bodies[0]).toMatchObject({ size: "1536x1024", prompt: "PC" });
            expect(bodies[1]).not.toHaveProperty("size");
            expect((await readGallery(store, owner, {})).items.sort((a,b) => a.position-b.position))
                .toMatchObject([{ size: "16:9", prompt: "PC" }, { size: "auto", prompt: "paint" }]);
            const id = batch.conversationId!;
            await store.nativeTransaction(db => db.prepare(
                `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<60)
                 INSERT INTO ai_messages(id,conversation_id,role,content,created_at)
                 SELECT 'old-' || i,?,'user','old',i FROM n`,
            ).run(id));
            const next = await service.tasks.submit(owner, { kind: "image-generation", requestKey: "window",
                payload: { ...payload, conversationId: id, expectedBranchRevision: 1, expectedActiveLeafMessageId: batch.taskId } });
            await entered.promise;
            const pending = await service.getConversation(owner, id, { limit: 60 });
            expect(pending.conversation.activeLeafMessageId).toBe(batch.taskId);
            expect(pending.messages.slice(-2)).toMatchObject([{ content: "生成图片：paint" },
                { id: next.taskId, status: "streaming", parts: [{ type: "image-pending", taskId: next.taskId, position: 1 }] }]);
            const regenerate = { conversationId: id, regenerateMessageId: next.taskId, message: "" };
            await expect(service.chat.preview(owner, regenerate)).rejects.toThrow("请在图片详情中重新生成图片");
            const stream = aiEventStream(owner, controller.signal);
            finish.resolve(new Response(null, { status: 400 }));
            expect((await service.tasks.wait(owner, next.taskId)).status).toBe("failed");
            controller.abort();
            expect((await stream.text()).split(`"kind":"conversation","id":"${id}"`)).toHaveLength(3);
            const failed = await service.getConversation(owner, id, { limit: 60 });
            expect(failed.conversation.activeLeafMessageId).toBe(batch.taskId);
            await expect(service.chat.preview(owner, regenerate)).rejects.toThrow("请在图片详情中重新生成图片");
            expect(failed.messages.at(-1)).toMatchObject({ status: "failed", parts: [{ type: "image-failed", position: 1 }] });
        } finally {
            controller.abort();
            finish.resolve(new Response());
            await service.tasks.shutdown();
        }
    }));

test("共享并发额度为零时不保留空会话", () =>
    withAiTestStore(async (store) => {
        const send = vi.fn(() => new Response(null, { status: 400 }));
        const { service, payload, run } = await setup(store, send, Date.now, true);
        try {
            await service.tasks.setSharedPolicy("system", { period: "day", timeZone: "UTC", maxConcurrent: 0 }, 0, ADMIN_USER.id);
            const failed = await run(payload);
            expect(failed).toMatchObject({ status: "failed", conversationId: null, attempts: [] });
            expect(send).not.toHaveBeenCalled();
            await expect(service.getConversation(owner, failed.taskId)).rejects.toMatchObject({ statusCode: 404 });
        } finally {
            await service.tasks.shutdown();
        }
    }));

test("生图恢复不重复派发，保留已删除槽、已保存结果与未知状态", () =>
    withAiTestStore(async (store) => {
        const data = (await png("red")).toBase64();
        const second = Promise.withResolvers<void>(), resume = Promise.withResolvers<Response>();
        const third = Promise.withResolvers<void>(), finish = Promise.withResolvers<Response>();
        let calls = 0;
        const { service, payload } = await setup(store, () => {
            if (++calls === 1) return openaiImageResponse(1, data);
            if (calls === 2) {
                second.resolve();
                return resume.promise;
            }
            third.resolve();
            return finish.promise;
        });
        try {
            const task = await service.tasks.submit(owner, {
                kind: "image-generation", requestKey: "restart", payload: { ...payload, count: 4 },
            });
            await second.promise;
            const first = (await readGallery(store, owner, {})).items.find(i => i.position === 1)!;
            await store.nativeTransaction(db => deleteImage(db, owner, first.imageId, Date.now(),
                imageImpact(db, owner, first.imageId, Date.now())));
            resume.resolve(openaiImageResponse(1, data));
            await third.promise;
            await service.tasks.recover();
            await service.tasks.recover();
            expect(await service.tasks.get(owner, task.taskId)).toMatchObject({ status: "unknown" });
            const view = await service.getConversation(owner, task.conversationId!);
            expect(view.conversation).toMatchObject({ activeLeafMessageId: task.taskId, branchRevision: 1 });
            expect(view.messages.at(-1)).toMatchObject({ status: "complete", parts: [
                { type: "image-deleted", position: 1 }, { type: "image-result", position: 2 },
                { type: "image-failed", position: 3, uncertain: true }, { type: "image-failed", position: 4, uncertain: true },
            ] });
            expect(calls).toBe(3);
        } finally {
            resume.resolve(new Response(null, { status: 400 }));
            finish.resolve(new Response(null, { status: 400 }));
            await service.tasks.shutdown();
        }
    }));

test("G3: proposal is inert, direct calls preserve originals, a second-item edit branches without forwarding the chat", () =>
    withAiTestStore(async (store) => {
        const a = await png("red"),
            b = await png("green"),
            c = await png("blue");
        const requests: RequestInit[] = [];
        const { service, payload, run } = await setup(store, (_url, init) => {
            requests.push(init!);
            return requests.length === 3
                ? new Response(null, { status: 400 })
                : openaiImageResponse(
                      1,
                      (requests.length === 1
                          ? a
                          : requests.length === 2
                            ? b
                            : c
                      ).toBase64(),
                  );
        });
        try {
            expect(
                imageProposalPart("edit_image", { prompt: " x ", count: 1 }),
            ).toEqual({
                type: "image-proposal",
                prompt: "x",
                count: 1,
                edit: true,
            });
            expect(
                imageProposalPart("generate_image", {
                    prompt: "x",
                    sourceId: "hidden",
                }),
            ).toBeNull();
            expect(requests).toHaveLength(0);
            const batch = await run({ ...payload, count: 3 }, "g3");
            expect(batch.status, batch.reason ?? "").toBe("partial");
            expect(batch.attempts.map((a) => a.costMicros)).toEqual([
                null,
                null,
                null,
            ]);
            expect((await run({ ...payload, count: 3 }, "g3")).taskId).toBe(
                batch.taskId,
            );
            expect(requests).toHaveLength(3);
            const gallery = await readGallery(store, owner, {});
            expect(gallery.total).toBe(2);
            const second = gallery.items.find((i) => i.position === 2)!;
            await expect(service.chat.preview(owner, {
                conversationId: second.conversationId,
                regenerateMessageId: second.messageId,
                message: "",
            })).rejects.toThrow("请在图片详情中重新生成图片");
            const edit = {
                ...payload,
                prompt: "edit only",
                size: "auto",
                sourceId: second.imageId,
                edit: true,
                conversationId: second.conversationId,
                expectedActiveLeafMessageId: batch.taskId,
                expectedBranchRevision: 1,
            };
            expect((await run(edit)).status).toBe("succeeded");
            const form = requests[3].body as FormData;
            expect(form.get("prompt")).toBe("edit only");
            expect(form.has("size")).toBe(false);
            expect(form.has("messages")).toBe(false);
            expect(
                new Uint8Array(await (form.get("image") as File).arrayBuffer()),
            ).toEqual(b);
            await expect(run(edit)).rejects.toMatchObject({ statusCode: 409 });
            expect(requests).toHaveLength(4);
            const branch = await run({
                ...edit,
                expectedBranchRevision: 2,
                expectedActiveLeafMessageId: (
                    await readGallery(store, owner, {})
                ).items[0].messageId,
            });
            expect(branch.status).toBe("succeeded");
            expect(
                await store.nativeTransaction((db) =>
                    versions(db, owner, second.imageId, Date.now()),
                ),
            ).toHaveLength(3);
            for (const user of [SECOND_USER, ADMIN_USER]) {
                expect((await readGallery(store, user.id, {})).total).toBe(0);
                await expect(
                    store.nativeTransaction((db) =>
                        requireImage(db, user.id, second.imageId, Date.now()),
                    ),
                ).rejects.toMatchObject({ statusCode: 404 });
                expect(
                    await readAiAsset(
                        store,
                        service.aiBlobs,
                        user.id,
                        second.assetId,
                    ),
                ).toBeNull();
            }
            expect(
                (
                    await readAiAsset(
                        store,
                        service.aiBlobs,
                        owner,
                        second.assetId,
                    )
                )?.bytes,
            ).toEqual(b);
            await store.nativeTransaction((db) =>
                deleteImage(
                    db,
                    owner,
                    second.imageId,
                    Date.now(),
                    imageImpact(db, owner, second.imageId, Date.now()),
                ),
            );
            await collectAiAssets(store, service.aiBlobs);
            expect((await readGallery(store, owner, {})).total).toBe(3);
            expect(
                await readAiAsset(
                    store,
                    service.aiBlobs,
                    owner,
                    second.assetId,
                ),
            ).toBeNull();
            const first = gallery.items.find((item) => item.position === 1)!;
            const readReply = async () => (await service.getConversation(owner, first.conversationId))
                .messages.find((message) => message.id === first.messageId)!;
            expect((await readReply()).parts).toMatchObject([
                { imageId: first.imageId }, { type: "image-deleted", position: 2 }, { type: "image-failed", position: 3 },
            ]);
            await store.nativeTransaction((db) => deleteImage(
                db, owner, first.imageId, Date.now(), imageImpact(db, owner, first.imageId, Date.now()),
            ));
            expect((await readReply()).parts).toMatchObject([
                { type: "image-deleted", position: 1 }, { type: "image-deleted", position: 2 }, { type: "image-failed", position: 3 },
            ]);
            await expect(service.chat.preview(owner, {
                conversationId: first.conversationId,
                regenerateMessageId: first.messageId,
                message: "",
            })).rejects.toThrow("请在图片详情中重新生成图片");
            expect(requests).toHaveLength(5);
        } finally {
            await service.tasks.shutdown();
        }
    }));

test("图片旧默认停用时唯一候选也不能自动替换；编辑与生成独立", () =>
    withAiTestStore(async (store) => {
        const { service, payload } = await setup(store, () => {
            throw new Error("列举候选不能调用付费接口");
        });
        try {
            const [draw] = await service.listModels(owner);
            await service.providers.setPurposeDefault(owner, "imageGeneration", payload.modelPk);
            await service.providers.addManualModels(owner, draw.providerId, {
                expectedUpdatedAt: (await service.listProviders(owner)).find(row => row.id === draw.providerId)!.updatedAt,
                manualModels: [{ id: "other", imageGeneration: true, imageEditing: true }],
            });
            await service.updateModel(owner, payload.modelPk, { enabled: false });
            expect(await imageTargets(service, owner, null, false)).toMatchObject([
                { modelId: "other", preferred: false, invalidDefault: true },
            ]);
            const [edit] = await imageTargets(service, owner, null, true);
            expect(edit.invalidDefault).not.toBe(true);
            expect(edit.preferred).toBe(false);
        } finally {
            await service.tasks.shutdown();
        }
    }));

test("G3/G4: explicit Gemini reference saved before temporary cleanup remains readable only via its space holder", () =>
    withAiTestStore(async (store) => {
        const generated = await png("green");
        const thought = await png("red");
        let sent = "";
        const { service, payload, run } = await setup(store, (_url, init) => {
            sent = typeof init?.body === "string" ? init.body : "";
            return Response.json({
                candidates: [{ content: { parts: [
                    { thought: true, inlineData: { data: thought.toBase64() } },
                    { inlineData: { data: generated.toBase64() } },
                ] } }],
            });
        });
        try {
            await service.updateModel(owner, payload.modelPk, {
                imageProtocol: "gemini",
            });
            await expect(run(payload)).rejects.toMatchObject({
                statusCode: 409,
            });
            expect(sent).toBe("");
            const [target] = await imageTargets(service, owner, null, false);
            expect(target.scope).toBe("user");
            expect(target.supportsCustomSize).toBe(false);
            const task = await run({
                ...payload,
                historyEnabled: false,
                configurationId: target.configurationId,
                size: "16:9",
            });
            expect(task.status, task.reason ?? "").toBe("succeeded");
            expect(
                JSON.parse(sent).generationConfig.imageConfig.aspectRatio,
            ).toBe("16:9");
            expect((await readGallery(store, owner, {})).total).toBe(0);
            const space = await new AiSpaceService(store).create(owner, {
                name: "reference",
            });
            const image = await store.nativeTransaction((db) =>
                String(
                    db
                        .prepare("SELECT id FROM ai_images WHERE task_id=?")
                        .get(task.taskId)?.id,
                ),
            );
            const { assetId } = await store.nativeTransaction((db) =>
                requireImage(db, owner, image, Date.now()),
            );
            expect(task.attempts[0].images).toBe(1);
            expect((await readAiAsset(store, service.aiBlobs, owner, assetId))?.bytes)
                .toEqual(generated);
            const save = () =>
                saveVerifiedImageSource(
                    store,
                    service.aiBlobs,
                    owner,
                    { id: image, spaceId: space.id, title: "image" },
                    Date.now,
                );
            const ref = await service.aiBlobs.write(
                assetId,
                new Uint8Array(generated.length),
            );
            await expect(save()).rejects.toMatchObject({ statusCode: 404 });
            await service.aiBlobs.remove(ref);
            await expect(save()).rejects.toMatchObject({ statusCode: 404 });
            expect(
                await store.nativeTransaction((db) =>
                    db.prepare("SELECT 1 FROM ai_sources").get(),
                ),
            ).toBeUndefined();
            await service.aiBlobs.write(assetId, generated);
            const { versionId, sourceId, revision } = await save();
            const referenceId = [
                "source",
                space.id,
                sourceId,
                versionId,
                revision,
            ].join(":");
            const reuse = await run({
                ...payload,
                sourceId: referenceId,
                edit: true,
                spaceId: space.id,
                size: "auto",
                configurationId: target.configurationId,
            });
            expect(reuse.status).toBe("succeeded");
            expect(JSON.parse(sent).generationConfig).not.toHaveProperty("imageConfig");
            expect(JSON.parse(sent).contents[0].parts[0].inlineData.data).toBe(
                generated.toBase64(),
            );
            await service.purgeTemporaryConversation(
                owner,
                task.conversationId!,
            );
            await expect(
                store.nativeTransaction((db) =>
                    requireImage(db, owner, image, Date.now()),
                ),
            ).rejects.toMatchObject({ statusCode: 404 });
            expect(
                await readAiAsset(store, service.aiBlobs, owner, assetId),
            ).toBeNull();
            expect(
                (
                    await readAiAsset(store, service.aiBlobs, owner, assetId, {
                        kind: "source",
                        id: versionId,
                    })
                )?.bytes,
            ).toEqual(generated);
        } finally {
            await service.tasks.shutdown();
        }
    }));

test("G3: uncertain dispatch cannot replay, late cancelled image cannot publish", () =>
    withAiTestStore(async (store) => {
        const entered = Promise.withResolvers<void>(),
            finish = Promise.withResolvers<Response>();
        let calls = 0;
        const { service, payload, run } = await setup(store, () => {
            if (++calls === 1) throw new Error("lost");
            entered.resolve();
            return finish.promise;
        });
        try {
            const lost = await run(payload, "lost");
            expect(lost.status).toBe("unknown");
            expect((await service.getConversation(owner, lost.conversationId!)).messages.at(-1))
                .toMatchObject({ parts: [{ type: "image-failed", uncertain: true }] });
            expect((await run(payload, "lost")).status).toBe("unknown");
            expect(calls).toBe(1);
            const task = await service.tasks.submit(owner, {
                kind: "image-generation",
                requestKey: "next",
                payload,
            });
            await entered.promise;
            await service.tasks.cancel(owner, task.taskId);
            finish.resolve(
                openaiImageResponse(1, (await png("orange")).toBase64()),
            );
            expect((await service.tasks.wait(owner, task.taskId)).status).toBe(
                "cancelled",
            );
            expect((await readGallery(store, owner, {})).total).toBe(0);
        } finally {
            finish.resolve(new Response());
            await service.tasks.shutdown();
        }
    }));

test("全失败请求只在本人原范围恢复一张草稿，不派发", () =>
    withAiTestStore(async (store) => {
        let now = Date.now();
        const upstream = vi.fn(() => new Response(null, { status: 400 }));
        const { service, payload, run } = await setup(store, upstream, () => now);
        const task = await run({ ...payload, items: [{ size: "300x500", prompt: "手机" }, { size: "16:9" }] });
        const originalScope = { ...payload, conversationId: task.conversationId };
        const recover = (user = owner, scope = originalScope) => service.tasks.originalImage(user, task.taskId, scope);
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        registerTaskRoutes(routes, { store } as AppDeps, service);
        routes.mount(app, [async (c, next) => {
            c.set("user", TEST_USER);
            await next();
        }]);
        const response = await app.request("/api/ai/tasks/" + task.taskId + "/image-draft", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ conversationId: task.conversationId, spaceId: null, historyEnabled: true,
                expectedBranchRevision: 0, expectedRevision: 0, expectedActiveLeafMessageId: null }),
        });
        expect(response.headers.get("Cache-Control")).toContain("no-store");
        const draft = { count: 1, prompt: "手机", edit: false, modelPk: payload.modelPk, sourceId: null, size: "300x500" };
        expect(await response.json()).toMatchObject({ status: true, data: draft });
        expect(await recover()).toEqual(draft);
        for (const user of [SECOND_USER.id, ADMIN_USER.id])
            await expect(recover(user)).rejects.toMatchObject({ statusCode: 404 });
        await expect(recover(owner, payload)).rejects.toMatchObject({ statusCode: 404 });
        await expect(recover(owner, { ...originalScope, spaceId: "elsewhere" })).rejects.toMatchObject({ statusCode: 404 });
        await expect(recover(owner, { ...originalScope, expectedActiveLeafMessageId: "other" })).rejects.toMatchObject({ statusCode: 404 });
        now = task.expiresAt!;
        await expect(recover()).rejects.toMatchObject({ statusCode: 404 });
        expect(upstream).toHaveBeenCalledTimes(2);
    }));

test("G3: temporary unknown, rejected and queued cancelled prompts expire with their leases", () =>
    withAiTestStore(async (store) => {
        let clock = Date.now();
        let calls = 0;
        const entered = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<Response>();
        const { service, payload, run } = await setup(
            store,
            () => {
                if (++calls === 1) throw new Error("lost");
                if (calls === 2) return new Response(null, { status: 400 });
                entered.resolve();
                return finish.promise;
            },
            () => clock,
        );
        const tasks = service.tasks;
        try {
            const limits = (await tasks.usage(owner)).limits;
            await tasks.setLimits(`user:${owner}`, { ...limits, maxConcurrent: 1 }, 0);
            const temporary = { ...payload, historyEnabled: false };
            const unknown = await run(temporary);
            expect(unknown.status).toBe("unknown");
            const failed = await run(temporary);
            expect(failed.status).toBe("failed");
            const scope = { ...temporary, conversationId: failed.conversationId };
            expect(await tasks.originalImage(owner, failed.taskId, scope)).toMatchObject({ count: 1, prompt: "paint" });
            await expect(tasks.originalImage(owner, failed.taskId, temporary)).rejects.toMatchObject({ statusCode: 404 });
            await expect(tasks.originalImage(owner, unknown.taskId, { ...temporary, conversationId: unknown.conversationId }))
                .rejects.toMatchObject({ statusCode: 404 });
            const blocker = run(payload);
            await entered.promise;
            const queued = await tasks.submit(owner, {
                kind: "image-generation",
                requestKey: "queued",
                payload: temporary,
            });
            expect((await tasks.cancel(owner, queued.taskId)).status).toBe("cancelled");
            const stale = await tasks.submit(owner, { kind: "image-generation", requestKey: "claim", payload });
            expect(stale.conversationId).toBe(stale.taskId);
            await service.updateModel(owner, payload.modelPk, { enabled: false });
            finish.resolve(new Response(null, { status: 400 }));
            await blocker;
            expect(await tasks.wait(owner, stale.taskId)).toMatchObject({ status: "failed", conversationId: null, attempts: [] });
            await expect(service.getConversation(owner, stale.taskId)).rejects.toMatchObject({ statusCode: 404 });
            expect(calls).toBe(3);
            const ids = [unknown, failed].map((task) => task.taskId);
            await store.nativeTransaction((db) => {
                expect(db.prepare("SELECT 1 FROM ai_conversations WHERE id=?").get(queued.taskId)).toBeUndefined();
                expect(db.prepare("SELECT payload_json FROM ai_tasks WHERE id=?").get(queued.taskId)?.payload_json)
                    .not.toContain("paint");
                for (const id of ids)
                    expect(db.prepare(`SELECT l.expires_at FROM ai_tasks t
                        JOIN ai_temporary_leases l ON l.conversation_id=t.conversation_id
                        WHERE t.id=? AND l.user_id=?`).get(id, owner)?.expires_at)
                        .toBe(clock + TEMP_LEASE_TTL_MS);
            });
            clock += TEMP_LEASE_TTL_MS + 1;
            await expect(tasks.originalImage(owner, failed.taskId, scope)).rejects.toMatchObject({ statusCode: 404 });
            expect(await service.purgeExpiredTemporaryConversations()).toBe(2);
            await store.nativeTransaction((db) => {
                for (const id of ids)
                    expect(db.prepare("SELECT payload_json,conversation_id FROM ai_tasks WHERE id=?").get(id))
                        .toMatchObject({ payload_json: null, conversation_id: null });
                expect(db.prepare("SELECT status FROM ai_task_attempts WHERE task_id=?").get(unknown.taskId)?.status).toBe("unknown");
            });
        } finally {
            finish.resolve(new Response());
            await tasks.shutdown();
        }
    }));

test("G3: disabling the model keeps stop available and advances only already persisted results", () =>
    withAiTestStore(async (store) => {
        const entered = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<Response>();
        const original = (await png("orange")).toBase64();
        let calls = 0;
        const { service, payload, run } = await setup(store, () => {
            if (++calls < 3) return openaiImageResponse(1, original);
            entered.resolve();
            return finish.promise;
        });
        try {
            const prior = await run(payload);
            const task = await service.tasks.submit(owner, {
                kind: "image-generation",
                requestKey: "stop",
                payload: {
                    ...payload,
                    count: 3,
                    conversationId: prior.conversationId,
                    expectedActiveLeafMessageId: prior.taskId,
                    expectedBranchRevision: 1,
                },
            });
            await entered.promise;
            await service.updateModel(owner, payload.modelPk, { enabled: false });
            expect((await service.tasks.get(owner, task.taskId)).status).toBe("running");
            await service.tasks.cancel(owner, task.taskId);
            finish.resolve(openaiImageResponse(1, original));
            expect((await service.tasks.wait(owner, task.taskId)).status).toBe("cancelled");
            expect(calls).toBe(3);
            expect((await readGallery(store, owner, {})).total).toBe(2);
            const { conversation } = await service.getConversation(
                owner,
                prior.conversationId!,
            );
            expect(conversation).toMatchObject({
                activeLeafMessageId: task.taskId,
                branchRevision: 2,
            });
        } finally {
            finish.resolve(new Response());
            await service.tasks.shutdown();
        }
    }));

test("G3/G4: releasing the lease during original verification prevents the new hold", () =>
    withAiTestStore(async (store) => {
        const original = (await png("red")).toBase64();
        const { service, payload, run } = await setup(store, () =>
            openaiImageResponse(1, original),
        );
        try {
            const task = await run({ ...payload, historyEnabled: false });
            const space = await new AiSpaceService(store).create(owner, {
                name: "reference",
            });
            const id = await store.nativeTransaction((db) =>
                String(db.prepare("SELECT id FROM ai_images WHERE task_id=?")
                    .get(task.taskId)?.id),
            );
            const blobs = service.aiBlobs;
            const read = blobs.readBytes.bind(blobs);
            vi.spyOn(blobs, "readBytes").mockImplementationOnce(async (ref) => {
                const bytes = await read(ref);
                await service.purgeTemporaryConversation(owner, task.conversationId!);
                return bytes;
            });
            await expect(
                saveVerifiedImageSource(
                    store,
                    blobs,
                    owner,
                    { id, spaceId: space.id, title: "reference" },
                    Date.now,
                ),
            ).rejects.toMatchObject({ statusCode: 404 });
            expect(
                await store.nativeTransaction((db) =>
                    db.prepare("SELECT 1 FROM ai_sources").get(),
                ),
            ).toBeUndefined();
        } finally {
            await service.tasks.shutdown();
        }
    }));

test("G3: a signed image link is fetched once without provider credentials and never stored in history", () =>
    withAiTestStore(async (store) => {
        const pngBytes = await png("purple");
        const url = "https://images.example/one.png?token=expires";
        let downloads = 0;
        let forwarded = false;
        const { service, payload, run } = await setup(store, (target, init) => {
            if (target === url) {
                downloads++;
                forwarded = new Headers(init?.headers).has("authorization");
                return downloads === 1
                    ? new Response(pngBytes, {
                          headers: { "content-type": "image/png" },
                      })
                    : new Response(null, { status: 403 });
            }
            return Response.json({ data: [{ url }] });
        });
        try {
            const result = await run(payload);
            expect(result.status, result.reason ?? "").toBe("succeeded");
            const conversation = await service.getConversation(
                owner,
                result.conversationId!,
            );
            expect(JSON.stringify(conversation)).not.toContain("expires");
            const part = conversation.messages
                .at(-1)
                ?.parts?.find((p) => p.type === "image-result");
            if (part?.type !== "image-result") throw new Error("原图消息丢失");
            expect(
                (await readAiAsset(store, service.aiBlobs, owner, part.assetId))
                    ?.bytes,
            ).toEqual(pngBytes);
            expect(downloads).toBe(1);
            expect(forwarded).toBe(false);
        } finally {
            await service.tasks.shutdown();
        }
    }));

test.each([
    [202, { task_id: "async-1" }],
    [202, { id: "async-1" }],
    [200, { id: "async-1" }],
    [200, { data: [{ id: "async-1" }] }],
    [200, { data: [{ task_id: "rejected", status: "failed" }, { job_id: "async-1" }] }],
    [200, { data: [{ job_id: "async-1" }, { task_id: "rejected", status: "failed" }] }],
    [200, { candidates: [{ status: "failed", taskId: "rejected" }, { jobId: "async-1" }] }],
    [202, { task_id: "async-1", data: [{ url: "https://example.com/result" }] }],
    [200, { task_id: "async-1", url: "https://example.com/tasks/async-1" }],
    [200, { task_id: "async-1", data: [{ b64_json: "AA==" }] }],
    [200, { status: "failed", data: [{ task_id: "async-1", status: "processing" }] }],
    [200, { data: [{ status: "processing", id: "async-1", b64_json: "AA==" }] }],
    [200, { status: "success", data: [{ id: "async-1", status: "processing" }] }],
    [200, { data: [{ url: "https://example.com/result" }, { jobId: "async-1" }] }],
    [200, { candidates: [{ content: { parts: [{ queued: true, id: "async-1" }] } }] }],
    [200, { candidates: [{ state: "running", id: "async-1" }] }],
    [200, { status: "queued", task_id: "async-1" }],
    [200, { data: { state: "processing", id: "async-1" } }],
    [200, { status: "success", id: "wrapper", data: { status: "processing", id: "async-1" } }],
    [200, { data: { accepted: true, id: "async-1" } }],
    [200, { data: { queued: true, id: "async-1" } }],
] as const)("%i async receipt %j stops the batch and prevents replay", (status, body) =>
    withAiTestStore(async (store) => {
        let sent = 0;
        const { run, payload } = await setup(store, () => {
            sent++;
            return Response.json(body, { status, headers: { "x-request-id": "http-1" } });
        });
        const request = { ...payload, count: 2 };
        const result = await run(request, "accepted");
        expect(result.status).toBe("unknown");
        expect(result.attempts[0]).toMatchObject({ status: "unknown", upstreamId: "async-1" });
        expect((await run(request, "accepted")).taskId).toBe(result.taskId);
        expect(sent).toBe(1);
    }));

test.each([
    { status: "failed", data: { task_id: "declined" } },
    { id: "declined", promptFeedback: { blockReason: "SAFETY" } },
    { responseId: "declined", candidates: [{ finishReason: "IMAGE_SAFETY" }] },
    { status: "failed", task_id: "declined" },
    { task_id: "declined", data: [{ state: "rejected" }] },
])("an explicit failure settles the job across envelope levels: %j", (body) =>
    withAiTestStore(async (store) => {
        const { run, payload } = await setup(store, () => Response.json({
            ...body, usage: { input_tokens: 18, output_tokens: 7 },
        }));
        const result = await run(payload);
        expect(result.status).toBe("failed");
        expect(result.attempts[0]).toMatchObject({
            status: "settled", images: 0, upstreamId: "declined", inputTokens: 18, outputTokens: 7,
        });
    }));

test.each(["first", "last", "gemini"])("a rejected sibling (%s) neither consumes an image nor skips the next position", (order) =>
    withAiTestStore(async (store) => {
        const bytes = (await png("purple")).toBase64();
        const picture = { b64_json: bytes };
        const failed = { task_id: "rejected", status: "failed", ...(order === "last" ? {} : picture) };
        let calls = 0;
        const { run, payload } = await setup(store, () => {
            if (++calls > 1) return openaiImageResponse(1, bytes);
            if (order === "gemini") {
                const content = { parts: [{ inlineData: { data: bytes } }] };
                return Response.json({ candidates: [{ ...failed, content }, { content }] });
            }
            return Response.json({ data: order === "first" ? [failed, picture] : [picture, failed] });
        });
        const result = await run({ ...payload, count: 2 });
        expect(result.status).toBe("succeeded");
        expect(result.attempts.map((attempt) => attempt.images)).toEqual([1, 1]);
        expect(result.attempts[0].upstreamId).not.toBe("rejected");
        expect(calls).toBe(2);
        expect((await readGallery(store, owner, {})).items.map((item) => item.position).sort((a, b) => a - b)).toEqual([1, 2]);
    }));

test.each([
    { id: "job-1" },
    { task_id: "A", status: "failed", data: [{ task_id: "B", b64_json: "AA==" }] },
    { taskId: "A", state: "blocked", candidates: [{ jobId: "B", content: { parts: [{ inlineData: { data: "AA==" } }] } }] },
    { data: [{ b64_json: "AA==" }] },
    { data: [] },
])("unverified image output retains the last available slot: %j", (body) =>
    withAiTestStore(async (store) => {
        let calls = 0;
        const { service, run, payload } = await setup(store, () => {
            calls++;
            return Response.json(body);
        });
        const scope = "user:" + owner;
        const { limits, revision } = await service.tasks.limits(scope);
        await service.tasks.setLimits(scope, { ...limits, maxImages: 1 }, revision);
        const request = { ...payload, count: 2 };
        const result = await run(request, "unverified");
        expect(result.status).toBe("unknown");
        if (body.task_id || body.taskId)
            expect(result.attempts[0]).toMatchObject({ status: "unknown", upstreamId: "B" });
        expect((await run(request, "unverified")).taskId).toBe(result.taskId);
        expect(await service.tasks.usage(owner)).toMatchObject({ pendingImages: 1, images: 0 });
        expect((await readGallery(store, owner, {})).total).toBe(0);
        expect(calls).toBe(1);
    }));

test("only verified outputs count when an unsolicited batch includes corrupt images", () =>
    withAiTestStore(async (store) => {
        const good = { b64_json: (await png("purple")).toBase64() };
        const bad = { b64_json: "AA==" };
        let calls = 0;
        const { run, payload } = await setup(store, () => {
            calls++;
            return Response.json({ data: [bad, good, good, bad] });
        });
        const result = await run({ ...payload, count: 2 });
        expect(result.status).toBe("partial");
        expect(result.attempts[0]).toMatchObject({ status: "settled", images: 2 });
        expect((await readGallery(store, owner, {})).total).toBe(1);
        expect(calls).toBe(1);
    }));

test("a sibling job is not resolved by the first valid image", () =>
    withAiTestStore(async (store) => {
        const bytes = await png("purple");
        const { run, payload } = await setup(store, () => Response.json({
            data: [{ b64_json: bytes.toBase64() }, { job_id: "extra" }],
        }));
        const result = await run(payload);
        expect(result.status).toBe("unknown");
        expect(result.attempts[0].upstreamId).toBe("extra");
        expect((await readGallery(store, owner, {})).total).toBe(0);
    }));

test("a completed image with a task identifier remains usable", () =>
    withAiTestStore(async (store) => {
        const bytes = await png("purple");
        const { run, payload } = await setup(store, () => Response.json({
            task_id: "finished", status: "completed", data: [{ b64_json: Buffer.from(bytes).toString("base64") }],
        }));
        expect((await run({ ...payload, count: 1 }, "completed")).status).toBe("succeeded");
    }));

test("reference uploads gate the actual space before staging and recheck before writing", () =>
    withAiTestStore(async (store) => {
        const { payload } = await setup(store, () => null);
        const service = new AiService({ store, aiBlobs: new AiBlobStore(":memory:"), encryptionKey: TEST_KEY });
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        registerImageStudioRoutes(routes, {
            store, origin: "http://localhost:8000", auth: {} as AppDeps["auth"],
        }, service);
        routes.mount(app, [async (c, next) => {
            c.set("user", TEST_USER);
            await next();
        }]);
        const { id: spaceId } = await new AiSpaceService(store).create(owner, { name: "Private" });
        const conversationId = crypto.randomUUID();
        await store.nativeTransaction((db) =>
            createImageConversation(db, owner, conversationId, { ...payload, spaceId }, Date.now()),
        );
        const bytes = await png("red");
        const upload = async (scope: Partial<ImageRequest>, expected: string | null = owner) => {
            const form = new FormData();
            form.set("payload", JSON.stringify({ ...payload, ...scope, edit: true, sourceId: "upload" }));
            form.set("confirmed", "true");
            form.set("file", new File([bytes], "image.png", { type: "image/png" }));
            return (await app.request("/api/ai/images/references", {
                method: "POST", body: form,
                headers: expected ? { "X-Expected-User-Id": expected } : {},
            })).status;
        };
        const originalWrite = service.aiBlobs.write.bind(service.aiBlobs);
        const stage = vi.spyOn(service.aiBlobs, "write");
        try {
            const other = await new AiSpaceService(store).create(SECOND_USER.id, { name: "Other" });
            expect(await upload({ spaceId: other.id })).toBe(404);
            expect(await upload({ conversationId })).toBe(409);
            expect(await upload({}, SECOND_USER.id)).toBe(401);
            expect(await upload({}, null)).toBe(401);
            expect(stage).not.toHaveBeenCalled();
            stage.mockImplementationOnce(async (...args) => {
                await store.nativeTransaction(db =>
                    db.prepare("UPDATE ai_spaces SET deleted_at=1 WHERE id=?").run(spaceId),
                );
                return originalWrite(...args);
            });
            expect(await upload({ spaceId })).toBe(404);
            expect(stage).toHaveBeenCalledOnce();
            await store.nativeTransaction((db) => {
                expect(db.prepare("SELECT count(*) AS n FROM ai_conversations").get()?.n).toBe(1);
                expect(db.prepare("SELECT count(*) AS n FROM ai_asset_holds").get()?.n).toBe(0);
            });
        } finally {
            stage.mockRestore();
        }
    }));

test("参考图上传完整校验模型归属、可见性、启用状态、编辑能力、配置版本与共享审批，并在失败时零落盘零空对话", () =>
    withAiTestStore(async (store) => {
        const service = new AiService({
            store,
            aiBlobs: new AiBlobStore(":memory:"),
            encryptionKey: TEST_KEY,
            fetchFn: createOpenAIMockFetch({ models: ["draw"] }),
        });
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        registerImageStudioRoutes(routes, {
            store, origin: "http://localhost:8000", auth: {} as AppDeps["auth"],
        }, service);
        routes.mount(app, [async (c, next) => {
            c.set("user", TEST_USER);
            await next();
        }]);

        const bytes = await png("green");
        const upload = async (payload: Partial<ImageRequest>) => {
            const form = new FormData();
            form.set("payload", JSON.stringify({
                conversationId: null,
                spaceId: null,
                expectedBranchRevision: 0,
                expectedRevision: 0,
                historyEnabled: true,
                expectedActiveLeafMessageId: null,
                prompt: "edit",
                edit: true,
                sourceId: "upload",
                size: "1024x1024",
                count: 1,
                ...payload,
            }));
            form.set("confirmed", "true");
            form.set("file", new File([bytes], "ref.png", { type: "image/png" }));
            return (await app.request("/api/ai/images/references", {
                method: "POST",
                body: form,
                headers: { "X-Expected-User-Id": owner },
            })).status;
        };

        const assertClean = async () => {
            await store.nativeTransaction((db) => {
                expect(db.prepare("SELECT count(*) AS n FROM ai_conversations").get()?.n).toBe(0);
                expect(db.prepare("SELECT count(*) AS n FROM ai_blobs").get()?.n).toBe(0);
                expect(db.prepare("SELECT count(*) AS n FROM ai_asset_holds").get()?.n).toBe(0);
            });
        };

        // 1. 他人私有模型
        const otherProvider = await createTestProvider(service, SECOND_USER.id, { scope: "user" });
        const [otherModel] = await service.refreshProviderModels(SECOND_USER.id, otherProvider.id, false);
        await service.updateModel(SECOND_USER.id, otherModel.id, {
            supportsText: false, supportsTools: false, supportsVision: false,
            supportsImageGeneration: true, supportsImageEditing: true,
        }, false);
        const [otherTarget] = await imageTargets(service, SECOND_USER.id, null, true);

        // 2. 当前用户个人模型（可编辑）与不可编辑模型
        const ownProvider = await createTestProvider(service, owner, { scope: "user" });
        const [ownModel] = await service.refreshProviderModels(owner, ownProvider.id, false);
        await service.updateModel(owner, ownModel.id, {
            supportsText: false, supportsTools: false, supportsVision: false,
            supportsImageGeneration: true, supportsImageEditing: true,
        }, false);
        const [ownTarget] = await imageTargets(service, owner, null, true);

        // 3. 共享服务商模型（待审批）
        const sharedProvider = await createTestProvider(service, ADMIN_USER.id, { scope: "system" });
        const [sharedModel] = await service.refreshProviderModels(ADMIN_USER.id, sharedProvider.id, true);
        await service.updateModel(ADMIN_USER.id, sharedModel.id, {
            supportsText: false, supportsTools: false, supportsVision: false,
            supportsImageGeneration: true, supportsImageEditing: true,
            visibleToUsers: true,
        }, true);
        const [sharedAdminTarget] = await imageTargets(service, ADMIN_USER.id, null, true);
        await store.nativeTransaction((db) => {
            db.prepare("UPDATE ai_models SET visible_to_users=0 WHERE id=?").run(sharedModel.id);
            db.prepare("UPDATE ai_providers SET shared_usage_pending=1 WHERE id=?").run(sharedProvider.id);
        });

        const originalWrite = service.aiBlobs.write.bind(service.aiBlobs);
        const writtenRefs: string[] = [];
        const stage = vi.spyOn(service.aiBlobs, "write").mockImplementation(async (...args) => {
            const ref = await originalWrite(...args);
            writtenRefs.push(ref);
            return ref;
        });

        try {
            // 不存在模型 -> 404
            expect(await upload({ modelPk: "nonexistent", configurationId: ownTarget.configurationId })).toBe(404);
            // 他人私有模型 -> 404
            expect(await upload({ modelPk: otherModel.id, configurationId: otherTarget.configurationId })).toBe(404);
            // 待审批共享服务商上的隐藏模型 -> 404（不泄露 403）
            expect(await upload({ modelPk: sharedModel.id, configurationId: sharedAdminTarget.configurationId })).toBe(404);
            // 开放可见但共享审批待确认 -> 403
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_models SET visible_to_users=1 WHERE id=?").run(sharedModel.id);
            });
            expect(await upload({ modelPk: sharedModel.id, configurationId: sharedAdminTarget.configurationId })).toBe(403);
            // 禁用服务商 / 禁用模型 -> 404
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_providers SET enabled=0 WHERE id=?").run(ownProvider.id);
            });
            expect(await upload({ modelPk: ownModel.id, configurationId: ownTarget.configurationId })).toBe(404);
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_providers SET enabled=1 WHERE id=?").run(ownProvider.id);
                db.prepare("UPDATE ai_models SET enabled=0 WHERE id=?").run(ownModel.id);
            });
            expect(await upload({ modelPk: ownModel.id, configurationId: ownTarget.configurationId })).toBe(404);
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_models SET enabled=1 WHERE id=?").run(ownModel.id);
            });
            // 配置版本变化 -> 409
            expect(await upload({ modelPk: ownModel.id, configurationId: "stale-config-id" })).toBe(409);
            // 缺少图片编辑能力 -> 400
            await service.updateModel(owner, ownModel.id, { supportsImageEditing: false }, false);
            const [genOnlyTarget] = await imageTargets(service, owner, null, false);
            expect(await upload({ modelPk: ownModel.id, configurationId: genOnlyTarget.configurationId })).toBe(400);
            await service.updateModel(owner, ownModel.id, { supportsImageEditing: true }, false);
            const [freshOwnTarget] = await imageTargets(service, owner, null, true);

            // 以上前置拦截均未触发文件暂存
            expect(stage).not.toHaveBeenCalled();
            await assertClean();

            // TOCTOU 1: 写入期间隐藏模型 -> 404，暂存文件被清理
            stage.mockImplementationOnce(async (...args) => {
                const ref = await originalWrite(...args);
                writtenRefs.push(ref);
                await store.nativeTransaction((db) => {
                    db.prepare("UPDATE ai_models SET visible_to_users=0 WHERE id=?").run(ownModel.id);
                });
                return ref;
            });
            expect(await upload({ modelPk: ownModel.id, configurationId: freshOwnTarget.configurationId })).toBe(404);
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_models SET visible_to_users=1 WHERE id=?").run(ownModel.id);
            });

            // TOCTOU 2: 写入期间配置变更 -> 409，暂存文件被清理
            stage.mockImplementationOnce(async (...args) => {
                const ref = await originalWrite(...args);
                writtenRefs.push(ref);
                await store.nativeTransaction((db) => {
                    db.prepare("UPDATE ai_models SET metadata_json='{}' WHERE id=?").run(ownModel.id);
                });
                return ref;
            });
            expect(await upload({ modelPk: ownModel.id, configurationId: freshOwnTarget.configurationId })).toBe(409);

            // TOCTOU 3: 写入期间共享服务商变为待审批 -> 403，暂存文件被清理
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_providers SET shared_usage_pending=0 WHERE id=?").run(sharedProvider.id);
            });
            stage.mockImplementationOnce(async (...args) => {
                const ref = await originalWrite(...args);
                writtenRefs.push(ref);
                await store.nativeTransaction((db) => {
                    db.prepare("UPDATE ai_providers SET shared_usage_pending=1 WHERE id=?").run(sharedProvider.id);
                });
                return ref;
            });
            expect(await upload({ modelPk: sharedModel.id, configurationId: sharedAdminTarget.configurationId })).toBe(403);

            expect(stage).toHaveBeenCalledTimes(3);
            await assertClean();
            for (const ref of writtenRefs) {
                expect(await service.aiBlobs.readBytes(ref)).toBeNull();
            }
        } finally {
            stage.mockRestore();
        }
    }));

test("finishImageTurn 在回执冲突时标记 uncertain，跨分支失败生图不泄露到较新分支", async () => {
    await withAiTestStore(async (store) => {
        const { service } = await setup(store, () =>
            new Response(JSON.stringify({ error: { message: "bad" } }), { status: 400 }),
        );
        const now = Date.now();
        const convId = "conv-branch-leak";
        await store.nativeTransaction((db) => {
            db.prepare(
                `INSERT INTO ai_conversations(id,user_id,title,history_enabled,active_leaf_message_id,branch_revision,created_at,updated_at)
                 VALUES(?,?,?,1,'b2',2,?,?)`,
            ).run(convId, owner, "分支", now, now);
            db.prepare(`INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,created_at,status) VALUES(?,?,?,?,?,?,?,?)`)
                .run("root", convId, null, "user", "问题", "问题", now, "complete");
            db.prepare(`INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,created_at,status) VALUES(?,?,?,?,?,?,?,?)`)
                .run("b1", convId, "root", "assistant", "旧分支", "旧分支", now + 1, "complete");
            db.prepare(`INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,created_at,status) VALUES(?,?,?,?,?,?,?,?)`)
                .run("b2", convId, "root", "assistant", "新分支", "新分支", now + 2, "complete");
            db.prepare(`INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,created_at,status) VALUES(?,?,?,?,?,?,?,?)`)
                .run("b1-img-q", convId, "b1", "user", "生成图片：旧", "生成图片：旧", now + 3, "complete");
            db.prepare(
                `INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,parts_json,created_at,task_id,status)
                 VALUES(?,?,?,'assistant','', '', ?, ?, ?, 'streaming')`,
            ).run(
                "t-conflict",
                convId,
                "b1-img-q",
                JSON.stringify([{ type: "image-pending", taskId: "t-conflict", position: 1, size: "1:1", prompt: "旧" }]),
                now + 4,
                "t-conflict",
            );
            db.prepare(
                `INSERT INTO ai_tasks(id,user_id,conversation_id,key_hash,kind,status,target_json,budget_json,provider_id,model_id,confirmed,seq,generation,created_at,updated_at)
                 VALUES(?,?,?,'kh','image-generation','running','{}','{}','p','m',0,1,1,?,?)`,
            ).run("t-conflict", owner, convId, now, now);
            db.prepare(
                `INSERT INTO ai_task_attempts(id,task_id,user_id,ordinal,provider_id,model_id,billing_scope,reserved_tokens,status,currency,images,purpose,receipt_conflict,prepared_at)
                 VALUES('att-1','t-conflict',?,1,'p','m','personal',0,'settled','USD',1,'imageGeneration',1,?)`,
            ).run(owner, now);
            finishImageTurn(
                db,
                { taskId: "t-conflict", userId: owner },
                {
                    conversationId: convId, prompt: "旧", size: "1:1", count: 1, edit: false,
                    modelPk: "m", configurationId: "c", spaceId: null, historyEnabled: true,
                    expectedRevision: 0, expectedBranchRevision: 2, expectedActiveLeafMessageId: "b2", sourceId: null,
                },
                now + 5,
                "commit",
            );
            const parts = JSON.parse(String(db.prepare("SELECT parts_json FROM ai_messages WHERE id='t-conflict'").get()?.parts_json));
            expect(parts[0].uncertain).toBe(true);
        });
        const view = await service.getConversation(owner, convId, { limit: 2 });
        expect(view.messages.find((m) => m.id === "t-conflict")?.unloaded).toBe(true);
    });
});

test("shared_usage_pending 共享图片模型从 imageTargets 过滤且参考图上传直接 403 不留孤儿记录", () =>
    withAiTestStore(async (store) => {
        const service = new AiService({
            store,
            aiBlobs: new AiBlobStore(":memory:"),
            encryptionKey: TEST_KEY,
            fetchFn: createOpenAIMockFetch({ models: ["draw"] }),
        });
        try {
            const adminProvider = await service.createProvider(
                owner,
                {
                    name: "PendingImages",
                    baseUrl: "https://images.example/v1",
                    apiKey: "img-key",
                    scope: "system",
                    protocol: "openai-compatible",
                },
                true,
            );
            const [initialImgModel] = await service.listModels(owner, adminProvider.id, true);
            const imgModel = await service.updateModel(
                owner,
                initialImgModel.id,
                { visibleToUsers: true, supportsImageGeneration: true, supportsImageEditing: true, imageProtocol: "openai" },
                true,
            );
            await store.nativeTransaction((db) =>
                db.prepare("UPDATE ai_providers SET shared_usage_pending=1 WHERE id=?").run(adminProvider.id),
            );
            expect(
                (await imageTargets(service, owner, null, true)).some((t) => t.modelPk === imgModel.id),
            ).toBe(false);
            expect(
                (await imageTargets(service, owner, null, false)).some((t) => t.modelPk === imgModel.id),
            ).toBe(false);

            const app = new Hono<AppEnv>();
            app.use("*", responseMiddleware);
            const routes = new Routes<AppEnv>();
            registerImageStudioRoutes(routes, {
                store, origin: "http://localhost:8000", auth: {} as AppDeps["auth"],
            }, service);
            routes.mount(app, [async (c, next) => {
                c.set("user", TEST_USER);
                await next();
            }]);
            const bytes = await png("red");
            const form = new FormData();
            form.set(
                "payload",
                JSON.stringify({
                    conversationId: null,
                    spaceId: null,
                    expectedBranchRevision: 0,
                    expectedRevision: 0,
                    historyEnabled: true,
                    expectedActiveLeafMessageId: null,
                    prompt: "paint",
                    size: "1024x1024",
                    count: 1,
                    modelPk: imgModel.id,
                    configurationId: imgModel.configurationId,
                    edit: true,
                    sourceId: "upload",
                }),
            );
            form.set("confirmed", "true");
            form.set("file", new File([bytes], "image.png", { type: "image/png" }));
            const stage = vi.spyOn(service.aiBlobs, "write");
            try {
                const res = await app.request("/api/ai/images/references", {
                    method: "POST",
                    body: form,
                    headers: { "X-Expected-User-Id": owner },
                });
                expect(res.status).toBe(403);
                expect(stage).not.toHaveBeenCalled();
                await store.nativeTransaction((db) => {
                    expect(db.prepare("SELECT count(*) AS n FROM ai_conversations").get()?.n).toBe(0);
                    expect(db.prepare("SELECT count(*) AS n FROM ai_asset_holds").get()?.n).toBe(0);
                });
            } finally {
                stage.mockRestore();
            }
        } finally {
            await service.tasks.shutdown();
        }
    }));
