import { Hono } from "hono";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import type { AppEnv } from "../../serve/env.ts";
import { AiService } from "./service.ts";
import { registerCapabilityRoutes } from "./capability.route.ts";
import { expectOk } from "../../testing/helpers.ts";
import type { PurposePolicy } from "@shared/ai/capability.ts";
import sharp from "sharp";
import { sseResponse, sseContent, SSE_DONE, sseChunk, sseUsage } from "./test-helpers.ts";
import { it, expect, vi } from "vitest";
import { modelCapacity } from "@shared/ai/model-capabilities.ts";
import { AiProviderService } from "./provider-service.ts";
import { managePrice } from "./pricing.ts";
import { nativeRequest } from "./native-request.ts";
import { AiTaskService } from "./task-service.ts";
import { AiSpaceService } from "./space-service.ts";
import {
    TEST_USER,
    ADMIN_USER,
    SECOND_USER,
    TEST_KEY,
    withAiTestStore,
    createOpenAIMockFetch,
    openaiImageResponse,
} from "./test-helpers.ts";
import type { DatabaseStore } from "../../db/database.ts";
const user = TEST_USER.id;
async function reviewCatalog(providers: AiProviderService, providerId: string) {
    const provider = (await providers.listProviders(user)).find(row => row.id === providerId)!;
    return providers.previewExisting(user, providerId, provider.updatedAt);
}
async function applyCatalog(providers: AiProviderService, providerId: string) {
    const preview = await reviewCatalog(providers, providerId);
    const selected = preview.models.filter(row => row.changed).map(row => row.id);
    await providers.applyExisting(user, providerId, { previewId: preview.previewId, selected });
    return providers.listModels(user, providerId);
}
async function setup(
    store: DatabaseStore,
    fetchFn = createOpenAIMockFetch({
        models: [
            "gpt-4o",
            "vision-image",
            { id: "generate", supports_image_generation: true },
        ],
    }),
    now = Date.now,
) {
    const providers = new AiProviderService({
        store,
        fetchFn,
        now,
        encryptionKey: TEST_KEY,
    });
    const provider = await providers.createProvider(user, {
        name: "Original",
        baseUrl: "https://example.com/v1",
        apiKey: "fake-test-only-key",
    });
    const tasks = new AiTaskService({ store });
    tasks.register("capability.probe", providers.capabilityExecutor());
    return { providers, tasks, provider };
}
it("never promotes an inferred name, hidden model, or another account’s private provider", () =>
    withAiTestStore(async (store) => {
        const { providers, provider } = await setup(store);
        const [a, b, c] = await providers.listModels(user);
        expect([
            a.supportsVision,
            a.supportsTools,
            b.supportsImageGeneration,
            c.supportsImageGeneration,
            c.supportsImageEditing,
        ]).toEqual([true, true, false, true, false]);
        expect((await providers.resolveTargetModel(user)).model.id).toBe(a.id);
        expect((await providers.resolvePurposeModel(user, "imageGeneration")).model.id).toBe(c.id);
        await expect(
            providers.resolvePurposeModel(user, "imageEditing", {
                modelPk: c.id,
            }),
        ).rejects.toThrow("不支持");
        for (const other of [SECOND_USER.id, ADMIN_USER.id]) {
            expect((await providers.capabilities(other)).models).toEqual([]);
            await expect(
                providers.updateModel(
                    other,
                    c.id,
                    { supportsImageEditing: true },
                    true,
                ),
            ).rejects.toMatchObject({ statusCode: 404 });
            await expect(
                providers.deleteProvider(other, provider.id, true),
            ).rejects.toMatchObject({ statusCode: 404 });
        }
        await providers.updateModel(user, c.id, { visibleToUsers: false });
        expect(
            (await providers.capabilities(user)).models.map((m) => m.id),
        ).not.toContain(c.id);
    }));
it("explicit, space and user choices resolve independently, retaining a stale choice without redirect", () =>
    withAiTestStore(async (store) => {
        const { providers, provider } = await setup(store);
        const [a, b, c] = await providers.listModels(user);
        for (const m of [a, b])
            await providers.updateModel(user, m.id, {
                supportsImageGeneration: true,
                supportsTools: false,
                supportsText: false,
                imageProtocol: "gemini",
            });
        await providers.refreshProviderModels(user, provider.id);
        const { id: spaceId } = await new AiSpaceService(store).create(user, {
            name: "工作",
        });
        await providers.setPurposeDefault(user, "imageGeneration", a.id);
        await providers.setPurposeDefault(
            user,
            "imageGeneration",
            b.id,
            spaceId,
        );
        expect(
            (await providers.resolvePurposeModel(user, "imageGeneration")).model
                .id,
        ).toBe(a.id);
        expect(
            (
                await providers.resolvePurposeModel(user, "imageGeneration", {
                    spaceId,
                })
            ).model.id,
        ).toBe(b.id);
        expect(
            (
                await providers.resolvePurposeModel(user, "imageGeneration", {
                    spaceId,
                    modelPk: c.id,
                })
            ).model.id,
        ).toBe(c.id);
        await expect(
            providers.capabilities(ADMIN_USER.id, spaceId),
        ).rejects.toMatchObject({ statusCode: 404 });
        await providers.updateModel(user, b.id, { enabled: false });
        expect(await providers.defaultPurposeId(user, "imageGeneration", spaceId)).toBe(b.id);
        await expect(providers.defaultPurposeId(ADMIN_USER.id, "imageGeneration", spaceId)).rejects.toMatchObject({ statusCode: 404 });
        await expect(
            providers.resolvePurposeModel(user, "imageGeneration", { spaceId }),
        ).rejects.toMatchObject({ statusCode: 404 });
        await providers.setPurposeDefault(
            user,
            "imageGeneration",
            null,
            spaceId,
        );
        expect(await providers.defaultPurposeId(user, "imageGeneration", spaceId)).toBe(a.id);
        expect(
            (
                await providers.resolvePurposeModel(user, "imageGeneration", {
                    spaceId,
                })
            ).imageProtocol,
        ).toBe("gemini");
        await providers.deleteProvider(user, provider.id);
        await expect(
            providers.resolvePurposeModel(user, "imageGeneration"),
        ).rejects.toMatchObject({ statusCode: 404 });
    }));
it("bills exactly one confirmed probe; failed tools leave chat usable and changed credentials expire results", () =>
    withAiTestStore(async (store) => {
        let sent = 0;
        const item = { id: "model", supports_text: true, supports_tools: true };
        const { providers, tasks, provider } = await setup(
            store,
            createOpenAIMockFetch({
                models: [item],
                onRequest(url) {
                    if (url.endsWith("/chat/completions")) sent++;
                    return null;
                },
                chatText: "OK",
            }),
        );
        const [m] = await providers.listModels(user);
        const request = {
            kind: "capability.probe",
            requestKey: "check-tools",
            confirmUnknownCost: true,
            payload: {
                purpose: "tools",
                modelPk: m.id,
                configurationId: m.configurationId,
                confirmCall: true,
            },
        };
        await expect(
            tasks.submit(user, {
                ...request,
                payload: { ...request.payload, confirmCall: false },
            }),
        ).rejects.toThrow("确认");
        expect(sent).toBe(0);
        const first = await tasks.submit(user, request);
        expect((await tasks.wait(user, first.taskId)).status).toBe("failed");
        expect((await tasks.submit(user, request)).taskId).toBe(first.taskId);
        expect(sent).toBe(1);
        const [after] = await providers.listModels(user);
        expect(after.capabilityStates?.tools).toMatchObject({
            status: "failed",
            effective: false,
            reason: "未返回指定的工具调用",
        });
        expect(after.capabilityStates?.chat).toMatchObject({
            status: "unverified",
            effective: true,
        });
        const second = await tasks.submit(user, {
            ...request,
            requestKey: "check-chat",
            payload: { ...request.payload, purpose: "chat" },
        });
        expect((await tasks.wait(user, second.taskId)).status).toBe(
            "succeeded",
        );
        expect(
            (await providers.listModels(user))[0].capabilityStates?.chat.status,
        ).toBe("passed");
        for (const supported of [false, true]) {
            item.supports_tools = supported;
            const [row] = await applyCatalog(providers, provider.id);
            expect(row.capabilityStates?.tools).toMatchObject({ status: "failed", effective: false });
            expect(row.capabilityStates?.chat.status).toBe("passed");
        }
        await providers.updateProvider(user, provider.id, {
            apiKey: "fresh-test-only-key",
        });
        const [updated] = await providers.listModels(user);
        expect(updated.capabilityStates?.chat.status).toBe("expired");
        expect(updated.capabilityStates?.tools.status).toBe("expired");
        await expect(
            tasks.submit(user, { ...request, requestKey: "stale" }),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(sent).toBe(2);
    }));
it("image generation and editing use different endpoints, and protocol changes expire both", () =>
    withAiTestStore(async (store) => {
        const calls: string[] = [];
        const { providers, tasks } = await setup(
            store,
            createOpenAIMockFetch({
                models: ["images"],
                onRequest(url) {
                    if (!url.includes("/images/")) return null;
                    calls.push(url);
                    return openaiImageResponse();
                },
            }),
        );
        const [m] = await providers.listModels(user);
        const configured = await providers.updateModel(user, m.id, {
            supportsImageGeneration: true,
            supportsImageEditing: true,
            supportsText: false,
        });
        try {
            for (const stage of ["models=send,images=read", "models=write,images=send"]) {
                vi.stubEnv("AI_ROLLOUT", stage);
                for (const purpose of ["imageGeneration", "imageEditing"]) {
                    await expect(tasks.submit(user, {
                        kind: "capability.probe", requestKey: purpose + stage, confirmUnknownCost: true,
                        payload: { purpose, modelPk: m.id, configurationId: configured.configurationId, confirmCall: true },
                    })).rejects.toMatchObject({ statusCode: 403 });
                }
            }
            expect(calls).toEqual([]);
        } finally {
            vi.unstubAllEnvs();
        }
        for (const purpose of ["imageGeneration", "imageEditing"]) {
            const task = await tasks.submit(user, {
                kind: "capability.probe",
                requestKey: purpose,
                confirmUnknownCost: true,
                payload: {
                    purpose,
                    modelPk: m.id,
                    configurationId: configured.configurationId,
                    confirmCall: true,
                },
            });
            const done = await tasks.wait(user, task.taskId);
            expect(done.status).toBe("succeeded");
            expect(done.attempts[0].images).toBe(1);
        }
        expect(calls.map((url) => new URL(url).pathname)).toEqual([
            "/v1/images/generations",
            "/v1/images/edits",
        ]);
        const next = await providers.updateModel(user, m.id, {
            imageProtocol: "gemini",
        });
        expect(next.capabilityStates?.imageEditing.status).toBe("expired");
        expect(next.capabilityStates?.imageGeneration.status).toBe("expired");
    }));

it("isolates reasoning, vision, native search and tools; none can pass on a normal text reply", () =>
    withAiTestStore(async (store) => {
        const sent: string[] = [];
        const { providers, tasks } = await setup(
            store,
            createOpenAIMockFetch({
                models: [
                    {
                        id: "o3-mini",
                        supports_vision: true,
                        supports_tools: true,
                    },
                ],
                onRequest(url, init) {
                    if (!url.endsWith("/responses")) return null;
                    const body = JSON.parse(String(init?.body));
                    if (
                        body.tools?.some(
                            (t: { type: string }) => t.type === "web_search",
                        )
                    )
                        sent.push("web");
                    const events = [
                        {
                            type: "response.output_text.delta",
                            delta: "Example",
                        },
                        {
                            type: "response.output_text.annotation.added",
                            annotation: {
                                type: "url_citation",
                                title: "Example",
                                url: "https://example.com",
                            },
                        },
                        {
                            type: "response.completed",
                            response: { output: [] },
                        },
                    ];
                    return sseResponse(
                        events.map(
                            (event) =>
                                "event: " +
                                event.type +
                                "\ndata: " +
                                JSON.stringify(event) +
                                "\n\n",
                        ),
                    );
                },
                async onChat({ body }) {
                    expect(body.max_completion_tokens).toBe(160);
                    expect(body).not.toHaveProperty("max_tokens");
                    if (body.reasoning_effort === "high") {
                        sent.push("reasoning");
                        return sseResponse([sseContent("1507"), SSE_DONE]);
                    }
                    if (body.tools) {
                        sent.push("tools");
                        return sseResponse([
                            sseChunk({
                                tool_calls: [
                                    {
                                        index: 0,
                                        id: "probe-1",
                                        type: "function",
                                        function: {
                                            name: "probe",
                                            arguments: "{}",
                                        },
                                    },
                                ],
                            }),
                            sseUsage(12, 7),
                            SSE_DONE,
                        ]);
                    }
                    const [message] = body.messages as {
                        content: { image_url?: { url: string } }[];
                    }[];
                    const url = message.content[1]?.image_url?.url;
                    if (!url) throw new Error("未发送视觉样图");
                    sent.push("vision");
                    const pixels = await sharp(
                        Buffer.from(url.split(",")[1], "base64"),
                    )
                        .raw()
                        .toBuffer();
                    return sseResponse([
                        sseContent(
                            pixels[0] ? "red" : pixels[1] ? "green" : "blue",
                        ),
                        SSE_DONE,
                    ]);
                },
            }),
        );
        const [model] = await providers.listModels(user);
        const configured = await providers.updateModel(user, model.id, {
            reasoningOverride: { enabled: true, levels: ["high"] },
            nativeWebSearchMode: "openai_responses",
        });
        for (const purpose of [
            "reasoning",
            "tools",
            "vision",
            "nativeWebSearch",
        ] as const) {
            const request = {
                kind: "capability.probe",
                requestKey: purpose,
                payload: {
                    purpose,
                    modelPk: model.id,
                    configurationId: configured.configurationId,
                    confirmCall: true,
                },
                confirmUnknownCost: true,
            };
            const submitted = await tasks.submit(user, request);
            const done = await tasks.wait(user, submitted.taskId);
            expect(done.status, done.reason ?? purpose).toEqual("succeeded");
            if (purpose === "tools")
                expect(done.attempts[0]).toMatchObject({ inputTokens: 12, outputTokens: 7 });
            expect(
                (await providers.listModels(user))[0].capabilityStates?.[
                    purpose
                ].status,
            ).toBe("passed");
        }
        expect(sent).toEqual(["reasoning", "tools", "vision", "web"]);
        const renamed = await providers.updateModel(user, model.id, { alias: "Display only", supportsTools: true });
        expect(renamed.capabilityStates?.tools.status).toBe("passed");
        expect(renamed.capabilityStates?.reasoning.status).toBe("passed");
        for (const level of ["low", "high"] as const) {
            const updated = await providers.updateModel(user, model.id, { reasoningOverride: { enabled: true, levels: [level] } });
            expect(updated.capabilityStates?.reasoning.status).toBe("expired");
            expect(updated.capabilityStates?.tools.status).toBe("passed");
        }
        for (const supportsTools of [false, true]) {
            const updated = await providers.updateModel(user, model.id, { supportsTools });
            expect(updated.capabilityStates?.tools).toMatchObject({ status: "passed", effective: supportsTools });
            expect(updated.capabilityStates?.vision.status).toBe("passed");
        }
        const changed = await providers.updateModel(user, model.id, {
            nativeWebSearchMode: "gemini_native",
        });
        expect(changed.capabilityStates?.nativeWebSearch.status).toEqual(
            "expired",
        );
        expect(changed.capabilityStates?.vision.status).toEqual("passed");
        const restored = await providers.updateModel(user, model.id, {
            nativeWebSearchMode: "openai_responses",
        });
        expect(restored.capabilityStates?.nativeWebSearch.status).toEqual(
            "expired",
        );
    }));

it("rejects unauthorized system probes and discards a result once the endpoint changes mid-flight", () =>
    withAiTestStore(async (store) => {
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const { providers, tasks } = await setup(
            store,
            createOpenAIMockFetch({
                models: ["system-chat"],
                async onChat() {
                    started.resolve();
                    await release.promise;
                    return sseResponse([sseContent("OK"), SSE_DONE]);
                },
            }),
        );
        const { id } = await providers.createProvider(
            ADMIN_USER.id,
            {
                scope: "system",
                name: "Shared",
                apiKey: "fake-system-key",
                baseUrl: "https://one.example.test/v1",
            },
            true,
        );
        const [created] = await providers.listModels(ADMIN_USER.id, id, true);
        await providers.updateModel(ADMIN_USER.id, created.id, { visibleToUsers: true }, true);
        const [shared] = await providers.listModels(user, id);
        const request = {
            kind: "capability.probe",
            requestKey: "system-probe",
            confirmUnknownCost: true,
            payload: {
                purpose: "chat",
                modelPk: shared.id,
                confirmCall: true,
                configurationId: shared.configurationId,
            },
        };
        await expect(tasks.submit(user, request)).rejects.toMatchObject({
            statusCode: 403,
        });
        const pending = await tasks.submit(ADMIN_USER.id, request);
        await started.promise;
        const completion = expect(
            tasks.wait(ADMIN_USER.id, pending.taskId),
        ).rejects.toMatchObject({ statusCode: 404 });
        try {
            await providers.updateProvider(
                ADMIN_USER.id,
                id,
                { baseUrl: "https://two.example.test/v1", apiKey: "new-endpoint-key" },
                true,
            );
        } finally {
            release.resolve();
        }
        await completion;
        await tasks.shutdown();
        expect(
            (await providers.listModels(user, id))[0].capabilityStates?.chat
                .status,
        ).toBe("unverified");
    }));

it("validates per-purpose API consent, ownership and idempotent results through the mounted routes", () =>
    withAiTestStore(async (store) => {
        let sent = 0;
        const service = new AiService({
            store,
            encryptionKey: TEST_KEY,
            fetchFn: createOpenAIMockFetch({
                models: ["one"],
                chatText: "OK",
                onRequest(url) {
                    if (url.endsWith("/chat/completions")) sent++;
                    return null;
                },
            }),
        });
        await service.createProvider(user, {
            name: "API",
            baseUrl: "https://example.test/v1",
            apiKey: "fake-only",
        });
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        registerCapabilityRoutes(
            routes,
            {
                store,
                origin: "http://localhost:8000",
                auth: {} as import("../../serve/env.ts").AppDeps["auth"],
            },
            service,
        );
        let account = TEST_USER;
        routes.mount(app, [
            async (c, next) => {
                c.set("user", account);
                await next();
            },
        ]);
        const defaults = "/api/ai/model-defaults";
        const checks = "/api/ai/capability-checks";
        function submit(path: string, body: unknown) {
            return app.request(path, {
                method: path === defaults ? "PATCH" : "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
            });
        }
        const policy = await expectOk<PurposePolicy>(
            await app.request(defaults),
        );
        const [model] = policy.models;
        const choice = { purpose: "chat", modelPk: model.id };
        const updated = await expectOk<PurposePolicy>(
            await submit(defaults, choice),
        );
        expect(updated.defaults.chat).toBe(model.id);
        const request = {
            ...choice,
            configurationId: model.configurationId,
            requestKey: "paid-call",
        };
        account = SECOND_USER;
        expect((await submit(defaults, choice)).status).toBe(404);
        expect(
            (await submit(checks, request)).status,
        ).toBe(404);
        expect(sent).toBe(0);
        account = TEST_USER;
        for (let i = 0; i < 2; i++)
            expect(
                await expectOk(
                    await submit(checks, request),
                ),
            ).toMatchObject({ status: "succeeded" });
        expect(sent).toBe(1);
        await service.tasks.shutdown();
    }));

it.each(["refresh", "configuration"])("a stale catalog cannot roll back a newer %s at the same timestamp", (change) =>
    withAiTestStore(async (store) => {
        const started = Promise.withResolvers<void>();
        const old = Promise.withResolvers<Response>();
        let requests = 0;
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            onRequest() {
                if (++requests === 2) {
                    started.resolve();
                    return old.promise;
                }
                return Response.json({ data: requests === 1 || (requests === 3 && change === "configuration") ? [{ id: "a" }] : [{ id: "a" }, { id: "b", supports_text: true }] });
            },
        }), () => 1234);
        const stale = providers.refreshProviderModels(user, provider.id);
        await started.promise;
        if (change === "configuration") await providers.updateProvider(user, provider.id, { apiKey: "new-key" });
        await applyCatalog(providers, provider.id);
        const b = (await providers.listModels(user)).find((m) => m.modelId === "b")!;
        await providers.updateModel(user, b.id, { isDefault: true });
        old.resolve(Response.json({ data: [{ id: "a" }] }));
        await expect(stale).rejects.toMatchObject({ statusCode: 409 });
        expect((await providers.listModels(user)).find((m) => m.id === b.id)).toMatchObject({
            enabled: true, visibleToUsers: true, isDefault: true,
        });
    }));

it("normalizes duplicate catalog IDs without replacing an existing model", () =>
    withAiTestStore(async (store) => {
        const data = [{ id: "a", supports_text: true }];
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            onRequest: () => Response.json({ data }),
        }));
        const [model] = await providers.listModels(user);
        await providers.updateModel(user, model.id, { displayName: "custom" });
        for (const id of ["a", " a "]) {
            data[1] = { id, supports_text: true };
            expect(await providers.refreshProviderModels(user, provider.id)).toMatchObject([
                { id: model.id, displayName: "custom", isDefault: true },
            ]);
        }
    }));

it("纯图片模型不向对话端点发送依赖对话的验证请求，仍可独立验证生图", () =>
    withAiTestStore(async store => {
        const sent: string[] = [];
        const { providers, tasks } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "art", supports_text: false, supports_vision: true, supports_tools: true, supports_image_generation: true }],
            onRequest(url) {
                if (url.endsWith("/models")) return null;
                sent.push(url);
                return openaiImageResponse();
            },
        }));
        const [model] = await providers.listModels(user);
        const probe = (purpose: string) => tasks.submit(user, {
            kind: "capability.probe", requestKey: purpose, confirmUnknownCost: true,
            payload: { purpose, modelPk: model.id, configurationId: model.configurationId, confirmCall: true },
        });
        try {
            for (const purpose of ["vision", "tools"])
                await expect(probe(purpose)).rejects.toMatchObject({ statusCode: 400 });
            expect(sent).toEqual([]);
            const { taskId } = await probe("imageGeneration");
            expect((await tasks.wait(user, taskId)).status).toBe("succeeded");
            expect(sent).toEqual(["https://example.com/v1/images/generations"]);
        } finally { await tasks.shutdown(); }
    }));

it("历史模型先验对话，再单独验证工具；失败可重试，成功前不能用于工具", () =>
    withAiTestStore(async store => {
        let calls = 0;
        const { providers, tasks } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "historical", supports_text: true, supports_tools: true }],
            async onChat({ body }) {
                if (!body.tools || ++calls === 1) return sseResponse([sseContent("OK"), SSE_DONE]);
                return sseResponse([sseChunk({ tool_calls: [{ index: 0, id: "probe-1", type: "function",
                    function: { name: "probe", arguments: "{}" } }] }), SSE_DONE]);
            },
        }));
        await store.nativeTransaction(db => db.exec(
            "UPDATE ai_models SET metadata_json=json_set(metadata_json,'$.legacyUnverified',json('true'))",
        ));
        const [model] = await providers.listModels(user);
        const probe = async (purpose: string, requestKey: string) => {
            const { taskId } = await tasks.submit(user, {
                kind: "capability.probe", requestKey, confirmUnknownCost: true,
                payload: { purpose, modelPk: model.id, configurationId: model.configurationId, confirmCall: true },
            });
            return (await tasks.wait(user, taskId)).status;
        };
        try {
            expect(model.capabilityStates?.tools.canProbe).toBe(false);
            await expect(probe("tools", "blocked")).rejects.toMatchObject({ statusCode: 400 });
            expect(await probe("chat", "chat")).toBe("succeeded");
            for (const status of ["unverified", "failed"]) {
                const [row] = await providers.listModels(user);
                expect(row.capabilityStates?.tools).toMatchObject({ status, canProbe: true, effective: false });
                await expect(providers.setPurposeDefault(user, "tools", model.id)).rejects.toThrow();
                expect(await probe("tools", status)).toBe(status === "failed" ? "succeeded" : "failed");
            }
            await providers.setPurposeDefault(user, "tools", model.id);
            expect(calls).toBe(2);
        } finally { await tasks.shutdown(); }
    }));

it("旧品牌标记不触发扩展请求，换密钥只读取完整主目录", () =>
    withAiTestStore(async store => {
        let down = false;
        const primary: (string | null)[] = [], home: (string | null)[] = [];
        const { providers, provider } = await setup(store, async (input, init) => {
            const authorization = new Headers(init?.headers).get("authorization");
            if (String(input).endsWith("/user/models")) {
                home.push(authorization);
                return down ? new Response(null, { status: 503 }) : Response.json({ models: [
                    { id: "standard", supports_image_generation: true }, { id: "ghost" },
                ] });
            }
            primary.push(authorization);
            return Response.json({ data: [{ id: "standard", provider: "cliproxyapi" }, ...(down ? [] : [{ id: "old" }])] });
        });
        down = true;
        await expect(providers.updateProvider(user, provider.id, { apiKey: "rotated-fixture" })).rejects.toMatchObject({ statusCode: 409 });
        await applyCatalog(providers, provider.id);
        await providers.updateProvider(user, provider.id, { apiKey: "rotated-fixture" });
        const models = await providers.refreshProviderModels(user, provider.id);
        expect(primary.slice(-2)).toEqual(["Bearer rotated-fixture", "Bearer rotated-fixture"]);
        expect(home).toEqual([]);
        expect(models.find(m => m.modelId === "standard")?.supportsImageGeneration).toBe(false);
        expect(models.find(m => m.modelId === "old")?.enabled).toBe(false);
        expect(models.find(m => m.modelId === "ghost")).toBeUndefined();
    }));

it("historical explicit chat denial survives inferred text output until a direct declaration is reviewed", () =>
    withAiTestStore(async store => {
        const item: Record<string, unknown> = { id: "denied", supports_text: false };
        const { providers, provider } = await setup(store, async () => Response.json({ data: [item] }));
        const [model] = await providers.listModels(user);
        await store.nativeTransaction(db => db.prepare(
            "UPDATE ai_models SET metadata_json=json_set(metadata_json,'$.fields.chat.source','legacy','$.legacyChat',json('{\"chat\":false}')) WHERE id=?",
        ).run(model.id));
        await expect(providers.updateModel(user, model.id, { supportsText: true })).rejects.toMatchObject({ statusCode: 400 });
        expect((await providers.listModels(user))[0].supportsText).toBe(false);
        await expect(providers.resolveTargetModel(user, provider.id, model.modelId)).rejects.toMatchObject({ statusCode: 400 });
        delete item.supports_text;
        item.output_modalities = ["text"];
        const preview = await reviewCatalog(providers, provider.id);
        expect(preview.models[0].chat).toBe(false);
        await providers.applyExisting(user, provider.id, { previewId: preview.previewId, selected: [model.modelId] });
        expect((await providers.listModels(user))[0].supportsText).toBe(false);
        item.supports_text = true;
        await expect(providers.refreshProviderModels(user, provider.id)).rejects.toMatchObject({ statusCode: 409 });
        expect((await applyCatalog(providers, provider.id))[0].supportsText).toBe(true);
    }));

it("expires automatic native search verification across catalog withdrawal and restoration", () =>
    withAiTestStore(async store => {
        const entry = { id: "web", supports_text: true, supports_web_search: true };
        const { providers, provider, tasks } = await setup(store, createOpenAIMockFetch({
            models: [entry],
            onRequest(url) {
                if (!url.endsWith("/responses")) return null;
                return sseResponse([
                    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Example"}\n\n',
                    'event: response.output_text.annotation.added\ndata: {"type":"response.output_text.annotation.added","annotation":{"type":"url_citation","title":"Example","url":"https://example.com"}}\n\n',
                    'event: response.completed\ndata: {"type":"response.completed","response":{"output":[]}}\n\n',
                ]);
            },
        }));
        const [model] = await providers.listModels(user);
        expect(model.nativeWebSearchMode).toBe("openai_responses");
        const submitted = await tasks.submit(user, {
            kind: "capability.probe", requestKey: "auto-web", confirmUnknownCost: true,
            payload: { purpose: "nativeWebSearch", modelPk: model.id, configurationId: model.configurationId, confirmCall: true },
        });
        const result = await tasks.wait(user, submitted.taskId);
        expect(result.status, result.reason ?? "").toBe("succeeded");
        expect((await providers.listModels(user))[0].capabilityStates?.nativeWebSearch.status).toBe("passed");
        entry.supports_web_search = false;
        const [off] = await applyCatalog(providers, provider.id);
        expect(off.configurationId).not.toBe(model.configurationId);
        expect(off.capabilityStates?.nativeWebSearch).toMatchObject({ status: "expired", effective: false });
        entry.supports_web_search = true;
        const [restored] = await applyCatalog(providers, provider.id);
        expect(restored.capabilityStates?.nativeWebSearch).toMatchObject({ status: "expired", effective: true });
    }));

it("uses only explicit primary chat and native search declarations on a gateway", () =>
    withAiTestStore(async store => {
        const model = { id: "gpt-6.3-astra", supports_text: true, input_modalities: ["image"],
            output_modalities: ["text"], supports_web_search: true };
        const { providers, provider } = await setup(store, async () => Response.json({ data: [model] }));
        expect((await reviewCatalog(providers, provider.id)).models[0]).toMatchObject({ chat: true, changed: false });
        model.supports_web_search = false;
        const [denied] = await applyCatalog(providers, provider.id);
        expect(denied).toMatchObject({ nativeWebSearchMode: "disabled", fields: { nativeWebSearch: { value: false, source: "provider" } } });
        expect((await reviewCatalog(providers, provider.id)).models[0].changed).toBe(false);
    }));

it("image generation prevents implied text chat but an explicit change can be reviewed", () =>
    withAiTestStore(async store => {
        const model: Record<string, unknown> = { id: "paint", output_modalities: ["text", "image"], supports_image_generation: true };
        const { providers, provider } = await setup(store, async () => Response.json({ data: [model] }));
        await expect(providers.resolveTargetModel(user)).rejects.toThrow();
        expect((await providers.refreshProviderModels(user, provider.id))[0]).toMatchObject({ supportsText: false, supportsImageGeneration: true });
        model.supports_text = true;
        await applyCatalog(providers, provider.id);
        expect((await providers.resolveTargetModel(user)).model.modelId).toBe("paint");
    }));

it("Gemini 代理保留租户 models 路径与不透明模型 ID", () =>
    withAiTestStore(async store => {
        const requested: string[] = [];
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now, fetchFn: async url => {
            requested.push(String(url));
            return Response.json({ models: [{ name: "models/foo", supportedGenerationMethods: ["generateContent"] }] });
        } });
        const root = "https://gateway.example/tenant/models";
        const connection = { name: "Proxy", protocol: "gemini" as const, baseUrl: root + "/models", apiKey: "fixture" };
        const preview = await providers.previewProvider(user, connection);
        const provider = await providers.createProvider(user, { ...connection, previewId: preview.previewId });
        expect(provider.baseUrl).toBe(root);
        await providers.refreshProviderModels(user, provider.id);
        const rotated = await providers.updateProvider(user, provider.id, { baseUrl: root, apiKey: "rotated-fixture" });
        expect(requested).toEqual(Array(3).fill(connection.baseUrl));
        const add = (id: string) => providers.addManualModels(user, provider.id, { expectedUpdatedAt: rotated.updatedAt, manualModels: [{ id, chat: true }] });
        await expect(add("models/models/foo")).rejects.toMatchObject({ statusCode: 400 });
        await add("tenant/a:1");
        await expect(add("models/tenant/a:1")).rejects.toMatchObject({ statusCode: 409 });
        const { model } = await providers.resolveTargetModel(user, provider.id, "tenant/a:1");
        expect(nativeRequest("gemini", provider.baseUrl, "fixture", {
            model: model.modelId, messages: [{ role: "user", content: "x" }],
        }, false).url).toBe(connection.baseUrl + "/tenant%2Fa%3A1:streamGenerateContent?alt=sse");
    }));
it("粘贴目录地址后发现与原生派发使用同一根路径，Gemini 手动 ID、冲突和默认都按规范值处理", () =>
    withAiTestStore(async store => {
        const requested: string[] = [];
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now, fetchFn: async url => {
            requested.push(String(url));
            return Response.json({ models: String(url).endsWith("/tags")
                ? [{ name: "model", capabilities: ["completion"] }]
                : [{ name: "models/foo", supportedGenerationMethods: ["generateContent"] }] });
        } });
        const google = "https://generativelanguage.googleapis.com/v1beta";
        const connection = { name: "Native", baseUrl: "https://GENERATIVELANGUAGE.GOOGLEAPIS.COM:443/v1beta/models/", apiKey: "fixture" };
        const preview = await providers.previewProvider(user, connection);
        const provider = await providers.createProvider(user, { ...connection, previewId: preview.previewId });
        expect(provider).toMatchObject({ protocol: "gemini", baseUrl: google });
        const messages = [{ role: "user" as const, content: "x" }];
        expect(nativeRequest("gemini", provider.baseUrl, "fixture", { model: "foo", messages }, false).url)
            .toBe(google + "/models/foo:streamGenerateContent?alt=sse");
        const add = (...ids: string[]) => providers.addManualModels(user, provider.id, { expectedUpdatedAt: provider.updatedAt,
            manualModels: ids.map(id => ({ id, chat: true })),
        });
        await expect(add("models/foo")).rejects.toMatchObject({ statusCode: 409 });
        await expect(add("models/")).rejects.toMatchObject({ statusCode: 400 });
        await expect(add("models/new", "new")).rejects.toMatchObject({ statusCode: 400 });
        await providers.createProvider(user, { ...connection, name: "Manual", requestKey: "manual-art",
            generationDefault: "models/art", manualModels: [{ id: "models/art", imageGeneration: true }] });
        expect((await providers.resolvePurposeModel(user, "imageGeneration")).model.modelId).toBe("art");
        const local = "http://localhost:11434/tenant/api";
        const ollama = await providers.createProvider(user, { name: "Local", baseUrl: local + "/tags",
            protocol: "ollama", authMode: "none", apiKey: "" });
        expect(nativeRequest("ollama", ollama.baseUrl, "", { model: "model", messages }, false).url).toBe(local + "/chat");
        expect(requested).toEqual([google + "/models", local + "/tags"]);
    }));

it("重新识别的倍率价格按新旧目录各自计算，自动基价消失不再沿用旧价", () =>
    withAiTestStore(async store => {
        let rate: string | undefined = "1";
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now, fetchFn: async () =>
            Response.json({ data: [{ id: "model", pricing: rate ? { prompt: rate, completion: "1" } : undefined }] }) });
        const provider = await providers.createProvider(ADMIN_USER.id, { name: "Router", baseUrl: "https://openrouter.ai/api/v1", apiKey: "fixture", scope: "system" }, true);
        const [model] = await providers.listModels(ADMIN_USER.id, provider.id, true);
        const owner = { id: ADMIN_USER.id, role: "admin" };
        await store.nativeTransaction(db => {
            const now = Date.now();
            const { revision } = managePrice(db, owner, model.id, now);
            managePrice(db, owner, model.id, now, { revision, manual: { kind: "multiplier", base: "automatic", multiplier: "3" } });
        });
        rate = "2";
        const [review] = (await providers.previewExisting(ADMIN_USER.id, provider.id, provider.updatedAt, true)).models;
        expect(review.previous?.price).toMatch(/输入 1.*基价 × 3/);
        expect(review.price).toMatch(/输入 2.*基价 × 3/);
        rate = undefined;
        expect((await providers.previewExisting(ADMIN_USER.id, provider.id, provider.updatedAt, true)).models[0].price).toMatch(/重新确认.*价格未提供/);
    }));

it("automatic chat skips non-streaming models without redirecting explicit targets", () =>
    withAiTestStore(async (store) => {
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "offline", supports_streaming: false }, { id: "online", supports_text: true }],
        }));
        const rows = await providers.listModels(user);
        const offline = rows.find((m) => m.modelId === "offline")!;
        const online = rows.find((m) => m.modelId === "online")!;
        expect(offline.isDefault).toBe(false);
        expect(online.isDefault).toBe(true);
        await expect(providers.updateModel(user, offline.id, { isDefault: true }))
            .rejects.toMatchObject({ statusCode: 400 });
        await providers.updateModel(user, online.id, { isDefault: false });
        expect((await providers.resolveTargetModel(user)).model.id).toBe(online.id);
        await expect(providers.resolveTargetModel(user, provider.id, offline.modelId))
            .rejects.toThrow("流式");
    }));

it("automatic chat skips a failed default without redirecting explicit requests", () =>
    withAiTestStore(async (store) => {
        const { providers, tasks, provider } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "bad", supports_text: true, supports_vision: true }, { id: "good", supports_text: true }],
            onChat: async () => sseResponse([sseContent(" "), SSE_DONE]),
        }));
        const models = await providers.listModels(user);
        const bad = models.find((m) => m.isDefault)!;
        const task = await tasks.submit(user, {
            kind: "capability.probe", requestKey: "failed-default", confirmUnknownCost: true,
            payload: { purpose: "chat", modelPk: bad.id, configurationId: bad.configurationId, confirmCall: true },
        });
        expect((await tasks.wait(user, task.taskId)).status).toBe("failed");
        expect((await providers.resolveTargetModel(user)).model.modelId).toBe("good");
        expect((await providers.listModels(user)).find((m) => m.id === bad.id)?.capabilityConfidence).toBe("tentative");
        await expect(providers.resolveProbe(user, "vision", bad.id, bad.configurationId!)).rejects.toMatchObject({ statusCode: 400 });
        expect((await providers.resolveProbe(user, "chat", bad.id, bad.configurationId!)).model.id).toBe(bad.id);
        await expect(providers.resolveTargetModel(user, provider.id, bad.modelId))
            .rejects.toThrow("未返回内容");
    }));

it("auto discovery never consults an extension, even with a legacy discriminator", () =>
    withAiTestStore(async (store) => {
        let first = true;
        let extensions = 0;
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            onRequest(url) {
                if (url.endsWith("/user/models")) {
                    extensions++;
                    return Response.json({ models: [{ id: "extended" }] });
                }
                return Response.json({ data: [
                    { id: "standard", provider: first ? "cliproxyapi" : undefined },
                    { id: "extended", supports_text: true },
                ] });
            },
        }));
        const ext = (await providers.listModels(user)).find((m) => m.modelId === "extended")!;
        await providers.updateModel(user, ext.id, { isDefault: true });
        first = false;
        const refreshed = await providers.refreshProviderModels(user, provider.id);
        expect(extensions).toBe(0);
        await providers.updateProvider(user, provider.id, { baseUrl: "https://example.com/v1/" });
        expect((await providers.listModels(user)).find((m) => m.id === ext.id)).toMatchObject({
            enabled: true, visibleToUsers: true, isDefault: true,
        });
        await providers.updateProvider(user, provider.id, { baseUrl: "https://example.com/v2", apiKey: "replacement-key" });
        expect(extensions).toBe(0);
        expect(refreshed.find((m) => m.id === ext.id)).toMatchObject({
            enabled: true, visibleToUsers: true, isDefault: true,
        });
    }));

it("key changes cannot silently expand image support", () =>
    withAiTestStore(async (store) => {
        let first = true;
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            onRequest(url) {
                if (url.endsWith("/user/models")) return new Response(null, { status: 404 });
                return Response.json({ data: [{ id: "standard", provider: first ? "cliproxyapi" : undefined,
                    supports_image_generation: !first }] });
            },
        }));
        first = false;
        await expect(providers.updateProvider(user, provider.id, { apiKey: "replacement-test-only-key" })).rejects.toMatchObject({ statusCode: 409 });
        expect((await providers.listModels(user))[0].supportsImageGeneration).toBe(false);
        await applyCatalog(providers, provider.id);
        await providers.updateProvider(user, provider.id, { apiKey: "replacement-test-only-key" });
        expect((await providers.listModels(user))[0].supportsImageGeneration).toBe(true);
    }));

it("historical non-streaming restriction survives two catalog refreshes and blocks automatic selection", () =>
    withAiTestStore(async store => {
        const model: Record<string, unknown> = { id: "gpt-4o", supports_streaming: false };
        const { providers, provider } = await setup(store, async () => Response.json({ data: [model] }));
        const [row] = await providers.listModels(user);
        await store.nativeTransaction(db => db.prepare(
            "UPDATE ai_models SET metadata_json=json_set(metadata_json,'$.fields.streaming.source','legacy') WHERE id=?",
        ).run(row.id));
        delete model.supports_streaming;
        for (let i = 0; i < 2; i++) {
            const preview = await reviewCatalog(providers, provider.id);
            expect(preview.models[0].streaming).toBe(false);
            await providers.applyExisting(user, provider.id, { previewId: preview.previewId, selected: [row.modelId] });
            await expect(providers.resolveTargetModel(user)).rejects.toThrow();
        }
    }));

it("rejects non-streaming tool defaults but allows standalone images", () =>
    withAiTestStore(async (store) => {
        const { providers } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "offline", supports_streaming: false, supports_tools: true,
                supports_image_generation: true }],
        }));
        const [model] = await providers.listModels(user);
        await expect(providers.setPurposeDefault(user, "tools", model.id)).rejects.toThrow("流式");
        await providers.setPurposeDefault(user, "imageGeneration", model.id);
        expect((await providers.resolvePurposeModel(user, "imageGeneration")).model.id).toBe(model.id);
    }));

it("reset restores the latest declarations and follows subsequent discoveries", () =>
    withAiTestStore(async (store) => {
        const item = { id: "paint", supports_text: false, supports_vision: true,
            supports_tools: true, supports_image_generation: true, supports_image_editing: false };
        const { providers, provider } = await setup(store, createOpenAIMockFetch({ models: [item] }));
        const [model] = await providers.listModels(user);
        await expect(providers.updateModel(user, model.id, { supportsText: true })).rejects.toMatchObject({ statusCode: 400 });
        await expect(providers.updateModel(user, model.id, { supportsImageEditing: true })).rejects.toMatchObject({ statusCode: 400 });
        await providers.updateModel(user, model.id, {
            supportsVision: false, supportsTools: false,
            supportsImageGeneration: false, imageProtocol: "gemini",
            nativeWebSearchMode: "openai_responses", reasoningOverride: { enabled: true, levels: ["high"] },
        });
        await providers.refreshProviderModels(user, provider.id);
        const reset = await providers.updateModel(user, model.id, { resetCapabilities: true });
        expect(reset).toMatchObject({
            supportsText: false, supportsVision: true, supportsTools: true,
            supportsImageGeneration: true, supportsImageEditing: false, imageProtocol: "openai",
            nativeWebSearchMode: "disabled", supportsReasoning: false,
        });
        await expect(providers.setPurposeDefault(user, "tools", model.id)).rejects.toThrow("不支持");
        item.supports_text = true;
        item.supports_image_editing = true;
        const [updated] = await applyCatalog(providers, provider.id);
        expect(updated).toMatchObject({ supportsText: true, supportsImageEditing: true });
    }));

it("rate limiting and credential rejection do not replace a successful capability check", () =>
    withAiTestStore(async (store) => {
        let status = 200;
        const { providers, tasks } = await setup(store, createOpenAIMockFetch({
            models: ["legacy"],
            onChat({ body }) {
                expect(body.max_tokens).toBe(160);
                expect(body).not.toHaveProperty("max_completion_tokens");
                return status === 200 ? sseResponse([sseContent("OK"), SSE_DONE])
                    : Response.json({ error: { message: "rejected" } }, { status });
            },
        }));
        const [model] = await providers.listModels(user);
        for (status of [200, 429, 401]) {
            const submitted = await tasks.submit(user, {
                kind: "capability.probe", requestKey: "chat-" + status, confirmUnknownCost: true,
                payload: { purpose: "chat", modelPk: model.id, configurationId: model.configurationId, confirmCall: true },
            });
            const result = await tasks.wait(user, submitted.taskId);
            expect(result.status).toBe(status === 200 ? "succeeded" : "failed");
            if (status !== 200) expect(result.reason).toContain("HTTP " + status);
            expect((await providers.listModels(user))[0].capabilityStates?.chat)
                .toMatchObject({ status: "passed", effective: true });
            expect((await providers.listModels(user))[0].capabilityConfidence).toBe("verified");
        }
    }));

it("resolves special defaults without overriding an explicit or unavailable chat target", () =>
    withAiTestStore(async (store) => {
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "base", supports_text: true, supports_tools: true }, { id: "special", supports_text: true, supports_tools: true }],
        }));
        const [base, special] = await providers.listModels(user);
        await providers.setPurposeDefault(user, "chat", base.id);
        const resolve = (model?: string) => providers.resolveTargetModel(
            user, undefined, model, null, ["tools"],
        );
        expect((await resolve()).model.id).toBe(base.id);
        await providers.setPurposeDefault(user, "tools", special.id);
        expect((await resolve()).model.id).toBe(special.id);
        expect((await providers.resolveTargetModel(user, undefined, undefined, null, [], ["tools"])).model.id).toBe(special.id);
        expect((await resolve(base.id)).model.id).toBe(base.id);
        await expect(resolve("absent")).rejects.toMatchObject({ statusCode: 404 });
        await expect(providers.resolveTargetModel(user, "absent", base.modelId)).rejects.toMatchObject({ statusCode: 404 });
        await providers.updateModel(user, special.id, { supportsText: false });
        await expect(resolve()).rejects.toMatchObject({ statusCode: 400 });
        await expect(providers.resolveTargetModel(user, provider.id, special.modelId, null, ["tools"]))
            .rejects.toMatchObject({ statusCode: 400 });
    }));

it("keeps validated capacity aliases through discovery, override and public model reads", () =>
    withAiTestStore(async (store) => {
        const aliases = ["contextWindow", "context_length", "maxInputTokens", "contextLength"];
        const models = aliases.map((key, i) => ({ id: key, [key]: 1000 + i, secret: "hidden" }));
        const { providers, provider } = await setup(store, createOpenAIMockFetch({ models: [
            ...models,
            { id: "invalid", contextWindow: 0, context_length: -1, maxInputTokens: 0.5,
                contextLength: Number.MAX_SAFE_INTEGER + 1 },
        ] }));
        for (const m of await providers.listModels(user)) {
            await providers.updateModel(user, m.id, { supportsTools: true });
            const { model } = await providers.resolveTargetModel(user, provider.id, m.modelId);
            const expected = m.modelId === "invalid" ? null : 1000 + aliases.indexOf(m.modelId);
            expect(modelCapacity(model.metadataJson)).toBe(expected);
            expect(modelCapacity(m.metadataJson)).toBe(expected);
            expect(m.metadataJson).not.toContain("hidden");
            if (expected === null) {
                for (const key of aliases) expect(JSON.parse(m.metadataJson!)).not.toHaveProperty(key);
            } else expect(JSON.parse(m.metadataJson!)[m.modelId]).toBe(expected);
        }
    }));

it("preserves absent models and previous declarations on partial pages", () =>
    withAiTestStore(async (store) => {
        let page: Record<string, unknown> | undefined;
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "first", supports_tools: true }, "last"],
            onRequest: () => page ? Response.json({ data: [{ id: "first" }], ...page }) : null,
        }));
        const last = (await providers.listModels(user)).find((m) => m.modelId === "last")!;
        await providers.updateModel(user, last.id, { isDefault: true });
        for (page of [
            { has_more: true }, { pagination: { next_cursor: "more" } }, { nextPageToken: "next" },
            { data: [{ id: "first" }, { name: "last" }] }, { data: [{ id: "first" }, { id: "  " }] },
        ]) {
            const rows = await providers.refreshProviderModels(user, provider.id);
            expect(rows.find((m) => m.id === last.id)).toMatchObject({ enabled: true, isDefault: true });
            expect(rows.find((m) => m.modelId === "first")?.supportsTools).toBe(true);
        }
        page = {};
        await expect(providers.refreshProviderModels(user, provider.id)).rejects.toMatchObject({ statusCode: 409 });
        const withdrawn = await applyCatalog(providers, provider.id);
        expect(withdrawn.find((m) => m.id === last.id)).toMatchObject({ enabled: false, isDefault: false });
    }));

it("blocks capability edits and recovery at read stage but permits hiding a model", () =>
    withAiTestStore(async (store) => {
        const { providers } = await setup(store);
        const [model] = await providers.listModels(user);
        vi.stubEnv("AI_ROLLOUT", "*=read");
        try {
            for (const update of [{ supportsVision: true }, { resetCapabilities: true }, { reasoningOverride: null }, { isDefault: true }])
                await expect(providers.updateModel(user, model.id, update)).rejects.toMatchObject({ statusCode: 403 });
            expect((await providers.updateModel(user, model.id, { enabled: false })).enabled).toBe(false);
        } finally {
            vi.unstubAllEnvs();
        }
    }));

it("legacy columns without override metadata are rediscovered rather than trusted", () =>
    withAiTestStore(async (store) => {
        const item = { id: "old", supports_vision: true, supports_tools: false };
        const { providers } = await setup(store, createOpenAIMockFetch({ models: [item] }));
        const [model] = await providers.listModels(user);
        await providers.updateModel(user, model.id, { metadataJson: null });
        item.supports_vision = false;
        item.supports_tools = true;
        expect(await providers.updateModel(user, model.id, { resetCapabilities: true })).toMatchObject({
            supportsVision: false, supportsTools: true,
        });
    }));

it("legacy overrides without a declaration snapshot are reset from the original provider", () =>
    withAiTestStore(async (store) => {
        const { providers } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "old", supports_tools: true, supports_vision: true }],
        }));
        const [model] = await providers.listModels(user);
        await providers.updateModel(user, model.id, {
            metadataJson: null,
            supportsText: false,
            supportsTools: false,
            supportsVision: false,
        });
        const restored = await providers.updateModel(user, model.id, { resetCapabilities: true });
        expect(restored).toMatchObject({
            supportsText: true,
            supportsTools: true,
            supportsVision: true,
        });
    }));

it("拒绝过期预览、撤权后的确认和另一端已替换的用途默认，不改已有模型", () =>
    withAiTestStore(async (store) => {
        let time = 1000;
        const { providers } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "draw", supports_image_generation: true }],
        }), () => time);
        const [model] = await providers.listModels(user);
        const input = { name: "Another", baseUrl: "https://another.test/v1", apiKey: "fixture-only" };
        const { previewId } = await providers.previewProvider(user, input);
        const commit = () => providers.createProvider(user, { ...input, previewId, generationDefault: "draw" });
        try {
            vi.stubEnv("AI_ROLLOUT", "models=read");
            await expect(commit()).rejects.toMatchObject({ statusCode: 403 });
        } finally {
            vi.unstubAllEnvs();
        }
        await providers.setPurposeDefault(user, "imageGeneration", model.id);
        await expect(commit()).rejects.toMatchObject({ statusCode: 409 });
        expect((await providers.resolvePurposeModel(user, "imageGeneration")).model.id).toBe(model.id);
        time += 5 * 60_000;
        await expect(commit()).rejects.toMatchObject({ statusCode: 404 });
        expect(await providers.listProviders(user)).toHaveLength(1);
    }));

it("仅补空缺：主目录和手动否定、非流式及明确缺少 Responses 的代理不能被同名建议覆盖", () =>
    withAiTestStore(async store => {
        const models = [
            { id: "gpt-6.3-astra", supports_vision: false, supports_tools: false, reasoning: false, endpoints: ["v1/chat/completions"] },
            { id: "gpt-6.2-sol", supports_function_calling: true, reasoning: true, supports_native_web_search: false },
            { id: "gpt-6.1-terra", supports_streaming: false },
            { id: "gpt-6-luna", supports_text: false },
            { id: "other", supports_vision: true, web_search: true, endpoints: ["/v1/chat/completions", "/v1/responses"] },
        ];
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now,
            fetchFn: async () => Response.json({ data: models }) });
        const base = { name: "Proxy", baseUrl: "https://example.test/v1", apiKey: "test-key" };
        const preview = await providers.previewProvider(user, base);
        expect(preview.models.map(m => m.chatSuggestion)).toEqual([
            undefined, undefined, undefined, undefined, { nativeWebSearch: { mode: "openai_responses" } },
        ]);
        expect(preview.models[1].vision).toBe(true);
        expect(preview.models[0].fields).toMatchObject({ nativeWebSearch: { value: false, source: "provider" }, tools: { value: false, source: "provider" } });
        const provider = await providers.createProvider(user, { ...base, previewId: preview.previewId });
        const [, sol] = await providers.listModels(user, provider.id);
        expect(sol).toMatchObject({ supportsVision: true, supportsTools: true, supportsReasoning: true, reasoningEfforts: [], nativeWebSearchMode: "disabled" });
        expect(sol.chatSuggestion).toBeUndefined();
        const google = new AiProviderService({ store, encryptionKey: TEST_KEY, now: Date.now, fetchFn: async () => Response.json({ models: [
            { name: "models/gemini-3-pro", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-3-flash", supportedGenerationMethods: ["generateContent"], supports_web_search: false },
        ] }) });
        const gemini = await google.previewProvider(user, { name: "Native", baseUrl: "https://generativelanguage.googleapis.com/v1beta", apiKey: "test-key" });
        expect(gemini.models.map(m => m.chatSuggestion)).toEqual([{ nativeWebSearch: { mode: "gemini_native" } }, undefined]);
    }));

it("官方图片预设和代理建议分别落库，普通未知模型不抢默认，刷新无变化保留模型版本", () =>
    withAiTestStore(async (store) => {
        let time = 1000;
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "gpt-image-2" }, { id: "gpt-image-2.6-flare" }, { id: "unclassified" }, { id: "gpt-6.3-astra" }],
        }), () => time);
        const original = await providers.listModels(user);
        expect(original[0].suggestedImageGeneration).toBe(true);
        expect(original.map((row) => [row.supportsText, row.isDefault, row.supportsImageGeneration])).toEqual([
            [false, false, false], [false, false, false], [true, false, false], [true, true, false],
        ]);
        time++;
        const unchanged = await providers.refreshProviderModels(user, provider.id);
        expect(unchanged.map((m) => m.updatedAt)).toEqual(original.map((m) => m.updatedAt));
        const input = { name: "Official", baseUrl: "https://api.openai.com/v1", apiKey: "fixture-only" };
        const preview = await providers.previewProvider(user, input);
        expect(preview.models[0]).toMatchObject({ source: "preset", chat: false, imageGeneration: true, imageEditing: true });
        const official = await providers.createProvider(user, { ...input, previewId: preview.previewId });
        const [image, alias, unknown, chat] = await providers.listModels(user, official.id);
        expect(image).toMatchObject({ supportsImageGeneration: true, supportsImageEditing: true, isDefault: false });
        expect(alias).toMatchObject({ supportsImageGeneration: false, supportsText: false });
        expect(unknown.isDefault).toBe(false);
        expect(chat).toMatchObject({ isDefault: true, supportsTools: true, supportsVision: true, reasoningCapabilitySource: "preset" });
        await providers.updateModel(user, image.id, { supportsImageEditing: false });
        expect((await providers.refreshProviderModels(user, official.id))[0].supportsImageEditing).toBe(false);
        expect((await providers.updateModel(user, image.id, { resetCapabilities: true })).supportsImageEditing).toBe(true);
    }));


it("keeps false and unknown separate, resets only the selected override and never reroutes withdrawn defaults", () =>
    withAiTestStore(async store => {
        let now = 100;
        const target = { id: "tenant/image:1", supports_image_generation: true, supports_image_editing: false };
        let include = true;
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            onRequest: () => Response.json({ data: [
                ...(include ? [target] : []), { id: "other", supports_image_generation: true },
            ] }),
        }), () => now);
        const [model] = await providers.listModels(user);
        expect(model.fields?.imageEditing).toMatchObject({ value: false, source: "provider", updatedAt: now });
        expect(model.fields?.tools).toMatchObject({ value: null, source: "unknown" });
        await providers.setPurposeDefault(user, "imageGeneration", model.id);
        now++;
        await expect(providers.updateModel(user, model.id, { supportsImageEditing: true })).rejects.toMatchObject({ statusCode: 400 });
        const edited = await providers.updateModel(user, model.id, { alias: "Alias", supportsTools: true });
        expect(edited.fields?.tools).toMatchObject({ value: true, source: "manual", updatedAt: now,
            automatic: { value: null, source: "unknown" } });
        now++;
        const reset = await providers.updateModel(user, model.id, { reset: "tools" });
        expect(reset).toMatchObject({ supportsImageGeneration: true, supportsImageEditing: false, supportsTools: false,
            displayName: "Alias", fields: { imageEditing: model.fields!.imageEditing } });
        include = false;
        const review = await reviewCatalog(providers, provider.id);
        expect(review.models.find(row => row.id === target.id)).toMatchObject({ missing: true, defaults: ["imageGeneration"] });
        await providers.applyExisting(user, provider.id, { previewId: review.previewId, selected: [target.id] });
        await expect(providers.resolvePurposeModel(user, "imageGeneration")).rejects.toMatchObject({ statusCode: 404 });
        await expect(providers.updateModel(user, model.id, { enabled: true })).rejects.toMatchObject({ statusCode: 400 });
        const manual = await providers.updateModel(user, model.id, { convertToManual: true });
        expect(manual).toMatchObject({ manual: true, enabled: true, visibleToUsers: true, missing: false, displayName: "Alias" });
        await providers.refreshProviderModels(user, provider.id);
        expect((await providers.resolvePurposeModel(user, "imageGeneration")).model.modelId).toBe(target.id);
    }));

it("requires explicit selection for tentative unknown text models", () =>
    withAiTestStore(async store => {
        const { providers, provider } = await setup(store, createOpenAIMockFetch({ models: [{ id: "opaque" }] }));
        await expect(providers.resolveTargetModel(user)).rejects.toThrow();
        const fallback = await providers.resolveTargetModel(user, provider.id, "opaque");
        expect(fallback.model.modelId).toBe("opaque");
        expect(fallback.dto.supportsVision).toBe(false);
        expect(fallback.dto.supportsTools).toBe(false);
        expect((await providers.resolveTargetModel(user, provider.id, "opaque")).model.modelId).toBe("opaque");

        const mixedProviders = new AiProviderService({
            store,
            fetchFn: createOpenAIMockFetch({ models: [{ id: "opaque" }, { id: "gpt-4o" }] }),
            now: Date.now,
            encryptionKey: TEST_KEY,
        });
        const mixed = await mixedProviders.createProvider(user, {
            name: "Mixed",
            baseUrl: "https://mixed.example.com/v1",
            apiKey: "fixture-mixed-key",
        });
        const preferred = await mixedProviders.resolveTargetModel(user, mixed.id);
        expect(preferred.model.modelId).toBe("gpt-4o");
    }));

it("persists native endpoints across refresh, binds preview auth and refuses implicit credential forwarding", () =>
    withAiTestStore(async store => {
        const requests: string[] = [];
        const providers = new AiProviderService({ store, encryptionKey: TEST_KEY, now: () => 123,
            fetchFn: createOpenAIMockFetch({ onRequest(url, init) {
                requests.push(url);
                const headers = new Headers(init?.headers);
                expect(headers.get("x-goog-api-key")).toBe("fixture-key");
                expect(headers.has("authorization")).toBe(false);
                return Response.json({ models: [{ name: "models/art", supportedGenerationMethods: ["generateContent"],
                    supports_image_generation: true, inputTokenLimit: 800, outputTokenLimit: 50 }] });
            } }),
        });
        const input = { name: "Native", baseUrl: "https://gateway.example/tenant/v1", apiKey: "fixture-key", protocol: "gemini" as const };
        const preview = await providers.previewProvider(user, input);
        expect(preview.models[0]).toMatchObject({ id: "art", imageProtocol: "gemini", fields: { maxInputTokens: { value: 800 } }, outputLimit: 50 });
        expect(preview.models[0].contextWindow).toBeUndefined();
        await expect(providers.createProvider(user, { ...input, previewId: preview.previewId, protocol: "openai-compatible" }))
            .rejects.toMatchObject({ statusCode: 409 });
        const provider = await providers.createProvider(user, { ...input, previewId: preview.previewId });
        await expect(providers.updateProvider(user, provider.id, { protocol: "anthropic" })).rejects.toMatchObject({ statusCode: 400 });
        const [refreshed] = await providers.refreshProviderModels(user, provider.id);
        expect(refreshed).toMatchObject({ protocol: "gemini", imageProtocol: "gemini", supportsImageEditing: false });
        expect(requests).toEqual([input.baseUrl + "/models", input.baseUrl + "/models"]);
    }));

it("never probes a different tenant for supplemental catalogs", () =>
    withAiTestStore(async store => {
        const requests: string[] = [];
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            onRequest(url) {
                requests.push(url);
                if (url.endsWith("/user/models")) return Response.json({ models: [{ id: "first" }] });
                return Response.json({ data: url.includes("/tenant/") ? [{ id: "second" }]
                    : [{ id: "first", provider: "cliproxyapi" }, { id: "second" }] });
            },
        }));
        const [first] = await providers.listModels(user);
        await providers.updateModel(user, first.id, { convertToManual: true });
        const baseUrl = "https://example.com/tenant/v1";
        await providers.updateProvider(user, provider.id, { baseUrl, apiKey: "replacement-test-only-key" });
        await providers.refreshProviderModels(user, provider.id);
        await expect(providers.updateProvider(user, provider.id, {
            expectedUpdatedAt: provider.updatedAt, apiKey: "stale-test-only-key",
        })).rejects.toMatchObject({ statusCode: 409 });
        expect(requests.filter(url => url.includes("/tenant/"))).toEqual([baseUrl + "/models", baseUrl + "/models"]);
    }));

it("selects an image model within the requested provider; partial primary catalogs lock existing rows", () =>
    withAiTestStore(async store => {
        let partial = false;
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            onRequest: () => Response.json({ data: [
                { id: "paint", supports_image_generation: true }, { id: partial ? "new" : "old" },
            ], partial }),
        }));
        expect((await providers.resolvePurposeModel(user, "imageGeneration", { providerId: provider.id })).model.modelId).toBe("paint");
        partial = true;
        const preview = await reviewCatalog(providers, provider.id);
        expect(preview.models.filter(row => row.locked).map(row => row.id).sort()).toEqual(["old", "paint"]);
        await expect(providers.applyExisting(user, provider.id, {
            previewId: preview.previewId, selected: ["paint"], changes: [{ id: "paint", chat: true }],
        })).rejects.toMatchObject({ statusCode: 400 });
    }));

it("轮换 API Key 时稀疏目录保留历史限制，但不转移旧正向授权或触发 409 死锁", () =>
    withAiTestStore(async store => {
        const item: Record<string, unknown> = { id: "legacy-chat", supports_text: true, supports_streaming: false, supports_tools: true };
        const { providers, provider } = await setup(store, async () => Response.json({ data: [item] }));
        const [initial] = await providers.listModels(user);
        await store.nativeTransaction(db => db.prepare(
            "UPDATE ai_models SET metadata_json=json_set(metadata_json,'$.fields.streaming.source','legacy') WHERE id=?",
        ).run(initial.id));
        delete item.supports_streaming;
        delete item.supports_tools;
        await providers.updateProvider(user, provider.id, { apiKey: "rotated-fixture-key" });
        const [rotated] = await providers.listModels(user);
        expect(rotated.supportsStreaming).toBe(false);
        expect(rotated.supportsTools).toBe(false);
        await expect(providers.resolveTargetModel(user)).rejects.toThrow();
    }));

it("setPurposeDefault 拒绝已弃用的非对话模型，同时保留显式调用能力", () =>
    withAiTestStore(async store => {
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "old-art", deprecated: true, supports_text: false, supports_image_generation: true }],
        }));
        const [oldArt] = await providers.listModels(user);
        await expect(providers.setPurposeDefault(user, "imageGeneration", oldArt.id))
            .rejects.toMatchObject({ statusCode: 400 });
        expect((await providers.resolvePurposeModel(user, "imageGeneration", {
            providerId: provider.id, modelId: "old-art",
        })).model.id).toBe(oldArt.id);
    }));
