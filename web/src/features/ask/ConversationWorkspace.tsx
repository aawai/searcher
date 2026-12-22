import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePageHost } from "../../app/page-host.tsx";
import type {
    AiConversationDto,
    AiMessageDto,
    AttachmentInput,
} from "./types.ts";
import { ConversationHeader } from "./ConversationHeader.tsx";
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

    const openSearch = useCallback(() => {
        setSearchOpen(true);
        setSearchFocusKey((k) => k + 1);
    }, []);

    const clearScrollTimers = useCallback(() => {
        for (const timer of scrollTimersRef.current) {
            globalThis.clearTimeout(timer);
        }
        scrollTimersRef.current = [];
    }, []);
    useEffect(() => clearScrollTimers, [clearScrollTimers]);

    const branchMessages = useMemo(
        () =>
            getActiveBranchMessages(
                allMessages,
                conversation?.activeLeafMessageId,
            ),
        [allMessages, conversation?.activeLeafMessageId],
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
                : mapTurns[mapTurns.length - 1]?.userMessageId ?? null
        );
    }, [conversation?.id, mapTurns]);

    const scrollToMessage = useCallback(
        (
            msgId: string,
            options: { block: ScrollLogicalPosition; selectBranch: boolean },
        ) => {
            if (options.selectBranch) {
                void onSelectLeafMessage(
                    resolveLeafForSibling(allMessages, msgId),
                );
            } else {
                setActiveTurnId(msgId);
            }
            clearScrollTimers();

            const escapedId = typeof CSS !== "undefined" &&
                    typeof CSS.escape === "function"
                ? CSS.escape(msgId)
                : msgId.replace(/"/g, '\\"');
            const scrollToTarget = (attempt: number) => {
                const el = document.querySelector<HTMLElement>(
                    `[data-message-id="${escapedId}"]`,
                );
                if (el) {
                    const reducedMotion = globalThis.matchMedia?.(
                        "(prefers-reduced-motion: reduce)",
                    ).matches;
                    el.scrollIntoView({
                        behavior: reducedMotion ? "auto" : "smooth",
                        block: options.block,
                    });
                    el.classList.remove("is-search-target");
                    void el.offsetWidth;
                    el.classList.add("is-search-target");
                    scrollTimersRef.current.push(
                        globalThis.setTimeout(() => {
                            el.classList.remove("is-search-target");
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

    const handleSelectMapTurn = useCallback(
        (userMessageId: string) => {
            scrollToMessage(userMessageId, {
                block: "start",
                selectBranch: false,
            });
        },
        [scrollToMessage],
    );
    const latestAssistantMessage = branchMessages.findLast((message) =>
        message.role === "assistant"
    );
    const activeModel = composerProps.models.find((m) =>
        m.id === composerProps.selectedModelId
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
        <SearcherAssistantRuntimeProvider
            isRunning={isStreaming}
            draftCommand={draftCommand}
            draftKey={draftKey}
            onDraftChange={onDraftChange}
            onAttachmentCountChange={onAttachmentCountChange}
            messages={allMessages}
            activeLeafMessageId={conversation?.activeLeafMessageId}
            supportsVision={activeModel?.supportsVision ?? false}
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
                )}
        >
            <section
                className="ask-workspace relative flex h-full min-w-0 flex-1 flex-col"
                aria-label="对话工作区"
                data-shared-target={ASK_SHARED_TARGET}
            >
                <ConversationHeader
                    conversation={conversation}
                    messages={branchMessages}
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
                    onToggleHistory={onToggleHistory}
                    onSaveSystemInstruction={onSaveSystemInstruction}
                    onOpenSearch={openSearch}
                    searchOpen={searchOpen}
                    searchFocusKey={searchFocusKey}
                    onSearchOpenChange={setSearchOpen}
                    searchMessages={allMessages}
                    onSelectSearchMessage={(msgId) =>
                        scrollToMessage(msgId, {
                            block: "center",
                            selectBranch: true,
                        })}
                    isNewConversationTemporary={isNewConversationTemporary}
                    newConversationInstruction={newConversationInstruction}
                    platform={platform}
                    windowToolbar={windowToolbar}
                    mergeIntoTitlebar={mergeIntoTitlebar ??
                        Boolean(
                            host.inWindow && host.narrow && windowToolbar,
                        )}
                />

                <SearcherThread
                    {...composerProps}
                    draftKey={draftKey}
                    conversationId={conversation?.id ?? null}
                    handoffConversationId={handoffConversationId}
                    mapTurns={mapTurns}
                    activeTurnId={activeTurnId}
                    onActiveTurnChange={setActiveTurnId}
                    onSelectTurn={handleSelectMapTurn}
                    isStreaming={isStreaming}
                    isAwaitingMeta={isStreaming &&
                        latestAssistantMessage?.status !== "streaming"}
                    streamingTextLength={isStreaming &&
                            latestAssistantMessage?.status === "streaming"
                        ? latestAssistantMessage.content.length
                        : 0}
                    terminalMessageStatus={latestAssistantMessage?.status ??
                        null}
                    modelsLoaded={modelsLoaded}
                />
            </section>
        </SearcherAssistantRuntimeProvider>
    );
}
