import type * as AppState from "../../app/state.tsx";
import { expect, test, vi } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { jsonResponse, withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { DataPortabilitySection } from "./DataPortabilitySection.tsx";

vi.mock("../../app/state.tsx", async (load) => ({
    ...(await load<typeof AppState>()),
    useAuthState: () => ({
        authConfirmed: true,
        authSession: { userId: "owner", isCurrent: () => true },
    }),
}));

test("缺件 ZIP 下载后提示清单，超限时显示服务端原因且不下载", async () => {
    const notify = vi.fn();
    const responses = [
        new Response("zip", { headers: { "X-Missing-Assets": "2" } }),
        jsonResponse({ message: "文档超过迁入上限" }, 400),
    ];
    await withMockFetch(
        async (_input, init) => {
            expect(new Headers(init?.headers).get("X-Expected-User-Id")).toBe(
                "owner",
            );
            return responses.shift()!;
        },
        () =>
            withMounted(async (ctx) => {
                const download = vi
                    .spyOn(
                        ctx.document.defaultView!.HTMLAnchorElement.prototype,
                        "click",
                    )
                    .mockImplementation(() => {});
                try {
                    await ctx.render(
                        <EscapeLayerProvider>
                            <DataPortabilitySection active onNotify={notify} />
                        </EscapeLayerProvider>,
                    );
                    const button = ctx.mustQuery<HTMLButtonElement>(
                        '[data-testid="portability-export-zip-btn"]',
                    );
                    await ctx.actFlush(() => button.click());
                    expect(notify).toHaveBeenCalledWith(
                        expect.stringMatching(
                            /ZIP 不完整.*2 个附件.*documents\.json/,
                        ),
                        "error",
                    );
                    await ctx.actFlush(() => button.click());
                    expect(notify).toHaveBeenLastCalledWith(
                        "文档超过迁入上限",
                        "error",
                    );
                    expect(download).toHaveBeenCalledTimes(1);
                } finally {
                    download.mockRestore();
                }
            }),
    );
});
