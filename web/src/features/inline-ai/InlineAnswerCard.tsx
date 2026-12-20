import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { usePageHost } from "../../app/page-host.tsx";
import {
    Check,
    Copy,
    ExternalLink,
    FilePlus2,
    Maximize2,
    X,
} from "lucide-react";
import { routes } from "../../app/routes.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { usePresence } from "../../components/ui/presence.ts";
import { useSmoothPanelHeight } from "../../components/ui/use-smooth-height.ts";
import { copyTextToClipboard } from "../../lib/clipboard.ts";
import { runSharedElementTransition } from "../../lib/shared-element.ts";
import { ASK_HANDOFF_BODY_NAME } from "../ask/shared-target.ts";
import { SaveToNoteDialog } from "../ask/SaveToNoteDialog.tsx";
import type { ConversationFullData } from "../ask/types.ts";
import {
    canCopyInlineAnswer,
    canExpandInlineAnswer,
    canSaveInlineAnswerToNote,
    type ExpandedAnswerState,
    type InlineAnswerView,
} from "./inline-answer.ts";
import "../ask/save-to-note-dialog.css";
import "./inline-ai.css";

// The markdown renderer is a large vendor chunk the home page must not load up front.
const AssistantMarkdown = lazy(() =>
    import("../ask/AssistantMarkdown.tsx").then((module) => ({
        default: module.AssistantMarkdown,
    }))
);

const STATUS_LABEL = {
    pending: "生成中",
    streaming: "生成中",
    done: "回答完成",
    interrupted: "回答已中断",
    failed: "回答失败",
} as const;

function warmAskPageChunk(): void {
    void import("../../app/AskPage.tsx").catch(() => {});
}

function findAskHandoffTarget(conversationId: string): HTMLElement | null {
    const candidates = document.querySelectorAll<HTMLElement>(
        `[data-shared-target="${ASK_HANDOFF_BODY_NAME}"]`,
    );
    for (const candidate of candidates) {
        if (candidate.dataset.handoffConversationId === conversationId) {
            return candidate;
        }
    }
    return null;
}

export function InlineAnswerCard(
    { view, conversation, onClose, onOpenDocument }: {
        /** null while the card is closed. */
        view: InlineAnswerView | null;
        conversation: ConversationFullData | null;
        onClose: () => void;
        onOpenDocument: (documentId: string) => void;
    },
) {
    const { navigate } = usePageHost();
    const presence = usePresence<HTMLElement>(view !== null);
    const handoffRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const contentInnerRef = useRef<HTMLDivElement>(null);
    const lastView = useRef(view);
    if (view) lastView.current = view;
    const [expanding, setExpanding] = useState(false);
    const [saveNoteOpen, setSaveNoteOpen] = useState(false);
    const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
        "idle",
    );
    const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const shown = view ?? lastView.current;
    useSmoothPanelHeight(contentRef, contentInnerRef, {
        enabled: view !== null && !presence.ending,
        resetKey: shown?.question ?? "",
    });

    useEffect(() => () => {
        if (copyTimerRef.current !== null) {
            clearTimeout(copyTimerRef.current);
            copyTimerRef.current = null;
        }
    }, []);

    const resetCopyKey = `${view?.conversationId ?? ""}:${
        view?.question ?? ""
    }:${view === null ? "closed" : "open"}`;
    useEffect(() => {
        if (copyTimerRef.current !== null) {
            clearTimeout(copyTimerRef.current);
            copyTimerRef.current = null;
        }
        setCopyState("idle");
    }, [resetCopyKey]);

    if (!presence.mounted || !shown) return null;

    const settled = shown.status === "done" ||
        shown.status === "interrupted" || shown.status === "failed";
    const target = shown.conversationId;
    const canExpand = canExpandInlineAnswer({
        view: shown,
        conversation,
        expanding,
    });
    const canCopy = canCopyInlineAnswer(shown);
    const canSaveToNote = canSaveInlineAnswerToNote(shown);

    async function handleCopyAnswer() {
        if (!shown || !canCopy) return;
        if (copyTimerRef.current !== null) {
            clearTimeout(copyTimerRef.current);
            copyTimerRef.current = null;
        }
        const ok = await copyTextToClipboard(shown.answer);
        setCopyState(ok ? "copied" : "failed");
        copyTimerRef.current = setTimeout(() => {
            copyTimerRef.current = null;
            setCopyState("idle");
        }, ok ? 2000 : 2500);
    }

    async function expand() {
        const object = handoffRef.current ?? presence.ref.current;
        if (!object || !target || !conversation) return;
        setExpanding(true);
        try {
            await runSharedElementTransition({
                source: object,
                name: ASK_HANDOFF_BODY_NAME,
                fallbackOnMissingTarget: true,
                isTargetViewSettled: () =>
                    document.querySelector(".ask-page-shell") !== null,
                update: () =>
                    navigate(routes.askConversation(target), {
                        flushSync: true,
                        state: { conversation } satisfies ExpandedAnswerState,
                    }),
                findTarget: () => findAskHandoffTarget(target),
            });
        } finally {
            setExpanding(false);
        }
    }

    return (
        <section
            ref={presence.ref}
            className="inline-ai-card"
            data-inline-ai-card=""
            aria-label="AI 回答"
            aria-busy={!settled}
            data-status={shown.status}
            data-ending-style={presence.ending ? "" : undefined}
            inert={presence.ending}
        >
            <p className="sr-only" role="status">
                {copyState === "copied"
                    ? "已复制回答"
                    : copyState === "failed"
                    ? "复制失败，请手动选中复制"
                    : STATUS_LABEL[shown.status]}
            </p>
            <div ref={handoffRef} className="inline-ai-handoff">
                <header className="inline-ai-header">
                    <p className="inline-ai-question" title={shown.question}>
                        {shown.question}
                    </p>
                    <div className="inline-ai-header-end">
                        {!settled && (
                            <span
                                className="inline-ai-status-dot"
                                aria-hidden="true"
                            />
                        )}
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        data-inline-ai-action="close"
                                        className="inline-ai-close"
                                        aria-label="关闭回答"
                                        onClick={onClose}
                                    />
                                }
                            >
                                <X size="1em" className="icon-md" />
                            </TooltipTrigger>
                            <TooltipContent>关闭（Esc）</TooltipContent>
                        </Tooltip>
                    </div>
                </header>
                <div ref={contentRef} className="inline-ai-content">
                    <div ref={contentInnerRef} className="inline-ai-content-stage">
                        <div className="inline-ai-body">
                            {shown.status === "pending"
                                ? (
                                    <p className="inline-ai-pending">
                                        {STATUS_LABEL.pending}…
                                    </p>
                                )
                                : (
                                    <Suspense
                                        fallback={
                                            <p className="inline-ai-pending">
                                                {shown.answer}
                                            </p>
                                        }
                                    >
                                        <AssistantMarkdown text={shown.answer} />
                                    </Suspense>
                                )}
                            {shown.status === "failed" && (
                                <p
                                    className="inline-ai-notice is-failed"
                                    role="alert"
                                >
                                    {shown.failureReason}
                                </p>
                            )}
                            {shown.status === "interrupted" && (
                                <p className="inline-ai-notice">
                                    回答已中断，展开后可继续。
                                </p>
                            )}
                        </div>
                        {shown.sources.length > 0 && (
                            <section
                                className="inline-ai-sources"
                                aria-label="参考来源"
                            >
                                <h2 className="inline-ai-sources-title">
                                    来源
                                </h2>
                                <ul>
                                    {shown.sources.map((source) => (
                                        <li
                                            key={source.type === "document"
                                                ? `document:${source.documentId}`
                                                : `web:${source.url}`}
                                        >
                                            {source.type === "document"
                                                ? (
                                                    <Button
                                                        type="button"
                                                        variant="content"
                                                        className="inline-ai-source"
                                                        onClick={() =>
                                                            onOpenDocument(
                                                                source.documentId,
                                                            )}
                                                    >
                                                        <span className="inline-ai-source-kind">
                                                            笔记
                                                        </span>
                                                        <span className="inline-ai-source-title">
                                                            {source.title}
                                                        </span>
                                                    </Button>
                                                )
                                                : (
                                                    <Button
                                                        variant="content"
                                                        className="inline-ai-source"
                                                        render={
                                                            <a
                                                                href={source.url}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                            />
                                                        }
                                                    >
                                                        <span className="inline-ai-source-kind">
                                                            网页
                                                        </span>
                                                        <span className="inline-ai-source-title">
                                                            {source.title ||
                                                                source.url}
                                                        </span>
                                                        <ExternalLink
                                                            size="1em"
                                                            className="icon-sm"
                                                        />
                                                    </Button>
                                                )}
                                        </li>
                                    ))}
                                </ul>
                            </section>
                        )}
                    </div>
                </div>
            </div>
            <footer className="inline-ai-footer">
                <div className="inline-ai-actions">
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={copyState === "copied"
                            ? "inline-ai-action is-copied"
                            : copyState === "failed"
                            ? "inline-ai-action is-failed"
                            : "inline-ai-action"}
                        disabled={!canCopy}
                        onClick={() => void handleCopyAnswer()}
                    >
                        {copyState === "copied"
                            ? <Check size="1em" className="icon-sm" />
                            : <Copy size="1em" className="icon-sm" />}
                        {copyState === "copied"
                            ? "已复制"
                            : copyState === "failed"
                            ? "复制失败"
                            : "复制"}
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="inline-ai-action"
                        disabled={!canSaveToNote}
                        onClick={() => setSaveNoteOpen(true)}
                    >
                        <FilePlus2 size="1em" className="icon-sm" />
                        存为笔记
                    </Button>
                </div>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    data-inline-ai-action="expand"
                    className="inline-ai-action inline-ai-expand"
                    disabled={!canExpand}
                    onPointerEnter={warmAskPageChunk}
                    onFocus={warmAskPageChunk}
                    onClick={() => void expand()}
                >
                    <Maximize2 size="1em" className="icon-sm" />
                    继续对话
                </Button>
            </footer>
            <SaveToNoteDialog
                open={saveNoteOpen && view !== null}
                onOpenChange={setSaveNoteOpen}
                content={shown.answer}
                sources={shown.sources}
                suggestedTitle={shown.question}
                onOpenDocument={onOpenDocument}
            />
        </section>
    );
}
