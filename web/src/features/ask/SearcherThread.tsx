import { ResearchProgress } from "./ResearchPanel.tsx";
import { SessionResearch } from "./AskComposerTools.tsx";
import { ThreadPrimitive, useAuiState } from "@assistant-ui/react";
import { useReadingAnchor } from "./useReadingAnchor.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown } from "lucide-react";
import { usePageHost } from "../../app/page-host.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Illustration } from "../../components/illustrations/Illustration.tsx";
import type { AiMessageDto } from "@shared/ai/types.ts";
import { isTaskActive } from "@shared/ai/tasks.ts";
import { SearcherUserMessage } from "./SearcherUserMessage.tsx";
import { SearcherAssistantMessage } from "./SearcherAssistantMessage.tsx";
import {
    SearcherComposer,
    type SearcherComposerProps,
} from "./SearcherComposer.tsx";
import { routes } from "../../app/routes.ts";
import { shouldUseVisualViewportHeight } from "./ask-ui-helpers.ts";
import { ASK_HANDOFF_BODY_NAME } from "./shared-target.ts";
import { ConversationMapRail } from "./ConversationMap.tsx";
import {
    CONVERSATION_MAP_MIN_TURNS,
    type ConversationMapTurn,
    resolveActiveTurnId,
} from "./conversation-map.ts";

export interface SearcherThreadProps extends SearcherComposerProps {
    conversationId?: string | null;
    handoffConversationId?: string | null;
    mapTurns?: readonly ConversationMapTurn[];
    activeTurnId?: string | null;
    onActiveTurnChange?: (userMessageId: string | null) => void;
    onSelectTurn?: (userMessageId: string) => void;
    isStreaming: boolean;
    isAwaitingMeta?: boolean;
    terminalMessageStatus: AiMessageDto["status"] | null;
    viewport?: React.RefObject<HTMLDivElement | null>;
    onJumpToLatest?: () => void;
    modelsLoaded?: boolean;
    imageOnlyActions?: React.ReactNode;
}

function ConnectingIndicator({ empty = false }: { empty?: boolean }) {
    return (
        <div
            className={`ask-thinking-indicator inline-flex items-center gap-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]${
                empty ? " ask-thinking-indicator--empty mb-2 px-2" : ""
            }`}
            aria-hidden={empty ? "true" : undefined}
        >
            <span
                className="ask-thinking-indicator__pulse h-[7px] w-[7px] shrink-0 rounded-[var(--radius-pill)] bg-[var(--muted)]"
                aria-hidden="true"
            />
            <span>连接中…</span>
        </div>
    );
}

const THREAD_MESSAGE_COMPONENTS = {
    UserMessage: SearcherUserMessage,
    AssistantMessage: SearcherAssistantMessage,
} as const;

const EMPTY_TURNS: readonly ConversationMapTurn[] = [];

export function SearcherThread({
    conversationId = null,
    handoffConversationId = null,
    mapTurns = EMPTY_TURNS,
    activeTurnId = null,
    onActiveTurnChange,
    onSelectTurn,
    onJumpToLatest,
    isStreaming,
    isAwaitingMeta = false,
    terminalMessageStatus,
    viewport,
    modelsLoaded = true,
    imageOnlyActions,
    ...composerProps
}: SearcherThreadProps) {
    const { Link, inWindow } = usePageHost();
    const threadRef = useRef<HTMLDivElement>(null);
    const localViewport = useRef<HTMLDivElement>(null);
    const viewportRef = viewport ?? localViewport;
    const messagesInnerRef = useRef<HTMLDivElement>(null);
    const prevConversationIdRef = useRef<string | null>(conversationId);
    const prevAwaitingMetaRef = useRef(isAwaitingMeta);
    const mapSyncLockUntilRef = useRef(0);
    const lastActiveTurnIdRef = useRef<string | null>(activeTurnId);
    useLayoutEffect(() => {
        lastActiveTurnIdRef.current = activeTurnId;
    }, [activeTurnId, conversationId]);
    const [liveAnnouncement, setLiveAnnouncement] = useState("");
    const wasStreamingRef = useRef(false);
    const otherTask = !!composerProps.session?.researchTask || composerProps.session?.tasks.tasks.some(task =>
        task.conversationId === conversationId && (task.kind === "image-generation" || task.kind === "image-editing") &&
        isTaskActive(task.status));
    const empty = useAuiState(({ thread }) => thread.messages.length === 0);
    useReadingAnchor(viewportRef, messagesInnerRef, conversationId, empty);
    useEffect(() => {
        const viewport = globalThis.visualViewport;
        const thread = threadRef.current;
        if (!viewport || !thread) return;
        let frame = 0;
        const update = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                if (
                    !shouldUseVisualViewportHeight({
                        inWindow,
                        viewportHeight: viewport.height,
                        innerHeight: globalThis.innerHeight,
                    })
                ) {
                    thread.style.maxHeight = "";
                    return;
                }
                const available =
                    viewport.height +
                    viewport.offsetTop -
                    thread.getBoundingClientRect().top;
                thread.style.maxHeight = Math.max(0, available) + "px";
            });
        };
        viewport.addEventListener("resize", update);
        viewport.addEventListener("scroll", update);
        globalThis.addEventListener("resize", update);
        update();
        return () => {
            cancelAnimationFrame(frame);
            thread.style.maxHeight = "";
            viewport.removeEventListener("resize", update);
            viewport.removeEventListener("scroll", update);
            globalThis.removeEventListener("resize", update);
        };
    }, [inWindow]);
    useEffect(() => {
        if (!isStreaming && (otherTask || prevConversationIdRef.current !== conversationId)) {
            wasStreamingRef.current = false;
            setLiveAnnouncement("");
            return;
        }
        if (isStreaming) {
            wasStreamingRef.current = true;
            setLiveAnnouncement(isAwaitingMeta ? "正在连接。" : "正在生成回答。");
            return;
        }
        if (!wasStreamingRef.current) return;
        wasStreamingRef.current = false;
        setLiveAnnouncement(
            terminalMessageStatus === "failed"
                ? "回答生成失败，错误详情见当前消息。"
                : terminalMessageStatus === "interrupted"
                  ? "回答已中断，详情见当前消息。"
                  : terminalMessageStatus === "complete"
                    ? "回答生成完成。"
                    : "回答生成已结束。",
        );
    }, [conversationId, otherTask, isStreaming, isAwaitingMeta, terminalMessageStatus]);

    useEffect(() => {
        const prevId = prevConversationIdRef.current;
        prevConversationIdRef.current = conversationId;
        if (
            !prevId ||
            !conversationId ||
            prevId === conversationId ||
            isStreaming
        ) {
            return;
        }
        const frame = requestAnimationFrame(() => {
            const viewport = viewportRef.current;
            if (!viewport) return;
            viewport.scrollTo({
                top: viewport.scrollHeight,
                behavior: "instant",
            });
        });
        return () => cancelAnimationFrame(frame);
    }, [conversationId, isStreaming, viewportRef]);

    useEffect(() => {
        const wasAwaiting = prevAwaitingMetaRef.current;
        prevAwaitingMetaRef.current = isAwaitingMeta;
        if (wasAwaiting || !isAwaitingMeta) return;
        const viewport = viewportRef.current;
        if (!viewport) return;
        const distanceFromBottom =
            viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
        if (distanceFromBottom <= 80) return;
        viewport.scrollTo({
            top: viewport.scrollHeight,
            behavior: "instant",
        });
    }, [isAwaitingMeta, viewportRef]);

    const hasConversationMap = mapTurns.length >= CONVERSATION_MAP_MIN_TURNS;

    const handleSelectMapTurn = useCallback(
        (userMessageId: string) => {
            mapSyncLockUntilRef.current = Date.now() + 450;
            onSelectTurn?.(userMessageId);
        },
        [onSelectTurn],
    );

    useEffect(() => {
        if (!hasConversationMap || !onActiveTurnChange) return;
        const viewport = viewportRef.current;
        if (!viewport) return;

        const turnIds = new Set(mapTurns.map((t) => t.userMessageId));
        const topInContentCache = new Map<string, number>();

        const computeAndReportActive = () => {
            if (Date.now() < mapSyncLockUntilRef.current) return;
            const scrollTop = viewport.scrollTop;
            const positions: { id: string; top: number }[] = [];
            for (const [id, top] of topInContentCache)
                positions.push({ id, top: top - scrollTop });
            const nextActive = resolveActiveTurnId(positions, 80);
            if (nextActive && nextActive !== lastActiveTurnIdRef.current) {
                lastActiveTurnIdRef.current = nextActive;
                onActiveTurnChange(nextActive);
            }
        };

        const refreshPositions = () => {
            const viewportTop = viewport.getBoundingClientRect().top;
            const scrollTop = viewport.scrollTop;
            topInContentCache.clear();
            for (const el of viewport.querySelectorAll<HTMLElement>(
                "[data-message-id]",
            )) {
                const id = el.dataset.messageId;
                if (!id || !turnIds.has(id)) continue;
                topInContentCache.set(
                    id,
                    el.getBoundingClientRect().top - viewportTop + scrollTop,
                );
            }
            computeAndReportActive();
        };

        let scrollFrame = 0;
        const handleScroll = () => {
            cancelAnimationFrame(scrollFrame);
            scrollFrame = requestAnimationFrame(() => {
                if (!topInContentCache.size) {
                    refreshPositions();
                    return;
                }
                computeAndReportActive();
            });
        };

        let layoutFrame = 0;
        const handleLayoutChange = () => {
            cancelAnimationFrame(layoutFrame);
            layoutFrame = requestAnimationFrame(refreshPositions);
        };

        viewport.addEventListener("scroll", handleScroll, { passive: true });
        let observer: ResizeObserver | null = null;
        if (typeof ResizeObserver !== "undefined") {
            observer = new ResizeObserver(handleLayoutChange);
            observer.observe(viewport);
            if (messagesInnerRef.current) {
                observer.observe(messagesInnerRef.current);
            }
        }
        refreshPositions();

        return () => {
            cancelAnimationFrame(scrollFrame);
            cancelAnimationFrame(layoutFrame);
            viewport.removeEventListener("scroll", handleScroll);
            observer?.disconnect();
        };
    }, [hasConversationMap, mapTurns, onActiveTurnChange, viewportRef]);

    const hasModels = composerProps.models.length > 0;
    const { session } = composerProps;
    const canReadResearch = session?.conversation?.historyEnabled && session.can("research", "read");
    const research = canReadResearch && session.researchTask && !session.view.side ? (
        <ResearchProgress key={session.researchTask.taskId} taskId={session.researchTask.taskId} onDetails={session.setResearchId} />
    ) : null;
    const jumpToLatest = (
        <Button
            variant="outline"
            className="ask-jump-latest"
            data-ask-action="jump-latest"
            data-streaming={isStreaming ? "true" : undefined}
            onClick={onJumpToLatest}
            aria-label="跳到最新内容"
        >
            {isStreaming && (
                <span
                    className="ask-jump-latest__pulse h-1.5 w-1.5 shrink-0 rounded-[var(--radius-pill)] bg-[var(--accent)]"
                    aria-hidden="true"
                />
            )}
            <ArrowDown size="1em" className="icon-sm" />
            <span>{isStreaming ? "生成中" : "跳到最新"}</span>
        </Button>
    );

    return (
        <ThreadPrimitive.Root
            ref={threadRef}
            className="ask-thread relative flex min-h-0 flex-1 flex-col overflow-hidden"
            data-has-map={hasConversationMap ? "true" : undefined}
        >
            <div
                className="sr-only ask-thread__live-status"
                role="status"
                aria-live="polite"
                aria-atomic="true"
            >
                {liveAnnouncement}
            </div>
            {/* Populated state: assistant-ui Viewport & Messages */}
            <ThreadPrimitive.If empty={false}>
                <ThreadPrimitive.Viewport
                    ref={viewportRef}
                    data-ask-region="messages"
                    className="ask-thread__viewport relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
                    turnAnchor="top"
                    topAnchorMessageClamp={{
                        tallerThan: "10em",
                        visibleHeight: "6em",
                    }}
                    scrollToBottomOnInitialize
                >
                    <div
                        ref={messagesInnerRef}
                        className="ask-thread__messages-inner mx-auto flex flex-col gap-4"
                        data-shared-target={
                            handoffConversationId
                                ? ASK_HANDOFF_BODY_NAME
                                : undefined
                        }
                        data-handoff-conversation-id={
                            handoffConversationId ?? undefined
                        }
                    >
                        <ThreadPrimitive.Messages
                            components={THREAD_MESSAGE_COMPONENTS}
                        />
                        {isAwaitingMeta && (
                            <div
                                className="ask-assistant-msg-container mx-auto flex w-full min-w-0 flex-col gap-3"
                                aria-hidden="true"
                            >
                                <ConnectingIndicator />
                            </div>
                        )}
                    </div>
                </ThreadPrimitive.Viewport>

                {hasConversationMap && onSelectTurn && (
                    <ConversationMapRail
                        conversationId={conversationId}
                        turns={mapTurns}
                        activeTurnId={activeTurnId}
                        onSelectTurn={handleSelectMapTurn}
                    />
                )}
            </ThreadPrimitive.If>

            {canReadResearch && session.researchId && (
                <SessionResearch key={session.researchId} session={session} onClose={() => session.setResearchId(undefined)} />
            )}

            {/* One dock and one editor across the first message, including a
                queued image that binds an otherwise empty conversation. */}
            <div className={empty
                ? "ask-empty-layout flex h-full min-h-0 flex-col overflow-y-auto px-4 py-[var(--space-7)]"
                : "ask-thread__dock pointer-events-none relative shrink-0"}>
                {!empty && <>
                    {onJumpToLatest ? jumpToLatest : (
                        <ThreadPrimitive.ScrollToBottom asChild>
                            {jumpToLatest}
                        </ThreadPrimitive.ScrollToBottom>
                    )}
                    <div className="ask-thread__dock-gradient" />
                    {research}
                </>}
                <div className={empty
                    ? "ask-empty-centered-unit m-auto flex w-full shrink-0 flex-col items-center gap-5"
                    : "ask-thread__dock-inner pointer-events-auto relative"}>
                    <ThreadPrimitive.Empty>
                        <div className="ask-empty-hero flex flex-col items-center gap-3 text-center">
                            <Illustration
                                name="empty-ask"
                                size="sm"
                                className="ask-empty-hero__illustration"
                            />
                            {modelsLoaded && !hasModels && !imageOnlyActions && (
                                <h2 className="ask-empty-hero__title m-0 font-serif text-[length:var(--font-page-title-size)] leading-[var(--font-page-title-line-height)] font-semibold tracking-[-0.025em]">
                                    请先配置模型
                                </h2>
                            )}
                            {modelsLoaded && !hasModels && !imageOnlyActions && (
                                <Button
                                    variant="default"
                                    className="ask-empty-hero__cta mt-1"
                                    onClick={composerProps.session?.manageModels}
                                    render={composerProps.session?.manageModels ? undefined : <Link to={routes.settings("ai")} />}
                                >
                                    前往 AI 设置
                                </Button>
                            )}
                        </div>
                        {research}
                        {isAwaitingMeta && <ConnectingIndicator empty />}
                    </ThreadPrimitive.Empty>
                    <div className={empty ? "ask-empty-composer-wrap w-full" : "ask-dock-composer-wrap"}>
                        {imageOnlyActions ?? ((hasModels || modelsLoaded) && (
                            <SearcherComposer {...composerProps} layoutMode={empty ? "full" : "adaptive"} />
                        ))}
                    </div>
                </div>
            </div>
        </ThreadPrimitive.Root>
    );
}
