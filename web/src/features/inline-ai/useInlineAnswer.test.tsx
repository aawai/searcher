import { useLayoutEffect } from "react";
import { expect, test } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import type { AiModelDto } from "../ask/types.ts";
import { notifyAiCapabilitiesChanged, notifyAiModelsChanged, useAiModels } from "../omnibox/useAiModels.ts";
import { AiHandoff } from "./ai-handoff.ts";
import { type InlineAnswer, useInlineAnswer } from "./useInlineAnswer.ts";

const chatModel = {
    fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
    enabled: true, visibleToUsers: true, supportsText: true, supportsStreaming: true,
    displayName: "Chat", supportsVision: false, supportsReasoning: false, reasoningEfforts: [],
    defaultReasoningEffort: null, reasoningCapabilitySource: "unknown", updatedAt: 1,
} satisfies Partial<AiModelDto>;

test("首页等待同配置的新默认模型，忽略迟到的旧模型列表", async () => {
    const owner = new AiHandoff("owner");
    let answer!: InlineAnswer;
    function Home() {
        const models = useAiModels(true, owner.owner);
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const catalog = (id: string) => okEnvelopeResponse(["A", "B"].map((modelId) => ({
        id: modelId, modelId, providerId: "provider", configurationId: "same",
        ...chatModel,
        isDefault: id === modelId,
    })));
    const slow = Promise.withResolvers<Response>();
    const latest = Promise.withResolvers<Response>();
    const responses = [catalog("A"), slow.promise, latest.promise];
    const sends: string[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/models") return responses.shift()!;
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: {}, tools: {} });
        if (path === "/api/ai/chat/stream") {
            sends.push(JSON.parse(String(init?.body)).modelId);
            return new Response(null, { status: 403 });
        }
        return okEnvelopeResponse({});
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(notifyAiModelsChanged);
        await actFlush(notifyAiModelsChanged);
        await actFlush(() => answer.ask("保留问题"));
        expect(answer.open).toBe(true);
        expect(sends).toEqual([]);
        await actFlush(() => slow.resolve(catalog("A")));
        expect(sends).toEqual([]);
        await actFlush(() => latest.resolve(catalog("B")));
        expect(sends).toEqual(["B"]);
    }));
});

test.each([
    { done: { branchRevision: 5 }, revision: 2, branchRevision: 5 },
    { done: { revision: 3, activeLeafMessageId: "reply" }, revision: 3, branchRevision: 4 },
])("首页接力保留首帧修订并独立应用完成帧：$done", async ({ done, revision, branchRevision }) => {
    const owner = new AiHandoff("owner");
    const models = [{ id: "A", modelId: "A", providerId: "provider", isDefault: true,
        ...chatModel,
        supportsTools: true }] satisfies AiModelDto[];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const tools = { documents: true, apps: true, webSearch: false };
    const encoder = new TextEncoder();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } }));
    let sent: unknown;
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: {}, tools });
        if (path === "/api/preferences") return okEnvelopeResponse({ aiGenerationDefaults: { tools } });
        sent = JSON.parse(String(init?.body));
        return response;
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("问题"));
        expect(sent).toMatchObject({ tools, inheritedTools: ["documents", "apps"] });
        const meta = { conversationId: "conv", userMessageId: "user", assistantMessageId: "reply", revision: 2, branchRevision: 4 };
        await actFlush(() => stream.enqueue(encoder.encode(`event: meta\ndata: ${JSON.stringify(meta)}\n\n`)));
        expect(owner.getLive("conv")?.conversation.conversation).toMatchObject({ revision: 2, branchRevision: 4 });
        const finished: unknown[] = [];
        owner.subscribe("conv", event => { if (!event.isStreaming) finished.push(event.conversation.conversation); });
        await actFlush(() => {
            stream.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify(done)}\n\n`));
            stream.close();
        });
        expect(finished).toEqual([expect.objectContaining({ revision, branchRevision, activeLeafMessageId: "reply" })]);
    }));
});

test.each([
    { preference: undefined, tools: true, expected: false },
    { preference: false, tools: true, expected: false },
    { preference: true, tools: false, expected: true },
])("首页原生联网仅按个人偏好发送，不要求模型另有函数调用：$preference", async ({ preference, tools, expected }) => {
    const owner = new AiHandoff("owner");
    const models = [{ id: "native", modelId: "native", providerId: "provider", isDefault: true,
        ...chatModel,
        supportsTools: tools, nativeWebSearchMode: "openai_responses" }] satisfies AiModelDto[];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const sends: Record<string, unknown>[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: {}, tools: { documents: true, webSearch: true } });
        if (path === "/api/preferences") return okEnvelopeResponse({ aiGenerationDefaults: { tools: { webSearch: preference } } });
        if (path === "/api/ai/chat/stream") sends.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 403 });
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("问题"));
        expect(sends.map(request => request.tools)).toEqual([tools ? { documents: false, apps: false, webSearch: expected } : { webSearch: expected }]);
        expect(sends[0].inheritedTools).toEqual(expected ? ["webSearch"] : undefined);
        expect(sends[0]).not.toHaveProperty("interaction");
    }));
});

test("首页再次提问先读取最新偏好，关闭联网或读取失败不复用上一次授权", () => {
    const owner = new AiHandoff("owner");
    const models = [{ id: "A", modelId: "A", providerId: "provider", isDefault: true,
        ...chatModel,
        supportsTools: true, nativeWebSearchMode: "openai_responses" }] satisfies AiModelDto[];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const sends: boolean[] = [];
    const next = Promise.withResolvers<Response>();
    const prefs = (webSearch: boolean) => okEnvelopeResponse({ aiGenerationDefaults: { tools: { webSearch } } });
    const responses = [prefs(true), next.promise, new Response(null, { status: 503 })];
    return withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: {}, tools: { webSearch: true } });
        if (path === "/api/preferences") return responses.shift()!;
        if (path === "/api/ai/chat/stream") sends.push(JSON.parse(String(init?.body)).tools.webSearch);
        return new Response(null, { status: 403 });
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("第一次"));
        expect(sends).toEqual([true]);
        let waiting!: Promise<void>;
        await actFlush(() => { waiting = answer.ask("关闭联网后"); });
        expect(sends).toEqual([true]);
        await actFlush(async () => { next.resolve(prefs(false)); await waiting; });
        expect(sends).toEqual([true, false]);
        await actFlush(() => answer.ask("偏好尚不确定"));
        expect(answer.view?.status).toBe("failed");
        expect(sends).toEqual([true, false]);
    }));
});

test("首页每次提问按最新用途默认选择接收方，专项模型失效不改投或静默取消联网", () => {
    const owner = new AiHandoff("owner");
    const models = ["A", "B", "C"].map(id => ({ id, modelId: id, providerId: "provider", isDefault: id === "A",
        ...chatModel,
        supportsTools: true, nativeWebSearchMode: id === "C" ? "openai_responses" : "disabled" })) satisfies AiModelDto[];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    let chat = "A", nativeWebSearch = "C", webSearch = false;
    const sends: string[] = [];
    return withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: { chat, nativeWebSearch }, tools: { documents: true, webSearch: true } });
        if (path === "/api/preferences") return okEnvelopeResponse({ aiGenerationDefaults: { tools: { webSearch, documents: false } } });
        if (path === "/api/ai/chat/stream" && typeof init?.body === "string") {
            const request = JSON.parse(init.body);
            sends.push(request.modelId + (request.tools?.webSearch ? ":web" : ""));
        }
        return new Response(null, { status: 403 });
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("普通对话"));
        chat = "B";
        await actFlush(() => answer.ask("另一端改了默认模型"));
        webSearch = true;
        await actFlush(() => answer.ask("按专项默认联网"));
        for (nativeWebSearch of ["", "missing", "A"]) {
            await actFlush(() => answer.ask("失效时不可改投"));
            expect(answer.view?.status).toBe("failed");
        }
        expect(sends).toEqual(["A", "B", "C:web"]);
    }));
});

test("首页从本次返回的模型列表选择和发送，失效的工具专项默认不得退回纯对话", () => {
    const owner = new AiHandoff("owner");
    const model = (id: string, isDefault: boolean) => ({ id, modelId: id, providerId: "provider", isDefault,
        ...chatModel, supportsTools: false,
        configurationId: "current-" + id }) satisfies AiModelDto;
    const cached = [model("A", true)];
    const current = [model("A", false), model("B", true), model("C", false)];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models: cached });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const responses = [
        { models: current, defaults: {} },
        { models: current, defaults: { chat: "C" } },
        { models: current, defaults: { chat: "C", tools: "A" } },
        { models: [current[0], { ...current[1], providerId: "another-provider" }], defaults: {}, withdrawnDefault: true },
        { models: [{ ...current[1], supportsText: false }], defaults: {} },
        { models: [], defaults: {} },
    ];
    let documents = false;
    const sends: string[] = [];
    return withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ ...responses.shift(), tools: { documents: true } });
        if (path === "/api/preferences") return okEnvelopeResponse({
            aiGenerationDefaults: { tools: { documents } },
        });
        if (path === "/api/ai/chat/stream" && typeof init?.body === "string") {
            const request = JSON.parse(init.body);
            sends.push(request.modelId + ":" + request.configurationId);
        }
        return new Response(null, { status: 403 });
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("服务商默认改为 B"));
        await actFlush(() => answer.ask("个人默认改为新模型 C"));
        documents = true;
        await actFlush(() => answer.ask("专项模型 A 不再支持工具"));
        expect(answer.view?.status).toBe("failed");
        documents = false;
        for (const question of ["星标已下架", "只剩非对话模型", "没有可用模型"]) {
            await actFlush(() => answer.ask(question));
            expect(answer.view?.status).toBe("failed");
        }
        expect(sends).toEqual(["B:current-B", "C:current-C"]);
    }));
});

test("首页按实际模型推理档位和工具路由，每次提问重新应用偏好", () => {
    const owner = new AiHandoff("owner");
    const models: AiModelDto[] = ["A", "B", "C"].map(id => ({
        ...chatModel, id, modelId: id, providerId: "provider", isDefault: false, supportsReasoning: true,
        reasoningEfforts: ["none", "high"], supportsTools: id === "C",
    })) satisfies AiModelDto[];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    let reasoning = "B", reasoningEffort = "high", documents = false;
    let globalEffort: string | undefined;
    const requests: unknown[] = [];
    return withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({
            defaults: { chat: "A", reasoning, tools: "C" }, tools: { documents: true },
        });
        if (path === "/api/preferences") return okEnvelopeResponse({ aiGenerationDefaults: {
            default: { reasoningEffort: globalEffort },
            models: { A: { reasoningEffort }, B: { maxTokens: 800 }, C: { reasoningEffort: "high" } },
            tools: { documents },
        } });
        if (path === "/api/ai/chat/stream") requests.push(JSON.parse(String(init?.body)));
        return new Response(null, { status: 403 });
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("高推理"));
        expect(requests[0]).toMatchObject({ modelId: "B", reasoningEffort: "high", maxTokens: 800 });
        reasoning = "";
        await actFlush(() => answer.ask("推理默认已下架"));
        expect(answer.view?.status).toBe("failed");
        expect(requests).toHaveLength(1);
        documents = true;
        await actFlush(() => answer.ask("优先使用文档工具"));
        expect(requests[1]).toMatchObject({
            modelId: "C", reasoningEffort: "high", tools: { documents: true }, inheritedTools: ["documents"],
        });
        documents = false;
        reasoningEffort = "none";
        await actFlush(() => answer.ask("关闭推理和文档"));
        expect(requests[2]).toMatchObject({ modelId: "A", reasoningEffort: "none" });
        models[0].capabilityStates = {
            reasoning: { effective: false, declared: true, status: "failed" },
        } as AiModelDto["capabilityStates"];
        await actFlush(() => answer.ask("关闭推理时探测失败仍可普通提问"));
        expect(requests[3]).toMatchObject({ modelId: "A" });
        expect(requests[3]).not.toHaveProperty("reasoningEffort");

        reasoning = "B";
        globalEffort = "high";
        await actFlush(() => answer.ask("单模型关闭推理优先于全局高推理，不改投专项模型"));
        expect(requests[4]).toMatchObject({ modelId: "A" });
        expect(requests[4]).not.toHaveProperty("reasoningEffort");
    }));
});

test("首页默认模型已隐藏时提示重选，不改投另一可用模型", () => {
    const owner = new AiHandoff("owner");
    const models = [{ ...chatModel, supportsTools: false, id: "other", modelId: "other", providerId: "provider", isDefault: true }] satisfies AiModelDto[];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const sends: string[] = [];
    return withMockFetch(async (input) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: { chat: "" }, tools: {} });
        if (path !== "/api/preferences") sends.push(path);
        return okEnvelopeResponse({});
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("不要改投"));
        expect(answer.view?.status).toBe("failed");
        expect(sends).toEqual([]);
    }));
});

test("首页读取默认模型期间更改设置，迟到的旧选择不能发送问题", async () => {
    const capabilities = Promise.withResolvers<Response>();
    const owner = new AiHandoff("owner");
    const models = [{ ...chatModel, isDefault: false, supportsTools: false, id: "first", modelId: "first", providerId: "provider" }] satisfies AiModelDto[];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const sends: string[] = [];
    await withMockFetch(async (input) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return capabilities.promise;
        if (path === "/api/ai/chat/stream") sends.push(path);
        return okEnvelopeResponse({});
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        let first!: Promise<void>;
        await actFlush(() => { first = answer.ask("原问题"); });
        await actFlush(notifyAiCapabilitiesChanged);
        await actFlush(async () => {
            capabilities.resolve(okEnvelopeResponse({ defaults: { chat: "first" }, tools: {} }));
            await first;
        });
        expect(answer.view?.status).toBe("failed");
        expect(sends).toEqual([]);
    }));
});

test("首页默认对话指向不可自动选用的模型时拒绝发送，不改投其他模型", async () => {
    const owner = new AiHandoff("owner");
    const models = [
        {
            ...chatModel,
            id: "legacy", modelId: "legacy", providerId: "provider", isDefault: false, supportsTools: false,
            capabilityStates: {
                chat: { declared: true, effective: true, automatic: false, status: "unverified", availability: "tentative" },
            },
        },
        { ...chatModel, id: "other", modelId: "other", providerId: "provider", isDefault: true, supportsTools: false },
    ] as AiModelDto[];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const sends: string[] = [];
    await withMockFetch(async (input) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: { chat: "legacy" }, tools: {} });
        if (path === "/api/ai/chat/stream") sends.push(path);
        return okEnvelopeResponse({});
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("不要改投"));
        expect(answer.view?.status).toBe("failed");
        expect(sends).toEqual([]);
    }));
});

test("首页纯文本非工具模型在模型列表刷新完成后仍启用外置联网搜索", async () => {
    const owner = new AiHandoff("owner");
    const plain = {
        ...chatModel,
        id: "plain", modelId: "plain", providerId: "provider", configurationId: "same",
        isDefault: true, supportsTools: false, nativeWebSearchMode: "disabled" as const,
    };
    let answer!: InlineAnswer;
    function Home() {
        const models = useAiModels(true, owner.owner);
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const delayedCatalog = Promise.withResolvers<Response>();
    const sends: Record<string, unknown>[] = [];
    let catalogCall = 0;
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/models") {
            catalogCall++;
            return catalogCall === 1 ? okEnvelopeResponse([plain]) : delayedCatalog.promise;
        }
        if (path === "/api/ai/capabilities") {
            return okEnvelopeResponse({
                defaults: {},
                tools: { documents: false, apps: false, webSearch: true },
                webSearch: { externalConfigured: true, externalProvider: "searxng", preferNative: true },
            });
        }
        if (path === "/api/preferences") {
            return okEnvelopeResponse({ aiGenerationDefaults: { tools: { webSearch: true } } });
        }
        if (path === "/api/ai/chat/stream") {
            sends.push(JSON.parse(String(init?.body)));
            return new Response(null, { status: 403 });
        }
        return okEnvelopeResponse({});
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        // Trigger refresh so model transitions null -> plain while settings stays unchanged.
        await actFlush(notifyAiModelsChanged);
        await actFlush(() => answer.ask("查天气"));
        expect(sends).toEqual([]);
        await actFlush(() => delayedCatalog.resolve(okEnvelopeResponse([plain])));
        expect(sends).toHaveLength(1);
        expect(sends[0].tools).toEqual({ webSearch: true });
        expect(sends[0].inheritedTools).toEqual(["webSearch"]);
    }));
});

test("首页 Gemini 原生联网与文档检索冲突时拦截发送并提示错误", async () => {
    const owner = new AiHandoff("owner");
    const gemini = {
        ...chatModel,
        id: "gem", modelId: "gemini-2.5-pro", providerId: "provider", configurationId: "same",
        isDefault: true, supportsTools: true, nativeWebSearchMode: "gemini_native" as const,
        fields: {
            chat: { value: true, source: "provider", version: "1", updatedAt: 1 },
            tools: { value: true, source: "provider", version: "1", updatedAt: 1 },
            nativeWebSearch: { value: "gemini_native", source: "provider", version: "1", updatedAt: 1 },
        },
    };
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models: [gemini] });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const sends: unknown[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") {
            return okEnvelopeResponse({
                defaults: { chat: "gem", tools: "gem", nativeWebSearch: "gem" },
                tools: { documents: true, apps: false, webSearch: false },
                webSearch: { externalConfigured: false, externalProvider: null, preferNative: true },
            });
        }
        if (path === "/api/preferences") {
            return okEnvelopeResponse({ aiGenerationDefaults: { tools: { documents: true, webSearch: true } } });
        }
        if (path === "/api/ai/chat/stream") {
            sends.push(init?.body);
            return new Response(null, { status: 500 });
        }
        return okEnvelopeResponse({});
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("总结并联网"));
        expect(sends).toEqual([]);
        expect(answer.view?.failureReason).toContain("请在 AI 问答中选择支持本次请求的模型");
    }));
});
