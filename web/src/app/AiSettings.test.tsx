import { expect, test, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { withMounted } from "../testing/react.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../testing/helpers.ts";
import { usePagePresenter } from "./page-host.tsx";

const { authSession, changed } = vi.hoisted(() => ({
    authSession: { userId: "owner", isCurrent: vi.fn(() => true) },
    changed: vi.fn(),
}));
vi.mock("./state.tsx", () => ({
    useAppState: () => ({ user: { id: authSession.userId }, authSession }),
    errorMessage: (error: Error) => error.message,
}));
vi.mock("../features/omnibox/useAiModels.ts", () => ({ notifyAiModelsChanged: changed }));
vi.mock("../features/ask/ai-access.tsx", () => ({ useAiAccess: () => () => true }));
vi.mock("../features/ai-settings/PurposeDefaultsSettings.tsx", () => ({ PurposeDefaultsSettings: () => null }));
vi.mock("../features/ask/BoundedUsageSettings.tsx", () => ({ BoundedUsageSettings: () => null }));
vi.mock("../features/ai-settings/WebSearchSettingsSection.tsx", () => ({ WebSearchSettingsSection: () => null }));
vi.mock("./AiIconPromptSettings.tsx", () => ({ AiIconPromptSettings: () => null }));

const provider = { id: "p", ownerUserId: "owner", name: "Provider", enabled: true, scope: "user" };
function model(id: string, enabled = true) {
    return {
        id, modelId: id, displayName: id, providerId: provider.id,
        enabled, visibleToUsers: enabled, isDefault: enabled && id === "A",
        supportsText: true, supportsStreaming: true, providerEnabled: true,
    };
}

for (const outcome of ["success", "refresh failure", "patch failure", "default", "expired", "unmounted"]) {
    test(`concurrent model changes: ${outcome}`, async () => {
        authSession.isCurrent.mockReturnValue(true);
        changed.mockClear();
        const a = Promise.withResolvers<Response>();
        const b = Promise.withResolvers<Response>();
        const first = Promise.withResolvers<Response>();
        const last = Promise.withResolvers<Response>();
        let reads = 0;
        await withMockFetch(async (url) => {
            switch (requestPath(url)) {
                case "/api/ai/providers": return okEnvelopeResponse([provider]);
                case "/api/ai/models":
                    if (++reads === 1) return okEnvelopeResponse([model("A"), model("B")]);
                    return reads === 2 ? first.promise : last.promise;
                case "/api/ai/models/A": return a.promise;
                case "/api/ai/models/B": return b.promise;
                default: throw new Error(requestPath(url));
            }
        }, () => withMounted(async (ctx) => {
            // UI primitives require the DOM installed by withMounted before module evaluation.
            const { AiSettings } = await import("./AiSettings.tsx");
            function Page() {
                return <AiSettings host={usePagePresenter()} />;
            }
            await ctx.render(<MemoryRouter><Page /></MemoryRouter>);
            const toggle = (id: string) => ctx.host.querySelector<HTMLElement>(`[aria-label="启用 ${id}"]`)!;
            if (outcome === "default") {
                const star = (id: string) => ctx.host.querySelector<HTMLElement>(
                    `[aria-label="设为本服务商默认 ${id}"]`,
                )!;
                await ctx.actFlush(() => star("B").click());
                await ctx.actFlush(() => b.resolve(okEnvelopeResponse({ ...model("B"), isDefault: true })));
                await ctx.actFlush(() => first.reject(new Error("GET failed")));
                expect(star("A").getAttribute("aria-pressed")).toBe("false");
                expect(star("B").getAttribute("aria-pressed")).toBe("true");
                expect(ctx.host.textContent).toContain("GET failed");
                return;
            }
            await ctx.actFlush(() => toggle("A").click());
            await ctx.actFlush(() => toggle("B").click());
            if (outcome === "expired" || outcome === "unmounted") {
                if (outcome === "expired") authSession.isCurrent.mockReturnValue(false);
                else await ctx.render(<div />);
                await ctx.actFlush(() => {
                    a.resolve(okEnvelopeResponse(model("A", false)));
                    b.resolve(okEnvelopeResponse(model("B", false)));
                });
                expect(reads).toBe(1);
                expect(changed).not.toHaveBeenCalled();
                return;
            }
            await ctx.actFlush(() => a.resolve(okEnvelopeResponse(model("A", false))));
            expect(toggle("A").getAttribute("aria-checked")).toBe("false");
            if (outcome === "patch failure") {
                await ctx.actFlush(() => b.reject(new Error("PATCH failed")));
                await ctx.actFlush(() => first.resolve(okEnvelopeResponse([model("A", false), model("B")])));
                expect(ctx.host.textContent).toContain("PATCH failed");
                expect(toggle("B").getAttribute("aria-checked")).toBe("true");
                expect(changed).toHaveBeenCalledTimes(1);
                return;
            }
            await ctx.actFlush(() => b.resolve(okEnvelopeResponse(model("B", false))));
            await ctx.actFlush(() => first.resolve(okEnvelopeResponse([model("A"), model("B")])));
            expect(ctx.host.textContent).not.toContain("已停用并取消默认");
            for (const id of ["A", "B"]) {
                expect(toggle(id).closest('[data-pending="true"]')).not.toBeNull();
                expect(toggle(id).getAttribute("aria-checked")).toBe("false");
            }
            if (outcome === "refresh failure") {
                await ctx.actFlush(() => last.reject(new Error("GET failed")));
                expect(ctx.host.textContent).toContain("GET failed");
                expect(ctx.host.textContent).not.toContain("已停用并取消默认");
            } else {
                await ctx.actFlush(() => last.resolve(okEnvelopeResponse([
                    model("A", false), model("B", false), model("C"),
                ])));
                expect(toggle("C")).not.toBeNull();
                expect(ctx.host.textContent).toContain("已停用并取消默认");
            }
            for (const id of ["A", "B"]) {
                expect(toggle(id).closest('[data-pending="true"]')).toBeNull();
                expect(toggle(id).getAttribute("aria-checked")).toBe("false");
            }
        }));
    });
}
