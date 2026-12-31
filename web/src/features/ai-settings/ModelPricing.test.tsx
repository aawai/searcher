import { expect, test } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import type { AiModelDto } from "@shared/ai/types.ts";

const model: AiModelDto = {
    id: "a", providerId: "p", modelId: "raw", displayName: "Example", enabled: true,
    visibleToUsers: true, isDefault: true, supportsText: true, supportsVision: false,
    supportsTools: false, supportsStreaming: true, supportsReasoning: false,
    reasoningEfforts: [], defaultReasoningEffort: null, reasoningCapabilitySource: "unknown", updatedAt: 1,
};

test("model rate editor preserves precise decimals and submits the displayed connection revision only on save", async () => {
    const manual = { kind: "metered", currency: "CNY", unit: "1M", prices: { input: "0.010000000000000001" } };
    const writes: unknown[] = [];
    await withMockFetch(async (url, options) => {
        expect(requestPath(url)).toBe("/api/ai/models/a/pricing");
        if (options?.method === "PATCH" && typeof options.body === "string") writes.push(JSON.parse(options.body));
        return okEnvelopeResponse({ revision: "rev1", manual, automatic: null, effective: {
            ...manual, source: "manual", version: "ver1", updatedAt: 1,
        } });
    }, () => withMounted(async (ctx) => {
        // ui-sdk must initialize after withMounted installs its DOM.
        const { ModelPricing } = await import("./ModelPricing.tsx");
        await ctx.render(<ModelPricing model={model} />);
        await ctx.actFlush(() => {
            const details = ctx.mustQuery<HTMLDetailsElement>("details");
            details.open = true;
            details.dispatchEvent(new Event("toggle"));
        });
        const input = ctx.mustQuery<HTMLInputElement>('input[aria-label="输入单价"]');
        expect(input.value).toBe(manual.prices.input);
        const output = ctx.mustQuery<HTMLInputElement>('input[aria-label="输出单价"]');
        await ctx.actFlush(() => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(output, "0.20");
            output.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(writes).toEqual([]);
        const save = Array.from(ctx.host.querySelectorAll("button")).find((button) => button.textContent === "保存费率")!;
        await ctx.actFlush(() => save.click());
        expect(writes).toEqual([{ revision: "rev1", manual: { ...manual, prices: { ...manual.prices, output: "0.20" } } }]);
        expect(ctx.host.textContent).toContain("历史估算不变");
    }));
});

test("a paused automatic multiplier needs explicit confirmation even when the multiplier stays unchanged", async () => {
    const manual = { kind: "multiplier", base: "automatic", multiplier: "2" };
    const automatic = { kind: "metered", unit: "1M", currency: "USD", prices: { input: "2", output: "4" },
        updatedAt: 1, source: "modelsDev", version: "base" };
    const writes: unknown[] = [];
    await withMockFetch(async (_, options) => {
        if (options?.method === "PATCH" && typeof options.body === "string") writes.push(JSON.parse(options.body));
        return okEnvelopeResponse({ revision: "rev2", manual, automatic, effective: writes.length ? automatic : null,
            warning: writes.length ? undefined : "基价来源变化，估算已暂停" });
    }, () => withMounted(async (ctx) => {
        const { ModelPricing } = await import("./ModelPricing.tsx");
        await ctx.render(<ModelPricing model={model} />);
        await ctx.actFlush(() => {
            const details = ctx.mustQuery<HTMLDetailsElement>("details");
            details.open = true;
            details.dispatchEvent(new Event("toggle"));
        });
        expect(ctx.host.textContent).toContain("估算已暂停");
        expect(ctx.host.textContent).toContain("当前自动基价：Models.dev");
        expect(writes).toEqual([]);
        const confirm = Array.from(ctx.host.querySelectorAll("button")).find((button) => button.textContent === "确认新基价并保存")!;
        await ctx.actFlush(() => confirm.click());
        expect(writes).toEqual([{ revision: "rev2", manual }]);
        expect(ctx.host.textContent).not.toContain("估算已暂停");
    }));
});
