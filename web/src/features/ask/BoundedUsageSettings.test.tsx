import { beforeEach, expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import type { PageHost } from "../../app/page-host.tsx";
import type { UsageMetrics, UsagePeriod, UsageReport, UsageTotal } from "@shared/ai/tasks.ts";

const usd: UsageTotal = {
    currency: "USD", settledMicros: 23, receipts: 1, receivedAt: 1700000000000,
    reservedMicros: 0, legacyMicros: 0, legacyDeclarations: 0,
    estimatedPicos: "0", estimates: 0, partial: 0, sources: [],
};
const metrics: UsageMetrics = {
    calls: 2, possibleCalls: 0, images: 1, requestedImages: 1, pendingImages: 0, missingImages: 0,
    inputTokens: 14, missingInput: 0, outputTokens: 20, missingOutput: 0,
    durationMs: 500, missingDuration: 0, unknown: 0, conflicts: 0, free: 0,
    local: 0, subscription: 0, totals: [usd],
};
const report: UsageReport = {
    ...metrics,
    revision: 2,
    limits: {
        currency: "USD", maxCostMicros: null, maxCalls: 10, maxImages: 2,
        maxDurationMs: 90000, maxConcurrent: 2, maxStorageBytes: 1048576,
    },
    period: "month", timeZone: "Asia/Shanghai", since: 1700000000000,
    groups: [{ ...metrics, providerId: "p1", providerName: "个人代理", modelId: "m1", purpose: "chat" }],
    affectedModels: [{ providerId: "p1", modelId: "m1" }], outstanding: 0,
    holds: [], reservedMs: 0, overLimit: false, storageBytes: 123, reclaimableBytes: 70,
    legacyPersonalCostLimitNotice: true,
    sharedSummary: {
        access: "allowed",
        availableModelsCount: 2,
        effectivePolicy: {
            period: "month",
            timeZone: "UTC",
            maxCalls: 100,
            maxImages: 10,
            maxTokens: 50000,
            maxCostMicros: null,
            maxDurationMs: null,
            currency: "USD",
            maxConcurrent: 2,
        },
        usage: {
            period: "month",
            timeZone: "UTC",
            since: 1700000000000,
            resetsAt: 1702592000000,
            calls: 5,
            images: 1,
            tokens: 1200,
            reservedTokens: 0,
            settledMicros: 0,
            reservedMicros: 0,
            currency: "USD",
        },
    },
};

const request = vi.fn();
const authSession = { isCurrent: () => true };
let owner: string;
const providers = [
    { id: "shared", scope: "system" as const, name: "公用" },
    { id: "mine", scope: "user" as const, name: "私用" },
];
const Link: PageHost["Link"] = ({ to, children }) => <a href={String(to)}>{children}</a>;
vi.mock("../../app/state.tsx", () => ({
    useAppState: () => ({ user: { id: owner, role: owner === "admin" ? "admin" : "user" }, authSession }),
    errorMessage: String,
}));
vi.mock("../../lib/api.ts", () => ({
    api: (...args: unknown[]) => request(...args),
    json: (method: string, body: unknown) => ({ method, body }),
}));

beforeEach(() => {
    owner = "owner-m3";
    globalThis.localStorage?.clear();
    request.mockReset().mockImplementation(async (path: string) => {
        const period = new URL(path, "https://example.org").searchParams.get("period") as UsagePeriod;
        return { ...report, period };
    });
});

test("个人设置已移除个人消费限额表单与 PUT /api/ai/usage，展示只读共享摘要与折叠基础用量", async () => {
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        expect(ctx.host.querySelector('input[name="maxCalls"]')).toBeNull();
        expect(ctx.host.querySelector('input[name="maxCostMicros"]')).toBeNull();
        expect(request.mock.calls.every(([, init]) => !init?.method || init.method === "GET")).toBe(true);

        // Read-only shared summary visible
        expect(ctx.host.textContent).toContain("系统共享额度");
        expect(ctx.host.textContent).toContain("调用 5 / 100 次");

        // Collapsed personal storage & basic usage section
        const summary = [...ctx.host.querySelectorAll("summary")].find((s) =>
            s.textContent?.includes("个人存储与基础用量"),
        );
        expect(summary).toBeTruthy();
        expect(summary?.textContent).toContain("123 B");
        await ctx.actFlush(() => summary!.click());
        expect(ctx.host.textContent).toContain("可清理 70 B");
        expect(ctx.host.textContent).toContain("请求 2 次");
        expect(ctx.host.textContent).toContain("输入 14 / 输出 20 Token");
        expect(ctx.host.textContent).not.toContain("服务商回执");
        expect(ctx.host.textContent).not.toContain("本期预占");
        expect(ctx.host.textContent).not.toContain("历史个人申报");
        expect(ctx.host.textContent).not.toContain("费率来源");
    });
});

test("同一模型按对话和研究分组时标题可区分", async () => {
    const group = report.groups[0]!;
    request.mockResolvedValue({ ...report, groups: [group, { ...group, purpose: "research" }] });
    await withMounted(async (ctx) => {
        // Install the DOM before loading UI primitives.
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        await ctx.actFlush(() => ctx.mustQuery("summary").click());
        expect(ctx.host.textContent).toContain("个人代理 · m1 · 对话");
        expect(ctx.host.textContent).toContain("个人代理 · m1 · 研究");
    });
});

test("首次加载与刷新失败均可在折叠外重试，不保留过期共享额度", async () => {
    await withMounted(async (ctx) => {
        // Install the DOM before loading UI primitives.
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        for (const revision of [0, 1]) {
            request.mockRejectedValueOnce(new Error("网络异常"));
            await ctx.render(<BoundedUsageSettings Link={Link} revision={revision} providers={providers} />);
            expect(ctx.host.textContent).toContain("共享额度与个人用量加载失败");
            expect(ctx.host.textContent).not.toContain("调用 5 / 100 次");
            expect(ctx.mustQuery("details").textContent).not.toContain("网络异常");
            const retry = [...ctx.host.querySelectorAll("button")].find((button) => button.textContent === "重试")!;
            expect(retry.closest("details")).toBeNull();
            await ctx.actFlush(() => retry.click());
            expect(ctx.host.textContent).toContain("调用 5 / 100 次");
            expect(ctx.host.textContent).not.toContain("网络异常");
        }
    });
});

test("旧个人限额账户展示一次性可关闭提示，关闭后再次挂载不再显示", async () => {
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        expect(ctx.host.querySelector('[data-ai-notice="legacy-personal-cost-limit"]')).not.toBeNull();
        const closeBtn = ctx.mustQuery<HTMLButtonElement>('[aria-label="关闭提示"]');
        await ctx.actFlush(() => closeBtn.click());
        expect(ctx.host.querySelector('[data-ai-notice="legacy-personal-cost-limit"]')).toBeNull();

        await ctx.render(<div />);
        await ctx.render(<BoundedUsageSettings Link={Link} revision={1} providers={providers} />);
        expect(ctx.host.querySelector('[data-ai-notice="legacy-personal-cost-limit"]')).toBeNull();
    });
});

test("已删除服务商缺失 providerName 时回退展示 providerId，不渲染 undefined", async () => {
    request.mockReset().mockImplementation(async (path: string) => {
        const period = new URL(path, "https://example.org").searchParams.get("period") as UsagePeriod;
        return {
            ...report,
            period,
            groups: [{ ...metrics, providerId: "deleted-prov", modelId: "m-old", purpose: "chat" }],
        };
    });
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        const summary = [...ctx.host.querySelectorAll("summary")].find((s) =>
            s.textContent?.includes("个人存储与基础用量"),
        );
        await ctx.actFlush(() => summary!.click());
        expect(ctx.host.textContent).toContain("deleted-prov · m-old");
        expect(ctx.host.textContent).not.toContain("undefined · m-old");
    });
});

test("存在 personalUsage 时仅展示个人用量汇总并区分未报告 Token 与 0", async () => {
    const personalMetrics: UsageMetrics = {
        ...metrics,
        calls: 1,
        images: 0,
        inputTokens: 0,
        missingInput: 1,
        outputTokens: 0,
        missingOutput: 1,
    };
    request.mockReset().mockImplementation(async (path: string) => {
        const period = new URL(path, "https://example.org").searchParams.get("period") as UsagePeriod;
        return {
            ...report,
            period,
            calls: 9,
            inputTokens: 999,
            outputTokens: 888,
            groups: [
                { ...metrics, providerId: "shared", providerName: "共享服务", modelId: "shared-m", purpose: "chat" },
                { ...personalMetrics, providerId: "p-mine", providerName: "我的 Key", modelId: "m-mine", purpose: "chat" },
            ],
            personalUsage: {
                ...personalMetrics,
                groups: [{ ...personalMetrics, providerId: "p-mine", providerName: "我的 Key", modelId: "m-mine", purpose: "chat" }],
            },
        };
    });
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        const summary = [...ctx.host.querySelectorAll("summary")].find((s) =>
            s.textContent?.includes("个人存储与基础用量"),
        );
        await ctx.actFlush(() => summary!.click());
        expect(ctx.host.textContent).toContain("请求 1 次 · 图片 0 张 · 输入 未报告 / 输出 未报告 Token");
        expect(ctx.host.textContent).toContain("我的 Key · m-mine");
        expect(ctx.host.textContent).not.toContain("请求 9 次");
        expect(ctx.host.textContent).not.toContain("共享服务 · shared-m");
    });
});

test("个人汇总与分组保留部分用量，区分待确认和未报告的图片", async () => {
    const pending = {
        ...metrics, calls: 0, possibleCalls: 1, images: 0, pendingImages: 1,
        inputTokens: 0, missingInput: 1, outputTokens: 0, missingOutput: 1,
    };
    const missing = { ...pending, calls: 1, possibleCalls: 0, pendingImages: 0, missingImages: 1 };
    request.mockResolvedValue({
        ...report,
        personalUsage: {
            ...metrics, possibleCalls: 1, requestedImages: 3, pendingImages: 1, missingImages: 1,
            missingInput: 2, missingOutput: 2,
            groups: [
                { ...pending, providerId: "mine", modelId: "pending", purpose: "imageGeneration" },
                { ...missing, providerId: "mine", modelId: "missing", purpose: "imageGeneration" },
                { ...metrics, calls: 1, providerId: "mine", modelId: "known", purpose: "imageGeneration" },
            ],
        },
    });
    await withMounted(async (ctx) => {
        // Install the DOM before loading UI primitives.
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        const summary = [...ctx.host.querySelectorAll("summary")].find((s) =>
            s.textContent?.includes("个人存储与基础用量"),
        );
        await ctx.actFlush(() => summary!.click());
        expect(ctx.host.textContent).toContain("请求 2 次（另有 1 次待确认） · 图片 1 张，1 张待确认，1 次未报告 · 输入 14（部分未报告） / 输出 20（部分未报告） Token");
        expect(ctx.host.textContent).toContain("图片 1 张待确认 · 输入 未报告 / 输出 未报告 Token");
        expect(ctx.host.textContent).toContain("图片 1 次未报告 · 输入 未报告 / 输出 未报告 Token");
    });
});
