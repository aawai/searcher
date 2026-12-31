import { expect, test, vi } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";
import { setInputValue } from "./test-helpers.ts";
import type { ProviderSavePayload } from "../ai-settings/ProviderDialog.tsx";

const writable = vi.hoisted(() => vi.fn(() => true));
vi.mock("./ai-access.tsx", () => ({
    useAiPolicy: () => ({ can: writable, authorize: async () => writable(), state: "ready", refresh: async () => {} }),
}));

test("ProviderDialog quickConnect: 预设 + API Key 一次点击「连接并保存」，目录空时原地切手动填写", async () => {
    const { ProviderDialog } = await import("../ai-settings/ProviderDialog.tsx");
    const onSave = vi.fn(async (_payload: ProviderSavePayload) => "未获取到可用模型，可直接填写模型 ID");
    await withMounted(async (ctx) => {
        await ctx.render(
            <EscapeLayerProvider>
                <ProviderDialog
                    open
                    quickConnect
                    editingProvider={null}
                    isAdmin={false}
                    working={false}
                    onClose={() => {}}
                    onSave={onSave}
                />
            </EscapeLayerProvider>,
        );
        const keyInput = ctx.mustQuery<HTMLInputElement>("#ai-api-key");
        await ctx.actFlush(() => setInputValue(keyInput, "sk-quick-test", ctx.env.win));
        const submit = Array.from(ctx.document.querySelectorAll("button")).find((b) =>
            b.textContent?.trim() === "连接并保存"
        );
        expect(submit).toBeTruthy();
        await ctx.actFlush(() => submit!.click());
        expect(onSave).toHaveBeenCalledTimes(1);
        expect(onSave.mock.calls[0][0].requestKey).toBeTruthy();
        expect(onSave.mock.calls[0][0].baseUrl).toBe("https://api.openai.com/v1");
        const manualBtn = Array.from(ctx.document.querySelectorAll("button")).find((b) =>
            b.textContent?.trim() === "填写模型 ID"
        );
        expect(manualBtn).toBeTruthy();
        await ctx.actFlush(() => manualBtn!.click());
        expect(ctx.document.querySelector("#ai-manual-ids")).not.toBeNull();
    });
});
