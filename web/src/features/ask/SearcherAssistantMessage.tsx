import { type ReactNode, useEffect, useState } from "react";
import { usePageHost } from "../../app/page-host.tsx";
import {
    ActionBarPrimitive,
    MessagePrimitive,
    useAuiState,
} from "@assistant-ui/react";
import {
    AlertCircle,
    ArrowRight,
    Check,
    ChevronDown,
    Copy,
    ExternalLink,
    FilePlus2,
    Info,
    RotateCcw,
    Search,
    Terminal,
    Wrench,
} from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { AssistantMarkdown } from "./AssistantMarkdown.tsx";
import { MessageDetailsDialog } from "./MessageDetailsDialog.tsx";
import { SaveToNoteDialog } from "./SaveToNoteDialog.tsx";
import { AskBranchPager } from "./SearcherUserMessage.tsx";
import type { AskMessageDto } from "./types.ts";
import { orderSources } from "../inline-ai/inline-answer.ts";
import { routes } from "../../app/routes.ts";
import { sanitizeFailureReason } from "./assistant-message-adapter.ts";
import { useStreamingCadence } from "./streaming-cadence.ts";
import {
    extractMessageMetrics,
    formatDurationMs,
    formatLiveElapsedMs,
    formatTimingSummary,
} from "./timing.ts";

const TOOL_LABELS: Record<string, string> = {
    webSearch: "联网搜索",
    documents: "搜索笔记",
    apps: "搜索应用",
};

function AssistantActionButton({
    label,
    icon,
    disabled,
    onClick,
    wrap,
}: {
    label: string;
    icon: ReactNode;
    disabled?: boolean;
    onClick?: () => void;
    wrap?: (trigger: ReactNode) => ReactNode;
}) {
    const trigger = (
        <TooltipTrigger
            render={
                <Button
                    type={onClick ? "button" : undefined}
                    variant="ghost"
                    size="icon"
                    disabled={disabled}
                    onClick={onClick}
                    className="ask-action-icon-btn"
                    aria-label={label}
                />
            }
        >
            {icon}
        </TooltipTrigger>
    );
    return (
        <Tooltip>
            {wrap ? wrap(trigger) : trigger}
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}

export function SearcherAssistantMessage() {
    const rawMessage = useAuiState(
        (s) =>
            s.message?.metadata?.custom?.rawMessage as
                | AskMessageDto
                | undefined,
    );
    const contentText = useAuiState(
        (s) => {
            const content = s.message?.content;
            if (typeof content === "string") return content;
            if (Array.isArray(content)) {
                return content
                    .filter((c: { type: string; text?: string }) =>
                        c.type === "text" && c.text
                    )
                    .map((c: { text: string }) => c.text)
                    .join("\n");
            }
            return "";
        },
    );

    const copied = useAuiState((s) => s.message.isCopied);
    const { navigate } = usePageHost();
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [saveNoteOpen, setSaveNoteOpen] = useState(false);
    const [toolsExpanded, setToolsExpanded] = useState(false);

    // Extract tool calls, tool results, and sources from parts
    const toolCallParts = (rawMessage?.parts ?? []).filter((p) =>
        p.type === "tool-call"
    );
    const toolResultParts = (rawMessage?.parts ?? []).filter((p) =>
        p.type === "tool-result"
    );
    const sourcesParts = (rawMessage?.parts ?? []).filter((p) =>
        p.type === "sources"
    );

    const allSources = orderSources(
        sourcesParts.flatMap((p) => p.type === "sources" ? p.sources : []),
    );

    const hasTools = toolCallParts.length > 0 || toolResultParts.length > 0;
    const isStreamingMessage = rawMessage?.status === "streaming";
    const hasPendingTool = toolCallParts.some((call) =>
        call.type === "tool-call" &&
        !toolResultParts.some((res) =>
            res.type === "tool-result" && res.callId === call.callId
        )
    );
    const isInterrupted = rawMessage?.status === "interrupted";
    const isFailed = rawMessage?.status === "failed";
    const hasContent = contentText.trim().length > 0;
    const isThinking = isStreamingMessage && !hasContent;
    const thinkingLabel = hasPendingTool ? "调用工具…" : "思考中…";
    const canSaveToNote = !isStreamingMessage && hasContent;
    const messageMetrics = extractMessageMetrics(rawMessage?.parts);
    const [liveElapsedMs, setLiveElapsedMs] = useState(0);

    useEffect(() => {
        if (!isThinking) {
            setLiveElapsedMs(0);
            return;
        }
        const startedAt = rawMessage?.createdAt &&
                Math.abs(Date.now() - rawMessage.createdAt) < 3_600_000
            ? rawMessage.createdAt
            : Date.now();
        const tick = () => {
            setLiveElapsedMs(Math.max(0, Date.now() - startedAt));
        };
        tick();
        const timer = globalThis.setInterval(tick, 100);
        return () => globalThis.clearInterval(timer);
    }, [isThinking, rawMessage?.id, rawMessage?.createdAt]);

    const {
        exitingThinkingLabel,
        bodyArriving,
        streamCaretState,
        justSettled,
    } = useStreamingCadence({
        messageId: rawMessage?.id ?? null,
        isStreaming: isStreamingMessage,
        hasContent,
        thinkingLabel,
    });

    return (
        <MessagePrimitive.Root
            className="ask-assistant-msg-container"
            data-message-id={rawMessage?.id}
            aria-label="AI 回复"
        >
            {/* Tool Calls & Results inspection block */}
            {hasTools && (
                <div className="ask-tools-card">
                    <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setToolsExpanded(!toolsExpanded)}
                        className="ask-tools-card__toggle"
                        aria-expanded={toolsExpanded}
                    >
                        <div className="ask-tools-card__summary">
                            <Wrench
                                size="1em"
                                className="icon-sm"
                            />
                            <span className="ask-tools-card__label">
                                检索过程（{toolCallParts.length}）
                            </span>
                        </div>
                        <ChevronDown
                            size="1em"
                            className={`icon-sm ask-tools-card__chevron ${
                                toolsExpanded ? "is-open" : ""
                            }`}
                        />
                    </Button>

                    {toolsExpanded && (
                        <div className="ask-tools-card__content">
                            {toolCallParts.map((call, idx) => {
                                if (call.type !== "tool-call") return null;
                                const matchingResult = toolResultParts.find(
                                    (r) =>
                                        r.type === "tool-result" &&
                                        r.callId === call.callId,
                                );

                                return (
                                    <div
                                        key={call.callId || `call-${idx}`}
                                        className="ask-tool-item"
                                    >
                                        <div className="ask-tool-item__head">
                                            <span className="ask-tool-item__name">
                                                <Terminal
                                                    size="1em"
                                                    className="icon-sm"
                                                />
                                                {TOOL_LABELS[call.toolName] ??
                                                    "搜索应用"}
                                            </span>
                                            <span
                                                className={`ask-tool-item__status ${
                                                    matchingResult?.error
                                                        ? "is-error"
                                                        : ""
                                                }`}
                                            >
                                                {matchingResult?.error
                                                    ? "失败"
                                                    : matchingResult
                                                    ? "完成"
                                                    : "调用中…"}
                                                {matchingResult &&
                                                        typeof matchingResult
                                                                .durationMs ===
                                                            "number"
                                                    ? ` · ${
                                                        formatDurationMs(
                                                            matchingResult
                                                                .durationMs,
                                                        )
                                                    }`
                                                    : ""}
                                            </span>
                                        </div>
                                        <div className="ask-tool-item__payload">
                                            <div>
                                                参数：{JSON.stringify(
                                                    call.args,
                                                )}
                                            </div>
                                            {matchingResult?.error && (
                                                <div className="ask-tool-item__error">
                                                    错误：{matchingResult.error}
                                                </div>
                                            )}
                                            {matchingResult?.result !==
                                                    undefined && (
                                                <div className="ask-tool-item__result">
                                                    结果：{typeof matchingResult
                                                            .result === "string"
                                                        ? matchingResult.result
                                                        : JSON.stringify(
                                                            matchingResult
                                                                .result,
                                                        )}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            <div className="ask-assistant-body-stage">
                {exitingThinkingLabel && (
                    <div
                        className="ask-thinking-indicator is-exiting"
                        aria-hidden="true"
                    >
                        <span
                            className="ask-thinking-indicator__pulse"
                            aria-hidden="true"
                        />
                        <span>{exitingThinkingLabel}</span>
                    </div>
                )}
                {isThinking
                    ? (
                        <div
                            className="ask-thinking-indicator"
                            aria-hidden="true"
                        >
                            <span
                                className="ask-thinking-indicator__pulse"
                                aria-hidden="true"
                            />
                            <span>{thinkingLabel}</span>
                            <span className="ask-thinking-indicator__elapsed">
                                {formatLiveElapsedMs(liveElapsedMs)}
                            </span>
                        </div>
                    )
                    : (
                        <div
                            className="ask-assistant-body-wrap"
                            data-arriving={bodyArriving ? "true" : undefined}
                            data-stream-caret={streamCaretState}
                        >
                            <AssistantMarkdown text={contentText} />
                        </div>
                    )}
            </div>

            {/* Footnote-style sources bar */}
            {allSources.length > 0 && (
                <div className="ask-sources-section">
                    <div className="ask-sources-section__label">
                        <Search
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>参考来源（{allSources.length}）</span>
                    </div>
                    <div className="ask-sources-grid">
                        {allSources.map((source, idx) => {
                            const key = source.type === "document"
                                ? `document:${source.documentId}`
                                : source.url || `source-${idx}`;
                            const title = source.type === "document"
                                ? source.title
                                : source.title || source.url;
                            const tooltipTitle = source.snippet
                                ? `${title} — ${source.snippet}`
                                : title;
                            const content = (
                                <>
                                    <span
                                        className="ask-source-card__index"
                                        aria-hidden="true"
                                    >
                                        {idx + 1}
                                    </span>
                                    <span className="ask-source-card__title-text">
                                        {title}
                                    </span>
                                    {source.type === "document"
                                        ? (
                                            <>
                                                <span className="ask-source-card__kind">
                                                    笔记
                                                </span>
                                                <ArrowRight
                                                    size="1em"
                                                    className="icon-sm ask-source-card__icon"
                                                    aria-hidden="true"
                                                />
                                            </>
                                        )
                                        : (
                                            <ExternalLink
                                                size="1em"
                                                className="icon-sm ask-source-card__icon"
                                                aria-hidden="true"
                                            />
                                        )}
                                </>
                            );

                            if (source.type === "document") {
                                return (
                                    <Button
                                        key={key}
                                        type="button"
                                        variant="content"
                                        className="ask-source-card"
                                        title={tooltipTitle}
                                        aria-label={`打开笔记：${source.title}`}
                                        onClick={() =>
                                            navigate(routes.home, {
                                                state: {
                                                    openDocumentId:
                                                        source.documentId,
                                                },
                                            })}
                                    >
                                        {content}
                                    </Button>
                                );
                            }

                            return (
                                <Button
                                    key={key}
                                    variant="content"
                                    className="ask-source-card"
                                    title={tooltipTitle}
                                    render={
                                        <a
                                            href={source.url}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                        />
                                    }
                                >
                                    {content}
                                </Button>
                            );
                        })}
                    </div>
                </div>
            )}

            {(isInterrupted || isFailed) && (
                <div
                    className="ask-interrupted-banner"
                    data-ask-status={isFailed ? "failed" : "interrupted"}
                    role="alert"
                >
                    <div className="ask-interrupted-banner__content">
                        <AlertCircle
                            size="1em"
                            className={`icon-md ask-interrupted-banner__icon ${
                                isFailed ? "is-failed" : "is-interrupted"
                            }`}
                        />
                        <div className="ask-interrupted-banner__message">
                            <span className="ask-interrupted-banner__title">
                                {isFailed ? "生成失败" : "生成已中断"}
                            </span>
                            {isFailed && (
                                <p>
                                    {sanitizeFailureReason(
                                        rawMessage?.failureReason,
                                    )}
                                </p>
                            )}
                        </div>
                    </div>
                    <ActionBarPrimitive.Root className="ask-interrupted-banner__actions">
                        <ActionBarPrimitive.Reload asChild>
                            <Button
                                type="button"
                                variant="outline"
                                data-ask-action="retry"
                                className="ask-message-retry"
                                aria-label="重试生成"
                            >
                                <RotateCcw size="1em" className="icon-sm" />
                                重试
                            </Button>
                        </ActionBarPrimitive.Reload>
                    </ActionBarPrimitive.Root>
                </div>
            )}

            {/* Action Bar & Variant Switcher using Assistant-UI primitives */}
            <div
                className="ask-assistant-footer"
                data-streaming={isStreamingMessage ? "true" : undefined}
                data-just-settled={justSettled ? "true" : undefined}
            >
                <AskBranchPager
                    label="回答版本切换"
                    previousLabel="上一个回答版本"
                    nextLabel="下一个回答版本"
                />

                <ActionBarPrimitive.Root className="ask-assistant-actions">
                    <AssistantActionButton
                        label={copied ? "已复制" : "复制"}
                        icon={copied
                            ? <Check size="1em" className="icon-sm" />
                            : <Copy size="1em" className="icon-sm" />}
                        wrap={(trigger) => (
                            <ActionBarPrimitive.Copy asChild>
                                {trigger}
                            </ActionBarPrimitive.Copy>
                        )}
                    />
                    <AssistantActionButton
                        label="存为笔记"
                        icon={<FilePlus2 size="1em" className="icon-sm" />}
                        disabled={!canSaveToNote}
                        onClick={() => setSaveNoteOpen(true)}
                    />
                    {!isInterrupted && !isFailed && (
                        <AssistantActionButton
                            label="重新生成"
                            icon={<RotateCcw size="1em" className="icon-sm" />}
                            wrap={(trigger) => (
                                <ActionBarPrimitive.Reload asChild>
                                    {trigger}
                                </ActionBarPrimitive.Reload>
                            )}
                        />
                    )}
                    {rawMessage && (isStreamingMessage || !messageMetrics) && (
                        <AssistantActionButton
                            label="消息详情"
                            icon={<Info size="1em" className="icon-sm" />}
                            onClick={() => setDetailsOpen(true)}
                        />
                    )}
                    {!isStreamingMessage && messageMetrics && (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <button
                                        type="button"
                                        className="ask-duration-meta"
                                        aria-label={`耗时 ${
                                            formatDurationMs(
                                                messageMetrics.durationMs,
                                            )
                                        }，点击查看消息详情`}
                                        onClick={() => setDetailsOpen(true)}
                                    >
                                        {formatDurationMs(
                                            messageMetrics.durationMs,
                                        )}
                                    </button>
                                }
                            />
                            <TooltipContent>
                                {formatTimingSummary(messageMetrics)}
                            </TooltipContent>
                        </Tooltip>
                    )}
                </ActionBarPrimitive.Root>
            </div>

            {rawMessage && (
                <MessageDetailsDialog
                    message={rawMessage}
                    open={detailsOpen}
                    onOpenChange={setDetailsOpen}
                />
            )}

            <SaveToNoteDialog
                open={saveNoteOpen}
                onOpenChange={setSaveNoteOpen}
                content={contentText}
                sources={allSources}
                onOpenDocument={(documentId) =>
                    navigate(routes.home, {
                        state: { openDocumentId: documentId },
                    })}
            />
        </MessagePrimitive.Root>
    );
}
