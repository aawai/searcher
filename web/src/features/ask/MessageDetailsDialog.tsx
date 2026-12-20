import { Button } from "../../components/ui/button.tsx";
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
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
}

const STATUS_LABELS: Record<AiMessageDto["status"], string> = {
    complete: "已完成",
    streaming: "生成中",
    interrupted: "已中断",
    failed: "生成失败",
};

export function MessageDetailsDialog({
    message,
    open,
    onOpenChange,
}: MessageDetailsDialogProps) {
    if (!message) return null;

    const hasUsage = message.inputTokens !== null ||
        message.outputTokens !== null;
    const metrics: readonly [string, number][] = [
        ["输入", message.inputTokens ?? 0],
        ["输出", message.outputTokens ?? 0],
        ["总计", (message.inputTokens ?? 0) + (message.outputTokens ?? 0)],
    ];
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
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>消息详情</DialogTitle>
                </DialogHeader>

                <dl className="ask-message-details m-0 grid">
                    <div className="ask-message-details__row flex items-baseline justify-between gap-4 py-2">
                        <dt className="text-[var(--muted)]">状态</dt>
                        <dd className="m-0 min-w-0 text-right font-medium [overflow-wrap:anywhere]">
                            {STATUS_LABELS[message.status]}
                        </dd>
                    </div>
                    {message.modelId && (
                        <div className="ask-message-details__row flex items-baseline justify-between gap-4 py-2">
                            <dt className="text-[var(--muted)]">模型</dt>
                            <dd className="ask-message-details__code m-0 min-w-0 text-right font-mono text-[length:var(--font-code-size)] leading-[var(--font-code-line-height)] font-normal [overflow-wrap:anywhere]">
                                {message.modelId}
                            </dd>
                        </div>
                    )}
                    <div className="ask-message-details__row flex items-baseline justify-between gap-4 py-2">
                        <dt className="text-[var(--muted)]">时间</dt>
                        <dd className="m-0 min-w-0 text-right font-medium [overflow-wrap:anywhere]">
                            {new Date(message.createdAt).toLocaleString()}
                        </dd>
                    </div>
                </dl>

                {timingMetrics.length > 0 && (
                    <div className="ask-message-details__usage mt-4">
                        <div className="ask-message-details__usage-title mb-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--muted)]">
                            耗时
                        </div>
                        <dl
                            className="ask-message-details__metrics m-0 grid gap-2"
                            data-columns={timingMetrics.length}
                        >
                            {timingMetrics.map(([label, value]) => (
                                <div
                                    key={label}
                                    className="ask-message-details__metric flex flex-col gap-1 rounded bg-[var(--surface-soft)] p-3"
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

                {hasUsage && (
                    <div className="ask-message-details__usage mt-4">
                        <div className="ask-message-details__usage-title mb-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--muted)]">
                            Token
                        </div>
                        <dl className="ask-message-details__metrics m-0 grid gap-2">
                            {metrics.map(([label, value]) => (
                                <div
                                    key={label}
                                    className="ask-message-details__metric flex flex-col gap-1 rounded bg-[var(--surface-soft)] p-3"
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

                <DialogFooter>
                    <DialogClose
                        render={<Button type="button" variant="outline" />}
                    >
                        关闭
                    </DialogClose>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
