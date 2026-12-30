import { expect, test, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { withMounted } from "../testing/react.ts";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../testing/helpers.ts";
import { usePagePresenter } from "./page-host.tsx";
import { createDeferred } from "../lib/deferred.ts";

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
vi.mock("../features/ask/BoundedUsageSettings.tsx", () => ({ BoundedUsageSettings: () => null }));
vi.mock("../features/ai-settings/WebSearchSettingsSection.tsx", () => ({ WebSearchSettingsSection: () => null }));
vi.mock("./AiIconPromptSettings.tsx", () => ({ AiIconPromptSettings: () => null }));

const provider = { id: "p", ownerUserId: "owner", name: "Provider", enabled: true, scope: "user" };
function model(id: string, enabled = true) {
    return {
        id, modelId: id, displayName: id, providerId: provider.id,
        enabled, visibleToUsers: enabled, isDefault: enabled && id === "A",
        supportsText: true, supportsStreaming: true, providerEnabled: true, updatedAt: 1,
    };
}

for (const outcome of ["success", "refresh failure", "patch failure", "default", "expired", "unmounted", "batch leave", "batch expired", "batch success", "batch removed", "batch overlap", "defaults", "withdrawn", "batch reverses"]) {
    test(`concurrent model changes: ${outcome}`, async () => {
        authSession.isCurrent.mockReturnValue(true);
        changed.mockClear();
        const a = createDeferred<Response>();
        const b = createDeferred<Response>();
        const first = createDeferred<Response>();
        const last = createDeferred<Response>();
        const c = createDeferred<Response>();
        const writes: string[] = [];
        let reads = 0;
        await withMockFetch(async (url) => {
            if (requestPath(url).startsWith("/api/ai/models/")) {
                writes.push(requestPath(url).slice(-1));
                if (outcome === "batch removed") {
                    return new Response(JSON.stringify({ status: false, message: "Model unavailable" }), { status: 404 });
                }
            }
            if (outcome === "batch removed" && writes.length &&
                ["/api/ai/models", "/api/ai/providers"].includes(requestPath(url))) return okEnvelopeResponse([]);
            switch (requestPath(url)) {
                case "/api/ai/model-defaults": return okEnvelopeResponse({ models: [], defaults: {} });
                case "/api/ai/providers": return okEnvelopeResponse([provider]);
                case "/api/ai/models":
                    if (++reads === 1) return okEnvelopeResponse(
                        outcome === "defaults" || outcome.startsWith("batch")
                            ? Array.from("ABCDEF", (id) => model(id))
                            : [model("A"), model("B")],
                    );
                    return reads === 2 ? first.promise : last.promise;
                case "/api/ai/models/A":
                    if (outcome === "batch reverses" && writes.length > 1) {
                        return okEnvelopeResponse({ ...model("A"), isDefault: false });
                    }
                    return writes.length === 1 ? a.promise : okEnvelopeResponse(model("A", false));
                case "/api/ai/models/B": return b.promise;
                case "/api/ai/models/C": return c.promise;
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
            if (outcome.startsWith("batch")) {
                const batch = Array.from(ctx.host.querySelectorAll("button")).find(
                    (button) => button.textContent?.trim() === "全部停用",
                )!;
                if (outcome === "batch reverses") {
                    await ctx.actFlush(() => toggle("A").click());
                    await ctx.actFlush(() => a.resolve(okEnvelopeResponse(model("A", false))));
                    expect(toggle("A").getAttribute("aria-checked")).toBe("false");
                    const enable = Array.from(ctx.host.querySelectorAll("button")).find(
                        (button) => button.textContent?.trim() === "全部启用",
                    )!;
                    await ctx.actFlush(() => enable.click());
                    expect(writes).toEqual(["A", "A"]);
                    await ctx.actFlush(() => {
                        first.resolve(okEnvelopeResponse([model("A", false)]));
                        last.resolve(okEnvelopeResponse([{ ...model("A"), isDefault: false }]));
                    });
                    expect(toggle("A").getAttribute("aria-checked")).toBe("true");
                    expect(ctx.host.textContent).toContain("已启用 1 个模型");
                    expect(ctx.host.textContent).not.toContain("已停用并取消默认");
                    return;
                }
                if (outcome === "batch overlap") {
                    await ctx.actFlush(() => toggle("A").click());
                    await ctx.actFlush(() => batch.click());
                    expect(writes).toEqual(["A"]);
                    await ctx.actFlush(() => a.resolve(okEnvelopeResponse(model("A", false))));
                    expect(writes).toEqual(["A", "A", "B"]);
                    await ctx.render(<div />);
                    await ctx.actFlush(() => b.resolve(okEnvelopeResponse(model("B", false))));
                    expect(changed).toHaveBeenCalledTimes(2);
                    return;
                }
                await ctx.actFlush(() => batch.click());
                if (outcome === "batch removed") {
                    expect(writes).toEqual(Array.from("ABCDEF"));
                    expect(toggle("A")).toBeNull();
                    expect(ctx.host.querySelector('[aria-label="启用服务商 Provider"]')).toBeNull();
                    expect(ctx.host.textContent).toContain("Model unavailable");
                    expect(changed).not.toHaveBeenCalled();
                    return;
                }
                if (outcome === "batch success") {
                    await ctx.render(<div />);
                    await ctx.actFlush(() => a.resolve(okEnvelopeResponse(model("A", false))));
                    expect(writes).toEqual(["A"]);
                    expect(changed).toHaveBeenCalledTimes(1);
                    return;
                }
                await ctx.actFlush(() => a.resolve(okEnvelopeResponse(model("A", false))));
                expect(writes).toEqual(["A", "B"]);
                if (outcome === "batch expired") authSession.isCurrent.mockReturnValue(false);
                await ctx.render(<div />);
                await ctx.actFlush(() => b.reject(new Error("PATCH failed")));
                expect(writes).toEqual(["A", "B"]);
                expect(reads).toBe(1);
                expect(changed).toHaveBeenCalledTimes(outcome === "batch leave" ? 1 : 0);
                return;
            }
            if (outcome === "default" || outcome === "defaults" || outcome === "withdrawn") {
                const star = (id: string) => ctx.host.querySelector<HTMLElement>(
                    `[aria-label="设为本服务商默认 ${id}"]`,
                )!;
                await ctx.actFlush(() => star("B").click());
                if (outcome === "withdrawn") {
                    await ctx.actFlush(() => toggle("A").click());
                    await ctx.actFlush(() => first.resolve(okEnvelopeResponse([
                        model("A", false), { ...model("B", false), updatedAt: 3 },
                    ])));
                    expect(toggle("B").getAttribute("aria-checked")).toBe("false");
                    await ctx.actFlush(() => b.resolve(okEnvelopeResponse({
                        ...model("B"), updatedAt: 2, isDefault: true,
                    })));
                    await ctx.actFlush(() => last.reject(new Error("GET failed")));
                    expect(toggle("B").getAttribute("aria-checked")).toBe("false");
                    expect(star("B").getAttribute("aria-pressed")).toBe("false");
                    expect(ctx.host.textContent).toContain("GET failed");
                    return;
                }
                if (outcome === "defaults") {
                    await ctx.actFlush(() => star("C").click());
                    expect(writes).toEqual(["B"]);
                    const selected = (id: string) => ({ ...model(id), isDefault: true, updatedAt: 123 });
                    await ctx.actFlush(() => b.resolve(okEnvelopeResponse(selected("B"))));
                    expect(writes).toEqual(["B", "C"]);
                    await ctx.actFlush(() => c.resolve(okEnvelopeResponse(selected("C"))));
                    await ctx.actFlush(() => first.resolve(okEnvelopeResponse([selected("B"), model("C")])));
                    await ctx.actFlush(() => last.reject(new Error("GET failed")));
                    expect(star("B").getAttribute("aria-pressed")).toBe("false");
                    expect(star("C").getAttribute("aria-pressed")).toBe("true");
                    expect(ctx.host.textContent).toContain("GET failed");
                    return;
                }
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
                expect(changed).toHaveBeenCalledTimes(outcome === "expired" ? 0 : 2);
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

test("批量操作只刷新一次用途策略，不阻塞其他服务商的更新", async () => {
    authSession.isCurrent.mockReturnValue(true);
    changed.mockClear();
    const other = { ...provider, id: "q", name: "Other" };
    const batch = Array.from("ABCDEF", (id) => model(id));
    const a = createDeferred<Response>();
    const b = createDeferred<Response>();
    const otherRead = createDeferred<Response>();
    const writes: string[] = [];
    let reads = 0;
    let policies = 0;
    await withMockFetch(async (url) => {
        const path = requestPath(url);
        if (path.startsWith("/api/ai/models/")) {
            const id = path.slice(-1);
            writes.push(id);
            if (id === "A") return a.promise;
            if (id === "B") return b.promise;
            return okEnvelopeResponse(model(id, false));
        }
        switch (path) {
            case "/api/ai/model-defaults":
                policies++;
                return okEnvelopeResponse({ models: [], defaults: {} });
            case "/api/ai/providers": return okEnvelopeResponse([provider, other]);
            case "/api/ai/providers/q":
                other.enabled = false;
                return okEnvelopeResponse(other);
            case "/api/ai/models":
                if (++reads === 1) return okEnvelopeResponse(batch);
                if (reads === 2) return otherRead.promise;
                throw new Error("GET failed");
            default: throw new Error(path);
        }
    }, () => withMounted(async (ctx) => {
        const { AiSettings } = await import("./AiSettings.tsx");
        function Page() {
            return <AiSettings host={usePagePresenter()} />;
        }
        await ctx.render(<MemoryRouter><Page /></MemoryRouter>);
        const disable = Array.from(ctx.host.querySelectorAll("button")).find(
            (button) => button.textContent?.trim() === "全部停用",
        )!;
        const otherToggle = () => ctx.mustQuery<HTMLElement>('[aria-label="启用服务商 Other"]');
        await ctx.actFlush(() => disable.click());
        expect(writes).toEqual(["A"]);
        await ctx.actFlush(() => otherToggle().click());
        expect(reads).toBe(2);
        const beforeBatch = policies;
        await ctx.actFlush(() => a.resolve(okEnvelopeResponse(model("A", false))));
        expect(writes).toEqual(["A", "B"]);
        expect(policies).toBe(beforeBatch);
        await ctx.actFlush(() => otherRead.resolve(okEnvelopeResponse(batch)));
        expect(otherToggle().getAttribute("aria-checked")).toBe("false");
        expect(ctx.host.textContent).toContain("已禁用“Other”");
        await ctx.actFlush(() => b.resolve(okEnvelopeResponse(model("B", false))));
        expect(writes).toEqual(Array.from("ABCDEF"));
        expect(policies).toBe(beforeBatch + 1);
        expect(ctx.host.textContent).toContain("GET failed");
        for (const id of writes) {
            expect(ctx.mustQuery('[aria-label="启用 ' + id + '"]').getAttribute("aria-checked")).toBe("false");
        }
    }));
});
