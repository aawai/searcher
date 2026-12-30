import type { TaskAttempt } from "@shared/ai/tasks.ts";
import { formatPicos } from "@shared/ai/pricing.ts";

/** Keep the original billing precision even for sub-micro estimates. */
export function amount(value: number | string, decimals = 6) {
    if (decimals === 12) return formatPicos(String(value));
    const digits = String(value).padStart(decimals + 1, "0");
    const fraction = digits.slice(-decimals).replace(/0+$/, "");
    return digits.slice(0, -decimals) + (fraction ? `.${fraction}` : "");
}

export function attemptUsage(a: TaskAttempt) {
    if (a.status === "released") return "未派发，已释放预留";
    const ceiling = a.upperMicros == null ? "" : ` · 费用上界 ${amount(a.upperMicros)} ${a.currency}`;
    if (a.status === "prepared") return "尚未派发" + ceiling;
    const usage = [
        `输入 ${a.inputTokens ?? "未报告"} / 输出 ${a.outputTokens ?? "未报告"} Token`,
        a.requestedImages ? `图片申请 ${a.requestedImages} 张` : "",
        a.reportedImages != null && (a.requestedImages || a.reportedImages)
            ? `产出 ${a.reportedImages} 张`
            : a.requestedImages || a.images
              ? a.status === "settled" ? "图片产出未报告" : "图片产出未决"
              : "",
        a.durationMs == null ? "耗时未报告" : `${a.durationMs} ms`,
    ];
    if (a.costMicros != null) {
        usage.push(`服务商回执 ${amount(a.costMicros)} ${a.currency}`);
    } else if (a.estimatedPicos != null && a.estimateCurrency) {
        usage.push(`${a.estimatePartial ? "部分估算" : "估算"} ${amount(a.estimatedPicos, 12)} ${a.estimateCurrency}`);
    } else {
        usage.push("费用未报告" + ceiling);
    }
    if (a.receiptConflict) usage.push("回执冲突，保留原金额");
    if (a.overLimit) usage.push("超出上限");
    return usage.filter(Boolean).join(" · ");
}
