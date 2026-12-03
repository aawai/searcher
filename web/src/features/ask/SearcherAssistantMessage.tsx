import { useState } from "react";
import { usePageHost } from "../../app/page-host.tsx";
import {
    ActionBarPrimitive,
    BranchPickerPrimitive,
    MessagePrimitive,
    useAuiState,
} from "@assistant-ui/react";
import {
    AlertCircle,
    ArrowRight,
    Check,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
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
import type { AskMessageDto } from "./types.ts";
import { orderSources } from "../inline-ai/inline-answer.ts";
import { routes } from "../../app/routes.ts";
import { sanitizeFailureReason } from "./assistant-message-adapter.ts";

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
    const canSaveToNote = !isStreamingMessage && contentText.trim().length > 0;

    return (
        <MessagePrimitive.Root
            className="ask-assistant-msg-container"
            data-message-id={rawMessage?.id}
            aria-label="AI 回复"
        >
            {/* Sources / Citations list */}
            {allSources.length > 0 && (
                <div className="ask-sources-section">
                    <div className="ask-sources-section__label">
                        <Search size="1em" className="icon-sm" />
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
                            const content = (
                                <>
                                    <div className="ask-source-card__title">
                                        <span>{title}</span>
                                        {source.type === "document"
                                            ? (
                                                <>
                                                    <span className="ask-source-card__kind">
                                                        笔记
                                                    </span>
                                                    <ArrowRight
                                                        size="1em"
                                                        className="icon-sm ask-source-card__icon"
                                                    />
                                                </>
                                            )
                                            : (
                                                <ExternalLink
                                                    size="1em"
                                                    className="icon-sm ask-source-card__icon"
                                                />
                                            )}
                                    </div>
                                    {source.snippet && (
                                        <p className="ask-source-card__snippet">
                                            {source.snippet}
                                        </p>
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
                                        title={source.title}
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
                                    title={source.title}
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
                                                {call.toolName === "webSearch"
                                                    ? "联网搜索"
                                                    : call.toolName ===
                                                            "documents"
                                                    ? "搜索笔记"
                                                    : "搜索应用"}
                                            </span>
                                            <span
                                                className={`ask-tool-item__status ${
                                                    matchingResult?.error
                                                        ? "is-error"
                                                        : ""
                                                }`}
                                            >
                                                {matchingResult?.error
                                                    ? "执行失败"
                                                    : matchingResult
                                                    ? "执行完成"
                                                    : "调用中…"}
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

            {isStreamingMessage && contentText.trim().length === 0
                ? (
                    <div className="ask-thinking-indicator" aria-hidden="true">
                        <span className="ask-thinking-indicator__dots">
                            <span />
                            <span />
                            <span />
                        </span>
                        <span>
                            {hasPendingTool ? "正在调用工具…" : "正在思考…"}
                        </span>
                    </div>
                )
                : <AssistantMarkdown text={contentText} />}

            {(isInterrupted || isFailed) && (
                <div
                    className="ask-interrupted-banner"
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
                            <p>
                                {isFailed
                                    ? sanitizeFailureReason(
                                        rawMessage?.failureReason,
                                    )
                                    : "已保留当前内容，可点击重试。"}
                            </p>
                        </div>
                    </div>
                    <ActionBarPrimitive.Root className="ask-interrupted-banner__actions">
                        <ActionBarPrimitive.Reload asChild>
                            <Button
                                type="button"
                                variant="outline"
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
            <div className="ask-assistant-footer">
                <BranchPickerPrimitive.Root
                    className="ask-branch-pager"
                    aria-label="回答版本切换"
                    hideWhenSingleBranch
                >
                    <BranchPickerPrimitive.Previous asChild>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="ask-branch-pager__btn"
                            aria-label="上一个回答版本"
                        >
                            <ChevronLeft size="1em" className="icon-sm" />
                        </Button>
                    </BranchPickerPrimitive.Previous>
                    <span className="ask-branch-pager__indicator">
                        <BranchPickerPrimitive.Number /> /{" "}
                        <BranchPickerPrimitive.Count />
                    </span>
                    <BranchPickerPrimitive.Next asChild>
                        <Button
                            variant="ghost"
                            size="icon"
                            className="ask-branch-pager__btn"
                            aria-label="下一个回答版本"
                        >
                            <ChevronRight size="1em" className="icon-sm" />
                        </Button>
                    </BranchPickerPrimitive.Next>
                </BranchPickerPrimitive.Root>

                <ActionBarPrimitive.Root className="ask-assistant-actions">
                    <Tooltip>
                        <ActionBarPrimitive.Copy asChild>
                            <TooltipTrigger
                                render={
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="ask-action-icon-btn"
                                        aria-label={copied
                                            ? "已复制全文"
                                            : "复制全文"}
                                    />
                                }
                            >
                                {copied
                                    ? (
                                        <Check
                                            size="1em"
                                            className="icon-sm"
                                        />
                                    )
                                    : <Copy size="1em" className="icon-sm" />}
                            </TooltipTrigger>
                        </ActionBarPrimitive.Copy>
                        <TooltipContent>
                            {copied ? "已复制全文" : "复制全文"}
                        </TooltipContent>
                    </Tooltip>

                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    disabled={!canSaveToNote}
                                    onClick={() => setSaveNoteOpen(true)}
                                    className="ask-action-icon-btn"
                                    aria-label="存为笔记"
                                />
                            }
                        >
                            <FilePlus2 size="1em" className="icon-sm" />
                        </TooltipTrigger>
                        <TooltipContent>存为笔记</TooltipContent>
                    </Tooltip>

                    {!isInterrupted && !isFailed && (
                        <Tooltip>
                            <ActionBarPrimitive.Reload asChild>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="ask-action-icon-btn"
                                            aria-label="重新生成"
                                        />
                                    }
                                >
                                    <RotateCcw size="1em" className="icon-sm" />
                                </TooltipTrigger>
                            </ActionBarPrimitive.Reload>
                            <TooltipContent>重新生成</TooltipContent>
                        </Tooltip>
                    )}

                    {rawMessage && (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        onClick={() => setDetailsOpen(true)}
                                        className="ask-action-icon-btn"
                                        aria-label="消息详情"
                                    />
                                }
                            >
                                <Info size="1em" className="icon-sm" />
                            </TooltipTrigger>
                            <TooltipContent>消息详情</TooltipContent>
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
