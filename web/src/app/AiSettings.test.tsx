import { EscapeLayerProvider } from "../components/ui/escape-layer-stack.tsx";
import { expect, test, vi } from "vitest";
import { ConfirmedAccountProvider } from "./confirmed-account.tsx";
import { aiStage } from "@shared/ai/rollout.ts";
import { MemoryRouter } from "react-router-dom";
import { withMounted } from "../testing/react.ts";
import { jsonResponse, okEnvelopeResponse, requestPath, withMockFetch } from "../testing/helpers.ts";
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
vi.mock("../features/ask/BoundedUsageSettings.tsx", () => ({ BoundedUsageSettings: () => null }));
vi.mock("../features/ai-settings/WebSearchSettingsSection.tsx", () => ({ WebSearchSettingsSection: () => null }));
vi.mock("./AiIconPromptSettings.tsx", () => ({ AiIconPromptSettings: () => null }));

const provider = { updatedAt: 1, id: "p", ownerUserId: "owner", name: "Provider", enabled: true, scope: "user" };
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
        await withMockFetch(async (url, init) => {
            if (requestPath(url) === "/api/ai/providers/p/toggle-models") {
                const body = JSON.parse(String(init?.body));
                expect(body.expectedUpdatedAt).toBe(1);
                writes.push(body.ids.join(""));
                if (outcome === "batch removed") return jsonResponse({ status: false, message: "Model unavailable" }, 404);
                if (outcome === "batch reverses") return okEnvelopeResponse([{ ...model("A"), isDefault: false }]);
                return outcome === "batch overlap" ? b.promise : a.promise;
            }
            if (requestPath(url).startsWith("/api/ai/models/")) {
                writes.push(requestPath(url).slice(-1));

            }
            if (outcome === "batch removed" && writes.length &&
                ["/api/ai/models", "/api/ai/providers"].includes(requestPath(url))) return okEnvelopeResponse([]);
            switch (requestPath(url)) {
                case "/api/ai/model-defaults": return okEnvelopeResponse({ models: [], defaults: {} });
                case "/api/ai/providers": return okEnvelopeResponse([provider]);
                case "/api/ai/models":
                    if (++reads === 1) return okEnvelopeResponse(
                        outcome === "defaults" || outcome.startsWith("batch")
                            ? Array.from("ABCDEF", (id) => outcome === "batch reverses" && id === "F" ? { ...model(id, false), missing: true } : model(id))
                            : [model("A"), model("B")],
                    );
                    return reads === 2 ? first.promise : last.promise;
                case "/api/ai/models/A":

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
                    expect(ctx.document.body.textContent).toContain("已启用 1 个模型，已跳过 1 个下架模型");
                    expect(ctx.document.body.textContent).not.toContain("已停用并取消默认");
                    return;
                }
                if (outcome === "batch overlap") {
                    await ctx.actFlush(() => toggle("A").click());
                    await ctx.actFlush(() => batch.click());
                    expect(writes).toEqual(["A"]);
                    await ctx.actFlush(() => a.resolve(okEnvelopeResponse(model("A", false))));
                    expect(writes).toEqual(["A", "ABCDEF"]);
                    await ctx.render(<div />);
                    await ctx.actFlush(() => b.resolve(okEnvelopeResponse(model("B", false))));
                    expect(changed).toHaveBeenCalledTimes(2);
                    return;
                }
                await ctx.actFlush(() => batch.click());
                if (outcome === "batch removed") {
                    expect(writes).toEqual(["ABCDEF"]);
                    expect(toggle("A")).toBeNull();
                    expect(ctx.host.querySelector('[aria-label="启用服务商 Provider"]')).toBeNull();
                    expect(ctx.host.textContent).toContain("Model unavailable");
                    expect(changed).not.toHaveBeenCalled();
                    return;
                }
                if (outcome === "batch expired") authSession.isCurrent.mockReturnValue(false);
                await ctx.render(<div />);
                await ctx.actFlush(() => {
                    if (outcome === "batch leave") a.reject(new Error("Batch failed"));
                    else a.resolve(okEnvelopeResponse(Array.from("ABCDEF", id => model(id, false))));
                });
                expect(writes).toEqual(["ABCDEF"]);
                expect(reads).toBe(1);
                expect(changed).toHaveBeenCalledTimes(outcome === "batch success" ? 1 : 0);
                return;
            }
            if (outcome === "default" || outcome === "defaults" || outcome === "withdrawn") {
                const star = (id: string) => ctx.host.querySelector<HTMLElement>(
                    `[aria-label="设为本服务商默认对话 ${id}"]`,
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
                expect(ctx.document.body.textContent).not.toContain("已停用并取消默认");
            } else {
                await ctx.actFlush(() => last.resolve(okEnvelopeResponse([
                    model("A", false), model("B", false), model("C"),
                ])));
                expect(toggle("C")).not.toBeNull();
                expect(ctx.document.body.textContent).toContain("已停用并取消默认");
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
    const b = createDeferred<Response>();
    const otherRead = createDeferred<Response>();
    const writes: string[] = [];
    let reads = 0;
    let policies = 0;
    await withMockFetch(async (url) => {
        const path = requestPath(url);
        if (path === "/api/ai/providers/p/toggle-models") {
            writes.push(path);
            return b.promise;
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
        expect(writes).toEqual(["/api/ai/providers/p/toggle-models"]);
        await ctx.actFlush(() => otherToggle().click());
        expect(reads).toBe(2);
        const beforeBatch = policies;
        await ctx.actFlush(() => otherRead.resolve(okEnvelopeResponse(batch)));
        expect(otherToggle().getAttribute("aria-checked")).toBe("false");
        expect(ctx.document.body.textContent).toContain("已禁用“Other”");
        await ctx.actFlush(() => b.resolve(okEnvelopeResponse(batch.map(m => model(m.id, false)))));
        expect(writes).toHaveLength(1);
        expect(policies).toBe(beforeBatch + 1);
        expect(ctx.host.textContent).toContain("GET failed");
        for (const { id } of batch) {
            expect(ctx.mustQuery('[aria-label="启用 ' + id + '"]').getAttribute("aria-checked")).toBe("false");
        }
    }));
});


test("个人设置仅展示系统共享模型只读摘要，不开放管理和验证入口", async () => {
    await withMockFetch(async (url) => {
        switch (requestPath(url)) {
            case "/api/ai/rollout": return okEnvelopeResponse(aiStage("send"));
            case "/api/ai/model-defaults": return okEnvelopeResponse({ models: [], defaults: {} });
            case "/api/ai/providers": return okEnvelopeResponse([
                { ...provider, scope: "system", ownerUserId: null, baseUrl: "https://provider.example" },
                { ...provider, id: "pending", scope: "system", ownerUserId: null, sharedUsagePending: true },
                { ...provider, id: "disabled", scope: "system", ownerUserId: null, enabled: false },
            ]);
            case "/api/ai/models": return okEnvelopeResponse([
                model("shared"),
                { ...model("paint"), supportsText: false, supportsImageGeneration: true },
                { ...model("edit"), supportsText: false, supportsImageEditing: true },
                { ...model("legacy-chat"), providerId: "pending" },
                { ...model("pending-image"), providerId: "pending", supportsText: false, supportsImageGeneration: true },
                { ...model("disabled-chat"), providerId: "disabled" },
                { ...model("non-streaming"), supportsStreaming: false },
                { ...model("failed-chat"), capabilityStates: { chat: { effective: false, status: "failed" } } },
            ]);
            default: throw new Error(requestPath(url));
        }
    }, () => withMounted(async (ctx) => {
        // UI primitives require the DOM installed by withMounted.
        const { AiSettings } = await import("./AiSettings.tsx");
        function Page() {
            return <AiSettings host={usePagePresenter()} />;
        }
        await ctx.render(
            <EscapeLayerProvider>
                <ConfirmedAccountProvider owner="owner">
                    <MemoryRouter><Page /></MemoryRouter>
                </ConfirmedAccountProvider>
            </EscapeLayerProvider>,
        );
        expect(ctx.host.textContent).toContain("系统共享模型");
        expect(ctx.host.textContent).toContain("可用 4 个共享模型");
        expect(ctx.host.textContent).toContain("shared、paint、edit、legacy-chat");
        expect(ctx.host.querySelector('[aria-label="启用 shared"]')).toBeNull();
        expect(ctx.host.querySelector('[aria-label="能力设置 shared"]')).toBeNull();
        expect(ctx.host.querySelector('[aria-label="删除 Test Provider"]')).toBeNull();
    }));
});

test("只统计可用于对话或图片的模型，未确认的代理型号有明确入口", async () => {
    await withMockFetch(async (url) => {
        switch (requestPath(url)) {
            case "/api/ai/providers": return okEnvelopeResponse([provider]);
            case "/api/ai/models": return okEnvelopeResponse([
                { ...model("gpt-image-2"), supportsText: false, suggestedImageGeneration: true },
                { ...model("paint"), supportsText: false, supportsImageGeneration: true },
                { ...model("non-streaming"), supportsStreaming: false },
            ]);
            case "/api/ai/model-defaults": return okEnvelopeResponse({ models: [], defaults: {} });
            default: throw new Error(requestPath(url));
        }
    }, () => withMounted(async (ctx) => {
        const { AiSettings } = await import("./AiSettings.tsx");
        function Page() { return <AiSettings host={usePagePresenter()} />; }
        await ctx.render(<EscapeLayerProvider><MemoryRouter><Page /></MemoryRouter></EscapeLayerProvider>);
        expect(ctx.host.textContent).toContain("1 / 3 可用");
        expect(ctx.host.textContent).toContain("生成图片待确认");
        await ctx.actFlush(() => ctx.mustQuery('[aria-label="能力设置 gpt-image-2"]').click());
        const dialog = ctx.mustQuery('[aria-label="模型能力设置"]');
        expect(dialog.textContent).toContain("服务商未声明生成能力");
        expect(dialog.querySelector('[aria-label="生成图片"]')?.getAttribute("aria-checked")).toBe("false");
    }));
});

test("同名模型按原始 ID 区分，唯一名称仅在能力设置中展开完整身份", async () => {
    const name = "长别名".repeat(30);
    const id = "vendor/" + "model-".repeat(35);
    await withMockFetch(async (url) => {
        switch (requestPath(url)) {
            case "/api/ai/providers": return okEnvelopeResponse([provider]);
            case "/api/ai/models": return okEnvelopeResponse([
                { ...model("one"), displayName: "同名", modelId: "alpha" },
                { ...model("two"), displayName: "同名", modelId: "bravo", missing: true },
                { ...model("three"), displayName: name, alias: name, modelId: id },
            ]);
            case "/api/ai/model-defaults": return okEnvelopeResponse({ models: [], defaults: {} });
            default: throw new Error(requestPath(url));
        }
    }, () => withMounted(async ctx => {
        const { AiSettings } = await import("./AiSettings.tsx");
        function Page() { return <AiSettings host={usePagePresenter()} />; }
        await ctx.render(<EscapeLayerProvider><MemoryRouter><Page /></MemoryRouter></EscapeLayerProvider>);
        expect(ctx.mustQuery('[data-ai-model="one"]').textContent).toContain("alpha");
        const removed = ctx.mustQuery('[data-ai-model="two"]');
        expect(removed.textContent).toContain("bravo");
        expect(removed.textContent).toContain("已下架");
        expect(removed.querySelector('[data-ai-action="configure-model"]')?.getAttribute("aria-label")).toContain("bravo");
        const row = ctx.mustQuery('[data-ai-model="three"]');
        expect(row.textContent).not.toContain(id);
        await ctx.actFlush(() => row.querySelector<HTMLElement>('[data-ai-action="configure-model"]')!.click());
        const identity = ctx.mustQuery("[data-model-identity]");
        expect(identity.textContent).toContain(name);
        expect(identity.textContent).toContain(id);
    }));
});

test("编辑时后台刷新了服务商，保存仍校验打开时的连接版本", async () => {
    authSession.isCurrent.mockReturnValue(true);
    const pending = createDeferred<Response>();
    const original = { ...provider, baseUrl: "https://example.test/v1", updatedAt: 10 };
    let current = original;
    const updates: unknown[] = [];
    await withMockFetch(async (url, init) => {
        switch (requestPath(url)) {
            case "/api/ai/providers": return okEnvelopeResponse([current]);
            case "/api/ai/models": return okEnvelopeResponse([model("A")]);
            case "/api/ai/model-defaults": return okEnvelopeResponse({ models: [], defaults: {} });
            case "/api/ai/models/A": return pending.promise;
            case "/api/ai/providers/p":
                updates.push(JSON.parse(String(init?.body)));
                return jsonResponse({ status: false, message: "请刷新服务商" }, 409);
            default: throw new Error(requestPath(url));
        }
    }, () => withMounted(async (ctx) => {
        const { AiSettings } = await import("./AiSettings.tsx");
        function Page() { return <AiSettings host={usePagePresenter()} />; }
        await ctx.render(<MemoryRouter><EscapeLayerProvider><Page /></EscapeLayerProvider></MemoryRouter>);
        await ctx.actFlush(() => ctx.mustQuery('[aria-label="启用 A"]').click());
        await ctx.actFlush(() => ctx.mustQuery('#provider-menu-p').click());
        const edit = Array.from(ctx.document.querySelectorAll<HTMLElement>('[role="menuitem"]'))
            .find((item) => item.textContent?.trim() === "编辑")!;
        await ctx.actFlush(() => edit.click());
        current = { ...original, baseUrl: "https://example.test/other", updatedAt: 20 };
        await ctx.actFlush(() => pending.resolve(okEnvelopeResponse(model("A", false))));
        const save = Array.from(ctx.document.querySelectorAll("button")).find((item) => item.textContent === "保存")!;
        await ctx.actFlush(() => save.click());
        expect(updates).toMatchObject([{ expectedUpdatedAt: 10, baseUrl: original.baseUrl }]);
        expect(ctx.document.body.textContent).toContain("请刷新服务商");
    }));
});

test("手动添加已成功但列表读取失败，只重试读取", async () => {
    authSession.isCurrent.mockReturnValue(true);
    let writes = 0;
    let offline = true;
    await withMockFetch(async (url, init) => {
        switch (requestPath(url)) {
            case "/api/ai/providers":
                if (init?.method === "POST") {
                    writes++;
                    return okEnvelopeResponse(provider);
                }
                if (writes && offline) throw new Error("列表不可用");
                return okEnvelopeResponse(writes ? [provider] : []);
            case "/api/ai/models": return okEnvelopeResponse([]);
            case "/api/ai/model-defaults": return okEnvelopeResponse({ models: [], defaults: {} });
            default: throw new Error(requestPath(url));
        }
    }, () => withMounted(async (ctx) => {
        const { AiSettings } = await import("./AiSettings.tsx");
        const { setInputValue } = await import("../features/ask/test-helpers.ts");
        function Page() { return <AiSettings host={usePagePresenter()} />; }
        await ctx.render(<MemoryRouter><EscapeLayerProvider><Page /></EscapeLayerProvider></MemoryRouter>);
        const button = (name: string) => Array.from(ctx.document.querySelectorAll("button"))
            .find((item) => item.textContent?.trim() === name)!;
        const click = (name: string) => ctx.actFlush(() => button(name).click());
        const fill = (id: string, value: string) => ctx.actFlush(() => {
            setInputValue(ctx.mustQuery<HTMLInputElement | HTMLTextAreaElement>("#" + id), value, ctx.env.win);
        });
        await click("添加服务商");
        await fill("ai-provider-name", "Provider");
        await fill("ai-provider-base-url", "https://example.test/v1");
        await fill("ai-api-key", "test-key");
        await click("按 ID 添加");
        await fill("ai-manual-ids", "a");
        await ctx.actFlush(() => ctx.mustQuery('[aria-label="a 对话"]').click());
        await click("添加并应用");
        expect(ctx.host.textContent).toContain("服务商已保存，列表刷新失败");
        expect(button("添加服务商").disabled).toBe(true);
        await click("重新加载列表");
        offline = false;
        await click("重新加载列表");
        expect(ctx.host.textContent).toContain("Provider");
        expect(button("添加服务商").disabled).toBe(false);
        expect(writes).toBe(1);
    }));
});
