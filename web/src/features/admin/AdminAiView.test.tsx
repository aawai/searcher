import { expect, test, vi } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";

const mockApi = vi.fn();
vi.mock("../../lib/api.ts", async (importOriginal) => ({
    ...(await importOriginal<typeof import("../../lib/api.ts")>()),
    api: (...args: unknown[]) => mockApi(...args),
    json: (method: string, body: unknown) => ({ method, body }),
}));
vi.mock("../../app/state.tsx", () => ({
    useAppState: () => ({ user: { id: "admin-1", username: "admin", role: "admin" } }),
    errorMessage: String,
}));
vi.mock("../ask/ai-access.tsx", () => ({
    useAiPolicy: () => ({ can: () => true, authorize: async () => true, state: "ready", refresh: async () => {} }),
    useAiScope: () => "admin-1",
}));

test("AdminAiView: 展示共享额度、单列 legacy_unknown，并支持打开单用户共享额度覆盖弹窗", async () => {
    mockApi.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path === "/api/ai/providers") return [];
        if (path === "/api/ai/models") return [];
        if (path === "/api/ai/web-search") {
            return { source: "none", enabled: false, providerType: null, baseUrl: null, hasApiKey: false, googleCseCx: null, preferNative: false };
        }
        if (path.startsWith("/api/admin/ai/quotas?q=")) {
            return {
                system: {
                    policy: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 32 },
                    revision: 0,
                    usage: { period: "month", timeZone: "UTC", since: null, resetsAt: null, calls: 3, images: 0, tokens: 500, reservedTokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD", legacyUnknown: 7,
                        currencyTotals: [
                            { currency: "USD", settledMicros: 1, reservedMicros: 2 },
                            { currency: "CNY", settledMicros: 1000003, reservedMicros: 0 },
                        ],
                        unknownCosts: 2,
                    },
                },
                defaultUser: {
                    policy: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 2 },
                    revision: 0,
                },
                providers: [],
                users: {
                    items: [{
                        id: "u1", username: "alice", displayName: "Alice", role: "user", disabled: false,
                        access: "allowed", revision: 0,
                        override: { sharedAccess: "inherit", maxCalls: "inherit", maxImages: "inherit", maxTokens: "inherit", maxCostMicros: "inherit" },
                        effective: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 2 },
                        usage: { period: "month", timeZone: "UTC", since: null, resetsAt: null, calls: 1, images: 0, tokens: 120, reservedTokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" },
                    }],
                    total: 1, page: 1, pageSize: 20,
                },
            };
        }
        if (path === "/api/admin/ai/quotas/users/u1" && (!init?.method || init.method === "GET")) {
            return {
                user: { id: "u1", username: "alice", displayName: "Alice", role: "user", disabled: false },
                access: "allowed",
                revision: 0,
                override: { sharedAccess: "inherit", maxCalls: "inherit", maxImages: "inherit", maxTokens: "inherit", maxCostMicros: "inherit" },
                effective: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 2 },
                defaultPolicy: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: 2000000, maxDurationMs: null, currency: "USD", maxConcurrent: 2 },
                usage: { period: "month", timeZone: "UTC", since: null, resetsAt: null, calls: 1, images: 0, tokens: 120, reservedTokens: 0, settledMicros: 5, reservedMicros: 0, currency: "USD", unknownCosts: 1 },
            };
        }
        if (path === "/api/admin/ai/quotas/users/u1" && init?.method === "PUT") {
            return {
                user: { id: "u1", username: "alice", displayName: "Alice", role: "user", disabled: false },
                access: "disabled",
                revision: 1,
                override: { sharedAccess: "disabled", maxCalls: "inherit", maxImages: "inherit", maxTokens: "inherit", maxCostMicros: "inherit" },
                effective: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 2 },
                defaultPolicy: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 2 },
                usage: { period: "month", timeZone: "UTC", since: null, resetsAt: null, calls: 1, images: 0, tokens: 120, reservedTokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" },
            };
        }
        return null;
    });

    await withMounted(async (ctx) => {
        const { AdminAiView } = await import("./AdminAiView.tsx");
        await ctx.render(
            <EscapeLayerProvider>
                <AdminAiView />
            </EscapeLayerProvider>,
        );
        expect(ctx.host.textContent).toContain("历史未归属 7 条");
        expect(ctx.host.textContent).toContain("USD：已核算 0.000001 / 未决预留 0.000002");
        expect(ctx.host.textContent).toContain("CNY：已核算 1.000003");
        expect(ctx.host.textContent).toContain("2 笔未决费用无金额上界");
        expect(ctx.host.textContent).toContain("alice");

        const editBtn = Array.from(ctx.host.querySelectorAll("button")).find((b) =>
            b.textContent?.trim() === "调整额度",
        );
        expect(editBtn).toBeTruthy();
        await ctx.actFlush(() => editBtn!.click());
        const dialog = ctx.document.querySelector('[role="dialog"]');
        expect(dialog?.textContent).toContain("USD：已核算 0.000005");
        expect(dialog?.textContent).toContain("1 笔未决费用无金额上界");
        expect(dialog?.textContent).not.toContain("未决预留");
        expect(dialog?.textContent).toContain("默认：2 USD");
        expect(dialog?.textContent).toContain("继承金额上限会阻止该范围内的所有共享调用");

        const disableRadio = Array.from(ctx.document.querySelectorAll('[role="radio"]')).find((el) =>
            el.textContent?.trim() === "禁用共享",
        ) as HTMLElement | undefined;
        expect(disableRadio).toBeTruthy();
        await ctx.actFlush(() => disableRadio!.click());

        const saveBtn = ctx.mustQuery<HTMLButtonElement>('[data-admin-quota-action="save-user"]');
        const periodSummary = Array.from(ctx.document.querySelectorAll("summary")).find((s) =>
            s.textContent?.includes("周期、时区与并发覆盖"),
        );
        expect(periodSummary).toBeTruthy();
        await ctx.actFlush(() => periodSummary!.click());
        expect(ctx.document.querySelector('[aria-label="用户统计周期"]')).not.toBeNull();
        expect(ctx.document.querySelector('[aria-label="用户时区"]')).not.toBeNull();
        expect(ctx.document.querySelector('[aria-label="用户并发上限模式"]')).not.toBeNull();
        await ctx.actFlush(() => saveBtn.click());

        const putCall = mockApi.mock.calls.find(([p, i]) => p === "/api/admin/ai/quotas/users/u1" && i?.method === "PUT");
        expect(putCall).toBeTruthy();
        expect(putCall![1].body.override.sharedAccess).toBe("disabled");
        expect(putCall![1].body.override.period).toBe("inherit");
        expect(putCall![1].body.override.timeZone).toBe("inherit");
        expect(putCall![1].body.override.maxConcurrent).toBe("inherit");

        expect(ctx.host.textContent).toContain("默认权限");
        expect(ctx.host.querySelector('[aria-label="默认共享权限"]')).not.toBeNull();
    });
});

test("AdminAiView: 编辑共享服务商留空密钥时不发送 apiKey 且携带 expectedUpdatedAt；搜索仅发一次请求", async () => {
    mockApi.mockReset();
    const sharedProvider = {
        id: "sp-1",
        name: "SysOpenAI",
        baseUrl: "https://api.openai.com/v1",
        scope: "system",
        protocol: "openai-compatible",
        authMode: "key",
        discoveryMode: "auto",
        enabled: true,
        hasApiKey: true,
        updatedAt: 123456789,
        createdAt: 123456000,
        sharedUsagePending: false,
    };
    mockApi.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path === "/api/ai/providers") return [sharedProvider];
        if (path === "/api/ai/providers/sp-1" && init?.method === "PUT") return sharedProvider;
        if (path === "/api/ai/models") return [];
        if (path === "/api/ai/web-search") {
            return { source: "none", enabled: false, providerType: null, baseUrl: null, hasApiKey: false, googleCseCx: null, preferNative: false };
        }
        if (path.startsWith("/api/admin/ai/quotas?q=")) {
            return {
                system: {
                    policy: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 32 },
                    revision: 0,
                    usage: { period: "month", timeZone: "UTC", since: null, resetsAt: null, calls: 0, images: 0, tokens: 0, reservedTokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" },
                },
                defaultUser: {
                    policy: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 2 },
                    revision: 0,
                },
                providers: [],
                users: { items: [], total: 0, page: 1, pageSize: 20 },
            };
        }
        return null;
    });

    await withMounted(async (ctx) => {
        const { AdminAiView } = await import("./AdminAiView.tsx");
        await ctx.render(
            <EscapeLayerProvider>
                <AdminAiView />
            </EscapeLayerProvider>,
        );

        // Open edit dialog for SysOpenAI and save without re-entering API key
        const menuTrigger = ctx.mustQuery<HTMLButtonElement>("#provider-menu-sp-1");
        await ctx.actFlush(() => menuTrigger.click());
        const editItem = Array.from(ctx.document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) =>
            el.textContent?.trim() === "编辑",
        );
        expect(editItem).toBeTruthy();
        await ctx.actFlush(() => editItem!.click());
        const submitBtn = ctx.document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]');
        expect(submitBtn).toBeTruthy();
        await ctx.actFlush(() => submitBtn!.click());

        const putCall = mockApi.mock.calls.find(([p, i]) => p === "/api/ai/providers/sp-1" && i?.method === "PUT");
        expect(putCall).toBeTruthy();
        expect("apiKey" in putCall![1].body).toBe(false);
        expect(putCall![1].body.expectedUpdatedAt).toBe(123456789);
        expect(putCall![1].body.scope).toBe("system");

        // Search input change triggers exactly one quotas fetch
        const beforeCount = mockApi.mock.calls.filter(([p]) =>
            String(p).startsWith("/api/admin/ai/quotas?q=bob"),
        ).length;
        expect(beforeCount).toBe(0);
        const searchInput = ctx.host.querySelector<HTMLInputElement>('input[type="search"]');
        expect(searchInput).toBeTruthy();
        await ctx.actFlush(() => {
            const setter = Object.getOwnPropertyDescriptor(ctx.env.win.HTMLInputElement.prototype, "value")!.set!;
            setter.call(searchInput, "bob");
            searchInput!.dispatchEvent(new Event("input", { bubbles: true }));
            searchInput!.dispatchEvent(new Event("change", { bubbles: true }));
        });
        const afterCount = mockApi.mock.calls.filter(([p]) =>
            String(p).startsWith("/api/admin/ai/quotas?q=bob"),
        ).length;
        expect(afterCount).toBe(1);
    });
});

test("P1-10/P2-04/P2-14: 切换用户失败不渲染旧详情；并发不限(null)不被改成inherit；无关刷新保留限额草稿", async () => {
    mockApi.mockReset();
    let failB = true;
    const baseOverview = {
        system: {
            policy: { period: "month", timeZone: "UTC", maxCalls: 50, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 32 },
            revision: 3,
            usage: { period: "month", timeZone: "UTC", since: null, resetsAt: null, calls: 0, images: 0, tokens: 0, reservedTokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" },
        },
        defaultUser: {
            policy: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 2 },
            revision: 1,
        },
        providers: [],
        users: {
            items: [
                {
                    id: "u-a", username: "alice", displayName: "Alice", role: "user", disabled: false, access: "allowed", revision: 1,
                    override: { sharedAccess: "inherit", maxCalls: "inherit", maxImages: "inherit", maxTokens: "inherit", maxCostMicros: 1500000, currency: "CNY", maxConcurrent: null },
                    effective: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 32 },
                    usage: { period: "month", timeZone: "UTC", since: null, resetsAt: null, calls: 1, images: 0, tokens: 10, reservedTokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" },
                },
                {
                    id: "u-b", username: "bob", displayName: "Bob", role: "user", disabled: false, access: "allowed", revision: 1,
                    override: { sharedAccess: "inherit", maxCalls: "inherit", maxImages: "inherit", maxTokens: "inherit", maxCostMicros: "inherit", maxConcurrent: "inherit" },
                    effective: { period: "month", timeZone: "UTC", maxCalls: null, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 2 },
                    usage: { period: "month", timeZone: "UTC", since: null, resetsAt: null, calls: 0, images: 0, tokens: 0, reservedTokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" },
                },
            ],
            total: 2, page: 1, pageSize: 20,
        },
    };
    mockApi.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path === "/api/ai/providers") return [];
        if (path === "/api/ai/models") return [];
        if (path === "/api/ai/web-search") {
            return { source: "none", enabled: false, providerType: null, baseUrl: null, hasApiKey: false, googleCseCx: null, preferNative: false };
        }
        if (path.startsWith("/api/admin/ai/quotas?q=")) return baseOverview;
        if (path === "/api/admin/ai/quotas/users/u-a" && (!init?.method || init.method === "GET")) {
            return {
                user: { id: "u-a", username: "alice", displayName: "Alice", role: "user", disabled: false },
                access: "allowed", revision: 1,
                override: { sharedAccess: "inherit", maxCalls: "inherit", maxImages: "inherit", maxTokens: "inherit", maxCostMicros: 1500000, currency: "CNY", maxConcurrent: null },
                effective: { ...baseOverview.defaultUser.policy, maxCostMicros: 1500000, currency: "CNY", maxConcurrent: 32 },
                defaultPolicy: { ...baseOverview.defaultUser.policy, maxCostMicros: 2000000 },
                usage: baseOverview.users.items[0].usage,
            };
        }
        if (path === "/api/admin/ai/quotas/users/u-a" && init?.method === "PUT") {
            return {
                user: { id: "u-a", username: "alice", displayName: "Alice", role: "user", disabled: false },
                access: "allowed", revision: 2,
                override: (init.body as { override: unknown }).override,
                effective: baseOverview.users.items[0].effective,
                defaultPolicy: baseOverview.defaultUser.policy,
                usage: baseOverview.users.items[0].usage,
            };
        }
        if (path === "/api/admin/ai/quotas/users/u-b" && failB) {
            throw new Error("模拟读取乙失败");
        }
        return null;
    });

    await withMounted(async (ctx) => {
        const { AdminAiView } = await import("./AdminAiView.tsx");
        await ctx.render(
            <EscapeLayerProvider>
                <AdminAiView />
            </EscapeLayerProvider>,
        );

        // P2-14: edit system maxCalls draft without saving, search users (same revision=3) -> draft preserved!
        const sysCallsInput = ctx.mustQuery<HTMLInputElement>('[aria-label="全站共享总额度调用次数"]');
        await ctx.actFlush(() => {
            const setter = Object.getOwnPropertyDescriptor(ctx.env.win.HTMLInputElement.prototype, "value")!.set!;
            setter.call(sysCallsInput, "99");
            sysCallsInput.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(sysCallsInput.value).toBe("99");
        const searchInput = ctx.mustQuery<HTMLInputElement>('input[type="search"]');
        await ctx.actFlush(() => {
            const setter = Object.getOwnPropertyDescriptor(ctx.env.win.HTMLInputElement.prototype, "value")!.set!;
            setter.call(searchInput, "a");
            searchInput.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(ctx.mustQuery<HTMLInputElement>('[aria-label="全站共享总额度调用次数"]').value).toBe("99");

        // P2-04: open alice (maxConcurrent: null / unlimited), save directly -> maxConcurrent MUST remain null!
        const btns = Array.from(ctx.host.querySelectorAll("button")).filter((b) => b.textContent?.trim() === "调整额度");
        await ctx.actFlush(() => btns[0].click());
        const cost = ctx.mustQuery<HTMLInputElement>('[aria-label="金额上限（CNY）自定义值"]');
        expect(cost.value).toBe("1.5");
        expect(ctx.document.querySelector('[role="dialog"]')?.textContent).toContain("默认：2 USD");
        await ctx.actFlush(() => {
            cost.value = "2.25";
            cost.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>('[data-admin-quota-action="save-user"]').click());
        const putAlice = mockApi.mock.calls.find(([p, i]) => p === "/api/admin/ai/quotas/users/u-a" && i?.method === "PUT");
        expect(putAlice).toBeTruthy();
        expect(putAlice![1].body.override.maxConcurrent).toBeNull();
        expect(putAlice![1].body.override).toMatchObject({ currency: "CNY", maxCostMicros: 2250000 });

        // P1-10: open bob whose GET fails -> alice's detail must NOT be shown and save button must NOT exist!
        failB = true;
        await ctx.actFlush(() => btns[1].click());
        expect(ctx.document.querySelector('[data-admin-quota-action="save-user"]')).toBeNull();
        expect(ctx.document.body.textContent).toContain("模拟读取乙失败");
        expect(mockApi.mock.calls.some(([p, i]) => p === "/api/admin/ai/quotas/users/u-b" && i?.method === "PUT")).toBe(false);
    });
});


test("管理员改默认模型后即使额度读取失败也只保留同服务商的一个默认项", async () => {
    mockApi.mockReset();
    const models = ["a", "b", "c"].map(id => ({
        id, providerId: id === "c" ? "other" : "shared", modelId: id, displayName: id,
        enabled: true, visibleToUsers: true, supportsText: true, supportsStreaming: true,
        reasoningEfforts: [], isDefault: id !== "b", updatedAt: 1,
    }));
    const writes: string[] = [];
    const policy = { period: "month", timeZone: "UTC", currency: "USD", maxConcurrent: 2 };
    mockApi.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
        if (path === "/api/ai/providers") return ["shared", "other"].map(id => ({ id, name: id, scope: "system", enabled: true }));
        if (path === "/api/ai/models") return models;
        if (init?.method === "PATCH") {
            const model = models.find(m => path === "/api/ai/models/" + m.id)!;
            expect(init.body).toEqual({ isDefault: true });
            writes.push(model.id);
            return { ...model, isDefault: true, updatedAt: 1 + writes.length };
        }
        if (path.startsWith("/api/admin/ai/quotas?")) {
            if (writes.length) throw new Error("读取额度失败");
            return {
                system: { policy, revision: 0, usage: { calls: 0, images: 0, tokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" } },
                defaultUser: { policy, revision: 0 }, providers: [], users: { items: [], total: 0, page: 1, pageSize: 20 },
            };
        }
        if (path === "/api/ai/web-search") return { source: "none", enabled: false };
        return null;
    });
    await withMounted(async ctx => {
        const { AdminAiView } = await import("./AdminAiView.tsx");
        await ctx.render(<EscapeLayerProvider><AdminAiView /></EscapeLayerProvider>);
        const button = (id: string) => ctx.mustQuery<HTMLButtonElement>(
            '[data-ai-model="' + id + '"] [data-ai-action="default-model"]');
        const active = () => models.filter(m => button(m.id).getAttribute("aria-pressed") === "true").map(m => m.id);
        expect(active()).toEqual(["a", "c"]);
        await ctx.actFlush(() => button("b").click());
        expect(active()).toEqual(["b", "c"]);
        await ctx.actFlush(() => button("a").click());
        expect(active()).toEqual(["a", "c"]);
        expect(writes).toEqual(["b", "a"]);
    });
});

test("模型已保存但额度刷新失败：保留新基线和独立费率草稿，重试只读列表", async () => {
    mockApi.mockReset();
    const policy = { period: "month", timeZone: "UTC", currency: "USD", maxConcurrent: 2 };
    const manual = { kind: "metered", currency: "CNY", unit: "1M", prices: { input: "1" } };
    let model = {
        id: "m", providerId: "sp", modelId: "model", displayName: "Model", alias: "原名", enabled: true,
        visibleToUsers: true, supportsText: true, supportsStreaming: true, reasoningEfforts: [],
        configurationId: "before",
    };
    let failRefresh = false;
    const writes: unknown[] = [];
    mockApi.mockImplementation(async (path: string, init?: { method?: string; body?: unknown }) => {
        if (init?.method === "PATCH") writes.push(init.body);
        if (path === "/api/ai/providers") return [{ id: "sp", name: "Shared", scope: "system", enabled: true, updatedAt: 123 }];
        if (path === "/api/ai/models") return [model];
        if (path === "/api/ai/models/m") {
            model = { ...model, alias: "新名", configurationId: "after" };
            failRefresh = true;
            return model;
        }
        if (path === "/api/ai/models/m/pricing") return { revision: "price-v1", manual, effective: null, automatic: null };
        if (path === "/api/ai/web-search") return { source: "none", enabled: false };
        if (path.startsWith("/api/admin/ai/quotas?")) {
            if (failRefresh) throw new Error("读取额度失败");
            return {
                system: { policy, revision: 0, usage: { calls: 1, images: 0, tokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" } },
                defaultUser: { policy, revision: 0 }, providers: [], users: { items: [], total: 0, page: 1, pageSize: 20 },
            };
        }
        return null;
    });
    await withMounted(async ctx => {
        const { AdminAiView } = await import("./AdminAiView.tsx");
        await ctx.render(<EscapeLayerProvider><AdminAiView /></EscapeLayerProvider>);
        await ctx.actFlush(() => ctx.mustQuery('[aria-label^="能力设置 "]').click());
        const prices = Array.from(ctx.document.querySelectorAll("details")).find(el => el.textContent?.includes("模型价格与估算"))!;
        await ctx.actFlush(() => {
            prices.open = true;
            prices.dispatchEvent(new Event("toggle"));
        });
        const rate = 'input[aria-label="输入单价"]';
        const fill = (selector: string, value: string) => ctx.actFlush(() => {
            const input = ctx.mustQuery<HTMLInputElement>(selector);
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await fill(rate, "2.01");
        await fill("#ai-model-alias", "新名");
        const save = () => ctx.mustQuery<HTMLButtonElement>('[data-ai-action="save-capabilities"]');
        await ctx.actFlush(() => save().click());
        const dialog = ctx.mustQuery('[role="dialog"]');
        expect(dialog.textContent).toContain("模型已保存，但列表刷新失败");
        expect(ctx.mustQuery<HTMLInputElement>("#ai-model-alias").value).toBe("新名");
        expect(ctx.mustQuery<HTMLInputElement>(rate).value).toBe("2.01");
        expect(save().disabled).toBe(true);
        failRefresh = false;
        const button = (label: string) => Array.from(dialog.querySelectorAll("button")).find(el => el.textContent === label)!;
        await ctx.actFlush(() => button("重试刷新").click());
        expect(dialog.textContent).not.toContain("列表刷新失败");
        expect(save().disabled).toBe(true);
        expect(writes).toEqual([{ alias: "新名" }]);
        await ctx.actFlush(() => button("保存费率").click());
        expect(writes[1]).toEqual({ revision: "price-v1", manual: { ...manual, prices: { input: "2.01" } } });
    });
});

test("批量修改期间检索并翻页，原子操作失败后刷新当前页且保留原因", async () => {
    mockApi.mockReset();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const requests: string[] = [];
    const policy = { period: "month", timeZone: "UTC", currency: "USD", maxConcurrent: 2 };
    let updated = false;
    mockApi.mockImplementation(async (path: string) => {
        if (path === "/api/ai/providers") return [{ id: "sp", name: "Shared", scope: "system", enabled: true, updatedAt: 123 }];
        if (path === "/api/ai/models") return Array.from({ length: 6 }, (_, i) => ({
            id: String(i), modelId: "model-" + i, displayName: "Model " + i, providerId: "sp",
            enabled: false, supportsImageGeneration: true, visibleToUsers: true,
        }));
        if (path === "/api/ai/providers/sp/toggle-models") {
            await pending;
            updated = true;
            throw new Error("模型已移除");
        }
        if (path.startsWith("/api/admin/ai/quotas?")) {
            requests.push(path);
            const page = Number(new URL(path, "https://example.org").searchParams.get("page"));
            return {
                system: { policy, revision: 0, usage: { calls: updated ? 42 : 1, images: 0, tokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" } },
                defaultUser: { policy, revision: 0 }, providers: [],
                users: { items: [], total: 21, page, pageSize: 20 },
            };
        }
        if (path === "/api/ai/web-search") return { source: "none", enabled: false };
        return null;
    });
    await withMounted(async (ctx) => {
        const { AdminAiView } = await import("./AdminAiView.tsx");
        await ctx.render(<EscapeLayerProvider><AdminAiView /></EscapeLayerProvider>);
        const button = (label: string) => Array.from(ctx.host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;
        await ctx.actFlush(() => button("全部启用").click());
        const input = ctx.mustQuery<HTMLInputElement>('[placeholder="搜索用户名或显示名"]');
        await ctx.actFlush(() => {
            const setter = Object.getOwnPropertyDescriptor(ctx.env.win.HTMLInputElement.prototype, "value")!.set!;
            setter.call(input, "bob");
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await ctx.actFlush(() => button("下一页").click());
        expect(requests).toHaveLength(3);
        expect(ctx.host.textContent).toContain("第 2 / 2 页");
        await ctx.actFlush(() => finish());
        expect(requests[3]).toBe("/api/admin/ai/quotas?q=bob&page=2&pageSize=20");
        expect(ctx.host.textContent).toContain("第 2 / 2 页");
        expect(ctx.host.textContent).toContain("调用 42 次");
        expect(mockApi).toHaveBeenCalledWith("/api/ai/providers/sp/toggle-models", {
            method: "POST", expectedUserId: "admin-1",
            body: { expectedUpdatedAt: 123, ids: ["0", "1", "2", "3", "4", "5"], enabled: true },
        });
        expect(ctx.host.textContent).toContain("模型已移除");
    });
});

test("限额保存期间锁定所有输入，继续编辑清除保存提示；翻页失败可重试同一页", async () => {
    mockApi.mockReset();
    let finish!: () => void;
    const saving = new Promise<void>((resolve) => { finish = resolve; });
    const pages: number[] = [];
    const policy = { period: "month", timeZone: "UTC", maxCalls: 2, maxImages: null, maxTokens: null, maxCostMicros: null, maxDurationMs: null, currency: "USD", maxConcurrent: 2 };
    mockApi.mockImplementation(async (path: string) => {
        if (path === "/api/ai/usage/system") return saving;
        if (path === "/api/ai/web-search") return { source: "none", enabled: false };
        if (!path.startsWith("/api/admin/ai/quotas?")) return [];
        const page = Number(new URL(path, "https://example.org").searchParams.get("page"));
        pages.push(page);
        if (pages.length === 3) throw new Error("翻页失败");
        return {
            system: { policy, revision: 0, usage: { calls: 1, images: 0, tokens: 0, settledMicros: 0, reservedMicros: 0, currency: "USD" } },
            defaultUser: { policy, revision: 0 }, providers: [], users: { items: [], total: 21, page, pageSize: 20 },
        };
    });
    await withMounted(async (ctx) => {
        const { AdminAiView } = await import("./AdminAiView.tsx");
        await ctx.render(<EscapeLayerProvider><AdminAiView /></EscapeLayerProvider>);
        const input = ctx.mustQuery<HTMLInputElement>('[aria-label="全站共享总额度调用次数"]');
        const form = input.form!;
        expect(form.textContent).toContain("不提供可信的单次费用上界");
        expect(form.textContent).toContain("建议改用次数或 Token 上限");
        await ctx.actFlush(() => form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
        for (const field of form.querySelectorAll<HTMLInputElement>("input[aria-label]")) expect(field.disabled).toBe(true);
        expect(form.querySelector<HTMLButtonElement>('[aria-label="全站共享总额度周期"]')!.disabled).toBe(true);
        await ctx.actFlush(() => finish());
        expect(form.textContent).toContain("已保存");
        await ctx.actFlush(() => {
            input.value = "5";
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        expect(form.textContent).not.toContain("已保存");
        const button = (label: string) => Array.from(ctx.host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;
        await ctx.actFlush(() => button("下一页").click());
        expect(ctx.host.textContent).toContain("翻页失败");
        expect(ctx.host.textContent).toContain("第 1 / 2 页");
        expect(button("上一页").disabled).toBe(true);
        await ctx.actFlush(() => button("下一页").click());
        expect(pages).toEqual([1, 1, 2, 2]);
        expect(ctx.host.textContent).toContain("第 2 / 2 页");
        expect(input.value).toBe("5");
    });
});
