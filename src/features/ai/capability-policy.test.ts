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
        ]).toEqual([false, false, false, true, false]);
        expect((await providers.resolveTargetModel(user)).model.id).toBe(a.id);
        await expect(
            providers.resolvePurposeModel(user, "imageGeneration"),
        ).rejects.toThrow("选择模型");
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
        await expect(
            providers.resolvePurposeModel(user, "imageGeneration", { spaceId }),
        ).rejects.toMatchObject({ statusCode: 404 });
        await providers.setPurposeDefault(
            user,
            "imageGeneration",
            null,
            spaceId,
        );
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
        const item = { id: "model", supports_tools: true };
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
            const [row] = await providers.refreshProviderModels(user, provider.id);
            expect(row.capabilityStates?.tools.status).toBe("expired");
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
                { baseUrl: "https://two.example.test/v1" },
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
        expect((await submit(checks, request)).ok).toBe(false);
        expect(sent).toBe(0);
        account = SECOND_USER;
        expect((await submit(defaults, choice)).status).toBe(404);
        expect(
            (await submit(checks, { ...request, confirmCall: true })).status,
        ).toBe(404);
        account = TEST_USER;
        for (let i = 0; i < 2; i++)
            expect(
                await expectOk(
                    await submit(checks, { ...request, confirmCall: true }),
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
                return Response.json({ data: requests === 1 ? [{ id: "a" }] : [{ id: "a" }, { id: "b" }] });
            },
        }), () => 1234);
        const stale = providers.refreshProviderModels(user, provider.id);
        await started.promise;
        if (change === "refresh") await providers.refreshProviderModels(user, provider.id);
        else await providers.updateProvider(user, provider.id, { apiKey: "new-key" });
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
        const data = [{ id: "a" }];
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            onRequest: () => Response.json({ data }),
        }));
        const [model] = await providers.listModels(user);
        await providers.updateModel(user, model.id, { displayName: "custom" });
        for (const id of ["a", " a "]) {
            data[1] = { id };
            expect(await providers.refreshProviderModels(user, provider.id)).toMatchObject([
                { id: model.id, displayName: "custom", isDefault: true },
            ]);
        }
    }));

it("automatic chat skips non-streaming models without redirecting explicit targets", () =>
    withAiTestStore(async (store) => {
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "offline", supports_streaming: false }, "online"],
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
            models: ["bad", "good"],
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
        await expect(providers.resolveTargetModel(user, provider.id, bad.modelId))
            .rejects.toThrow("未返回内容");
    }));

it("auto discovery keeps consulting the extension after a discriminator disappears", () =>
    withAiTestStore(async (store) => {
        let first = true;
        let extensions = 0;
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            onRequest(url) {
                if (url.endsWith("/user/models")) {
                    extensions++;
                    return Response.json({ models: [{ id: "extended" }] });
                }
                return Response.json({ data: [{ id: "standard", provider: first ? "cliproxyapi" : undefined }] });
            },
        }));
        const ext = (await providers.listModels(user)).find((m) => m.modelId === "extended")!;
        await providers.updateModel(user, ext.id, { isDefault: true });
        first = false;
        const refreshed = await providers.refreshProviderModels(user, provider.id);
        expect(extensions).toBe(2);
        await providers.updateProvider(user, provider.id, { baseUrl: "https://example.com/v1/" });
        expect((await providers.listModels(user)).find((m) => m.id === ext.id)).toMatchObject({
            enabled: true, visibleToUsers: true, isDefault: true,
        });
        await providers.updateProvider(user, provider.id, { baseUrl: "https://example.com/v2" });
        expect(extensions).toBe(3);
        expect(refreshed.find((m) => m.id === ext.id)).toMatchObject({
            enabled: true, visibleToUsers: true, isDefault: true,
        });
    }));

it("a failed auto probe does not pin the extension for subsequent key changes", () =>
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
        await providers.updateProvider(user, provider.id, { apiKey: "replacement-test-only-key" });
        expect((await providers.listModels(user))[0].supportsImageGeneration).toBe(true);
    }));

it("failed extension refresh preserves model preferences until withdrawal is confirmed", () =>
    withAiTestStore(async (store) => {
        let mode = "full";
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            models: ["standard"],
            onRequest(url) {
                if (!url.endsWith("/user/models")) return null;
                if (mode === "down") return new Response(null, { status: 503 });
                if (mode === "invalid") return Response.json({ models: [{ id: "standard" }, { name: "extended" }] });
                if (mode === "partial") return Response.json({ has_more: true, data: [{ id: "standard" }] });
                return Response.json({ models: mode === "full"
                    ? [{ id: "extended" }, { id: "standard", supports_image_generation: true }]
                    : [{ id: "standard" }] });
            },
        }));
        await providers.updateProvider(user, provider.id, { discoveryMode: "cliproxyapi" });
        const ext = (await providers.listModels(user)).find((m) => m.modelId === "extended")!;
        await providers.updateModel(user, ext.id, { isDefault: true });
        for (mode of ["down", "partial", "invalid", "full"]) {
            const refreshed = await providers.refreshProviderModels(user, provider.id);
            expect(refreshed.find((m) => m.id === ext.id)).toMatchObject({
                enabled: true, visibleToUsers: true, isDefault: true,
            });
            expect(refreshed.find((m) => m.modelId === "standard")?.supportsImageGeneration).toBe(true);
        }
        mode = "withdrawn";
        const refreshed = await providers.refreshProviderModels(user, provider.id);
        expect(refreshed.find((m) => m.id === ext.id)).toMatchObject({
            enabled: false, visibleToUsers: false, isDefault: false,
        });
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
        await providers.updateModel(user, model.id, {
            supportsText: true, supportsVision: false, supportsTools: false,
            supportsImageGeneration: false, supportsImageEditing: true, imageProtocol: "gemini",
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
        const [updated] = await providers.refreshProviderModels(user, provider.id);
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
        }
    }));

it("resolves special defaults without overriding an explicit or unavailable chat target", () =>
    withAiTestStore(async (store) => {
        const { providers, provider } = await setup(store, createOpenAIMockFetch({
            models: [{ id: "base", supports_tools: true }, { id: "special", supports_tools: true }],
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
        const withdrawn = await providers.refreshProviderModels(user, provider.id);
        expect(withdrawn.find((m) => m.id === last.id)).toMatchObject({ enabled: false, isDefault: false });
    }));

it("blocks capability edits and recovery at read stage but permits hiding a model", () =>
    withAiTestStore(async (store) => {
        const { providers } = await setup(store);
        const [model] = await providers.listModels(user);
        vi.stubEnv("AI_ROLLOUT", "*=read");
        try {
            for (const update of [{ supportsVision: true }, { resetCapabilities: true }, { reasoningOverride: null }])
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
