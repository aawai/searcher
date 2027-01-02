import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { expect, test } from "vitest";
import { purposes } from "@shared/ai/capability.ts";
import { withMounted } from "../../testing/react.ts";
import {
    flushMicrotasks,
    okEnvelopeResponse,
    requestPath,
    withMockFetch,
} from "../../testing/helpers.ts";

import { ConfirmedAccountProvider } from "../../app/confirmed-account.tsx";

test("空间内隐藏的默认模型显示为已失效，而不是沿用个人设置", async () => {
    await withMockFetch(
        async () => okEnvelopeResponse({ models: [], defaults: { tools: "" } }),
        () => withMounted(async (ctx) => {
            // UI primitives need the DOM installed by withMounted.
            const { PurposeDefaultsSettings } = await import("./PurposeDefaultsSettings.tsx");
            await ctx.render(
                <EscapeLayerProvider>
                    <ConfirmedAccountProvider owner="owner">
                        <PurposeDefaultsSettings spaceId="space" />
                    </ConfirmedAccountProvider>
                </EscapeLayerProvider>,
            );
            await ctx.actFlush(() => flushMicrotasks(8));
            expect(ctx.host.textContent).toContain("已失效");
            expect(ctx.host.textContent).toContain("沿用个人设置");
        }),
    );
});

test.each([false, true])("对话不可自动选用时工具偏好失效，不影响图片偏好（可显式尝试：%s）", async (effective) => {
    const model = {
        id: "offline",
        displayName: "Draw",
        providerName: "Studio",
        capabilityStates: Object.fromEntries(
            purposes.map((purpose) => [purpose, purpose === "chat" ? { effective, automatic: false } : { effective: true }]),
        ),
    };
    await withMockFetch(
        async () => okEnvelopeResponse({
            models: [model],
            defaults: { tools: model.id, imageEditing: model.id },
        }),
        () => withMounted(async (ctx) => {
            // Load the UI primitives after withMounted installs the DOM.
            const { PurposeDefaultsSettings } = await import("./PurposeDefaultsSettings.tsx");
            await ctx.render(<PurposeDefaultsSettings />);
            await ctx.actFlush(() => flushMicrotasks(8));
            const selected = (name: string) =>
                ctx.document.querySelector(`[aria-label="${name}默认模型"]`)?.textContent;
            expect(selected("工具调用")).toContain("已失效");
            expect(selected("编辑图片")).toContain("Draw");
        }),
    );
});


test("空间内选择图片用途只修改该空间的默认模型", async () => {
    const writes: unknown[] = [];
    const image = {
        id: "img", displayName: "Studio",
        capabilityStates: Object.fromEntries(
            purposes.map((purpose) => [purpose, { effective: purpose === "imageGeneration" }]),
        ),
    };
    await withMockFetch(async (url, init) => {
        if (init?.method === "PATCH") {
            writes.push({ path: requestPath(url), body: JSON.parse(String(init.body)) });
            return okEnvelopeResponse({ models: [image], defaults: { imageGeneration: image.id } });
        }
        return okEnvelopeResponse({ models: [image], defaults: {} });
    }, () => withMounted(async (ctx) => {
        // UI primitives need the DOM installed by withMounted.
        const { PurposeDefaultsSettings } = await import("./PurposeDefaultsSettings.tsx");
        await ctx.render(
            <EscapeLayerProvider>
                <ConfirmedAccountProvider owner="owner">
                    <PurposeDefaultsSettings spaceId="space" />
                </ConfirmedAccountProvider>
            </EscapeLayerProvider>,
        );
        expect(ctx.host.textContent).toContain("仅支持生成的模型不能编辑");
        const select = ctx.mustQuery('[aria-label="生成图片默认模型"]');
        await ctx.actFlush(() => select.click());
        const option = Array.from(ctx.document.querySelectorAll<HTMLElement>('[role="option"]'))
            .find((item) => item.textContent?.includes("Studio"));
        await ctx.actFlush(() => option!.click());
        expect(writes).toEqual([{
            path: "/api/ai/model-defaults",
            body: { purpose: "imageGeneration", spaceId: "space", modelPk: image.id },
        }]);
        expect(select.textContent).toContain("Studio");
    }));
});
