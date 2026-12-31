import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { expect, test, vi } from "vitest";
import { aiStage, type AiRollout } from "@shared/ai/rollout.ts";
import { purposes, type CapabilityMatrix } from "@shared/ai/capability.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import { ConfirmedAccountProvider } from "../../app/confirmed-account.tsx";
import { bindApiAccount } from "../../lib/api.ts";
import { createDeferred } from "../../lib/deferred.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";

const model: AiModelDto = {
    id: "image", providerId: "p", displayName: "Image", modelId: "gpt-image-2",
    enabled: true, providerEnabled: true, visibleToUsers: true, isDefault: false,
    supportsText: false, supportsStreaming: false, supportsVision: false,
    supportsTools: false, supportsReasoning: false, reasoningEfforts: [],
    defaultReasoningEffort: null, reasoningCapabilitySource: "unknown", updatedAt: 1,
};

function button(document: Document, name: string) {
    return Array.from(document.querySelectorAll("button")).find((el) => el.textContent?.trim() === name);
}

const focus = () => { window.dispatchEvent(new window.Event("focus")); };

test("权限加载、失败重试、保存前撤权及恢复只提交实际修改", async () => {
    const first = createDeferred<Response>();
    const save = vi.fn(async () => null);
    let rollout = () => first.promise;
    await withMockFetch(async () => rollout(), () => withMounted(async (ctx) => {
        // UI primitives require the DOM installed by withMounted.
        const { ReasoningConfigDialog } = await import("./ReasoningConfigDialog.tsx");
        const render = (owner: string) => ctx.render(
            <EscapeLayerProvider><ConfirmedAccountProvider owner={owner}>
                <ReasoningConfigDialog open model={model} working={false} onSave={save}
                    onRefresh={async () => {}} onRevert={vi.fn()} onClose={vi.fn()} />
            </ConfirmedAccountProvider></EscapeLayerProvider>,
        );
        const text = () => ctx.document.body.textContent;
        const generation = () => ctx.document.querySelector<HTMLElement>('[aria-label="生成图片"]')!;
        const click = (name: string) => ctx.actFlush(() => button(ctx.document, name)!.click());
        await render("one");
        expect(text()).toContain("正在获取模型权限");
        await ctx.actFlush(() => first.reject(new Error("offline")));
        expect(text()).toContain("权限获取失败");
        expect(button(ctx.document, "保存")).toBeUndefined();
        rollout = async () => okEnvelopeResponse(aiStage("write"));
        await click("重试");
        expect(text()).toContain("不允许发送验证请求");
        expect(text()).not.toContain("推荐：");
        await click("保存");
        expect(save).not.toHaveBeenCalled();
        await ctx.actFlush(() => generation().click());
        expect(generation().getAttribute("aria-checked")).toBe("true");
        rollout = async () => okEnvelopeResponse({ ...aiStage("read"), reason: "account" });
        await click("保存");
        expect(save).not.toHaveBeenCalled();
        expect(text()).toContain("当前账户仅允许查看");
        expect(text()).toContain("更改尚未提交");
        expect(button(ctx.document, "恢复自动")).toBeUndefined();
        rollout = async () => okEnvelopeResponse(aiStage("send"));
        await ctx.actFlush(focus);
        rollout = async () => okEnvelopeResponse({ models: "send" });
        await click("保存");
        expect(save).not.toHaveBeenCalled();
        expect(text()).toContain("权限获取失败");
        rollout = async () => okEnvelopeResponse(aiStage("write"));
        await click("重试");
        await click("保存");
        expect(save).toHaveBeenCalledWith("image", undefined, undefined, { supportsImageGeneration: true });
        rollout = async () => { throw new Error("offline"); };
        await click("保存");
        expect(text()).toContain("权限获取失败");
        expect(save).toHaveBeenCalledTimes(1);
        rollout = async () => okEnvelopeResponse(aiStage("write"));
        await click("重试");
        const delayed = createDeferred<Response>();
        rollout = () => delayed.promise;
        await click("保存");
        await render("two");
        expect(generation().getAttribute("aria-checked")).toBe("false");
        await ctx.actFlush(() => delayed.resolve(okEnvelopeResponse(aiStage("send"))));
        expect(save).toHaveBeenCalledTimes(1);
    }));
});

test("图片权限单独控制两项验证，待确认共享用量禁止验证，验证直接提交无需费用弹窗", async () => {
    const mixed = {
        ...model, supportsText: true, supportsStreaming: true, configurationId: "c".repeat(64),
        supportsImageGeneration: true, supportsImageEditing: true,
        capabilityStates: Object.fromEntries(purposes.map((purpose) => [purpose, {
            effective: purpose !== "tools", declared: purpose !== "tools", status: "unverified",
            canProbe: purpose === "tools" || purpose === "imageGeneration" ? true : purpose === "vision" ? false : undefined,
            availability: purpose === "chat" ? "tentative" : "available",
        }])) as CapabilityMatrix,
    };
    let policy: AiRollout = { ...aiStage("send"), images: "read" };
    const calls: string[] = [];
    bindApiAccount("one");
    await withMockFetch(async (url) => {
        if (requestPath(url) === "/api/ai/rollout") return okEnvelopeResponse(policy);
        calls.push(requestPath(url));
        return okEnvelopeResponse({ status: "succeeded", attempts: calls.length === 4 ? [{ receiptConflict: true }] : [] });
    }, () => withMounted(async (ctx) => {
        // UI primitives require the DOM installed by withMounted.
        const { ReasoningConfigDialog } = await import("./ReasoningConfigDialog.tsx");
        const render = (pending: boolean) => ctx.render(
            <EscapeLayerProvider><ConfirmedAccountProvider owner="one">
                <ReasoningConfigDialog open model={mixed} working={false} sharedUsagePending={pending}
                    onRefresh={async () => {}} onSave={vi.fn()} onRevert={vi.fn()} onClose={vi.fn()} />
            </ConfirmedAccountProvider></EscapeLayerProvider>,
        );
        const verify = (name: string) => ctx.document.querySelector<HTMLElement>(`[aria-label="验证${name}"]`);
        const start = () => ctx.actFlush(() => Array.from(ctx.document.querySelectorAll("button"))
            .find((button) => button.textContent?.includes("逐项验证（"))!.click());
        await render(false);
        const checks = ctx.mustQuery('[data-ai-action="capability-checks"]');
        expect(checks.closest("details")!.open).toBe(false);
        await ctx.actFlush(() => checks.click());
        expect(verify("对话")).not.toBeNull();
        expect(verify("工具调用")).not.toBeNull();
        expect(verify("视觉输入")).toBeNull();
        expect(ctx.document.body.textContent).toContain("可尝试");
        expect(ctx.document.body.textContent).toContain("未验证");
        expect(ctx.document.body.textContent).not.toContain("验证通过");
        expect(verify("生成图片")).toBeNull();
        expect(verify("编辑图片")).toBeNull();
        policy = aiStage("send");
        await ctx.actFlush(focus);
        expect(verify("编辑图片")).not.toBeNull();
        await ctx.actFlush(() => verify("生成图片")!.click());
        expect(calls).toEqual([]);
        policy = { ...aiStage("send"), images: "write" };
        await start();
        expect(calls).toEqual([]);
        expect(verify("生成图片")).toBeNull();
        await render(true);
        expect(verify("对话")).toBeNull();
        expect(ctx.document.body.textContent).toContain("管理员确认共享用量后才能验证");
        await render(false);
        await ctx.actFlush(() => verify("对话")!.click());
        await start();
        expect(calls).toEqual(["/api/ai/capability-checks"]);
        await ctx.actFlush(() => verify("对话")!.click());
        await ctx.actFlush(() => verify("工具调用")!.click());
        await start();
        expect(calls).toHaveLength(3);
        await ctx.actFlush(() => verify("对话")!.click());
        await ctx.actFlush(() => verify("工具调用")!.click());
        await start();
        expect(calls).toHaveLength(4);
        expect(verify("对话")).toBeNull();
        await ctx.actFlush(() => checks.click());
        expect(checks.querySelector('[role="alert"]')?.textContent).toContain("可能已计费");
        expect(ctx.query('[data-ask-action="approve-cost"]')).toBeNull();
    })).finally(() => bindApiAccount(null));
});

test("纯图片模型不验证依赖对话的能力；原生协议与未声明的推理档位不伪造设置", () =>
    withMockFetch(async () => okEnvelopeResponse(aiStage("send")), () => withMounted(async ctx => {
        const { ReasoningConfigDialog } = await import("./ReasoningConfigDialog.tsx");
        const render = (item: AiModelDto) => ctx.render(<EscapeLayerProvider><ConfirmedAccountProvider owner="one">
            <ReasoningConfigDialog open model={item} working={false} onRefresh={async () => {}}
                onSave={vi.fn()} onRevert={vi.fn()} onClose={vi.fn()} />
        </ConfirmedAccountProvider></EscapeLayerProvider>);
        const capabilityStates = Object.fromEntries(purposes.map(purpose => {
            const declared = purpose === "vision" || purpose === "imageGeneration";
            return [purpose, { effective: declared, declared, status: "unverified" }];
        })) as CapabilityMatrix;
        await render({ ...model, capabilityStates, supportsVision: true, supportsImageGeneration: true, configurationId: "c".repeat(64) });
        await ctx.actFlush(() => ctx.mustQuery('[data-ai-action="capability-checks"]').click());
        expect(ctx.query('[aria-label="验证视觉输入"]')).toBeNull();
        expect(ctx.query('[aria-label="验证生成图片"]')).not.toBeNull();
        const thinking = { ...model, supportsText: true, supportsStreaming: true, supportsReasoning: true,
            metadataJson: JSON.stringify({ capabilities: { discovered: { reasoning: { status: "supported", levels: [], source: "provider" } } } }) };
        await render({ ...thinking, id: "native", protocol: "anthropic" });
        expect(ctx.query("#manual-reasoning-toggle")).not.toBeNull();
        await render({ ...thinking, id: "compatible", protocol: "openai-compatible" });
        expect(ctx.document.body.textContent).toContain("未提供强度档位");
        expect(ctx.mustQuery('[aria-label="低"]').getAttribute("aria-checked")).toBe("false");
    })));

test("能力建议仅填入本地草稿，可调整档位、取消或只保存变化", () =>
    withMockFetch(async () => okEnvelopeResponse(aiStage("write")), () => withMounted(async ctx => {
        const { ReasoningConfigDialog } = await import("./ReasoningConfigDialog.tsx");
        const save = vi.fn(async () => null);
        const close = vi.fn();
        const astra: AiModelDto = {
            ...model, id: "astra", modelId: "gpt-6.3-astra", supportsText: true, supportsStreaming: true,
            supportsImageEditing: true, imageProtocol: "gemini",
            chatSuggestion: {
                vision: true, tools: true,
                reasoning: { enabled: true, levels: ["low", "medium", "high", "xhigh", "max"] },
                nativeWebSearch: { mode: "openai_responses" },
            },
        };
        const render = (item: AiModelDto | null, manageable = true) => ctx.render(
            <EscapeLayerProvider><ConfirmedAccountProvider owner="one">
                <ReasoningConfigDialog open={!!item} model={item} manageable={manageable} working={false}
                    onRefresh={async () => {}} onSave={save} onRevert={vi.fn()} onClose={close} />
            </ConfirmedAccountProvider></EscapeLayerProvider>,
        );
        const click = (name: string) => ctx.actFlush(() => button(ctx.document, name)!.click());
        const field = (name: string) => ctx.mustQuery('[aria-label="' + name + '"]');
        await render(astra, false);
        expect(button(ctx.document, "填入建议")).toBeUndefined();
        await render(astra);
        expect(ctx.document.body.textContent).toContain("建议：视觉、工具");
        expect(ctx.document.body.textContent).toContain("联网仅配置协议");
        expect(field("工具调用").getAttribute("aria-checked")).toBe("false");
        await click("保存");
        const advanced = ctx.mustQuery('[data-ai-action="advanced-capabilities"]').closest("details")!;
        expect(advanced.open).toBe(false);
        await click("填入建议");
        expect(advanced.open).toBe(true);
        for (const label of ["支持视觉（图片输入）", "工具调用", "低", "中", "高", "极高", "最高"]) {
            expect(field(label).getAttribute("aria-checked")).toBe("true");
        }
        for (const label of ["关闭", "自动", "极低"]) {
            expect(field(label).getAttribute("aria-checked")).toBe("false");
        }
        await click("取消");
        expect(close).toHaveBeenCalledOnce();
        expect(save).not.toHaveBeenCalled();
        await render(null);
        await render(astra);
        expect(field("工具调用").getAttribute("aria-checked")).toBe("false");
        await click("填入建议");
        await ctx.actFlush(() => field("工具调用").click());
        await ctx.actFlush(() => field("中").click());
        await click("填入建议");
        await click("保存");
        expect(save).toHaveBeenCalledWith("astra", {
            enabled: true, levels: ["low", "high", "xhigh", "max"], defaultLevel: null,
        }, "openai_responses", { supportsVision: true });

        await render(null);
        const saved = { enabled: true, levels: ["low", "medium", "high"], defaultLevel: null };
        await render({ ...astra, chatSuggestion: undefined, supportsReasoning: true,
            metadataJson: JSON.stringify({ capabilities: { overrides: { reasoning: saved } } }) });
        await ctx.actFlush(() => field("中").click());
        await click("保存");
        expect(save).toHaveBeenLastCalledWith("astra", {
            enabled: true, levels: ["low", "high"], defaultLevel: null,
        }, undefined, {});

        await render({ ...astra, id: "other", supportsTools: true, nativeWebSearchMode: "disabled",
            chatSuggestion: { vision: true } });
        expect(ctx.document.body.textContent).not.toContain("推荐：");
        expect(field("开启该模型的推理能力").getAttribute("aria-checked")).toBe("false");
        await click("填入建议");
        await click("保存");
        expect(save).toHaveBeenLastCalledWith("other", undefined, undefined, { supportsVision: true });
    })));

test("草稿与新配置冲突时保留本地内容，明确加载后才采用新配置", () =>
    withMockFetch(async () => okEnvelopeResponse(aiStage("write")), () => withMounted(async ctx => {
        const { ReasoningConfigDialog } = await import("./ReasoningConfigDialog.tsx");
        const save = vi.fn(async () => null);
        const render = (id: string) => ctx.render(<EscapeLayerProvider><ConfirmedAccountProvider owner="one">
            <ReasoningConfigDialog open model={{ ...model, configurationId: id }} working={false}
                onRefresh={async () => {}} onSave={save} onRevert={vi.fn()} onClose={vi.fn()} />
        </ConfirmedAccountProvider></EscapeLayerProvider>);
        const generation = () => ctx.mustQuery("#manual-supportsImageGeneration");
        await render("one");
        await ctx.actFlush(() => generation().click());
        await render("two");
        expect(generation().getAttribute("aria-checked")).toBe("true");
        expect(ctx.mustQuery('[role="alert"]').textContent).toContain("已更新");
        expect(ctx.query('[data-ai-action="save-capabilities"]')).toBeNull();
        await ctx.actFlush(() => ctx.mustQuery('[data-ai-action="reload-capabilities"]').click());
        expect(generation().getAttribute("aria-checked")).toBe("false");
        expect(save).not.toHaveBeenCalled();
    })));

test("收起高级能力也能定位缺失的推理档位，修复后保存失败仍保留选择", () =>
    withMockFetch(async () => okEnvelopeResponse(aiStage("write")), () => withMounted(async ctx => {
        const { ReasoningConfigDialog } = await import("./ReasoningConfigDialog.tsx");
        const save = vi.fn(async () => "保存冲突");
        await ctx.render(<EscapeLayerProvider><ConfirmedAccountProvider owner="one">
            <ReasoningConfigDialog open model={model} working={false} onRefresh={async () => {}}
                onSave={save} onRevert={vi.fn()} onClose={vi.fn()} />
        </ConfirmedAccountProvider></EscapeLayerProvider>);
        const summary = ctx.mustQuery('[data-ai-action="advanced-capabilities"]');
        const submit = ctx.mustQuery('[data-ai-action="save-capabilities"]');
        await ctx.actFlush(() => summary.click());
        await ctx.actFlush(() => ctx.mustQuery("#manual-reasoning-toggle").click());
        await ctx.actFlush(() => summary.click());
        await ctx.actFlush(() => submit.click());
        expect(save).not.toHaveBeenCalled();
        await ctx.actFlush(() => button(ctx.document, "选择强度")!.click());
        expect(summary.closest("details")!.open).toBe(true);
        expect(ctx.document.activeElement?.closest(".reasoning-levels-grid")).toBeTruthy();
        const low = ctx.mustQuery('[aria-label="低"]');
        await ctx.actFlush(() => low.click());
        await ctx.actFlush(() => submit.click());
        expect(save).toHaveBeenCalledOnce();
        expect(ctx.mustQuery('[role="alert"]').textContent).toContain("保存冲突");
        expect(low.getAttribute("aria-checked")).toBe("true");
    })));

test("恢复自动先说明影响，单项与整项分开提交", async () => {
    const onRevert = vi.fn(async () => null);
    const configured = { ...model, supportsImageGeneration: true, fields: {
        imageGeneration: { value: true, source: "manual", version: "1", updatedAt: 100 },
    } };
    await withMockFetch(async () => okEnvelopeResponse(aiStage("write")), () => withMounted(async (ctx) => {
        const { ReasoningConfigDialog } = await import("./ReasoningConfigDialog.tsx");
        await ctx.render(<EscapeLayerProvider><ConfirmedAccountProvider owner="owner">
            <ReasoningConfigDialog open model={configured} working={false} defaults={{ imageGeneration: configured.id }}
                onRefresh={async () => {}} onSave={vi.fn()} onRevert={onRevert} onClose={vi.fn()} />
        </ConfirmedAccountProvider></EscapeLayerProvider>);
        const click = (name: string) => ctx.actFlush(() => button(ctx.document, name)!.click());
        await click("恢复自动");
        expect(ctx.document.body.textContent).toContain("请核对：生成图片");
        await click("暂不恢复");
        expect(onRevert).not.toHaveBeenCalled();
        await click("恢复自动");
        await click("确认恢复自动");
        expect(onRevert).toHaveBeenCalledWith(model.id, "all");
        await ctx.actFlush(() => ctx.mustQuery('[aria-label="恢复范围"]').click());
        const item = Array.from(ctx.document.querySelectorAll<HTMLElement>('[data-slot="select-item"]'))
            .find((element) => element.textContent?.trim() === "生成图片");
        await ctx.actFlush(() => item!.click(), 20);
        await click("确认恢复自动");
        expect(onRevert).toHaveBeenLastCalledWith(model.id, "imageGeneration");
    }));
});

test("连接明确否定的能力在编辑框中禁用并展示原因", async () => {
    const deniedModel: AiModelDto = {
        ...model,
        protocol: "openai-compatible",
        supportsText: true,
        supportsStreaming: true,
        supportsTools: false,
        supportsReasoning: false,
        nativeWebSearchMode: "disabled",
        fields: {
            tools: { source: "provider", value: false, version: "1", updatedAt: 1, stale: true },
            reasoning: { source: "legacy", value: { status: "unsupported", levels: [], source: "provider" }, version: "legacy", updatedAt: 0 },
            nativeWebSearch: { source: "derived", value: false, version: "1", updatedAt: 1 },
            maxInputTokens: { source: "modelsDev", value: 4096, version: "1", updatedAt: 1 },
            deprecated: { source: "provider", value: true, version: "1", updatedAt: 1 },
        },
    };
    await withMockFetch(async () => okEnvelopeResponse(aiStage("write")), () => withMounted(async (ctx) => {
        const { ReasoningConfigDialog } = await import("./ReasoningConfigDialog.tsx");
        await ctx.render(<EscapeLayerProvider><ConfirmedAccountProvider owner="owner">
            <ReasoningConfigDialog open model={deniedModel} working={false}
                onRefresh={async () => {}} onSave={vi.fn()} onRevert={vi.fn()} onClose={vi.fn()} />
        </ConfirmedAccountProvider></EscapeLayerProvider>);
        const denial = ctx.mustQuery("#manual-supportsTools").getAttribute("aria-describedby");
        expect(ctx.document.getElementById(denial!)?.textContent).toContain("明确不支持");
        await ctx.actFlush(() => ctx.mustQuery('[data-ai-action="advanced-capabilities"]').click());
        expect(ctx.mustQuery("#manual-supportsTools").hasAttribute("disabled") ||
            ctx.mustQuery("#manual-supportsTools").getAttribute("data-disabled") !== null).toBe(true);
        expect(ctx.mustQuery("#manual-reasoning-toggle").hasAttribute("disabled") ||
            ctx.mustQuery("#manual-reasoning-toggle").getAttribute("data-disabled") !== null).toBe(true);
        expect(ctx.mustQuery("#ai-native-web-search-mode").hasAttribute("disabled") ||
            ctx.mustQuery("#ai-native-web-search-mode").getAttribute("data-disabled") !== null).toBe(true);
        const text = ctx.document.body.textContent ?? "";
        expect(text).toContain("明确不支持");
        expect(text).toContain("推断不支持");
        expect(text).toContain("输入上限");
        expect(text).toContain("弃用状态");
        expect(text).toContain("可能过期");
    }));
});


test("保存别名后仅重置能力草稿，保留未提交的费率及其原始版本", () => {
    const manual = { kind: "metered", currency: "CNY", unit: "1M", prices: { input: "1" } };
    const writes: unknown[] = [];
    return withMockFetch(async (url, options) => {
        if (!requestPath(url).endsWith("/pricing")) return okEnvelopeResponse(aiStage("write"));
        if (options?.method === "PATCH") writes.push(JSON.parse(String(options.body)));
        return okEnvelopeResponse({ revision: "price-v1", manual, effective: null, automatic: null });
    }, () => withMounted(async ctx => {
        const { ReasoningConfigDialog } = await import("./ReasoningConfigDialog.tsx");
        const pending = createDeferred<null>();
        const save = vi.fn(() => pending.promise);
        const render = (alias: string) => ctx.render(<EscapeLayerProvider>
            <ReasoningConfigDialog open allowPricing model={{ ...model, alias }} working={false}
                onRefresh={async () => {}} onSave={save} onRevert={vi.fn()} onClose={vi.fn()} />
        </EscapeLayerProvider>);
        await render("原名");
        const prices = Array.from(ctx.document.querySelectorAll("details")).find(el => el.textContent?.includes("模型价格与估算"))!;
        await ctx.actFlush(() => {
            prices.open = true;
            prices.dispatchEvent(new Event("toggle"));
        });
        const price = 'input[aria-label="输入单价"]';
        const fill = (selector: string, value: string) => ctx.actFlush(() => {
            const input = ctx.mustQuery<HTMLInputElement>(selector);
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await fill(price, "2.01");
        await fill("#ai-model-alias", "新名");
        await ctx.actFlush(() => button(ctx.document, "保存")!.click());
        expect(save).toHaveBeenCalledWith(model.id, undefined, undefined, { alias: "新名" });
        await render("新名");
        await ctx.actFlush(() => pending.resolve(null));
        expect(button(ctx.document, "保存")!.disabled).toBe(true);
        expect(ctx.mustQuery<HTMLInputElement>(price).value).toBe("2.01");
        expect(writes).toEqual([]);
        await ctx.actFlush(() => button(ctx.document, "保存费率")!.click());
        expect(writes).toEqual([{ revision: "price-v1", manual: { ...manual, prices: { input: "2.01" } } }]);
    }));
});
