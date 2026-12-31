import type { TaskAttempt } from "@shared/ai/tasks.ts";
import { formatPicos } from "@shared/ai/pricing.ts";

const purposeLabels: Record<string, string> = {
    "chat": "对话",
    "research": "研究",
    "comparison": "模型对比",
    "web-search": "联网搜索",
    "webpage-fetch": "读取网页",
    "image-generation": "生成图片",
    "image-editing": "编辑图片",
    "logo": "生成图标",
    "capability.probe": "能力验证",
    "source-index": "资料索引",
    "unknown": "未知用途",
};

export function usagePurposeLabel(purpose: string) {
    return Object.hasOwn(purposeLabels, purpose) ? purposeLabels[purpose] : purpose;
}

/** Keep the original billing precision even for sub-micro estimates. */
export function amount(value: number | string, decimals = 6) {
    if (decimals === 12) return formatPicos(String(value));
    const digits = String(value).padStart(decimals + 1, "0");
    const fraction = digits.slice(-decimals).replace(/0+$/, "");
    return digits.slice(0, -decimals) + (fraction ? `.${fraction}` : "");
}

export function attemptUsage(a: TaskAttempt) {
    if (a.status === "released") return "未派发，已取消";
    if (a.status === "prepared") return "等待派发";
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
    if (a.overLimit) usage.push("超出限额");
    return usage.filter(Boolean).join(" · ");
}
