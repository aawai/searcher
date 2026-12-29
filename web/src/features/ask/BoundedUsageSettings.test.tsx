import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { BoundedUsageSettings } from "./BoundedUsageSettings.tsx";
import type { UsageReport } from "@shared/ai/tasks.ts";

const report: UsageReport = {
    revision: 2,
    limits: {
        currency: "USD",
        maxCostMicros: null,
        maxCalls: 10,
        maxImages: 2,
        maxDurationMs: 90000,
        maxConcurrent: 2,
        maxStorageBytes: 1048576,
    },
    calls: 1,
    images: 0,
    durationMs: 500,
    reservedMs: 0,
    unknown: 1,
    overLimit: false,
    storageBytes: 123,
    reclaimableBytes: 0,
    totals: [],
    pending: [],
};
const save = vi.fn();
vi.mock("../../app/state.tsx", () => ({
    useAppState: () => ({ user: { id: "owner" } }),
    errorMessage: String,
}));
vi.mock("../../lib/api.ts", () => ({
    api: async (_path: string, init: RequestInit) => {
        if (init.method === "PUT") save(init.body);
        return report;
    },
    json: (method: string, body: unknown) => ({ method, body }),
}));

test("费用留空不等于零，限额和版本按原单位提交", async () => {
    await withMounted(async (ctx) => {
        await ctx.render(<BoundedUsageSettings />);
        expect(ctx.host.textContent).toContain("费用未知或待核对 1 次");
        expect(ctx.host.textContent).toContain("个人申报仅影响账户额度");
        const input = ctx.mustQuery<HTMLInputElement>(
            'input[name="maxCostMicros"]',
        );
        expect(input.value).toBe("");
        expect(
            ctx.host.querySelector(`label[for="${input.id}"]`)?.textContent,
        ).toContain("费用上限");
        const form = ctx.mustQuery<HTMLFormElement>("form");
        const submit = ctx.mustQuery<HTMLButtonElement>(
            'button[type="submit"]',
            form,
        );
        expect(submit.textContent).toBe("保存限额");
        await ctx.actFlush(() => {
            input.value = "0";
            expect(
                Array.from(form.querySelectorAll("input"))
                    .filter((el) => !el.checkValidity())
                    .map((el) => [el.name, el.value]),
            ).toEqual([]);
            submit.click();
        });
        expect(save).toHaveBeenCalledWith({
            revision: 2,
            limits: { ...report.limits, maxCostMicros: 0 },
        });
    });
});
