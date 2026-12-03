import { useEffect, useMemo, useRef, useState } from "react";
import { usePageHost } from "../../app/page-host.tsx";
import type { AiModelDto } from "../../../../src/features/ai/types.ts";
import type { ModelOption } from "../../components/searcher/ModelSelector.tsx";
import type {
    AiCapabilitiesDto,
    AiConversationDto,
    AiMessageDto,
    AttachmentInput,
    GenerationConfig,
    ToolsConfig,
} from "./types.ts";
import { ConversationHeader } from "./ConversationHeader.tsx";
import { ASK_SHARED_TARGET } from "./shared-target.ts";
import { SearcherThread } from "./SearcherThread.tsx";
import {
    type ComposerDraftCommand,
    SearcherAssistantRuntimeProvider,
} from "./assistant-runtime.tsx";
import {
    getActiveBranchMessages,
    resolveLeafForSibling,
} from "./tree-utils.ts";
import { ConversationSearchDialog } from "./ConversationSearchDialog.tsx";
import {
    matchesShortcut,
    type ShortcutPlatform,
    SHORTCUTS,
} from "../shortcuts/shortcut-catalog.ts";

interface ConversationWorkspaceProps {
    conversation: AiConversationDto | null;
    allMessages: AiMessageDto[];
    isStreaming: boolean;
    models: AiModelDto[];
    modelsLoaded?: boolean;
    modelOptions: ModelOption[];
    selectedModelId: string | null;
    onSelectModel: (id: string) => void;
    generationConfig: GenerationConfig;
    onChangeGenerationConfig: (cfg: GenerationConfig) => void;
    onSaveDefaultGenerationConfig: (cfg: GenerationConfig) => Promise<void>;
    onResetDefaultGenerationConfig: () => Promise<void>;
    isDefaultGenerationConfig: boolean;
    toolsConfig: ToolsConfig;
    onChangeToolsConfig: (cfg: ToolsConfig) => void;
    capabilities: AiCapabilitiesDto | null;
    draftCommand: ComposerDraftCommand;
    draftKey: number;
    onDraftChange: (text: string) => void;
    onSend: (text: string, attachments?: AttachmentInput[]) => Promise<boolean>;
    onStop: () => void;
    onRegenerate: (messageId: string) => Promise<void>;
    onEditAndResend: (messageId: string, newContent: string) => Promise<void>;
    sidebarCollapsed?: boolean;
    onExpandSidebar?: () => void;
    onOpenDrawer: () => void;
    onRenameConversation: (newTitle: string) => Promise<void>;
    onDeleteConversation: () => Promise<void>;
    onToggleHistory: (enabled: boolean) => Promise<void>;
    onSaveSystemInstruction: (instruction: string | null) => Promise<void>;
    onSelectLeafMessage: (leafId: string) => Promise<void>;
    isNewConversationTemporary?: boolean;
    newConversationInstruction?: string | null;
    platform?: ShortcutPlatform;
    /** Reports how many attachments the composer holds but has not sent. */
    onAttachmentCountChange?: (count: number) => void;
}

export function ConversationWorkspace({
    conversation,
    allMessages,
    isStreaming,
    models,
    modelsLoaded = true,
    modelOptions,
    selectedModelId,
    onSelectModel,
    generationConfig,
    onChangeGenerationConfig,
    onSaveDefaultGenerationConfig,
    onResetDefaultGenerationConfig,
    isDefaultGenerationConfig,
    toolsConfig,
    onChangeToolsConfig,
    capabilities,
    onSend,
    draftCommand,
    draftKey,
    onDraftChange,
    onStop,
    onRegenerate,
    onEditAndResend,
    sidebarCollapsed = false,
    onExpandSidebar,
    onOpenDrawer,
    onRenameConversation,
    onDeleteConversation,
    onToggleHistory,
    onSaveSystemInstruction,
    onSelectLeafMessage,
    isNewConversationTemporary = false,
    newConversationInstruction = null,
    platform,
    onAttachmentCountChange,
}: ConversationWorkspaceProps) {
    const { active } = usePageHost();
    const [searchOpen, setSearchOpen] = useState(false);
    const scrollTimersRef = useRef<number[]>([]);

    useEffect(() => {
        return () => {
            for (const timer of scrollTimersRef.current) {
                globalThis.clearTimeout(timer);
            }
            scrollTimersRef.current = [];
        };
    }, []);

    // Compute the active branch from the active leaf ID or latest messages
    const branchMessages = useMemo(() => {
        return getActiveBranchMessages(
            allMessages,
            conversation?.activeLeafMessageId,
        );
    }, [allMessages, conversation?.activeLeafMessageId]);
    const latestAssistantMessage = branchMessages.findLast((message) =>
        message.role === "assistant"
    );

    const activeModel = models.find((m) => m.id === selectedModelId);

    // Keyboard shortcut for conversation search (Cmd/Ctrl + F)
    useEffect(() => {
        if (!active) return;
        function handleKeyDown(e: KeyboardEvent) {
            if (matchesShortcut(e, SHORTCUTS.askFind.binding)) {
                e.preventDefault();
                setSearchOpen(true);
            }
        }
        globalThis.addEventListener("keydown", handleKeyDown);
        return () => globalThis.removeEventListener("keydown", handleKeyDown);
    }, [active]);

    // Handle switching branch when user clicks branch pager
    function handleSwitchBranch(siblingId: string) {
        const nextLeafId = resolveLeafForSibling(allMessages, siblingId);
        void onSelectLeafMessage(nextLeafId);
    }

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
            onNewMessage={async (text, atts) => {
                return await onSend(text, atts);
            }}
            onEditMessage={async (messageId, text) => {
                await onEditAndResend(messageId, text);
            }}
            onReloadMessage={async (messageId) => {
                await onRegenerate(messageId);
            }}
            onCancel={() => {
                onStop();
                return Promise.resolve();
            }}
            onBranchChange={(targetId) => handleSwitchBranch(targetId)}
        >
            <section
                className="ask-workspace"
                aria-label="对话工作区"
                data-shared-target={ASK_SHARED_TARGET}
            >
                <ConversationHeader
                    conversation={conversation}
                    messages={branchMessages}
                    sidebarCollapsed={sidebarCollapsed}
                    onExpandSidebar={onExpandSidebar}
                    onOpenDrawer={onOpenDrawer}
                    onRename={onRenameConversation}
                    onDelete={onDeleteConversation}
                    onToggleHistory={onToggleHistory}
                    onSaveSystemInstruction={onSaveSystemInstruction}
                    onOpenSearch={() => setSearchOpen(true)}
                    isNewConversationTemporary={isNewConversationTemporary}
                    newConversationInstruction={newConversationInstruction}
                    platform={platform}
                />

                <SearcherThread
                    isStreaming={isStreaming}
                    isAwaitingMeta={isStreaming &&
                        latestAssistantMessage?.status !== "streaming"}
                    streamingTextLength={isStreaming &&
                            latestAssistantMessage?.status === "streaming"
                        ? latestAssistantMessage.content.length
                        : 0}
                    terminalMessageStatus={latestAssistantMessage?.status ??
                        null}
                    models={models}
                    modelsLoaded={modelsLoaded}
                    modelOptions={modelOptions}
                    selectedModelId={selectedModelId}
                    onSelectModel={onSelectModel}
                    generationConfig={generationConfig}
                    onChangeGenerationConfig={onChangeGenerationConfig}
                    onSaveDefaultGenerationConfig={onSaveDefaultGenerationConfig}
                    onResetDefaultGenerationConfig={onResetDefaultGenerationConfig}
                    isDefaultGenerationConfig={isDefaultGenerationConfig}
                    toolsConfig={toolsConfig}
                    onChangeToolsConfig={onChangeToolsConfig}
                    capabilities={capabilities}
                />

                <ConversationSearchDialog
                    open={searchOpen}
                    onOpenChange={setSearchOpen}
                    messages={allMessages}
                    platform={platform}
                    onSelectMessage={(msgId) => {
                        const targetLeaf = resolveLeafForSibling(
                            allMessages,
                            msgId,
                        );
                        void onSelectLeafMessage(targetLeaf);
                        for (const timer of scrollTimersRef.current) {
                            globalThis.clearTimeout(timer);
                        }
                        scrollTimersRef.current = [];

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
                                    block: "center",
                                });
                                el.classList.remove("is-search-target");
                                void el.offsetWidth;
                                el.classList.add("is-search-target");
                                const clearTimer = globalThis.setTimeout(() => {
                                    el.classList.remove("is-search-target");
                                }, 1800);
                                scrollTimersRef.current.push(clearTimer);
                                return;
                            }
                            if (attempt < 6) {
                                const retryTimer = globalThis.setTimeout(
                                    () => scrollToTarget(attempt + 1),
                                    80,
                                );
                                scrollTimersRef.current.push(retryTimer);
                            }
                        };
                        const initialTimer = globalThis.setTimeout(
                            () => scrollToTarget(0),
                            80,
                        );
                        scrollTimersRef.current.push(initialTimer);
                    }}
                />
            </section>
        </SearcherAssistantRuntimeProvider>
    );
}
