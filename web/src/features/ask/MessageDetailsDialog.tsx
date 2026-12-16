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

                <dl className="ask-message-details">
                    <div className="ask-message-details__row">
                        <dt>角色</dt>
                        <dd>{message.role === "user" ? "用户" : "AI"}</dd>
                    </div>
                    <div className="ask-message-details__row">
                        <dt>状态</dt>
                        <dd>{STATUS_LABELS[message.status]}</dd>
                    </div>
                    {message.modelId && (
                        <div className="ask-message-details__row">
                            <dt>模型</dt>
                            <dd className="ask-message-details__code">
                                {message.modelId}
                            </dd>
                        </div>
                    )}
                    <div className="ask-message-details__row">
                        <dt>生成时间</dt>
                        <dd>{new Date(message.createdAt).toLocaleString()}</dd>
                    </div>
                </dl>

                {timingMetrics.length > 0 && (
                    <div className="ask-message-details__usage">
                        <div className="ask-message-details__usage-title">
                            耗时统计
                        </div>
                        <dl
                            className="ask-message-details__metrics"
                            data-columns={timingMetrics.length}
                        >
                            {timingMetrics.map(([label, value]) => (
                                <div
                                    key={label}
                                    className="ask-message-details__metric"
                                >
                                    <dt>{label}</dt>
                                    <dd>{value}</dd>
                                </div>
                            ))}
                        </dl>
                    </div>
                )}

                <div className="ask-message-details__usage">
                    <div className="ask-message-details__usage-title">
                        Token 统计
                    </div>
                    {hasUsage
                        ? (
                            <dl className="ask-message-details__metrics">
                                {metrics.map(([label, value]) => (
                                    <div
                                        key={label}
                                        className="ask-message-details__metric"
                                    >
                                        <dt>{label}</dt>
                                        <dd>{value}</dd>
                                    </div>
                                ))}
                            </dl>
                        )
                        : (
                            <p className="ask-message-details__note">
                                服务商未返回用量数据
                            </p>
                        )}
                </div>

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
