import { memo, useRef, useState } from "react";
import { visibleMessageText } from "@shared/ai/projection.ts";
import { readConversation } from "./useConversationView.ts";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";
import { createPortal } from "react-dom";
import {
    Bookmark,
    Clock,
    Download,
    FileCode,
    MoreHorizontal,
    PanelLeftOpen,
    Pencil,
    Search,
    SlidersHorizontal,
    SquarePen,
    Trash2,
} from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import type { AiConversationDto, AiMessageDto } from "./types.ts";
import { InlineRenameInput } from "../../components/searcher/InlineRenameInput.tsx";
import { SystemInstructionDialog } from "./SystemInstructionDialog.tsx";
import { ConversationMapHeaderButton } from "./ConversationMap.tsx";
import { ConversationInlineSearch } from "./ConversationInlineSearch.tsx";
import type { ConversationMapTurn } from "./conversation-map.ts";
import {
    formatShortcut,
    type ShortcutPlatform,
    SHORTCUTS,
} from "../shortcuts/shortcut-catalog.ts";

type ExportFormat = "markdown" | "json";

export async function prepareBranchExport(
    conversation: AiConversationDto,
    branch: readonly AiMessageDto[],
    leafId: string | null | undefined,
    format: ExportFormat,
) {
    const leaf = branch.at(-1);
    if (!leaf || (leafId && leaf.id !== leafId))
        throw new Error("找不到指定分支");
    // Snapshot the viewed path, not the persisted active leaf. A full read
    // may include other branches or a newer continuation from another tab.
    let loaded: Map<string, AiMessageDto> | undefined;
    if (branch.some((message) => message.unloaded)) {
        const data = await readConversation(conversation.id, undefined, true);
        if (data.conversation.id !== conversation.id ||
            data.conversation.userId !== conversation.userId)
            throw new Error("对话已变更");
        loaded = new Map(data.messages.map((message) => [message.id, message]));
    }
    const messages = branch.map((row, index) => {
        const message = loaded ? loaded.get(row.id) : row;
        if (!message || message.unloaded || message.conversationId !== conversation.id ||
            message.parentMessageId !== row.parentMessageId ||
            (message.parentMessageId && message.parentMessageId !== branch[index - 1]?.id))
            throw new Error("分支正文不完整");
        const { id, parentMessageId, role, createdAt, status } = message;
        return {
            id, parentMessageId, role, createdAt, status,
            content: visibleMessageText(message),
        };
    }).filter((message) => message.role !== "system");
    const { id, title, createdAt, updatedAt } = conversation;
    if (format === "markdown") {
        return `# ${title || "新对话"}\n\n` + messages.map((message) =>
            `### ${message.role === "user" ? "用户" : "AI"} (${new Date(message.createdAt).toLocaleString()})\n\n${message.content}\n\n---\n\n`
        ).join("");
    }
    return JSON.stringify({
        conversation: { id, title, createdAt, updatedAt, activeLeafMessageId: leaf.id },
        messages,
        exportedAt: new Date().toISOString(),
    }, null, 2);
}

interface ConversationHeaderProps {
    conversation: AiConversationDto | null;
    messages: AiMessageDto[];
    exportLeafId?: string | null;
    mapTurns?: readonly ConversationMapTurn[];
    activeTurnId?: string | null;
    onSelectTurn?: (userMessageId: string) => void;
    sidebarCollapsed?: boolean;
    hideDesktopSidebarToggle?: boolean;
    hideDrawerToggle?: boolean;
    fullScreen?: boolean;
    onExpandSidebar?: () => void;
    onNewConversation?: () => void;
    onOpenDrawer: () => void;
    onRename: (newTitle: string) => Promise<void>;
    onDelete: () => Promise<void>;
    onToggleHistory?: (enabled: boolean) => Promise<void>;
    onMove?: () => void;
    onOpenSpace?: () => void;
    onSaveSystemInstruction: (instruction: string | null) => Promise<void>;
    onOpenSearch: () => void;
    searchOpen?: boolean;
    searchFocusKey?: number;
    onSearchOpenChange?: (open: boolean) => void;
    searchMessages?: AiMessageDto[];
    searchStatus?: string;
    onSelectSearchMessage?: (messageId: string) => void;
    // New conversation draft options:
    isNewConversationTemporary?: boolean;
    newConversationInstruction?: string | null;
    platform?: ShortcutPlatform;
    windowToolbar?: HTMLElement | null;
    mergeIntoTitlebar?: boolean;
}

export function AskHeaderNavControls({
    sidebarCollapsed,
    hideDesktopSidebarToggle = false,
    hideDrawerToggle = false,
    onExpandSidebar,
    onOpenDrawer,
}: {
    sidebarCollapsed?: boolean;
    hideDesktopSidebarToggle?: boolean;
    hideDrawerToggle?: boolean;
    onExpandSidebar?: () => void;
    onNewConversation?: () => void;
    onOpenDrawer: () => void;
}) {
    return (
        <>
            {!hideDrawerToggle && (
                <Button
                    variant="ghost"
                    size="icon"
                    data-ask-action="history"
                    className="ask-header__drawer-toggle"
                    onClick={onOpenDrawer}
                    aria-label="打开历史对话"
                >
                    <ChromeIcon
                        name="panel-left-open"
                        fallback={PanelLeftOpen}
                        size="1em"
                        className="icon-md"
                        aria-hidden="true"
                    />
                </Button>
            )}

            {!hideDesktopSidebarToggle && sidebarCollapsed &&
                onExpandSidebar && (
                <Tooltip>
                    <TooltipTrigger
                        render={
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="ask-header__icon-btn ask-header__sidebar-expand"
                                onClick={onExpandSidebar}
                                aria-label="展开历史侧栏"
                            />
                        }
                    >
                        <ChromeIcon
                            name="panel-left-open"
                            fallback={PanelLeftOpen}
                            size="1em"
                            className="icon-md"
                            aria-hidden="true"
                        />
                    </TooltipTrigger>
                    <TooltipContent>展开侧栏</TooltipContent>
                </Tooltip>
            )}
        </>
    );
}

export const ConversationHeader = memo(function ConversationHeader({
    conversation,
    messages,
    exportLeafId = conversation?.activeLeafMessageId,
    mapTurns = [],
    activeTurnId = null,
    onSelectTurn,
    sidebarCollapsed = false,
    hideDesktopSidebarToggle = false,
    hideDrawerToggle = false,
    fullScreen = false,
    onExpandSidebar,
    onNewConversation,
    onOpenDrawer,
    onRename,
    onDelete,
    onToggleHistory,
    onMove,
    onOpenSpace,
    onSaveSystemInstruction,
    onOpenSearch,
    searchOpen = false,
    searchFocusKey = 0,
    onSearchOpenChange,
    searchMessages,
    searchStatus,
    onSelectSearchMessage,
    isNewConversationTemporary = false,
    newConversationInstruction = null,
    platform,
    windowToolbar = null,
    mergeIntoTitlebar = false,
}: ConversationHeaderProps) {
    const [editingTitle, setEditingTitle] = useState(false);
    const [instructionOpen, setInstructionOpen] = useState(false);
    const titleButtonRef = useRef<HTMLButtonElement>(null);
    const instructionChipRef = useRef<HTMLButtonElement>(null);
    const moreMenuTriggerRef = useRef<HTMLButtonElement>(null);

    const title = conversation?.title || "新对话";
    const isTemporary = conversation
        ? !conversation.historyEnabled
        : isNewConversationTemporary;
    const activeInstruction =
        (conversation
            ? conversation.systemInstruction
            : newConversationInstruction)?.trim() || "";

    const searchHint = formatShortcut(SHORTCUTS.askFind.binding, platform);
    const HistoryIcon = isTemporary ? Bookmark : Clock;
    const canStartNew = Boolean(
        onNewConversation && (conversation !== null || messages.length > 0),
    );
    const renderNewConversationButton = (className: string) =>
        canStartNew && onNewConversation
            ? (
                <Tooltip>
                    <TooltipTrigger
                        render={
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                data-ask-action="new"
                                className={className}
                                onClick={onNewConversation}
                                aria-label="新建对话"
                            />
                        }
                    >
                        <ChromeIcon
                            name="square-pen"
                            fallback={SquarePen}
                            size="1em"
                            className="icon-md"
                            aria-hidden="true"
                        />
                    </TooltipTrigger>
                    <TooltipContent>新建对话</TooltipContent>
                </Tooltip>
            )
            : null;
    const [exporting, setExporting] = useState(false);
    const exportTarget = exportLeafId ?? messages.at(-1)?.id;
    const [failedExport, setFailedExport] = useState<{
        format: ExportFormat;
        conversationId: string;
        leafId?: string;
    } | null>(null);
    async function handleExport(format: ExportFormat) {
        if (!conversation || exporting) return;
        setExporting(true);
        setFailedExport(null);
        try {
            const content = await prepareBranchExport(
                conversation, messages, exportLeafId, format,
            );
            const isMd = format === "markdown";
            const url = URL.createObjectURL(new Blob([content], {
                type: isMd ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8",
            }));
            try {
                const a = document.createElement("a");
                a.href = url;
                a.download = `${title.replace(/[/\\?%*:|"<>]/g, "_")}.${isMd ? "md" : "json"}`;
                a.click();
            } finally {
                URL.revokeObjectURL(url);
            }
        } catch {
            setFailedExport({ format, conversationId: conversation.id, leafId: exportTarget });
        } finally {
            setExporting(false);
        }
    }

    const mergedIntoTitlebar = Boolean(
        mergeIntoTitlebar && windowToolbar && !searchOpen,
    );
    const hasLeftChrome = (!hideDesktopSidebarToggle && sidebarCollapsed) ||
        (sidebarCollapsed && (canStartNew || Boolean(conversation))) ||
        isTemporary;
    const headerNode = (
        <header
            className={`${
                mergedIntoTitlebar
                    ? "ask-header ask-header--in-titlebar"
                    : "ask-header"
            } relative flex shrink-0 items-center justify-between gap-3`}
            data-sidebar-collapsed={sidebarCollapsed ? "true" : undefined}
            data-fullscreen={fullScreen ? "true" : undefined}
            data-has-left-chrome={hasLeftChrome ? "true" : undefined}
            data-search-open={searchOpen ? "true" : undefined}
            aria-label="对话标题与操作"
        >
            <div className="ask-header__left flex min-w-0 items-center gap-2">
                <AskHeaderNavControls
                    sidebarCollapsed={sidebarCollapsed}
                    hideDesktopSidebarToggle={hideDesktopSidebarToggle}
                    hideDrawerToggle={hideDrawerToggle}
                    onExpandSidebar={onExpandSidebar}
                    onOpenDrawer={onOpenDrawer}
                />

                {renderNewConversationButton(
                    "ask-header__icon-btn ask-header__new-btn ask-header__new-btn--desktop",
                )}

                <div className="ask-header__title-row flex min-w-0 items-center gap-2">
                    {conversation
                        ? editingTitle
                            ? (
                                <div className="min-w-0 flex-1 max-w-[320px]">
                                    <InlineRenameInput
                                        initialValue={title}
                                        ariaLabel="对话标题"
                                        placeholder="对话标题"
                                        variant="titlebar"
                                        onCommit={async (nextTitle) => {
                                            await onRename(nextTitle);
                                            setEditingTitle(false);
                                        }}
                                        onCancel={() => setEditingTitle(false)}
                                        restoreFocusRef={titleButtonRef}
                                    />
                                </div>
                            )
                            : (
                                <h1 className="ask-header__heading m-0 min-w-0 font-[inherit]">
                                    <Button
                                        ref={titleButtonRef}
                                        type="button"
                                        variant="ghost"
                                        className="ask-header__title max-w-full p-0"
                                        onClick={() => setEditingTitle(true)}
                                        title="重命名对话"
                                    >
                                        <span className="ask-header__title-text min-w-0 truncate">
                                            {title}
                                        </span>
                                        <ChromeIcon
                                            name="pencil"
                                            fallback={Pencil}
                                            size="1em"
                                            className="icon-sm ask-header__title-edit-icon shrink-0 text-[var(--muted)]"
                                        />
                                    </Button>
                                </h1>
                            )
                        : <h1 className="sr-only">新对话</h1>}

                    {isTemporary && (
                        <span
                            className="ask-header__temp-badge inline-flex min-h-[var(--control-compact-height)] shrink-0 items-center rounded-[var(--radius-pill)] bg-[var(--surface-chip)] px-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium whitespace-nowrap text-[var(--muted)]"
                            title="切换、关闭或到期后清除；可在对话设置中保存对话"
                        >
                            临时对话
                        </span>
                    )}
                </div>
            </div>

            <div className="ask-header__right flex shrink-0 items-center gap-1">
                {activeInstruction && (
                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <Button
                                    ref={instructionChipRef}
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="ask-header__instruction-chip gap-1 rounded-[var(--radius-pill)] px-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                    onClick={() => setInstructionOpen(true)}
                                    aria-label="编辑本对话要求"
                                />
                            }
                        >
                            <ChromeIcon
                                name="sliders"
                                fallback={SlidersHorizontal}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>本对话要求</span>
                        </TooltipTrigger>
                        <TooltipContent>
                            {activeInstruction.length > 80
                                ? `${activeInstruction.slice(0, 80)}…`
                                : activeInstruction}
                        </TooltipContent>
                    </Tooltip>
                )}

                {/* Narrow/mobile 1-tap new conversation button */}
                {renderNewConversationButton(
                    "ask-header__icon-btn ask-header__new-btn ask-header__new-btn--narrow",
                )}

                {/* Conversation map fallback button (visible on narrow containers & touch) */}
                {onSelectTurn && (
                    <ConversationMapHeaderButton
                        turns={mapTurns}
                        activeTurnId={activeTurnId}
                        onSelectTurn={onSelectTurn}
                        className="ask-header__icon-btn ask-header__map-trigger"
                    />
                )}

                {/* Inline window-scoped search (hover/click expand on desktop; full-width takeover on narrow/mobile) */}
                {((searchMessages ?? messages).length > 0 || searchOpen) && (
                    <ConversationInlineSearch
                        open={searchOpen}
                        focusKey={searchFocusKey}
                        onOpenChange={(next) => {
                            if (next) onOpenSearch();
                            else onSearchOpenChange?.(false);
                        }}
                        conversationId={conversation?.id ?? null}
                        messages={searchMessages ?? messages}
                        status={searchStatus}
                        onSelectMessage={(msgId) =>
                            onSelectSearchMessage?.(msgId)}
                        platform={platform}
                    />
                )}

                {/* More options menu - ALWAYS available even on new conversations */}
                <DropdownMenu>
                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <DropdownMenuTrigger
                                    render={
                                        <Button
                                            ref={moreMenuTriggerRef}
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            data-ask-action="menu"
                                            className="ask-header__icon-btn"
                                            aria-label="对话设置"
                                        />
                                    }
                                />
                            }
                        >
                            <ChromeIcon
                                name="more-horizontal"
                                fallback={MoreHorizontal}
                                size="1em"
                                className="icon-md"
                            />
                        </TooltipTrigger>
                        <TooltipContent>对话设置</TooltipContent>
                    </Tooltip>
                    <DropdownMenuContent
                        className="ask-conversation-menu"
                        sideOffset={6}
                        aria-label="对话菜单"
                    >
                        {messages.length > 0 && (
                            <DropdownMenuItem onClick={onOpenSearch}>
                                <ChromeIcon
                                    name="search"
                                    fallback={Search}
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>搜索对话</span>
                                <span className="ask-menu-shortcut ms-auto ps-4 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                    {searchHint}
                                </span>
                            </DropdownMenuItem>
                        )}

                        <DropdownMenuItem
                            onClick={() => setInstructionOpen(true)}
                        >
                            <ChromeIcon
                                name="sliders"
                                fallback={SlidersHorizontal}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>本对话要求</span>
                        </DropdownMenuItem>

                        {conversation && (
                            <DropdownMenuItem
                                onClick={() => setEditingTitle(true)}
                            >
                                <ChromeIcon
                                    name="pencil"
                                    fallback={Pencil}
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>重命名</span>
                            </DropdownMenuItem>
                        )}

                        {onOpenSpace && <DropdownMenuItem onClick={onOpenSpace}>查看空间</DropdownMenuItem>}
                        {onMove && <DropdownMenuItem onClick={onMove}>
                            {conversation?.spaceId ? "更改所属空间" : "移入空间"}
                        </DropdownMenuItem>}
                        <DropdownMenuItem
                            data-ask-action="toggle-history"
                            disabled={!onToggleHistory}
                            onClick={() => void onToggleHistory?.(isTemporary)}
                        >
                            <HistoryIcon
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>
                                {isTemporary ? "保存对话" : "临时对话"}
                            </span>
                        </DropdownMenuItem>

                        {messages.length > 0 && (
                            <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    disabled={exporting || !conversation}
                                    onClick={() => void handleExport("markdown")}
                                >
                                    <ChromeIcon
                                        name="download"
                                        fallback={Download}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>导出 Markdown</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    disabled={exporting || !conversation}
                                    onClick={() => void handleExport("json")}
                                >
                                    <FileCode
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>导出 JSON</span>
                                </DropdownMenuItem>
                            </>
                        )}

                        {conversation && (
                            <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    variant="destructive"
                                    onClick={() => void onDelete()}
                                >
                                    <ChromeIcon
                                        name="trash"
                                        fallback={Trash2}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>删除</span>
                                </DropdownMenuItem>
                            </>
                        )}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>

            <AlertDialog
                open={failedExport !== null &&
                    failedExport.conversationId === conversation?.id &&
                    failedExport.leafId === exportTarget}
                onOpenChange={(open) => {
                    if (!open) setFailedExport(null);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>导出失败</AlertDialogTitle>
                        <AlertDialogDescription>
                            无法下载完整分支，请重试。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>取消</AlertDialogCancel>
                        <AlertDialogAction onClick={() => {
                            if (failedExport) void handleExport(failedExport.format);
                        }}>
                            重试
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            <SystemInstructionDialog
                open={instructionOpen}
                onOpenChange={setInstructionOpen}
                anchorRef={activeInstruction
                    ? instructionChipRef
                    : moreMenuTriggerRef}
                currentInstruction={conversation
                    ? conversation.systemInstruction
                    : newConversationInstruction}
                onSave={onSaveSystemInstruction}
            />
        </header>
    );
    return mergedIntoTitlebar && windowToolbar
        ? createPortal(headerNode, windowToolbar)
        : headerNode;
});
