import { beforeEach, expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import type { PageHost } from "../../app/page-host.tsx";
import type { TaskAttempt, UsageMetrics, UsagePeriod, UsageReport, UsageTotal } from "@shared/ai/tasks.ts";
import { attemptUsage } from "./usage-display.ts";

const usd: UsageTotal = {
    currency: "USD", settledMicros: 23, receipts: 1, receivedAt: 1700000000000,
    reservedMicros: 45000, legacyMicros: 90, legacyDeclarations: 1,
    estimatedPicos: "123456789012", estimates: 1, partial: 1,
    sources: [{ source: "人工费率", version: "v2", tier: "标准", updatedAt: 1700000000000, covered: ["输入"] }],
};
const metrics: UsageMetrics = {
    calls: 2, possibleCalls: 1, images: 1, requestedImages: 2, pendingImages: 1, missingImages: 1,
    inputTokens: 14, missingInput: 1, outputTokens: 0, missingOutput: 3,
    durationMs: 500, missingDuration: 1, unknown: 1, conflicts: 0, free: 0,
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
    groups: [{ ...metrics, providerId: "p1", providerName: "代理", modelId: "m1", purpose: "chat" }],
    affectedModels: [{ providerId: "p1", modelId: "m1" }], outstanding: 2,
    holds: [], reservedMs: 500, overLimit: false, storageBytes: 123, reclaimableBytes: 70,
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
    owner = "owner";
    request.mockReset().mockImplementation(async (path: string, init) => {
        const period = new URL(path, "https://example.org").searchParams.get("period") as UsagePeriod;
        return { ...report, period, limits: init.body?.limits ?? report.limits };
    });
});

// Load the radio primitives inside withMounted, after it installs the browser globals.
test("用量区分可能派发、缺失用量、回执、预占、估算和旧申报，不提供补录", async () => {
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        const { createAgent } = await import("@ui-sdk/react/agent");
        const agent = createAgent();
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        const text = ctx.host.textContent;
        for (const label of ["已确认派发 2 次 · 可能派发 1 次", "输出 Token 未报告", "图片产出 1 张 · 申请 2 张 · 未决 1 张",
            "1 次未报告产出", "费用未知 1 次", "服务商回执 0.000023", "本期预占 0.045", "未回执部分估算 0.123456789012", "仅计部分用量",
            "人工费率 · v2", "已计入：输入", "历史个人申报 0.00009", "可清理 70 B"]) expect(text).toContain(label);
        expect(text).not.toMatch(/待对账|补录|对账依据|确认个人申报|账单编号/);
        expect(ctx.host.querySelector('input[name="cost"],input[name="evidence"]')).toBeNull();
        expect(agent.snapshot().some((c) => c.label === "刷新用量")).toBe(true);
    });
});

test("切换统计周期按账户时区重新加载，保留高级限制草稿和独立存储", async () => {
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        const input = ctx.mustQuery<HTMLInputElement>('input[name="maxCalls"]');
        input.value = "9";
        for (const [label, period] of [["近 30 天", "30d"], ["累计", "total"], ["本月", "month"]]) {
            const radio = [...ctx.host.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) => el.textContent === label);
            await ctx.actFlush(() => radio!.click());
            expect(request).toHaveBeenLastCalledWith(`/api/ai/usage?period=${period}&timeZone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone)}`, expect.objectContaining({ expectedUserId: owner }));
            expect(ctx.mustQuery<HTMLInputElement>('input[name="maxCalls"]').value).toBe("9");
            expect(ctx.host.textContent).toContain("附件及资料 123 B");
        }
    });
});

test("同名服务商和模型不合并，按用途汇总不损失微小估算或混合币种", async () => {
    const group = report.groups[0]!;
    const tiny = { ...usd, estimatedPicos: "0.4" };
    request.mockResolvedValueOnce({ ...report, groups: [
        { ...group, totals: [{ ...usd, estimatedPicos: "123456789012.4" }] },
        { ...group, providerId: "p2", totals: [tiny, { ...tiny, currency: "CNY", estimatedPicos: "1" }] },
    ] });
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        const summary = [...ctx.host.querySelectorAll("summary")].find((s) => s.textContent === "用量明细")!;
        await ctx.actFlush(() => summary.click(), 10);
        const panel = summary.parentElement!;
        const select = (label: string) => ctx.actFlush(() => {
            [...panel.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) => el.textContent === label)!.click();
        });
        expect(panel.textContent).toContain("p1");
        expect(panel.textContent).toContain("p2");
        expect(panel.textContent).toContain("未回执部分估算 <0.000000000001");
        await select("模型");
        expect(panel.textContent?.match(/m1 · 已确认 2 次/g)).toHaveLength(2);
        await select("用途");
        expect(panel.textContent).toContain("对话 · 已确认 4 次");
        expect(panel.textContent).toContain("0.123456789013");
        expect(panel.textContent).toContain("CNY");
        expect(panel.textContent).toContain("0.000000000001");
    });
});

test.each([["", null], ["0", 0], ["0.000007", 7]] as const)("费用上限 %s 与未设置区分，保存前展示影响范围", async (value, micros) => {
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        await ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        const input = ctx.mustQuery<HTMLInputElement>('input[name="maxCostMicros"]');
        expect(input.value).toBe("");
        expect(ctx.host.querySelector(`label[for="${input.id}"]`)?.textContent).toContain("费用上限");
        expect(ctx.host.textContent).toContain("累计未回执 2 次");
        expect(ctx.host.textContent).toContain("p1 / m1");
        expect(ctx.host.textContent).toContain("无法确定费用上界或币种不一致");
        await ctx.actFlush(() => {
            input.value = value;
            ctx.mustQuery<HTMLButtonElement>('button[type="submit"]').click();
        });
        expect(request).toHaveBeenLastCalledWith(expect.stringContaining("/api/ai/usage?"), expect.objectContaining({
            method: "PUT", expectedUserId: owner,
            body: { revision: 2, limits: { ...report.limits, maxCostMicros: micros } },
        }));
    });
});

test("切换账户后旧响应、用量和未提交的限额均不会出现在新账户", async () => {
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        const render = () => ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        await render();
        ctx.mustQuery<HTMLInputElement>('input[name="maxCalls"]').value = "7";
        const { resolve: finish, promise } = Promise.withResolvers<UsageReport>();
        request.mockReturnValueOnce(promise);
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>("button").click());
        owner = "next";
        request.mockResolvedValueOnce({ ...report, groups: [], affectedModels: [], storageBytes: 800 });
        await render();
        await ctx.actFlush(() => finish(report));
        expect(ctx.host.textContent).not.toContain("p1");
        expect(ctx.host.textContent).toContain("800 B");
        expect(ctx.mustQuery<HTMLInputElement>('input[name="maxCalls"]').value).toBe("10");
    });
});

const attempt: TaskAttempt = {
    attemptId: "a", providerId: "p", modelId: "m", status: "released", upperMicros: 20,
    costMicros: null, currency: "USD", priceVersion: null, durationMs: null,
    inputTokens: null, outputTokens: null, images: 0, upstreamId: null, overLimit: false,
};
test("任务详情不把预留图片当成已生成图片，明确报告零产出", () => {
    const image = { ...attempt, requestedImages: 3, images: 3, reportedImages: null };
    expect(attemptUsage({ ...image, status: "unknown" })).toContain("图片产出未决");
    expect(attemptUsage({ ...image, status: "settled" })).toContain("图片产出未报告");
    expect(attemptUsage({ ...image, status: "settled", reportedImages: 0 })).toContain("产出 0 张");
});

test("取消未派发不计费；已派发不承诺免费；成功未报告不混同结果未知；回执替代估算", () => {
    expect(attemptUsage(attempt)).toBe("未派发，已释放预留");
    expect(attemptUsage({ ...attempt, status: "unknown" })).toContain("费用未报告");
    const done = { ...attempt, status: "settled" as const };
    expect(attemptUsage(done)).not.toMatch(/免费|待对账|结果未知|回执/);
    const estimated = { ...done, estimateCurrency: "USD", estimatedPicos: "1", estimatePartial: true };
    expect(attemptUsage(estimated)).toContain("部分估算 0.000000000001 USD");
    const settled = attemptUsage({ ...estimated, costMicros: 0 });
    expect(settled).toContain("服务商回执 0 USD");
    expect(settled).not.toContain("估算");
});

test("共享额度只向管理员按需展示系统和共享范围，不请求个人模型", async () => {
    await withMounted(async (ctx) => {
        const { BoundedUsageSettings } = await import("./BoundedUsageSettings.tsx");
        const render = () => ctx.render(<BoundedUsageSettings Link={Link} revision={0} providers={providers} />);
        await render();
        expect(ctx.host.textContent).not.toContain("系统与共享服务商限额");
        owner = "admin";
        await render();
        expect(ctx.host.textContent).not.toContain("私用");
        request.mockResolvedValueOnce({
            limits: { ...report.limits, maxCostMicros: 0 },
            exposure: { outstanding: 1, reason: "共享额度不足", affectedModels: [], holds: [{ currency: "USD", reservedMicros: 2 }] },
        });
        const summary = [...ctx.host.querySelectorAll("summary")].find((s) => s.textContent === "公用 · shared")!;
        await ctx.actFlush(() => summary.click(), 10);
        expect(request).toHaveBeenLastCalledWith("/api/ai/usage/provider:shared", expect.objectContaining({ expectedUserId: "admin" }));
        expect(ctx.host.textContent).toContain("共享额度不足");
        expect(ctx.host.textContent).toContain("共享累计预占 0.000002 USD");
        expect(ctx.host.textContent).toContain("累计费用上限 0 USD");
    });
});
