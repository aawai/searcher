import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    useCallback,
    useEffect,
    useEffectEvent,
    useMemo,
    useRef,
    useState,
} from "react";
import type { ConversationView } from "./useConversationView.ts";
import { usePageHost } from "../../app/page-host.tsx";
import type {
    AiConversationDto,
    AiMessageDto,
    AttachmentInput,
} from "./types.ts";
import { ConversationHeader } from "./ConversationHeader.tsx";
import { generationAnnouncement, projectGeneration } from "./generation-overlay.ts";
import { chatProgress } from "./useChatTasks.ts";
import { uncertainOutcome, UncertainMessages } from "./GenerationStatus.tsx";
import { ASK_SHARED_TARGET } from "./shared-target.ts";
import type { SearcherComposerProps } from "./SearcherComposer.tsx";
import { SearcherThread } from "./SearcherThread.tsx";
import {
    type ComposerDraftCommand,
    SearcherAssistantRuntimeProvider,
} from "./assistant-runtime.tsx";
import {
    getActiveBranchMessages,
    resolveLeafForSibling,
} from "./tree-utils.ts";
import {
    buildConversationMapTurns,
    CONVERSATION_MAP_MIN_TURNS,
} from "./conversation-map.ts";
import {
    matchesShortcut,
    type ShortcutPlatform,
    SHORTCUTS,
} from "../shortcuts/shortcut-catalog.ts";

interface ConversationWorkspaceProps extends SearcherComposerProps {
    conversation: AiConversationDto | null;
    handoffConversationId?: string | null;
    allMessages: AiMessageDto[];
    view?: ConversationView;
    opening?: React.ReactNode;
    navigation?: React.ReactNode;
    imageOnlyActions?: React.ReactNode;
    isStreaming: boolean;
    modelsLoaded?: boolean;
    draftCommand: ComposerDraftCommand;
    draftKey: number;
    onDraftChange: (text: string) => void;
    onSend: (text: string, attachments?: AttachmentInput[]) => Promise<boolean>;
    onStop: () => void;
    onRegenerate: (messageId: string) => Promise<void>;
    onEditAndResend: (messageId: string, newContent: string) => Promise<void>;
    sidebarCollapsed?: boolean;
    hideDesktopSidebarToggle?: boolean;
    hideDrawerToggle?: boolean;
    fullScreen?: boolean;
    onExpandSidebar?: () => void;
    onNewConversation?: () => void;
    onOpenDrawer: () => void;
    onRenameConversation: (newTitle: string) => Promise<void>;
    onDeleteConversation: () => Promise<void>;
    onToggleHistory: (enabled: boolean) => Promise<void>;
    onSaveSystemInstruction: (instruction: string | null) => Promise<void>;
    onSelectLeafMessage: (leafId: string) => Promise<void>;
    isNewConversationTemporary?: boolean;
    newConversationInstruction?: string | null;
    platform?: ShortcutPlatform;
    windowToolbar?: HTMLElement | null;
    mergeIntoTitlebar?: boolean;
    /** Reports how many attachments the composer holds but has not sent. */
    onAttachmentCountChange?: (count: number) => void;
}

export function ConversationWorkspace({
    conversation,
    handoffConversationId = conversation?.id ?? null,
    allMessages,
    view,
    opening,
    navigation,
    isStreaming,
    modelsLoaded = true,
    onSend,
    draftCommand,
    draftKey,
    onDraftChange,
    onStop,
    onRegenerate,
    onEditAndResend,
    sidebarCollapsed = false,
    hideDesktopSidebarToggle = false,
    hideDrawerToggle = false,
    fullScreen = false,
    onExpandSidebar,
    onNewConversation,
    onOpenDrawer,
    onRenameConversation,
    onDeleteConversation,
    onToggleHistory,
    onSaveSystemInstruction,
    onSelectLeafMessage,
    isNewConversationTemporary = false,
    newConversationInstruction = null,
    platform,
    windowToolbar = null,
    mergeIntoTitlebar,
    onAttachmentCountChange,
    ...composerProps
}: ConversationWorkspaceProps) {
    const host = usePageHost();
    const { active } = host;
    const [searchOpen, setSearchOpen] = useState(false);
    const [searchFocusKey, setSearchFocusKey] = useState(0);
    const [activeTurnId, setActiveTurnId] = useState<string | null>(null);
    const scrollTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
    const highlighted = useRef<HTMLElement | null>(null);

    const viewRef = useCommittedRef(view);
    const activeLeafMessageId = view
        ? view.leaf
        : conversation?.activeLeafMessageId;
    const openSearch = useCallback(() => {
        if (viewRef.current?.segmented)
            void viewRef.current.refresh({ full: true });
        setSearchOpen(true);
        setSearchFocusKey((k) => k + 1);
    }, []);

    const clearScrollTimers = useCallback(() => {
        for (const timer of scrollTimersRef.current) {
            globalThis.clearTimeout(timer);
        }
        scrollTimersRef.current = [];
        highlighted.current?.classList.remove("is-search-target");
        highlighted.current = null;
    }, []);
    useEffect(() => clearScrollTimers, [clearScrollTimers]);

    const branchMessages = useMemo(
        () =>
            view?.branch ??
            getActiveBranchMessages(allMessages, activeLeafMessageId),
        [view?.branch, allMessages, activeLeafMessageId],
    );
    const mapTurns = useMemo(
        () => buildConversationMapTurns(branchMessages, allMessages),
        [branchMessages, allMessages],
    );

    useEffect(() => {
        if (mapTurns.length < CONVERSATION_MAP_MIN_TURNS) {
            setActiveTurnId(null);
            return;
        }
        setActiveTurnId((prev) =>
            prev && mapTurns.some((t) => t.userMessageId === prev)
                ? prev
                : (mapTurns[mapTurns.length - 1]?.userMessageId ?? null),
        );
    }, [conversation?.id, mapTurns]);

    const scrollToMessage = useCallback(
        (
            msgId: string,
            options: { block: ScrollLogicalPosition; selectBranch: boolean; image?: boolean },
        ) => {
            if (options.selectBranch) {
                void onSelectLeafMessage(
                    resolveLeafForSibling(allMessages, msgId),
                );
            } else {
                setActiveTurnId(msgId);
            }
            clearScrollTimers();

            const escapedId =
                typeof CSS !== "undefined" && typeof CSS.escape === "function"
                    ? CSS.escape(msgId)
                    : msgId.replace(/"/g, '\\"');
            const scrollToTarget = (attempt: number) => {
                const viewport = viewRef.current?.viewport.current;
                const el = (viewport ?? document).querySelector<HTMLElement>(
                    `[data-message-id="${escapedId}"]` + (options.image ? " .image-message-grid" : ""),
                );
                if (el) {
                    if (options.image && viewport) {
                        const grid = el.getBoundingClientRect();
                        const bounds = viewport.getBoundingClientRect();
                        const inset = Math.max(0, (bounds.height - grid.height) / 2);
                        viewport.scrollTop += grid.top - bounds.top - inset;
                        return;
                    }
                    const reducedMotion = globalThis.matchMedia?.(
                        "(prefers-reduced-motion: reduce)",
                    ).matches;
                    el.scrollIntoView({
                        behavior: reducedMotion ? "auto" : "smooth",
                        block: options.block,
                    });
                    highlighted.current = el;
                    el.classList.add("is-search-target");
                    scrollTimersRef.current.push(
                        globalThis.setTimeout(() => {
                            el.classList.remove("is-search-target");
                            highlighted.current = null;
                        }, 1800),
                    );
                    return;
                }
                if (attempt < 6) {
                    scrollTimersRef.current.push(
                        globalThis.setTimeout(
                            () => scrollToTarget(attempt + 1),
                            80,
                        ),
                    );
                }
            };
            scrollTimersRef.current.push(
                globalThis.setTimeout(
                    () => scrollToTarget(0),
                    options.selectBranch ? 80 : 0,
                ),
            );
        },
        [allMessages, clearScrollTimers, onSelectLeafMessage],
    );

    const scroll = useEffectEvent(scrollToMessage);
    useEffect(() => {
        if (view?.focus && !view.focus.restore)
            scroll(view.focus.messageId, {
                block: view.focus.block,
                image: view.focus.image,
                selectBranch: false,
            });
        return clearScrollTimers;
    }, [view?.focus, clearScrollTimers]);
    const handleSelectMapTurn = useCallback(
        (userMessageId: string) => {
            if (viewRef.current) {
                viewRef.current.locate(userMessageId);
                return;
            }
            scrollToMessage(userMessageId, {
                block: "start",
                selectBranch: false,
            });
        },
        [scrollToMessage],
    );
    const latest = view?.reading.next ? branchMessages.at(-1)?.id : undefined;
    const { session } = composerProps;
    const task = session?.chatTask;
    const local = session?.streaming && (!session.localTaskId || session.localTaskId === task?.taskId);
    const projection = useMemo(() => view ? projectGeneration({
        all: allMessages, reading: view.reading, leaf: view.leaf,
        active: conversation?.activeLeafMessageId ?? null,
        side: view.side?.id, local, progress: task && chatProgress(task),
    }) : undefined, [view?.reading, view?.leaf, allMessages, conversation?.activeLeafMessageId, view?.side?.id, local, task]);
    const uncertain = useMemo(() => {
        let ids: Set<string> | undefined;
        for (const item of session?.tasks.tasks ?? []) {
            if (item.conversationId !== conversation?.id || item.kind !== "chat" || !uncertainOutcome(item)) continue;
            const id = chatProgress(item)?.meta?.assistantMessageId ?? item.resultId;
            if (id) (ids ??= new Set()).add(id);
        }
        return ids;
    }, [session?.tasks.tasks, conversation?.id]);
    const messageStatus = generationAnnouncement(branchMessages, view?.reading, projection);
    const activeModel = composerProps.models.find(
        (m) => m.id === composerProps.selectedModelId,
    );

    // Keyboard shortcut for conversation search (Cmd/Ctrl + F)
    useEffect(() => {
        if (!active) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            if (matchesShortcut(e, SHORTCUTS.askFind.binding)) {
                e.preventDefault();
                openSearch();
            }
        };
        globalThis.addEventListener("keydown", handleKeyDown);
        return () => globalThis.removeEventListener("keydown", handleKeyDown);
    }, [active, openSearch]);

    return (
        <UncertainMessages.Provider value={uncertain}>
        <SearcherAssistantRuntimeProvider
            isRunning={isStreaming}
            draftCommand={draftCommand}
            draftKey={draftKey}
            onDraftChange={onDraftChange}
            onAttachmentCountChange={onAttachmentCountChange}
            messages={projection?.messages ?? allMessages}
            activeLeafMessageId={projection?.head ?? activeLeafMessageId}
            supportsVision={composerProps.supportsVision ?? activeModel?.supportsVision ?? false}
            onNewMessage={onSend}
            onEditMessage={onEditAndResend}
            onReloadMessage={onRegenerate}
            onCancel={() => {
                onStop();
                return Promise.resolve();
            }}
            onBranchChange={(targetId) =>
                void onSelectLeafMessage(
                    resolveLeafForSibling(allMessages, targetId),
                )
            }
        >
            <section
                className="ask-workspace relative flex h-full min-w-0 flex-1 flex-col"
                aria-label="对话工作区"
                data-shared-target={ASK_SHARED_TARGET}
            >
                <ConversationHeader
                    conversation={conversation}
                    messages={branchMessages}
                    exportLeafId={activeLeafMessageId}
                    mapTurns={mapTurns}
                    activeTurnId={activeTurnId}
                    onSelectTurn={handleSelectMapTurn}
                    sidebarCollapsed={sidebarCollapsed}
                    hideDesktopSidebarToggle={hideDesktopSidebarToggle}
                    hideDrawerToggle={hideDrawerToggle}
                    fullScreen={fullScreen}
                    onExpandSidebar={onExpandSidebar}
                    onNewConversation={onNewConversation}
                    onOpenDrawer={onOpenDrawer}
                    onRename={onRenameConversation}
                    onDelete={onDeleteConversation}
                    onToggleHistory={!conversation && (session?.choice.saving || session?.adoptingImage) ? undefined : onToggleHistory}
                    onMove={conversation && composerProps.session?.can("spaces", "write") && !isStreaming
                        ? () => composerProps.session?.move(conversation) : undefined}
                    onOpenSpace={composerProps.session?.space
                        ? () => composerProps.session?.setHome(composerProps.session.space!.id) : undefined}
                    onSaveSystemInstruction={onSaveSystemInstruction}
                    onOpenSearch={openSearch}
                    searchOpen={searchOpen}
                    searchFocusKey={searchFocusKey}
                    onSearchOpenChange={setSearchOpen}
                    searchMessages={allMessages}
                    searchStatus={view?.segmented
                        ? view.loading ? "正在加载完整对话…" : "未加载完整对话，请重新打开搜索"
                        : undefined}
                    onSelectSearchMessage={(msgId) =>
                        view
                            ? view.locate(msgId)
                            : scrollToMessage(msgId, {
                                  block: "center",
                                  selectBranch: true,
                              })
                    }
                    isNewConversationTemporary={isNewConversationTemporary}
                    newConversationInstruction={newConversationInstruction}
                    platform={platform}
                    windowToolbar={windowToolbar}
                    mergeIntoTitlebar={
                        mergeIntoTitlebar ??
                        Boolean(host.inWindow && host.narrow && windowToolbar)
                    }
                />

                {opening ?? (
                    <>
                        {navigation}
                        <SearcherThread
                            viewport={view?.viewport}
                            onJumpToLatest={view && latest ? () => view.locate(latest, "end") : undefined}
                            {...composerProps}
                            draftKey={draftKey}
                            conversationId={conversation?.id ?? null}
                            handoffConversationId={handoffConversationId}
                            mapTurns={mapTurns}
                            activeTurnId={activeTurnId}
                            onActiveTurnChange={setActiveTurnId}
                            onSelectTurn={handleSelectMapTurn}
                            isStreaming={isStreaming}
                            isAwaitingMeta={
                                isStreaming && messageStatus !== "streaming"
                            }
                            terminalMessageStatus={messageStatus}
                            modelsLoaded={modelsLoaded}
                        />
                    </>
                )}
            </section>
        </SearcherAssistantRuntimeProvider>
        </UncertainMessages.Provider>
    );
}
