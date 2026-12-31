import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { expect, test, vi } from "vitest";
import type { AiProviderDto } from "@shared/ai/types.ts";
import type { ProviderSavePayload } from "./ProviderDialog.tsx";
import { withMounted, type MountedDomContext } from "../../testing/react.ts";
import { jsonResponse, okEnvelopeResponse, withMockFetch } from "../../testing/helpers.ts";
import { createDeferred } from "../../lib/deferred.ts";
import { setInputValue } from "../ask/test-helpers.ts";

const writable = vi.hoisted(() => vi.fn(() => true));
vi.mock("../ask/ai-access.tsx", () => ({ useAiPolicy: () => ({ can: writable, authorize: async () => writable() }) }));

function expectBlocked(ctx: MountedDomContext, reason?: string) {
    const apply = ctx.mustQuery<HTMLButtonElement>('[data-ai-action="apply-models"]');
    expect(apply.disabled).toBe(true);
    const description = ctx.mustQuery("#ai-apply-reason").textContent;
    expect(description).toBeTruthy();
    if (reason) expect(description).toContain(reason);
    expect(apply.getAttribute("aria-describedby")).toContain("ai-apply-reason");
}

const baseUrl = "https://example.test/tenant/v1";
const preview = {
    previewId: "preview-1", imageDefaults: "reviewed", complete: true, models: [{
        id: "raw-id", displayName: "Other name", chat: true, streaming: true, imageProtocol: "openai",
        imageGeneration: false, imageEditing: false, suggestedImageGeneration: true, source: "suggestion",
    }],
};

async function mount(ctx: MountedDomContext, editing: AiProviderDto | null = null, prefill = true, options?: { action?: "manual" | "review"; quickConnect?: boolean; defaults?: { imageGeneration: string; imageDefaults?: string } }) {
    // UI primitives need the DOM installed by withMounted before module evaluation.
    const { ProviderDialog } = await import("./ProviderDialog.tsx");
    const save = vi.fn<(payload: ProviderSavePayload) => Promise<string | null | { conflict: string }>>(async (_payload: ProviderSavePayload) => "请重试");
    const render = () => ctx.render(<EscapeLayerProvider><ProviderDialog open editingProvider={editing} isAdmin working={false}
        defaults={{ imageDefaults: "reviewed" }} {...options} onSave={save} onClose={() => {}} /></EscapeLayerProvider>);
    await render();
    const fill = (id: string, value: string) => ctx.actFlush(() => {
        const field = ctx.mustQuery<HTMLInputElement | HTMLTextAreaElement>(`#${id}`);
        setInputValue(field, value, ctx.env.win);
    });
    const click = (label: string) => ctx.actFlush(() => {
        const target = ctx.query(`[aria-label="${label}"]`) ?? Array.from(ctx.document.querySelectorAll("button"))
            .find((button) => button.textContent?.trim() === label);
        if (!target) throw new Error(`找不到 ${label}: ${ctx.document.body.textContent}`);
        target.click();
    });
    if (!editing && prefill) {
        await fill("ai-provider-name", "Proxy");
        await fill("ai-provider-base-url", baseUrl);
        await fill("ai-api-key", "test-key");
    }
    return { click, fill, save, render };
}

test("预览不采纳建议或默认；仅提交用户修改，撤权时保留修改且不提交", async () => {
    const fetch = vi.fn(async () => okEnvelopeResponse(preview));
    try {
        await withMockFetch(fetch, () => withMounted(async (ctx) => {
            const { click, save, render } = await mount(ctx);
            await click("获取模型");
            expect(fetch).toHaveBeenCalledTimes(1);
            await click("添加并应用");
            const first = save.mock.calls[0][0];
            expect(first.previewId).toBe(preview.previewId);
            expect(first.changes).toBeUndefined();
            expect(first.generationDefault).toBeUndefined();
            await click("raw-id 图片生成");
            await click("raw-id 设为我的生成默认");
            await click("raw-id 对话");
            await click("添加并应用");
            expect(save.mock.calls[1][0]).toMatchObject({
                changes: [{ id: "raw-id", imageGeneration: true, chat: false }], generationDefault: "raw-id",
                expectedImageDefaults: "reviewed",
            });
            writable.mockReturnValue(false);
            await render();
            expect(ctx.document.body.textContent).toContain("未提交的选择已保留");
            expectBlocked(ctx);
            expect(save).toHaveBeenCalledTimes(2);
            writable.mockReturnValue(true);
            await render();
            await click("添加并应用");
            expect(save.mock.calls[2][0]).toEqual(save.mock.calls[1][0]);
        }));
    } finally {
        writable.mockReturnValue(true);
    }
});

test("连接否定优先于手动设置，未知用途仍可手动选为对话候选", async () => {
    const fields = {
        provider: { source: "provider", value: false },
        legacy: { source: "legacy", value: false },
        derived: { source: "derived", value: false },
        manual: { source: "manual", value: true, automatic: { source: "derived", value: false } },
        unknown: { source: "unknown", value: false },
    };
    const models = Object.entries(fields).map(([id, chat]) => ({
        ...preview.models[0], id, chat: id === "manual", fields: { chat },
    }));
    await withMockFetch(async () => okEnvelopeResponse({ ...preview, models }), () => withMounted(async ctx => {
        const { click, save } = await mount(ctx);
        await click("获取模型");
        for (const id of ["provider", "legacy", "derived", "manual"]) {
            await click(id + " 对话");
            expect(ctx.mustQuery('[aria-label="' + id + ' 对话"]').getAttribute("aria-checked")).toBe("false");
        }
        expect(ctx.document.body.textContent).not.toContain("默认对话候选");
        expect(ctx.mustQuery('section[aria-label="derived"]').textContent).toContain("推断不支持");
        expect(ctx.mustQuery('section[aria-label="manual"]').textContent).toContain("推断不支持");
        await click("unknown 对话");
        expect(ctx.mustQuery('section[aria-label="unknown"]').textContent).toContain("默认对话候选");
        await click("添加并应用");
        expect(save.mock.calls[0][0].changes).toEqual([{ id: "unknown", chat: true }]);
    }));
});

test("目录快照与页面偏好不一致时不能确认替换旧默认", () =>
    withMockFetch(async () => okEnvelopeResponse(preview), () => withMounted(async (ctx) => {
        const { click } = await mount(ctx, null, true, { defaults: { imageGeneration: "X", imageDefaults: "stale" } });
        await click("获取模型");
        await click("raw-id 图片生成");
        expect(ctx.document.body.textContent).toContain("默认偏好已变化");
        expect(ctx.query('[aria-label="raw-id 设为我的生成默认"]')).toBeNull();
    })));
test("手动添加去重、独立指定用途，重试不重复创建或访问目录", async () => {
    const fetch = vi.fn(async () => okEnvelopeResponse(preview));
    await withMockFetch(fetch, () => withMounted(async (ctx) => {
        const { click, fill, save } = await mount(ctx);
        await click("按 ID 添加");
        expectBlocked(ctx, "请填写模型 ID");
        await fill("ai-manual-ids", "a\na,b");
        expectBlocked(ctx, "2 个模型选择用途");
        await click("a 对话");
        await click("b 图片编辑");
        await click("b 设为我的编辑默认");
        await click("添加并应用");
        await click("添加并应用");
        const first = save.mock.calls[0][0];
        expect(first.manualModels).toMatchObject([{ id: "a", chat: true }, { id: "b", imageEditing: true, imageGeneration: false }]);
        expect(first.previewId).toBeUndefined();
        expect(first.editingDefault).toBe("b");
        expect(first.requestKey).toBeTruthy();
        expect(save.mock.calls[1][0].requestKey).toBe(first.requestKey);
        await click("b 图片生成");
        await click("添加并应用");
        expect(save.mock.calls[2][0].requestKey).not.toBe(first.requestKey);
        expect(fetch).not.toHaveBeenCalled();
    }));
});

test("连接提示保留代理前缀、标出明文传输；预览按服务端协议与目录来源展示", () =>
    withMockFetch(async () => okEnvelopeResponse({ ...preview, protocol: "anthropic", models: [{
        ...preview.models[0], chat: false, fields: {
            chat: { value: false, source: "legacy", version: "1", updatedAt: 1 },
            tools: { value: true, source: "modelsDev", version: "1", updatedAt: 1 },
            vision: { value: true, source: "liteLLM", version: "1", updatedAt: 1 },
        },
    }] }), () => withMounted(async ctx => {
        const { click, fill } = await mount(ctx);
        await fill("ai-provider-base-url", "http://example.test/tenant/v1/models");
        await fill("ai-api-key", "test-key");
        expect(ctx.mustQuery("#ai-api-key-hint").textContent).toBe("密钥接收地址：http://example.test/tenant/v1");
        expect(ctx.mustQuery('[data-slot="dialog-footer"] [data-ai-risk="http"]').textContent).toContain("密钥可能泄露");
        await ctx.actFlush(() => ctx.mustQuery("summary").click());
        expect(ctx.query('[aria-label="接口协议"]')).not.toBeNull();
        expect(ctx.document.body.textContent).not.toMatch(/扩展目录|发现方式/);
        await click("获取模型");
        expect(ctx.mustQuery('[data-ai-action="apply-models"]').getAttribute("aria-describedby")).toContain("ai-http-risk");
        expect(ctx.document.body.textContent).toContain("Anthropic Messages");
        for (const label of ["历史连接声明", "明确不支持", "Models.dev", "LiteLLM"])
            expect(ctx.document.body.textContent).toContain(label);
        expect(ctx.document.body.textContent).not.toMatch(/验证通过|已验证|默认对话候选/);
        expect(ctx.query('[aria-label="raw-id 图片生成"]')).toBeNull();
    })));

test("Gemini 粘贴目录地址后按实际 ID 去重，非法路径不可提交", () => withMounted(async ctx => {
    const { click, fill, save } = await mount(ctx);
    await fill("ai-provider-base-url", "https://GENERATIVELANGUAGE.GOOGLEAPIS.COM:443/v1beta/models/");
    await fill("ai-api-key", "test-key");
    await click("按 ID 添加");
    await fill("ai-manual-ids", "models/");
    expect(ctx.document.body.textContent).toContain("请输入有效的 Gemini 模型 ID");
    await fill("ai-manual-ids", "models/models/foo");
    expect(ctx.document.body.textContent).toContain("请输入有效的 Gemini 模型 ID");
    await fill("ai-manual-ids", "models/foo\nfoo\ntenant/a:1\t\t对话");
    await click("foo 图片生成");
    await click("添加并应用");
    expect(save.mock.calls[0][0].manualModels).toMatchObject([
        { id: "foo", imageGeneration: true }, { id: "tenant/a:1", chat: true },
    ]);
}));

test("取消后忽略延迟返回；租户地址变更清空已输入凭据", async () => {
    const pending = createDeferred<Response>();
    await withMockFetch(() => pending.promise, () => withMounted(async (ctx) => {
        const { click, fill } = await mount(ctx);
        await click("获取模型");
        await click("取消获取");
        await fill("ai-provider-base-url", "https://example.test/other/v1");
        await ctx.actFlush(() => pending.resolve(okEnvelopeResponse(preview)));
        expect(ctx.mustQuery<HTMLInputElement>("#ai-api-key").value).toBe("");
        expect(ctx.document.body.textContent).not.toContain("raw-id");
    }));
});

test("编辑 Gemini 时等价地址保留原根的 /models，变更租户或来源须重新填密钥", () => withMounted(async (ctx) => {
    const root = "https://gateway.example/tenant/models";
    const { click, fill, save } = await mount(ctx, {
        id: "p", ownerUserId: "owner", scope: "user", baseUrl: root, protocol: "gemini", name: "Proxy",
        apiKeyMasked: "***", discoveryMode: "auto", enabled: true, createdAt: 0, updatedAt: 0,
    });
    for (const url of [`${root}/`, "HTTPS://GATEWAY.example:443/tenant/models//"]) {
        await fill("ai-provider-base-url", url);
        expect(ctx.mustQuery("#ai-api-key-hint").textContent).toBe(`密钥接收地址：${root}`);
        expect(ctx.mustQuery<HTMLInputElement>("#ai-api-key").required).toBe(false);
    }
    await fill("ai-api-key", "new-key");
    expect(ctx.mustQuery("#ai-api-key-hint").textContent).toBe(`密钥接收地址：${root}`);
    await click("保存");
    expect(save.mock.calls[0][0].apiKey).toBe("new-key");
    for (const url of ["https://gateway.example/Tenant/models", "https://other.example/tenant/models"]) {
        await fill("ai-provider-base-url", url);
        expect(ctx.mustQuery<HTMLInputElement>("#ai-api-key").value).toBe("");
        await click("保存");
        expect(save).toHaveBeenCalledTimes(1);
    }
}));

test.each([
    { baseUrl: "https://gateway.example/v1", address: "HTTPS://Gateway.example:443/v1/", protocol: "openai-compatible", authMode: "key", discoveryMode: "openai-compatible" },
    { baseUrl: "http://localhost:11434", address: "HTTP://LOCALHOST:11434/", protocol: "ollama", authMode: "none", discoveryMode: "auto" },
] as const)("编辑等价地址不重置 $protocol 认证和目录偏好", item => withMounted(async ctx => {
    const { click, fill, save } = await mount(ctx, {
        id: "p", ownerUserId: "owner", scope: "user", name: "Proxy", baseUrl: item.baseUrl,
        protocol: item.protocol, authMode: item.authMode, discoveryMode: item.discoveryMode,
        apiKeyMasked: "", enabled: true, createdAt: 0, updatedAt: 0,
    });
    if (item.authMode === "key") await fill("ai-api-key", "rotated-key");
    await fill("ai-provider-base-url", item.address);
    await click("保存");
    expect(save.mock.calls[0]?.[0]).toMatchObject({
        protocol: item.protocol, authMode: item.authMode, discoveryMode: item.discoveryMode,
        apiKey: item.authMode === "key" ? "rotated-key" : "",
    });
}));

test.each(["user", "system"] as const)("编辑 %s 连接切换协议后返回，不重置原地址和目录设置", scope => withMounted(async ctx => {
    const { click, save } = await mount(ctx, {
        id: "p", ownerUserId: scope === "user" ? "owner" : null, scope, baseUrl, name: "Proxy",
        protocol: "openai-compatible", discoveryMode: "openai-compatible", apiKeyMasked: "***",
        enabled: true, createdAt: 0, updatedAt: 0,
    });
    await ctx.actFlush(() => ctx.mustQuery("summary").click());
    expect(ctx.document.body.textContent).not.toMatch(/扩展目录|发现方式/);
    await chooseOption(ctx, "接口协议", "Gemini 原生");
    await chooseOption(ctx, "接口协议", "OpenAI 兼容");
    await click("保存");
    expect(save.mock.calls[0]?.[0]).toMatchObject({
        scope, baseUrl, protocol: "openai-compatible", discoveryMode: "openai-compatible", apiKey: "",
    });
}));

test("编辑仅原地址可保留密钥，系统付费用途须明确同意", () => withMounted(async (ctx) => {
    const { click, fill, save } = await mount(ctx, {
        id: "p", ownerUserId: null, scope: "system", baseUrl, name: "Proxy", apiKeyMasked: "***",
        discoveryMode: "auto", enabled: true, createdAt: 0, updatedAt: 0, sharedUsagePending: true,
    });
    await click("保存");
    expect(save.mock.calls[0][0].approveSharedUsage).toBeUndefined();
    await fill("ai-provider-base-url", "https://example.test/new");
    await click("保存");
    expect(save).toHaveBeenCalledTimes(1);
    await fill("ai-api-key", "new-key");
    await ctx.actFlush(() => ctx.mustQuery('[role="checkbox"]').click());
    await click("保存");
    expect(save.mock.calls[1][0]).toMatchObject({ apiKey: "new-key", approveSharedUsage: true });
}));

test("预设仅填未手改字段，切换接收地址后重新索取密钥", () => withMounted(async (ctx) => {
    const { click, fill } = await mount(ctx, null, false);
    async function choose(label: string) {
        await click("服务商预设");
        const item = Array.from(ctx.document.querySelectorAll<HTMLElement>('[data-slot="select-item"]'))
            .find((element) => element.textContent?.trim() === label);
        if (!item) throw new Error(`找不到预设 ${label}`);
        await ctx.actFlush(() => item.click(), 20);
    }
    await choose("DeepSeek");
    expect(ctx.mustQuery<HTMLInputElement>("#ai-provider-name").value).toBe("DeepSeek");
    await fill("ai-provider-name", "My proxy");
    await fill("ai-api-key", "secret");
    await choose("Gemini");
    expect(ctx.mustQuery<HTMLInputElement>("#ai-provider-name").value).toBe("My proxy");
    expect(ctx.mustQuery<HTMLInputElement>("#ai-provider-base-url").value).toBe("https://generativelanguage.googleapis.com/v1beta");
    expect(ctx.mustQuery<HTMLInputElement>("#ai-api-key").value).toBe("");
    await fill("ai-provider-base-url", baseUrl);
    await choose("OpenRouter");
    expect(ctx.mustQuery<HTMLInputElement>("#ai-provider-base-url").value).toBe(baseUrl);
}));

test("空目录及保存后预览过期可返回重新获取，不提交旧预览", async () => {
    let requests = 0;
    await withMockFetch(async () => {
        requests++;
        return okEnvelopeResponse({ ...preview, previewId: `p${requests}`, models: requests === 1 ? [] : preview.models });
    }, () => withMounted(async (ctx) => {
        const { click, save } = await mount(ctx);
        await click("获取模型");
        expect(ctx.document.body.textContent).toContain("目录中没有模型");
        await click("获取模型");
        save.mockResolvedValueOnce({ conflict: "预览已过期，请重新获取" });
        await click("添加并应用");
        expect(ctx.document.body.textContent).toContain("预览已过期");
        expectBlocked(ctx, "重新获取目录");
        await click("返回连接设置");
        await click("获取模型");
        await click("添加并应用");
        expect(save.mock.calls.map(([payload]) => payload.previewId)).toEqual(["p2", "p3"]);
    }));
});

test("添加时对话能力须单独确认，关闭对话清除确认但保留图片编辑", async () => {
    const result = { ...preview, models: [{ ...preview.models[0], chatSuggestion: {
        vision: true, tools: true, nativeWebSearch: { mode: "openai_responses" },
    } }] };
    await withMockFetch(async () => okEnvelopeResponse(result), () => withMounted(async (ctx) => {
        const { click, save } = await mount(ctx);
        await click("获取模型");
        expect(ctx.document.body.textContent).toContain("视觉、工具");
        expect(ctx.document.body.textContent).toContain("联网仅配置协议");
        await click("添加并应用");
        expect(save.mock.calls[0][0].changes).toBeUndefined();
        await click("raw-id 确认对话能力建议");
        await click("添加并应用");
        expect(save.mock.calls[1][0].changes).toEqual([{ id: "raw-id", acceptChatSuggestions: true }]);
        await click("raw-id 图片编辑");
        await click("raw-id 对话");
        await click("添加并应用");
        expect(save.mock.calls[2][0].changes).toEqual([{ id: "raw-id", chat: false, imageEditing: true }]);
    }));
});

test("完整目录下架影响在筛选后保留，取消选择撤销确认", () => {
    const removed = { ...preview.models[0], id: "old", changed: true, missing: true, defaults: ["chat"] };
    return withMockFetch(async () => okEnvelopeResponse({ ...preview, models: [removed] }), () => withMounted(async (ctx) => {
        const { click, save } = await mount(ctx, {
            id: "p", ownerUserId: "owner", scope: "user", baseUrl, name: "Proxy", apiKeyMasked: "***",
            discoveryMode: "auto", enabled: true, createdAt: 0, updatedAt: 0,
        }, false, { action: "review" });
        await click("获取模型");
        await click("old 应用差异");
        expectBlocked(ctx, "确认更新影响");
        await click("确认更新影响");
        await click("old 应用差异");
        expect(save).not.toHaveBeenCalled();
        await click("old 应用差异");
        await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLInputElement>('[aria-label="搜索模型名称或 ID"]'), "other", ctx.env.win));
        expect(ctx.document.body.textContent).toContain("old：停止派发");
        expect(ctx.document.body.textContent).toContain("影响默认用途：对话");
        expectBlocked(ctx);
        await click("确认更新影响");
        await click("应用选中项");
        expect(save.mock.calls[0][0]).toMatchObject({ selected: ["old"], previewId: preview.previewId });
    }));
});

test("无目录差异时仅批量确认可见且已开对话的建议，取消行后不再提交确认", async () => {
    const result = { ...preview, models: ["chat-a", "chat-b", "other", "chat-off", "chat-manual", "chat-locked", "chat-missing"].map(id => ({
        ...preview.models[0], id, displayName: id, suggestedImageGeneration: false, chatSuggestion: { tools: true },
        chat: id !== "chat-off", manual: id === "chat-manual", locked: id === "chat-locked", missing: id === "chat-missing",
    })) };
    await withMockFetch(async () => okEnvelopeResponse(result), () => withMounted(async (ctx) => {
        const { click, save } = await mount(ctx, {
            id: "p", ownerUserId: "owner", scope: "user", baseUrl, name: "Proxy", apiKeyMasked: "***",
            discoveryMode: "auto", enabled: true, createdAt: 0, updatedAt: 0,
        }, false, { action: "review" });
        await click("获取模型");
        expect(ctx.document.body.textContent).not.toContain("无需应用");
        expect(ctx.document.body.textContent).toContain("3 个对话能力建议未确认");
        await chooseOption(ctx, "筛选模型", "需确认");
        await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLInputElement>('[aria-label="搜索模型名称或 ID"]'), "chat-", ctx.env.win));
        await click("确认当前列表中的 2 项对话能力建议");
        expect(ctx.document.body.textContent).toContain("没有匹配的模型");
        await chooseOption(ctx, "筛选模型", "全部");
        await click("chat-a 应用差异");
        await click("应用选中项");
        const payload = save.mock.calls[0][0];
        expect(payload.selected).toEqual(["chat-b"]);
        expect(payload.changes).toEqual([{ id: "chat-b", acceptChatSuggestions: true }]);
        expect(payload.generationDefault).toBeUndefined();
        expect(payload.editingDefault).toBeUndefined();
        await click("chat-b 确认对话能力建议");
        expectBlocked(ctx);
    }));
});

test("批量确认只采纳当前筛选的生成建议，不顺带开启编辑或默认", async () => {
    const result = { ...preview, models: ["art-one", "art-two", "other"].map((id) => ({
        ...preview.models[0], id, displayName: id, chat: false,
    })) };
    await withMockFetch(async () => okEnvelopeResponse(result), () => withMounted(async (ctx) => {
        const { click, save } = await mount(ctx);
        await click("获取模型");
        await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLInputElement>('[aria-label="搜索模型名称或 ID"]'), "art-", ctx.env.win));
        await click("确认当前列表中的 2 项生成建议");
        await click("添加并应用");
        const payload = save.mock.calls[0][0];
        expect(payload.changes).toEqual([{ id: "art-one", imageGeneration: true }, { id: "art-two", imageGeneration: true }]);
        expect(payload.generationDefault).toBeUndefined();
        expect(payload.editingDefault).toBeUndefined();
    }));
});

test("保存中禁止返回和重复派发；冲突后保留旧选择供比对，不沿用确认", () => {
    let request = 0;
    const models = [{ ...preview.models[0], changed: true, fields: { chat: { value: false, source: "provider", conflictingSupportAt: 12345 } } }];
    return withMockFetch(async () => okEnvelopeResponse({ ...preview, models, previewId: `p${++request}` }), () => withMounted(async ctx => {
        const { click, save } = await mount(ctx, {
            id: "p", ownerUserId: "owner", scope: "user", baseUrl, name: "服务商".repeat(30), apiKeyMasked: "***",
            discoveryMode: "auto", enabled: true, createdAt: 0, updatedAt: 0,
        }, false, { action: "review" });
        await click("获取模型");
        expect(ctx.mustQuery('[data-ai-risk="declaration"]').textContent).toContain("声明冲突");
        expectBlocked(ctx, "选择要应用的模型");
        await click("raw-id 图片生成");
        const pending = createDeferred<{ conflict: string }>();
        save.mockReturnValueOnce(pending.promise);
        await click("应用选中项");
        await click("返回重新获取");
        await click("保存中…");
        expect(save).toHaveBeenCalledTimes(1);
        await ctx.actFlush(() => pending.resolve({ conflict: "目录已变更" }));
        expect(ctx.mustQuery('[data-ai-conflict="provider"]').textContent).toContain("目录已变更");
        expectBlocked(ctx, "重新获取目录");
        await click("返回重新获取");
        await click("获取模型");
        expect(ctx.mustQuery("[data-ai-previous-selection]").textContent).toContain("raw-id · 开启图片生成");
        expectBlocked(ctx, "选择要应用的模型");
        await click("raw-id 应用差异");
        await click("应用选中项");
        expect(save.mock.calls[1][0]).toMatchObject({ selected: ["raw-id"], previewId: "p2" });
        expect(save.mock.calls[1][0].changes).toBeUndefined();
    }));
});

test("旧连接修订失效后仅刷新连接，不自动向新地址发送密钥", async () => {
    const provider: AiProviderDto = {
        id: "p", ownerUserId: "owner", scope: "user", baseUrl, name: "Proxy", apiKeyMasked: "***",
        discoveryMode: "auto", enabled: true, createdAt: 0, updatedAt: 1,
    };
    const changed = { ...provider, baseUrl: "http://proxy.test/" + "tenant".repeat(90), updatedAt: 2 };
    const requests: [string, string][] = [];
    await withMockFetch(async (input, init) => {
        requests.push([String(input), String(init?.body ?? "")]);
        if (requests.length === 1) return jsonResponse({ status: false, message: "连接已改变" }, 409);
        if (requests.length === 2) return okEnvelopeResponse([changed]);
        return okEnvelopeResponse(preview);
    }, () => withMounted(async ctx => {
        const { click } = await mount(ctx, provider, false, { action: "review" });
        await click("获取模型");
        await click("刷新连接");
        expect(requests).toHaveLength(2);
        expect(requests[1]).toEqual(["/api/ai/providers", ""]);
        expect(ctx.document.body.textContent).toContain(changed.baseUrl);
        expect(ctx.mustQuery('[data-ai-risk="http"]').textContent).toContain("HTTP 明文");
        await click("获取模型");
        expect(requests[2]).toEqual(["/api/ai/providers/p/preview", JSON.stringify({ expectedUpdatedAt: 2 })]);
    }));
});

test("快捷连接主动核对后遇过期，返回仍须重新核对，不直存", () =>
    withMockFetch(async () => okEnvelopeResponse(preview), () => withMounted(async ctx => {
        const { click, fill, save } = await mount(ctx, null, false, { quickConnect: true });
        await fill("ai-api-key", "test-key");
        await ctx.actFlush(() => ctx.mustQuery("summary").click());
        await click("预览并筛选模型");
        await click("raw-id 图片生成");
        save.mockResolvedValueOnce({ conflict: "预览过期" });
        await click("添加并应用");
        await click("返回连接设置");
        expect(ctx.query('[data-ai-action="save-provider"]')).toBeNull();
        await click("获取模型");
        expect(save).toHaveBeenCalledTimes(1);
        expect(ctx.mustQuery('[aria-label="raw-id 图片生成"]').getAttribute("aria-checked")).toBe("false");
        expect(ctx.mustQuery("[data-ai-previous-selection]").textContent).toContain("开启图片生成");
    })));

test("共享付费用途仅对已核对凭据有效，撤权后不能带批准保存", async () => {
    try {
        await withMounted(async ctx => {
            const { click, fill, save, render } = await mount(ctx, {
                id: "p", ownerUserId: null, scope: "system", baseUrl, name: "Proxy", apiKeyMasked: "***",
                discoveryMode: "auto", enabled: true, createdAt: 0, updatedAt: 0, sharedUsagePending: true,
            });
            const approve = ctx.mustQuery('[data-ai-action="approve-shared-usage"]');
            await ctx.actFlush(() => approve.click());
            await fill("ai-api-key", "replacement");
            expect(approve.getAttribute("aria-checked")).toBe("false");
            await ctx.actFlush(() => approve.click());
            writable.mockReturnValue(false);
            await render();
            await click("保存");
            expect(save).not.toHaveBeenCalled();
            await ctx.actFlush(() => approve.click());
            await click("保存");
            expect(save.mock.calls[0][0].approveSharedUsage).toBeUndefined();
        });
    } finally {
        writable.mockReturnValue(true);
    }
});

test("保存中切换账户，旧响应不恢复密钥、选择或冲突提示", () =>
    withMockFetch(async () => okEnvelopeResponse(preview), () => withMounted(async ctx => {
        const { click, save } = await mount(ctx);
        const pending = createDeferred<{ conflict: string }>();
        save.mockReturnValueOnce(pending.promise);
        await click("获取模型");
        await click("raw-id 图片生成");
        await click("添加并应用");
        expect(save).toHaveBeenCalledTimes(1);
        const { ProviderDialog } = await import("./ProviderDialog.tsx");
        await ctx.render(<EscapeLayerProvider><ProviderDialog open expectedUserId="next" editingProvider={null} isAdmin working={false}
            onSave={save} onClose={() => {}} /></EscapeLayerProvider>);
        await ctx.actFlush(() => pending.resolve({ conflict: "旧账户目录冲突" }));
        expect(ctx.mustQuery<HTMLInputElement>("#ai-api-key").value).toBe("");
        expect(ctx.mustQuery<HTMLInputElement>("#ai-provider-base-url").value).toBe("");
        expect(ctx.document.body.textContent).not.toMatch(/raw-id|旧账户目录冲突/);
        expect(ctx.query('[data-ai-action="apply-models"]')).toBeNull();
    })));

async function chooseOption(ctx: MountedDomContext, name: string, label: string) {
    await ctx.actFlush(() => ctx.mustQuery('[aria-label="' + name + '"]').click());
    const item = Array.from(ctx.document.querySelectorAll<HTMLElement>('[data-slot="select-item"]'))
        .find((element) => element.textContent?.trim() === label);
    if (!item) throw new Error("找不到 " + label);
    await ctx.actFlush(() => item.click(), 20);
}

test("Ollama 本机免认证须主动选择，切换协议清除密钥；非图片协议只提交对话和别名", () => withMounted(async (ctx) => {
    const { click, fill, save } = await mount(ctx, null, false);
    await chooseOption(ctx, "服务商预设", "Ollama");
    await fill("ai-api-key", "temporary");
    await click("本机免认证");
    expect(ctx.query("#ai-api-key")).toBeNull();
    await click("按 ID 添加");
    expect(ctx.document.activeElement?.id).toBe("ai-manual-ids");
    await fill("ai-manual-ids", "local:latest");
    await ctx.actFlush(() => setInputValue(ctx.mustQuery<HTMLInputElement>('[aria-label="local:latest 别名"]'), "本地对话", ctx.env.win));
    await click("local:latest 对话");
    expect(ctx.query('[aria-label="local:latest 图片生成"]')).toBeNull();
    await click("添加并应用");
    expect(save.mock.calls[0][0]).toMatchObject({
        apiKey: "", protocol: "ollama", authMode: "none", manualModels: [{ id: "local:latest", alias: "本地对话", chat: true }],
    });
    expect(save.mock.calls[0][0].manualModels?.[0].imageProtocol).toBeUndefined();
    await click("返回连接设置");
    expect(ctx.document.activeElement?.textContent).toBe("按 ID 添加");
    await click("本机免认证");
    await fill("ai-api-key", "temporary");
    await ctx.actFlush(() => ctx.mustQuery("summary").click());
    await chooseOption(ctx, "接口协议", "Anthropic Messages");
    expect(ctx.mustQuery<HTMLInputElement>("#ai-api-key").value).toBe("");
    expect(ctx.query('[aria-label="本机免认证"]')).toBeNull();
}));

test("窄窗核对原值与建议；筛选后只提交选中项，取消选择同时清除默认与覆盖", async () => {
    const id = "art-" + "x".repeat(220);
    const original = { ...preview.models[0], displayName: "旧模型", price: "旧价格" };
    const result = { ...preview, models: [id, "other"].map((raw) => ({
        ...original, id: raw, displayName: "新模型", previous: original, changed: true, price: "新价格", outputLimit: 777,
    })) };
    await withMockFetch(async () => okEnvelopeResponse(result), () => withMounted(async (ctx) => {
        Object.defineProperty(ctx.env.win, "innerWidth", { value: 340, configurable: true });
        const { click, save } = await mount(ctx, {
            id: "p", ownerUserId: "owner", scope: "user", baseUrl, name: "Proxy", apiKeyMasked: "***",
            discoveryMode: "auto", enabled: true, createdAt: 0, updatedAt: 0,
        }, false, { action: "review", defaults: { imageGeneration: "old-pk", imageDefaults: "reviewed" } });
        await click("获取模型");
        const search = ctx.mustQuery<HTMLInputElement>('[aria-label="搜索模型名称或 ID"]');
        expect(ctx.document.activeElement).toBe(search);
        expect(ctx.document.body.textContent).toContain("旧价格");
        expect(ctx.document.body.textContent).toContain("新价格");
        expect(ctx.document.body.textContent).toContain("777 Token");
        await click("other 图片生成");
        await click("other 设为我的生成默认");
        await click("other 应用差异");
        await ctx.actFlush(() => setInputValue(search, "art-", ctx.env.win));
        await click(id + " 图片生成");
        await click(id + " 设为我的生成默认");
        expectBlocked(ctx);
        await click("确认替换默认模型");
        await click("确认更新影响");
        await click("应用选中项");
        expect(save.mock.calls[0][0]).toMatchObject({
            selected: [id], changes: [{ id, imageGeneration: true }], generationDefault: id, replaceDefaults: true,
            expectedImageDefaults: "reviewed",
        });
    }));
});

test("重新识别时保护手动模型和不完整主目录的存量模型，不把它们计入批量建议", async () => {
    const result = { ...preview, complete: false, models: [
        { ...preview.models[0], id: "manual", manual: true, imageEditing: true },
        { ...preview.models[0], id: "old", locked: true, imageEditing: true },
        ...["one", "two"].map((id) => ({ ...preview.models[0], id, changed: true })),
    ] };
    await withMockFetch(async () => okEnvelopeResponse(result), () => withMounted(async (ctx) => {
        const { click, save } = await mount(ctx, {
            id: "p", ownerUserId: "owner", scope: "user", baseUrl, name: "Proxy", apiKeyMasked: "***",
            discoveryMode: "auto", enabled: true, createdAt: 0, updatedAt: 0,
        }, false, { action: "review" });
        await click("获取模型");
        for (const id of ["manual", "old"]) {
            await click(id + " 图片生成");
            expect(ctx.query(`[aria-label="${id} 设为我的编辑默认"]`)).toBeNull();
        }
        await click("确认当前列表中的 2 项生成建议");
        await click("应用选中项");
        expect(save.mock.calls[0][0].selected).toEqual(["one", "two"]);
    }));
});

test("手动列表修正错误保留行编辑，替换不可见默认仍需确认", () => withMounted(async (ctx) => {
    const { click, fill, save } = await mount(ctx, null, true, { defaults: { imageGeneration: "", imageDefaults: "reviewed" } });
    await click("按 ID 添加");
    await fill("ai-manual-ids", "art");
    await click("art 图片生成");
    await click("art 设为我的生成默认");
    await fill("ai-manual-ids", "bad\tname\t其他\nart");
    expectBlocked(ctx);
    await fill("ai-manual-ids", "art");
    expect(ctx.document.body.textContent).toContain("原模型不可用");
    expectBlocked(ctx);
    await click("确认替换默认模型");
    await click("添加并应用");
    expect(save.mock.calls[0][0]).toMatchObject({
        generationDefault: "art", replaceDefaults: true, expectedImageDefaults: "reviewed", manualModels: [{ id: "art", imageGeneration: true }],
    });
}));

test("表格粘贴不把别名当作 ID，同一 ID 的冲突须解决后再提交", () => withMounted(async (ctx) => {
    const { click, fill, save } = await mount(ctx);
    await click("按 ID 添加");
    const batch = "a\tAlias A\t对话\nb\t别名\t生成、编辑";
    await fill("ai-manual-ids", batch + "\nb\t另一名称\t生成");
    expect(ctx.document.body.textContent).toContain("同一 ID 的别名或用途不一致");
    expectBlocked(ctx);
    await fill("ai-manual-ids", batch);
    await click("添加并应用");
    expect(save.mock.calls[0][0].manualModels).toEqual([
        { id: "a", alias: "Alias A", chat: true, imageGeneration: false, imageEditing: false },
        { id: "b", alias: "别名", chat: false, imageGeneration: true, imageEditing: true, imageProtocol: "openai" },
    ]);
}));

test("P1-01/P1-11: 快捷模式切换预设强制同步地址并清 Key；更正错误 Key 后生成新 requestKey", () => withMounted(async (ctx) => {
    const { fill, click, save } = await mount(ctx, null, false, { quickConnect: true });
    // Choose custom preset, enter custom URL and key
    await chooseOption(ctx, "服务商预设", "自定义");
    await fill("ai-provider-base-url", "https://old-relay.example/v1");
    await fill("ai-api-key", "sk-old-secret");
    // Switch back to OpenAI preset (URL field hides); hint MUST reflect api.openai.com and key must be cleared
    await chooseOption(ctx, "服务商预设", "OpenAI");
    expect(ctx.document.body.textContent).toContain("api.openai.com");
    expect(ctx.document.body.textContent).not.toContain("old-relay.example");
    expect(ctx.mustQuery<HTMLInputElement>("#ai-api-key").value).toBe("");

    await chooseOption(ctx, "服务商预设", "自定义");
    await fill("ai-provider-base-url", "https://api.openai.com/v1");
    await fill("ai-api-key", "sk-same");
    await chooseOption(ctx, "服务商预设", "OpenAI");
    expect(ctx.mustQuery<HTMLInputElement>("#ai-api-key").value).toBe("");
    // P1-11: bad key fails, correcting key uses a fresh requestKey (no 409)
    save.mockResolvedValueOnce("401 密钥无效");
    await fill("ai-api-key", "sk-wrong");
    await click("连接并保存");
    const firstKey = save.mock.calls[0][0].requestKey as string;
    expect(firstKey).toBeTruthy();

    // Retrying identical input keeps same requestKey (idempotent)
    await fill("ai-api-key", " sk-wrong ");
    save.mockResolvedValueOnce("401 密钥无效");
    await click("连接并保存");
    expect(save.mock.calls[1][0].requestKey).toBe(firstKey);

    // Changing API key mints a brand-new requestKey
    save.mockResolvedValueOnce(null);
    await fill("ai-api-key", "sk-right");
    await click("连接并保存");
    const thirdKey = save.mock.calls[2][0].requestKey as string;
    expect(thirdKey).toBeTruthy();
    expect(thirdKey).not.toBe(firstKey);
}));
