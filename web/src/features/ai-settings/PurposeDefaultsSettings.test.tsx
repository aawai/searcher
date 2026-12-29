import { expect, test } from "vitest";
import { purposes } from "@shared/ai/capability.ts";
import { withMounted } from "../../testing/react.ts";
import {
    flushMicrotasks,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";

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
