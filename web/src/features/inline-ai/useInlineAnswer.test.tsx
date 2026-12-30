import { useLayoutEffect } from "react";
import { expect, test } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import type { AiModelDto } from "../ask/types.ts";
import { notifyAiCapabilitiesChanged, notifyAiModelsChanged, useAiModels } from "../omnibox/useAiModels.ts";
import { AiHandoff } from "./ai-handoff.ts";
import { type InlineAnswer, useInlineAnswer } from "./useInlineAnswer.ts";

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
        enabled: true, visibleToUsers: true, supportsText: true, supportsStreaming: true,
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
    { preference: undefined, tools: true, expected: false },
    { preference: false, tools: true, expected: false },
    { preference: true, tools: false, expected: true },
])("首页原生联网仅按个人偏好发送，不要求模型另有函数调用：$preference", async ({ preference, tools, expected }) => {
    const owner = new AiHandoff("owner");
    const models = [{ id: "native", modelId: "native", providerId: "provider", isDefault: true,
        enabled: true, visibleToUsers: true, supportsText: true, supportsStreaming: true,
        supportsTools: tools, nativeWebSearchMode: "openai_responses" }] as AiModelDto[];
    let answer!: InlineAnswer;
    function Home() {
        const value = useInlineAnswer({ aiHandoff: owner, models });
        useLayoutEffect(() => { answer = value; });
        return null;
    }
    const sends: unknown[] = [];
    await withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: {}, tools: { documents: true, webSearch: true } });
        if (path === "/api/preferences") return okEnvelopeResponse({ aiGenerationDefaults: { tools: { webSearch: preference, documents: false } } });
        if (path === "/api/ai/chat/stream") sends.push(JSON.parse(String(init?.body)).tools);
        return new Response(null, { status: 403 });
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("问题"));
        expect(sends).toEqual([tools ? { documents: false, apps: false, webSearch: expected } : { webSearch: expected }]);
    }));
});

test("首页再次提问先读取最新偏好，关闭联网或读取失败不复用上一次授权", () => {
    const owner = new AiHandoff("owner");
    const models = [{ id: "A", modelId: "A", providerId: "provider", isDefault: true,
        enabled: true, visibleToUsers: true, supportsText: true, supportsStreaming: true,
        supportsTools: true, nativeWebSearchMode: "openai_responses" }] as AiModelDto[];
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
        enabled: true, visibleToUsers: true, supportsText: true, supportsStreaming: true,
        supportsTools: false, nativeWebSearchMode: id === "C" ? "openai_responses" : "disabled" })) as AiModelDto[];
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
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ defaults: { chat, nativeWebSearch }, tools: { documents: true } });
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
        enabled: true, visibleToUsers: true, supportsText: true, supportsStreaming: true, supportsTools: false,
        configurationId: "current-" + id }) as AiModelDto;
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
        { models: [{ ...current[1], supportsText: false }], defaults: {} },
        { models: [], defaults: {} },
    ];
    const sends: string[] = [];
    return withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path === "/api/ai/capabilities") return okEnvelopeResponse({ ...responses.shift(), tools: { documents: true } });
        if (path === "/api/preferences") return okEnvelopeResponse({});
        if (path === "/api/ai/chat/stream" && typeof init?.body === "string") {
            const request = JSON.parse(init.body);
            sends.push(request.modelId + ":" + request.configurationId);
        }
        return new Response(null, { status: 403 });
    }, () => withMounted(async ({ render, actFlush }) => {
        await render(<EscapeLayerProvider><Home /></EscapeLayerProvider>);
        await actFlush(() => answer.ask("服务商默认改为 B"));
        await actFlush(() => answer.ask("个人默认改为新模型 C"));
        for (const question of ["专项模型 A 不再支持工具", "只剩非对话模型", "没有可用模型"]) {
            await actFlush(() => answer.ask(question));
            expect(answer.view?.status).toBe("failed");
        }
        expect(sends).toEqual(["B:current-B", "C:current-C"]);
    }));
});

test("首页默认模型已隐藏时提示重选，不改投另一可用模型", () => {
    const owner = new AiHandoff("owner");
    const models = [{ id: "other", modelId: "other", providerId: "provider", isDefault: true }] as AiModelDto[];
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
    const models = [{ id: "first", modelId: "first", providerId: "provider" }] as AiModelDto[];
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
