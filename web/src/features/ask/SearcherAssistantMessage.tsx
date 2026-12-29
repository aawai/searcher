import {
    memo,
    type ReactNode,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { usePageHost } from "../../app/page-host.tsx";
import {
    ActionBarPrimitive,
    MessagePrimitive,
    useAuiState,
} from "@assistant-ui/react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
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
import { AnswerEvidence, MessageActions, reusable } from "./AnswerActions.tsx";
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
    documents: "搜索文档",
    apps: "搜索应用",
};

function AssistantActionButton({
    action,
    label,
    icon,
    disabled,
    onClick,
    wrap,
}: {
    action?: string;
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
                    data-ask-action={action}
                    variant="ghost"
                    size="icon"
                    disabled={disabled}
                    onClick={onClick}
                    className="ask-action-icon-btn text-[var(--muted)]"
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

const ThinkingElapsedBadge = memo(function ThinkingElapsedBadge({
    messageId,
    createdAt,
}: {
    messageId?: string;
    createdAt?: number;
}) {
    const [elapsedMs, setElapsedMs] = useState(0);

    useEffect(() => {
        const startedAt =
            createdAt && Math.abs(Date.now() - createdAt) < 3_600_000
                ? createdAt
                : Date.now();
        const tick = () => {
            setElapsedMs(Math.max(0, Date.now() - startedAt));
        };
        tick();
        const timer = globalThis.setInterval(tick, 100);
        return () => globalThis.clearInterval(timer);
    }, [messageId, createdAt]);

    return (
        <span className="ask-thinking-indicator__elapsed ms-1 text-[length:var(--font-metadata-size)] text-[var(--muted)] opacity-[0.82] tabular-nums">
            {formatLiveElapsedMs(elapsedMs)}
        </span>
    );
});

export const SearcherAssistantMessage = memo(
    function SearcherAssistantMessage() {
        const rawMessage = useAuiState(
            (s) =>
                s.message?.metadata?.custom?.rawMessage as
                    | AskMessageDto
                    | undefined,
        );
        const contentText = useAuiState((s) => {
            const content = s.message?.content;
            if (typeof content === "string") return content;
            if (Array.isArray(content)) {
                return content
                    .filter(
                        (c: { type: string; text?: string }) =>
                            c.type === "text" && c.text,
                    )
                    .map((c: { text: string }) => c.text)
                    .join("\n");
            }
            return "";
        });

        const copied = useAuiState((s) => s.message.isCopied);
        const { navigate } = usePageHost();
        const [detailsOpen, setDetailsOpen] = useState(false);
        const detailsAnchorRef = useRef<HTMLElement | null>(null);
        const [saveNoteOpen, setSaveNoteOpen] = useState(false);
        const [toolsExpanded, setToolsExpanded] = useState(false);

        // Extract tool calls, tool results, and sources from parts
        const messageParts = rawMessage?.parts;
        const { toolCallParts, toolResultParts, allSources, hasPendingTool } =
            useMemo(() => {
                const parts = messageParts ?? [];
                const calls = parts.filter((p) => p.type === "tool-call");
                const results = parts.filter((p) => p.type === "tool-result");
                const sources = orderSources(
                    parts.flatMap((p) =>
                        p.type === "sources" ? p.sources : [],
                    ),
                );
                const pending = calls.some(
                    (call) =>
                        call.type === "tool-call" &&
                        !results.some(
                            (res) =>
                                res.type === "tool-result" &&
                                res.callId === call.callId,
                        ),
                );
                return {
                    toolCallParts: calls,
                    toolResultParts: results,
                    allSources: sources,
                    hasPendingTool: pending,
                };
            }, [messageParts]);

        const hasTools = toolCallParts.length > 0 || toolResultParts.length > 0;
        const isStreamingMessage = rawMessage?.status === "streaming";
        const isInterrupted = rawMessage?.status === "interrupted";
        const isFailed = rawMessage?.status === "failed";
        const hasContent = contentText.trim().length > 0;
        const isThinking = isStreamingMessage && !hasContent;
        const thinkingLabel = hasPendingTool ? "调用工具…" : "思考中…";
        const canSaveToNote =
            !!rawMessage && reusable(rawMessage) && hasContent;
        const messageMetrics = useMemo(
            () => extractMessageMetrics(messageParts),
            [messageParts],
        );
        const setDetailsAnchorRef = useCallback((node: HTMLElement | null) => {
            detailsAnchorRef.current = node;
        }, []);
        const handleToggleDetails = useCallback(() => {
            setDetailsOpen((prev) => !prev);
        }, []);
        const handleOpenSaveNote = useCallback(() => {
            setSaveNoteOpen(true);
        }, []);
        const handleOpenDocument = useCallback(
            (documentId: string) => {
                void navigate(routes.home, {
                    state: { openDocumentId: documentId },
                });
            },
            [navigate],
        );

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
                className="ask-assistant-msg-container mx-auto flex w-full min-w-0 flex-col gap-3"
                data-message-id={rawMessage?.id}
                aria-label="AI 回复"
            >
                {/* Tool Calls & Results inspection block */}
                {hasTools && (
                    <div className="ask-tools-card flex flex-col items-start gap-2">
                        <Button
                            type="button"
                            variant="ghost"
                            onClick={() => setToolsExpanded(!toolsExpanded)}
                            className="ask-tools-card__toggle -ml-2 min-h-[var(--control-compact-height)] gap-1 px-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                            aria-expanded={toolsExpanded}
                        >
                            <div className="ask-tools-card__summary inline-flex items-center gap-1">
                                <Wrench size="1em" className="icon-sm" />
                                <span className="ask-tools-card__label font-medium">
                                    检索过程（{toolCallParts.length}）
                                </span>
                            </div>
                            <ChromeIcon
                                name="chevron-down"
                                fallback={ChevronDown}
                                size="1em"
                                className={`icon-sm ask-tools-card__chevron ${
                                    toolsExpanded ? "is-open" : ""
                                }`}
                            />
                        </Button>

                        {toolsExpanded && (
                            <div className="ask-tools-card__content flex w-full min-w-0 flex-col gap-3">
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
                                            className="ask-tool-item flex min-w-0 flex-col gap-1"
                                        >
                                            <div className="ask-tool-item__head flex items-center justify-between gap-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                                                <span className="ask-tool-item__name inline-flex items-center gap-1 font-medium">
                                                    <ChromeIcon
                                                        name="terminal"
                                                        fallback={Terminal}
                                                        size="1em"
                                                        className="icon-sm"
                                                    />
                                                    {TOOL_LABELS[
                                                        call.toolName
                                                    ] ?? "搜索应用"}
                                                </span>
                                                <span
                                                    className={`ask-tool-item__status text-[var(--muted)] ${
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
                                                    typeof matchingResult.durationMs ===
                                                        "number"
                                                        ? ` · ${formatDurationMs(
                                                              matchingResult.durationMs,
                                                          )}`
                                                        : ""}
                                                </span>
                                            </div>
                                            <div className="ask-tool-item__payload overflow-x-auto rounded-[var(--control-radius)] border border-[var(--border-subtle)] bg-[var(--surface-code-well)] px-3 py-2 font-mono text-[length:var(--font-code-size)] leading-[var(--font-code-line-height)] text-[var(--muted)]">
                                                <div>
                                                    参数：
                                                    {JSON.stringify(call.args)}
                                                </div>
                                                {matchingResult?.error && (
                                                    <div className="ask-tool-item__error mt-1 text-[var(--danger)]">
                                                        错误：
                                                        {matchingResult.error}
                                                    </div>
                                                )}
                                                {matchingResult?.result !==
                                                    undefined && (
                                                    <div className="ask-tool-item__result mt-1 text-[var(--foreground)]">
                                                        结果：
                                                        {typeof matchingResult.result ===
                                                        "string"
                                                            ? matchingResult.result
                                                            : JSON.stringify(
                                                                  matchingResult.result,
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

                <div className="ask-assistant-body-stage relative min-w-0">
                    {exitingThinkingLabel && (
                        <div
                            className="ask-thinking-indicator is-exiting inline-flex items-center gap-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                            aria-hidden="true"
                        >
                            <span
                                className="ask-thinking-indicator__pulse h-[7px] w-[7px] shrink-0 rounded-[var(--radius-pill)] bg-[var(--muted)]"
                                aria-hidden="true"
                            />
                            <span>{exitingThinkingLabel}</span>
                        </div>
                    )}
                    {isThinking ? (
                        <div
                            className="ask-thinking-indicator inline-flex items-center gap-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                            aria-hidden="true"
                        >
                            <span
                                className="ask-thinking-indicator__pulse h-[7px] w-[7px] shrink-0 rounded-[var(--radius-pill)] bg-[var(--muted)]"
                                aria-hidden="true"
                            />
                            <span>{thinkingLabel}</span>
                            <ThinkingElapsedBadge
                                messageId={rawMessage?.id}
                                createdAt={rawMessage?.createdAt}
                            />
                        </div>
                    ) : (
                        <div
                            className="ask-assistant-body-wrap min-w-0"
                            data-answer-id={
                                canSaveToNote ? rawMessage.id : undefined
                            }
                            data-arriving={bodyArriving ? "true" : undefined}
                            data-stream-caret={streamCaretState}
                        >
                            <AssistantMarkdown text={contentText} />
                        </div>
                    )}
                </div>

                {rawMessage && <AnswerEvidence message={rawMessage} />}
                {/* Footnote-style sources bar */}
                {allSources.length > 0 && (
                    <div className="ask-sources-section flex flex-col gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                        <div className="ask-sources-section__label flex items-center gap-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--muted)]">
                            <ChromeIcon
                                name="search"
                                fallback={Search}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>参考来源（{allSources.length}）</span>
                        </div>
                        <div className="ask-sources-grid flex flex-wrap gap-1.5">
                            {allSources.map((source, idx) => {
                                const key =
                                    source.type === "document"
                                        ? `document:${source.documentId}`
                                        : source.url || `source-${idx}`;
                                const title =
                                    source.type === "document"
                                        ? source.title
                                        : source.title || source.url;
                                const tooltipTitle = source.snippet
                                    ? `${title} — ${source.snippet}`
                                    : title;
                                const content = (
                                    <>
                                        <span
                                            className="ask-source-card__index inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-[var(--radius-sm)] bg-[var(--surface-chip)] px-1 font-mono text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums"
                                            aria-hidden="true"
                                        >
                                            {idx + 1}
                                        </span>
                                        <span className="ask-source-card__title-text min-w-0 flex-1 truncate text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium">
                                            {title}
                                        </span>
                                        {source.type === "document" ? (
                                            <>
                                                <span className="ask-source-card__kind shrink-0 rounded-[var(--radius-sm)] bg-[var(--surface-chip)] px-[5px] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--muted)]">
                                                    文档
                                                </span>
                                                <ChromeIcon
                                                    name="arrow-right"
                                                    fallback={ArrowRight}
                                                    size="1em"
                                                    className="icon-sm ask-source-card__icon shrink-0 text-[var(--muted)]"
                                                    aria-hidden="true"
                                                />
                                            </>
                                        ) : (
                                            <ChromeIcon
                                                name="external-link"
                                                fallback={ExternalLink}
                                                size="1em"
                                                className="icon-sm ask-source-card__icon shrink-0 text-[var(--muted)]"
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
                                            aria-label={`打开文档：${source.title}`}
                                            onClick={() =>
                                                navigate(routes.home, {
                                                    state: {
                                                        openDocumentId:
                                                            source.documentId,
                                                    },
                                                })
                                            }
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
                        className="ask-interrupted-banner flex flex-wrap items-center justify-between gap-3 rounded px-4 py-3"
                        data-ask-status={isFailed ? "failed" : "interrupted"}
                        role="alert"
                    >
                        <div className="ask-interrupted-banner__content flex min-w-0 flex-1 items-start gap-3">
                            <ChromeIcon
                                name="alert-circle"
                                fallback={AlertCircle}
                                size="1em"
                                className={`icon-md ask-interrupted-banner__icon mt-1 shrink-0 ${
                                    isFailed ? "is-failed" : "is-interrupted"
                                }`}
                            />
                            <div className="ask-interrupted-banner__message flex min-w-0 flex-col">
                                <span className="ask-interrupted-banner__title font-medium">
                                    {isFailed ? "生成失败" : "生成已中断"}
                                </span>
                                {isFailed && (
                                    <p className="m-0 [overflow-wrap:anywhere] text-[var(--muted)]">
                                        {sanitizeFailureReason(
                                            rawMessage?.failureReason,
                                        )}
                                    </p>
                                )}
                            </div>
                        </div>
                        <ActionBarPrimitive.Root className="ask-interrupted-banner__actions flex shrink-0 items-center">
                            <ActionBarPrimitive.Reload asChild>
                                <Button
                                    type="button"
                                    variant="outline"
                                    data-ask-action="retry"
                                    className="ask-message-retry"
                                    aria-label="重试生成"
                                >
                                    <ChromeIcon
                                        name="rotate-ccw"
                                        fallback={RotateCcw}
                                        size="1em"
                                        className="icon-sm"
                                    />
                                    重试
                                </Button>
                            </ActionBarPrimitive.Reload>
                        </ActionBarPrimitive.Root>
                    </div>
                )}

                {/* Action Bar & Variant Switcher using Assistant-UI primitives */}
                <div
                    className="ask-assistant-footer flex min-h-[var(--control-compact-height)] items-center gap-2"
                    data-streaming={isStreamingMessage ? "true" : undefined}
                    data-just-settled={justSettled ? "true" : undefined}
                >
                    <AskBranchPager
                        label="回答版本切换"
                        previousLabel="上一个回答版本"
                        nextLabel="下一个回答版本"
                    />

                    <ActionBarPrimitive.Root className="ask-assistant-actions flex items-center gap-1">
                        <AssistantActionButton
                            label={copied ? "已复制" : "复制"}
                            icon={
                                copied ? (
                                    <ChromeIcon
                                        name="check"
                                        fallback={Check}
                                        size="1em"
                                        className="icon-sm"
                                    />
                                ) : (
                                    <ChromeIcon
                                        name="copy"
                                        fallback={Copy}
                                        size="1em"
                                        className="icon-sm"
                                    />
                                )
                            }
                            wrap={(trigger) => (
                                <ActionBarPrimitive.Copy asChild>
                                    {trigger}
                                </ActionBarPrimitive.Copy>
                            )}
                        />
                        <AssistantActionButton
                            action="save-answer"
                            label="存为文档"
                            icon={<FilePlus2 size="1em" className="icon-sm" />}
                            disabled={!canSaveToNote}
                            onClick={handleOpenSaveNote}
                        />
                        {!isInterrupted && !isFailed && (
                            <AssistantActionButton
                                label="重新生成"
                                icon={
                                    <ChromeIcon
                                        name="rotate-ccw"
                                        fallback={RotateCcw}
                                        size="1em"
                                        className="icon-sm"
                                    />
                                }
                                wrap={(trigger) => (
                                    <ActionBarPrimitive.Reload asChild>
                                        {trigger}
                                    </ActionBarPrimitive.Reload>
                                )}
                            />
                        )}
                        {rawMessage && <MessageActions message={rawMessage} />}
                        {rawMessage &&
                            (isStreamingMessage || !messageMetrics) && (
                                <span
                                    ref={setDetailsAnchorRef}
                                    className="inline-flex"
                                >
                                    <AssistantActionButton
                                        label="消息详情"
                                        icon={
                                            <Info
                                                size="1em"
                                                className="icon-sm"
                                            />
                                        }
                                        onClick={handleToggleDetails}
                                    />
                                </span>
                            )}
                        {!isStreamingMessage && messageMetrics && (
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <button
                                            ref={setDetailsAnchorRef}
                                            type="button"
                                            className="ask-duration-meta"
                                            aria-label={`耗时 ${formatDurationMs(
                                                messageMetrics.durationMs,
                                            )}，点击查看消息详情`}
                                            onClick={handleToggleDetails}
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
                        anchorRef={detailsAnchorRef}
                    />
                )}

                {rawMessage && (
                    <SaveToNoteDialog
                        messageId={rawMessage.id}
                        context={rawMessage.context}
                        open={saveNoteOpen}
                        onOpenChange={setSaveNoteOpen}
                        content={contentText}
                        sources={allSources}
                        onOpenDocument={handleOpenDocument}
                    />
                )}
            </MessagePrimitive.Root>
        );
    },
);
