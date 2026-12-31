import { useState } from "react";
import { expect, test, vi } from "vitest";
import { imageRatios, type ImageTarget } from "@shared/ai/image-studio.ts";
import { withMounted, type MountedDomContext } from "../../testing/react.ts";
import { setInputValue } from "./test-helpers.ts";

const target: ImageTarget = {
    scope: "user",
    modelPk: "drawing",
    modelId: "brush",
    providerName: "Art",
    origin: "https://art.example",
    configurationId: "config",
    sizes: [...imageRatios],
    supportsCustomSize: true,
    edit: false,
    preferred: true,
};

async function mount(ctx: MountedDomContext, initial: string[], model = target) {
    // Load UI primitives after withMounted installs the test window.
    const { EscapeLayerProvider, useEscapeLayer } = await import("../../components/ui/escape-layer-stack.tsx");
    const { ImageSizes } = await import("./ImageSizes.tsx");
    const exit = vi.fn();
    const change = vi.fn();
    function Form() {
        const [sizes, setSizes] = useState(initial);
        useEscapeLayer(true, exit, "window-overlay");
        return <ImageSizes target={model} sizes={sizes} change={(next) => {
            setSizes(next);
            change(next);
        }} />;
    }
    await ctx.render(<EscapeLayerProvider><Form /></EscapeLayerProvider>);
    const click = (selector: string) => ctx.actFlush(() => ctx.mustQuery(selector).click());
    return { change, exit, click };
}

test("单规格选择四张后切换比例保留张数，组合面板重绘后 Escape 仅返回触发器", () => withMounted(async (ctx) => {
    const { change, exit, click } = await mount(ctx, ["auto"]);
    await click('[data-ask-action="image-count"]');
    await click('[role="menuitemradio"][data-ask-count="4"]');
    expect(change).toHaveBeenLastCalledWith(["auto", "auto", "auto", "auto"]);
    await click('[data-ask-action="image-ratio"]');
    const wide = ctx.mustQuery('[role="menuitemradio"][data-ask-size="16:9"]');
    expect(wide.textContent).toContain("1536x1024");
    await ctx.actFlush(() => wide.click());
    expect(change).toHaveBeenLastCalledWith(["16:9", "16:9", "16:9", "16:9"]);
    const more = ctx.mustQuery('[data-ask-action="image-more"]');
    more.focus();
    await ctx.actFlush(() => more.click());
    await click('button[data-ask-size="auto"]');
    expect(ctx.mustQuery('button[data-ask-size="auto"]').getAttribute("aria-pressed")).toBe("true");
    await ctx.actFlush(() => { ctx.keyDown(ctx.mustQuery('button[data-ask-size="auto"]'), "Escape"); });
    expect(exit).not.toHaveBeenCalled();
    expect(ctx.document.activeElement).toBe(more);
    expect(more.getAttribute("aria-expanded")).toBe("false");
}));

test("组合保留重复项顺序，限制总张数并提示重复映射，自动会清空组合", () => withMounted(async (ctx) => {
    const { change, click } = await mount(ctx, ["16:9", "16:9"]);
    await click('[data-ask-action="image-more"]');
    await click('button[data-ask-size="4:3"]');
    await click('button[data-ask-size="9:16"]');
    expect(change).toHaveBeenLastCalledWith(["16:9", "16:9", "4:3", "9:16"]);
    expect(ctx.mustQuery('[role="status"]').textContent).toContain("1536x1024");
    expect(ctx.mustQuery<HTMLButtonElement>('button[data-ask-size="1:1"]').disabled).toBe(true);
    await click('button[data-ask-size="4:3"]');
    expect(change).toHaveBeenLastCalledWith(["16:9", "16:9", "9:16"]);
    expect(ctx.query('[role="status"]')).toBeNull();
    await click('button[data-ask-size="auto"]');
    expect(change).toHaveBeenLastCalledWith(["auto"]);
}));

test("自定义独立校验两边像素，修正越界值后保留张数", () => withMounted(async (ctx) => {
    const { change, click } = await mount(ctx, ["auto", "auto"]);
    await click('[data-ask-action="image-more"]');
    const width = ctx.mustQuery<HTMLInputElement>('input[aria-label="宽度（像素）"]');
    const height = ctx.mustQuery<HTMLInputElement>('input[aria-label="高度（像素）"]');
    await ctx.actFlush(() => setInputValue(width, "255", ctx.env.win));
    await ctx.actFlush(() => setInputValue(height, "4096", ctx.env.win));
    expect(ctx.mustQuery('[role="alert"]').textContent).toContain("宽度和高度");
    await ctx.actFlush(() => setInputValue(width, "256", ctx.env.win));
    expect(ctx.query('[role="alert"]')).toBeNull();
    expect(change).toHaveBeenLastCalledWith(["256x4096", "256x4096"]);
}));

test("模型不支持像素时保留原选择并提示，重新选择后不显示无关映射", () => withMounted(async (ctx) => {
    const { change, click } = await mount(ctx, ["300x400"], { ...target, supportsCustomSize: false });
    expect(ctx.mustQuery('[role="alert"]').textContent).toContain("此模型不支持");
    await click('[data-ask-action="image-more"]');
    expect(ctx.query('input[type="number"]')).toBeNull();
    expect(change).not.toHaveBeenCalled();
    await click('button[data-ask-size="16:9"]');
    await click('button[data-ask-size="4:3"]');
    expect(change).toHaveBeenLastCalledWith(["16:9", "4:3"]);
    expect(ctx.query('[role="alert"], [role="status"]')).toBeNull();
}));
