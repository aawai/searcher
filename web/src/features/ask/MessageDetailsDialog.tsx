import type { RefObject } from "react";
import { ContextMetrics } from "./MessageEvidence.tsx";
import { useGenerationNotice } from "./GenerationStatus.tsx";
import { WindowPopover } from "../../components/ui/window-popover.tsx";
import type { AiMessageDto } from "./types.ts";
import {
    computeTokensPerSecond,
    extractMessageMetrics,
    formatDurationMs,
} from "./timing.ts";

interface MessageDetailsDialogProps {
    message: AiMessageDto | null;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    anchorRef: RefObject<HTMLElement | null>;
}

const STATUS_LABELS: Record<AiMessageDto["status"], string> = {
    complete: "已完成",
    streaming: "生成中",
    interrupted: "已中断",
    failed: "生成失败",
};

/**
 * Anchored window-scoped popover displaying message status, model, timestamp,
 * latency timings, and token usage without obstructing the conversation thread.
 */
export function MessageDetailsDialog({
    message,
    open,
    onOpenChange,
    anchorRef,
}: MessageDetailsDialogProps) {
    const notice = useGenerationNotice(message);
    if (!message) return null;

    const { inputTokens, outputTokens } = message;
    const metrics: [string, number | null][] = [
        ["输入", inputTokens],
        ["输出", outputTokens],
    ];
    if (inputTokens !== null && outputTokens !== null)
        metrics.push(["总计", inputTokens + outputTokens]);
    else if (inputTokens !== null || outputTokens !== null)
        metrics.push(["已报告小计", inputTokens ?? outputTokens]);
    const timing = extractMessageMetrics(message.parts);
    const tokensPerSec = computeTokensPerSecond(message.outputTokens, timing);
    const timingMetrics: readonly [string, string][] = timing
        ? [
            ["总耗时", formatDurationMs(timing.durationMs)],
            [
                "首字响应",
                typeof timing.firstTokenMs === "number"
                    ? formatDurationMs(timing.firstTokenMs)
                    : "—",
            ],
            ...(typeof timing.toolDurationMs === "number" &&
                    timing.toolDurationMs > 0
                ? [[
                    "检索耗时",
                    formatDurationMs(timing.toolDurationMs),
                ] as [string, string]]
                : []),
            ...(tokensPerSec !== null
                ? [["生成速度", `${tokensPerSec} tok/s`] as [string, string]]
                : []),
        ]
        : [];

    return (
        <WindowPopover
            open={open}
            onOpenChange={onOpenChange}
            anchorRef={anchorRef}
            side="top"
            align="start"
            width="min(340px, calc(100% - var(--space-6)))"
            label="消息详情"
            dataAttributes={{ "data-ask-popover": "message-details" }}
        >
            <h2 className="m-0 mb-2 text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold text-[var(--foreground)]">
                消息详情
            </h2>

            <dl className="ask-message-details m-0 grid">
                <div className="ask-message-details__row flex items-baseline justify-between gap-4 py-1.5">
                    <dt className="text-[var(--muted)]">状态</dt>
                    <dd className="m-0 min-w-0 text-right font-medium [overflow-wrap:anywhere]">
                        {notice?.label ?? STATUS_LABELS[message.status]}
                    </dd>
                </div>
                {message.modelId && (
                    <div className="ask-message-details__row flex items-baseline justify-between gap-4 py-1.5">
                        <dt className="text-[var(--muted)]">模型</dt>
                        <dd className="ask-message-details__code m-0 min-w-0 text-right font-mono text-[length:var(--font-code-size)] leading-[var(--font-code-line-height)] font-normal [overflow-wrap:anywhere]">
                            {message.modelId}
                        </dd>
                    </div>
                )}
                <div className="ask-message-details__row flex items-baseline justify-between gap-4 py-1.5">
                    <dt className="text-[var(--muted)]">时间</dt>
                    <dd className="m-0 min-w-0 text-right font-medium [overflow-wrap:anywhere]">
                        {new Date(message.createdAt).toLocaleString()}
                    </dd>
                </div>
            </dl>

            {message.context && <ContextMetrics context={message.context} />}
            {timingMetrics.length > 0 && (
                <div className="ask-message-details__usage mt-3">
                    <div className="ask-message-details__usage-title mb-1.5 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--muted)]">
                        耗时
                    </div>
                    <dl
                        className="ask-message-details__metrics m-0 grid gap-2"
                        data-columns={timingMetrics.length}
                    >
                        {timingMetrics.map(([label, value]) => (
                            <div
                                key={label}
                                className="ask-message-details__metric flex flex-col gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--surface)] p-2.5"
                            >
                                <dt className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                    {label}
                                </dt>
                                <dd className="m-0 text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold tabular-nums">
                                    {value}
                                </dd>
                            </div>
                        ))}
                    </dl>
                </div>
            )}

            <div className="ask-message-details__usage mt-3">
                <div className="ask-message-details__usage-title mb-1.5 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--muted)]">
                    Token
                </div>
                <dl className="ask-message-details__metrics m-0 grid gap-2" data-columns={metrics.length}>
                    {metrics.map(([label, value]) => (
                        <div
                            key={label}
                            className="ask-message-details__metric flex flex-col gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--surface)] p-2.5"
                        >
                            <dt className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                {label}
                            </dt>
                            <dd className="m-0 text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold tabular-nums">
                                {value ?? "未报告"}
                            </dd>
                        </div>
                    ))}
                </dl>
            </div>
        </WindowPopover>
    );
}
