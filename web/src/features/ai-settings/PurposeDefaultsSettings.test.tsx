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
import { aiStage } from "@shared/ai/rollout.ts";

test("read-only hidden defaults are stale rather than inherited", async () => {
    await withMockFetch(
        async (url) => okEnvelopeResponse(requestPath(url) === "/api/ai/rollout"
            ? { ...aiStage("send"), spaces: "read" }
            : { models: [], defaults: { tools: "" } }),
        () => withMounted(async (ctx) => {
            // UI primitives need the DOM installed by withMounted.
            const { PurposeDefaultsSettings } = await import("./PurposeDefaultsSettings.tsx");
            await ctx.render(
                <ConfirmedAccountProvider owner="owner">
                    <PurposeDefaultsSettings spaceId="space" />
                </ConfirmedAccountProvider>,
            );
            await ctx.actFlush(() => flushMicrotasks(8));
            expect(ctx.host.textContent).toContain("当前空间仅允许查看");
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


test("选定图片用途时空间已撤权，不修改偏好", async () => {
    let allow = true;
    const writes: string[] = [];
    const image = {
        id: "img", displayName: "Studio",
        capabilityStates: Object.fromEntries(
            purposes.map((purpose) => [purpose, { effective: purpose === "imageGeneration" }]),
        ),
    };
    await withMockFetch(async (url, init) => {
        if (requestPath(url) === "/api/ai/rollout") {
            return okEnvelopeResponse({ ...aiStage("write"), spaces: allow ? "write" : "read" });
        }
        if (init?.method === "PATCH") writes.push(requestPath(url));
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
        allow = false;
        await ctx.actFlush(() => option!.click());
        expect(ctx.host.textContent).toContain("当前空间仅允许查看");
        expect(writes).toEqual([]);
    }));
});
