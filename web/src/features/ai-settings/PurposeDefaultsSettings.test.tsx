import { expect, test, vi } from "vitest";
import { purposes } from "@shared/ai/capability.ts";
import { withMounted } from "../../testing/react.ts";
import {
    flushMicrotasks,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";

const writable = vi.hoisted(() => vi.fn(() => true));
vi.mock("../ask/ai-access.tsx", () => ({ useAiAccess: () => writable }));

test("read-only hidden defaults are stale rather than inherited", async () => {
    writable.mockReturnValue(false);
    try {
        await withMockFetch(
            async () => okEnvelopeResponse({ models: [], defaults: { tools: "" } }),
            () => withMounted(async (ctx) => {
                // UI primitives need the DOM installed by withMounted.
                const { PurposeDefaultsSettings } = await import("./PurposeDefaultsSettings.tsx");
                await ctx.render(<PurposeDefaultsSettings spaceId="space" />);
                await ctx.actFlush(() => flushMicrotasks(8));
                expect(ctx.host.textContent).toContain("已失效");
                expect(ctx.host.textContent).toContain("沿用个人设置");
            }),
        );
    } finally {
        writable.mockReturnValue(true);
    }
});

test("non-chat models invalidate tool defaults but remain valid for images", async () => {
    const model = {
        id: "offline",
        displayName: "Draw",
        providerName: "Studio",
        capabilityStates: Object.fromEntries(
            purposes.map((purpose) => [purpose, { effective: purpose !== "chat" }]),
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
