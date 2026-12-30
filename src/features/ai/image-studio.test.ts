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
import { createImageConversation } from "./image-store.ts";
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
    const provider = await createTestProvider(service);
    const [model] = await service.refreshProviderModels(owner, provider.id);
    await service.updateModel(owner, model.id, {
        supportsText: false,
        supportsTools: false,
        supportsVision: false,
        supportsImageGeneration: true,
        supportsImageEditing: true,
    });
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
            confirmUnknownCost: true,
        });
        return service.tasks.wait(owner, task.taskId);
    };
    return { service, payload, run };
}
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
                sourceId: second.imageId,
                edit: true,
                conversationId: second.conversationId,

            };
            expect((await run(edit)).status).toBe("succeeded");
            const form = requests[3].body as FormData;
            expect(form.get("prompt")).toBe("edit only");
            expect(form.has("messages")).toBe(false);
            expect(
                new Uint8Array(await (form.get("image") as File).arrayBuffer()),
            ).toEqual(b);
            await expect(run(edit)).rejects.toMatchObject({ statusCode: 409 });
            expect(requests).toHaveLength(4);
            const branch = await run({
                ...edit,
                expectedBranchRevision: 1,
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
            expect((await readReply()).parts).toEqual([expect.objectContaining({ imageId: first.imageId })]);
            await store.nativeTransaction((db) => deleteImage(
                db, owner, first.imageId, Date.now(), imageImpact(db, owner, first.imageId, Date.now()),
            ));
            expect((await readReply()).parts).toEqual([{ type: "image-deleted" }]);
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
                size: "1:1",
                configurationId: target.configurationId,
            });
            expect(reuse.status).toBe("succeeded");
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
            expect((await run(payload, "lost")).status).toBe("unknown");
            expect((await run(payload, "lost")).status).toBe("unknown");
            expect(calls).toBe(1);
            const task = await service.tasks.submit(owner, {
                kind: "image-generation",
                requestKey: "next",
                confirmUnknownCost: true,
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

test("全失败请求只在本人原范围恢复一张草稿，不派发、不复用确认", () =>
    withAiTestStore(async (store) => {
        let now = Date.now();
        const upstream = vi.fn(() => new Response(null, { status: 400 }));
        const { service, payload, run } = await setup(store, upstream, () => now);
        const task = await run({ ...payload, count: 2 });
        const recover = (user = owner, scope = payload) => service.tasks.originalImage(user, task.taskId, scope);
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
            body: JSON.stringify({ conversationId: null, spaceId: null, historyEnabled: true,
                expectedBranchRevision: 0, expectedRevision: 0, expectedActiveLeafMessageId: null }),
        });
        expect(response.headers.get("Cache-Control")).toContain("no-store");
        expect(await response.json()).toMatchObject({ status: true, data: { count: 1, prompt: "paint", edit: false,
            modelPk: payload.modelPk, sourceId: null, size: payload.size } });
        expect(await recover()).toEqual({ count: 1, prompt: "paint", edit: false, modelPk: payload.modelPk,
            sourceId: null, size: payload.size });
        for (const user of [SECOND_USER.id, ADMIN_USER.id])
            await expect(recover(user)).rejects.toMatchObject({ statusCode: 404 });
        await expect(recover(owner, { ...payload, spaceId: "elsewhere" })).rejects.toMatchObject({ statusCode: 404 });
        await expect(recover(owner, { ...payload, expectedActiveLeafMessageId: "other" })).rejects.toMatchObject({ statusCode: 404 });
        vi.stubEnv("AI_ROLLOUT", "*=send,images=read");
        try {
            await expect(recover()).rejects.toMatchObject({ statusCode: 404 });
        } finally {
            vi.unstubAllEnvs();
        }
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
                confirmUnknownCost: true,
                payload: temporary,
            });
            expect((await tasks.cancel(owner, queued.taskId)).status).toBe("cancelled");
            finish.resolve(new Response(null, { status: 400 }));
            await blocker;
            expect(calls).toBe(3);
            const ids = [unknown, failed, queued].map((task) => task.taskId);
            await store.nativeTransaction((db) => {
                for (const id of ids)
                    expect(db.prepare(`SELECT l.expires_at FROM ai_tasks t
                        JOIN ai_temporary_leases l ON l.conversation_id=t.conversation_id
                        WHERE t.id=? AND l.user_id=?`).get(id, owner)?.expires_at)
                        .toBe(clock + TEMP_LEASE_TTL_MS);
            });
            clock += TEMP_LEASE_TTL_MS + 1;
            await expect(tasks.originalImage(owner, failed.taskId, scope)).rejects.toMatchObject({ statusCode: 404 });
            expect(await service.purgeExpiredTemporaryConversations()).toBe(3);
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

test("G3: disabling the model keeps stop available without advancing a cancelled batch", () =>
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
                confirmUnknownCost: true,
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
                activeLeafMessageId: prior.taskId,
                branchRevision: 1,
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
            vi.stubEnv("AI_ROLLOUT", "images=send,spaces=read");
            expect(await upload({ spaceId })).toBe(403);
            expect(await upload({ conversationId, spaceId })).toBe(403);
            expect(await upload({ conversationId })).toBe(403);
            expect(await upload({ conversationId, spaceId: undefined })).toBe(403);
            vi.stubEnv("AI_ROLLOUT", "images=read,spaces=send");
            expect(await upload({})).toBe(403);
            expect(stage).not.toHaveBeenCalled();
            vi.stubEnv("AI_ROLLOUT", "*=send");
            expect(await upload({}, SECOND_USER.id)).toBe(401);
            expect(await upload({}, null)).toBe(401);
            expect(stage).not.toHaveBeenCalled();
            stage.mockImplementationOnce(async (...args) => {
                vi.stubEnv("AI_ROLLOUT", "images=send,spaces=read");
                return originalWrite(...args);
            });
            expect(await upload({ spaceId })).toBe(403);
            await store.nativeTransaction((db) => {
                expect(db.prepare("SELECT count(*) AS n FROM ai_conversations").get()?.n).toBe(1);
                expect(db.prepare("SELECT count(*) AS n FROM ai_asset_holds").get()?.n).toBe(0);
            });
        } finally {
            vi.unstubAllEnvs();
            stage.mockRestore();
        }
    }));
