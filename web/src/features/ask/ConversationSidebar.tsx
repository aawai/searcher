import {
    type KeyboardEvent as ReactKeyboardEvent,
    memo,
    type RefObject,
    useCallback,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    MoreHorizontal,
    PanelLeftClose,
    Pencil,
    SquarePen,
    Trash2,
} from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { SearchField } from "../../components/searcher/semantic.tsx";
import { useScrollEdges } from "../../components/ui/use-scroll-edges.ts";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuTrigger,
} from "../../components/ui/context-menu.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { WindowDrawer } from "../../components/ui/window-drawer.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { InlineRenameInput } from "../../components/searcher/InlineRenameInput.tsx";
import type { AiConversationDto } from "./types.ts";
import { splitHighlightSegments } from "./ask-ui-helpers.ts";

interface ConversationSidebarProps {
    history: AiConversationDto[];
    historyLoaded?: boolean;
    activeId: string | null;
    streamingConversationId?: string | null;
    drawerOpen: boolean;
    onDrawerOpenChange: (open: boolean) => void;
    narrow?: boolean;
    keepDrawerOpenOnSelect?: boolean;
    transparentBackdrop?: boolean;
    restoreFocusRef?: RefObject<HTMLElement | null>;
    onCollapse?: () => void;
    onSelectConversation: (id: string) => void;
    onNewConversation: () => void;
    onRenameConversation: (id: string, newTitle: string) => Promise<void>;
    onDeleteConversation: (id: string, title: string) => Promise<void>;
}

function askDrawerInitialFocus(panel: HTMLElement): HTMLElement {
    return panel.querySelector<HTMLElement>('[aria-current="page"]') ??
        panel.querySelector<HTMLElement>('[data-ask-action="new"]') ??
        panel;
}

function bucket(time: number) {
    const today = new Date();
    const date = new Date(time);
    const days = Math.floor(
        (new Date(today.getFullYear(), today.getMonth(), today.getDate())
            .getTime() -
            new Date(date.getFullYear(), date.getMonth(), date.getDate())
                .getTime()) /
            86400000,
    );
    return days <= 0
        ? "今天"
        : days === 1
        ? "昨天"
        : days < 7
        ? "最近 7 天"
        : "更早";
}

const ConversationSidebarItem = memo(function ConversationSidebarItem({
    item,
    isSelected,
    isStreaming,
    filter,
    renaming,
    onSelect,
    onStartRename,
    onCommitRename,
    onCancelRename,
    onDelete,
}: {
    item: AiConversationDto;
    isSelected: boolean;
    isStreaming: boolean;
    filter: string;
    renaming: boolean;
    onSelect: (id: string) => void;
    onStartRename: (id: string) => void;
    onCommitRename: (id: string, nextTitle: string) => Promise<void>;
    onCancelRename: () => void;
    onDelete: (id: string, title: string) => void;
}) {
    const [contextMenuOpen, setContextMenuOpen] = useState(false);
    const [dropdownMenuOpen, setDropdownMenuOpen] = useState(false);
    const titleButtonRef = useRef<HTMLButtonElement>(null);
    const menuOpen = contextMenuOpen || dropdownMenuOpen;
    const titleSegments = useMemo(
        () => splitHighlightSegments(item.title, filter),
        [item.title, filter],
    );
    const handleSelect = useCallback(() => {
        onSelect(item.id);
    }, [onSelect, item.id]);
    const handleStartRename = useCallback(() => {
        onStartRename(item.id);
    }, [onStartRename, item.id]);
    const handleCommitRename = useCallback((nextTitle: string) => {
        return onCommitRename(item.id, nextTitle);
    }, [onCommitRename, item.id]);
    const handleDelete = useCallback(() => {
        onDelete(item.id, item.title);
    }, [onDelete, item.id, item.title]);

    const renderMenuItems = (kind: "context" | "dropdown") => {
        const Item = kind === "context" ? ContextMenuItem : DropdownMenuItem;
        const Separator = kind === "context"
            ? ContextMenuSeparator
            : DropdownMenuSeparator;
        return (
            <>
                <Item data-ask-action="rename" onClick={handleStartRename}>
                    <ChromeIcon
                        name="pencil"
                        fallback={Pencil}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>重命名</span>
                </Item>
                <Separator />
                <Item
                    variant="destructive"
                    data-agent-confirm="删除该 AI 历史对话"
                    onClick={handleDelete}
                >
                    <ChromeIcon
                        name="trash"
                        fallback={Trash2}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>删除</span>
                </Item>
            </>
        );
    };

    return (
        <ContextMenu
            open={contextMenuOpen}
            onOpenChange={(open) => {
                setContextMenuOpen(open);
                if (open) setDropdownMenuOpen(false);
            }}
        >
            <ContextMenuTrigger
                className={`ask-sidebar__item ${
                    isSelected ? "is-active " : ""
                }relative flex min-w-0 items-center rounded-[var(--control-radius)] select-none`}
                data-menu-open={menuOpen ? "true" : undefined}
                data-streaming={isStreaming ? "true" : undefined}
                onKeyDown={(event) => {
                    if (
                        event.key === "F2" &&
                        !renaming &&
                        !(event.target as HTMLElement).closest(
                            "input, textarea",
                        )
                    ) {
                        event.preventDefault();
                        event.stopPropagation();
                        handleStartRename();
                    }
                }}
            >
                {renaming
                    ? (
                        <div className="min-w-0 flex-1 px-1 py-0.5">
                            <InlineRenameInput
                                initialValue={item.title}
                                ariaLabel="对话标题"
                                placeholder="对话标题"
                                variant="row"
                                onCommit={handleCommitRename}
                                onCancel={onCancelRename}
                                restoreFocusRef={titleButtonRef}
                            />
                        </div>
                    )
                    : (
                        <Button
                            ref={titleButtonRef}
                            type="button"
                            variant="content"
                            className="ask-sidebar__item-title flex min-h-[var(--control-height)] min-w-0 flex-1 items-center justify-start rounded-[inherit] px-2 text-left"
                            onClick={handleSelect}
                            aria-current={isSelected ? "page" : undefined}
                            title={item.title}
                        >
                            <span className="ask-sidebar__item-text min-w-0 overflow-hidden whitespace-nowrap">
                                {titleSegments.map((segment, idx) =>
                                    segment.match
                                        ? (
                                            <mark
                                                key={idx}
                                                className="ask-sidebar__highlight rounded-[var(--radius-sm)] bg-[var(--accent-soft)] px-0.5 text-[var(--accent)]"
                                            >
                                                {segment.text}
                                            </mark>
                                        )
                                        : segment.text
                                )}
                            </span>
                        </Button>
                    )}

                {isStreaming && !renaming && (
                    <span
                        className="ask-sidebar__streaming-dot"
                        data-streaming="true"
                        role="status"
                        aria-label="正在生成"
                    />
                )}

                <DropdownMenu
                    open={dropdownMenuOpen}
                    onOpenChange={(open) => {
                        setDropdownMenuOpen(open);
                        if (open) setContextMenuOpen(false);
                    }}
                >
                    <DropdownMenuTrigger
                        render={
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="ask-sidebar__item-menu-btn mr-1 shrink-0 text-[var(--muted)]"
                                aria-label={`操作 ${item.title}`}
                                onContextMenu={(e) => e.stopPropagation()}
                            />
                        }
                    >
                        <ChromeIcon
                            name="more-horizontal"
                            fallback={MoreHorizontal}
                            size="1em"
                            className="icon-sm"
                        />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                        sideOffset={4}
                        aria-label={`操作 ${item.title}`}
                    >
                        {renderMenuItems("dropdown")}
                    </DropdownMenuContent>
                </DropdownMenu>
            </ContextMenuTrigger>
            <ContextMenuContent aria-label={`操作 ${item.title}`}>
                {renderMenuItems("context")}
            </ContextMenuContent>
        </ContextMenu>
    );
});

const ConversationSidebarContent = memo(function ConversationSidebarContent({
    isSheet,
    filter,
    onFilterChange,
    grouped,
    filteredCount,
    historyLoaded,
    activeId,
    streamingConversationId,
    renamingId,
    onRenamingIdChange,
    keepDrawerOpenOnSelect,
    onDrawerOpenChange,
    onCollapse,
    onSelectConversation,
    onNewConversation,
    onRenameConversation,
    onDeleteConversation,
}: {
    isSheet: boolean;
    filter: string;
    onFilterChange: (next: string) => void;
    grouped: Partial<Record<ReturnType<typeof bucket>, AiConversationDto[]>>;
    filteredCount: number;
    historyLoaded: boolean;
    activeId: string | null;
    streamingConversationId: string | null;
    renamingId: string | null;
    onRenamingIdChange: (id: string | null) => void;
    keepDrawerOpenOnSelect: boolean;
    onDrawerOpenChange: (open: boolean) => void;
    onCollapse?: () => void;
    onSelectConversation: (id: string) => void;
    onNewConversation: () => void;
    onRenameConversation: (id: string, newTitle: string) => Promise<void>;
    onDeleteConversation: (id: string, title: string) => Promise<void>;
}) {
    const listRef = useRef<HTMLDivElement>(null);
    useScrollEdges(listRef, [filteredCount]);

    const handleItemSelect = useCallback((id: string) => {
        onSelectConversation(id);
        if (!keepDrawerOpenOnSelect) {
            onDrawerOpenChange(false);
        }
    }, [onSelectConversation, keepDrawerOpenOnSelect, onDrawerOpenChange]);
    const handleItemStartRename = useCallback((id: string) => {
        onRenamingIdChange(id);
    }, [onRenamingIdChange]);
    const handleItemCommitRename = useCallback(
        async (id: string, nextTitle: string) => {
            await onRenameConversation(id, nextTitle);
            onRenamingIdChange(null);
        },
        [onRenameConversation, onRenamingIdChange],
    );
    const handleItemCancelRename = useCallback(() => {
        onRenamingIdChange(null);
    }, [onRenamingIdChange]);
    const handleItemDelete = useCallback((id: string, title: string) => {
        void onDeleteConversation(id, title);
    }, [onDeleteConversation]);

    const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const target = event.target as HTMLElement;
        if (target.closest("input, textarea")) return;
        const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
        if (!keys.includes(event.key)) return;
        const list = listRef.current;
        if (!list) return;
        const buttons = Array.from(
            list.querySelectorAll<HTMLButtonElement>(
                ".ask-sidebar__item-title",
            ),
        );
        if (buttons.length === 0) return;
        const rowTitle = target.closest(".ask-sidebar__item")
            ?.querySelector<HTMLButtonElement>(".ask-sidebar__item-title") ??
            null;
        const currentIndex = rowTitle ? buttons.indexOf(rowTitle) : -1;
        let nextIndex = -1;
        if (event.key === "ArrowDown") {
            nextIndex = currentIndex < 0
                ? 0
                : Math.min(currentIndex + 1, buttons.length - 1);
        } else if (event.key === "ArrowUp") {
            nextIndex = currentIndex < 0
                ? buttons.length - 1
                : Math.max(currentIndex - 1, 0);
        } else if (event.key === "Home") {
            nextIndex = 0;
        } else if (event.key === "End") {
            nextIndex = buttons.length - 1;
        }
        if (nextIndex >= 0) {
            event.preventDefault();
            buttons[nextIndex].focus();
        }
    };

    return (
        <div className="ask-sidebar__content flex h-full min-h-0 min-w-0 flex-col gap-2 p-3">
            <div className="ask-sidebar__top flex shrink-0 flex-col gap-2 pb-1">
                <div className="ask-sidebar__top-row flex min-w-0 items-center gap-1">
                    <Button
                        variant="ghost"
                        data-ask-action="new"
                        className="ask-sidebar__new-btn min-w-0 flex-1 font-medium"
                        onClick={() => {
                            onNewConversation();
                            onDrawerOpenChange(false);
                        }}
                    >
                        <ChromeIcon
                            name="square-pen"
                            fallback={SquarePen}
                            size="1em"
                            className="ask-sidebar__new-icon icon-md"
                            aria-hidden="true"
                        />
                        <span>新建对话</span>
                    </Button>
                    {!isSheet && onCollapse && (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="ask-sidebar__collapse-btn shrink-0 text-[var(--muted)]"
                                        onClick={onCollapse}
                                        aria-label="收起历史侧栏"
                                    />
                                }
                            >
                                <ChromeIcon
                                    name="panel-left-close"
                                    fallback={PanelLeftClose}
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                            </TooltipTrigger>
                            <TooltipContent>收起侧栏</TooltipContent>
                        </Tooltip>
                    )}
                </div>

                <div
                    onKeyDown={(event) => {
                        if (event.key === "Escape" && filter.length > 0) {
                            event.preventDefault();
                            event.stopPropagation();
                            onFilterChange("");
                        }
                    }}
                >
                    <SearchField
                        wrapperClassName="ask-sidebar__search"
                        value={filter}
                        onValueChange={onFilterChange}
                        clearLabel="清空搜索"
                        placeholder="搜索"
                        aria-label="搜索历史对话"
                    />
                </div>
            </div>

            <div
                ref={listRef}
                className="ask-sidebar__list flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-0.5 pt-1 pb-3"
                role="navigation"
                aria-label="历史对话列表"
                onKeyDown={handleListKeyDown}
            >
                {(["今天", "昨天", "最近 7 天", "更早"] as const).map(
                    (group) => {
                        const items = grouped[group];
                        if (!items?.length) return null;
                        return (
                            <div
                                key={group}
                                className="ask-sidebar__group flex min-w-0 flex-col gap-1"
                            >
                                <h3 className="ask-sidebar__group-title m-0 px-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--muted)]">
                                    {group}
                                </h3>
                                <div className="ask-sidebar__group-items flex min-w-0 flex-col gap-0.5">
                                    {items.map((item) => (
                                        <ConversationSidebarItem
                                            key={item.id}
                                            item={item}
                                            isSelected={item.id === activeId}
                                            isStreaming={item.id ===
                                                streamingConversationId}
                                            filter={filter}
                                            renaming={renamingId === item.id}
                                            onSelect={handleItemSelect}
                                            onStartRename={handleItemStartRename}
                                            onCommitRename={handleItemCommitRename}
                                            onCancelRename={handleItemCancelRename}
                                            onDelete={handleItemDelete}
                                        />
                                    ))}
                                </div>
                            </div>
                        );
                    },
                )}

                {filteredCount === 0 &&
                    (historyLoaded || filter.trim() !== "") && (
                    <div className="ask-sidebar__empty px-3 py-6 text-center text-[var(--muted)]">
                        {filter ? "无匹配对话" : "暂无对话"}
                    </div>
                )}
            </div>
        </div>
    );
});

export const ConversationSidebar = memo(function ConversationSidebar({
    history,
    historyLoaded = true,
    activeId,
    streamingConversationId = null,
    drawerOpen,
    onDrawerOpenChange,
    narrow = false,
    keepDrawerOpenOnSelect = false,
    transparentBackdrop = false,
    restoreFocusRef,
    onCollapse,
    onSelectConversation,
    onNewConversation,
    onRenameConversation,
    onDeleteConversation,
}: ConversationSidebarProps) {
    const [filter, setFilter] = useState("");
    const [renamingId, setRenamingId] = useState<string | null>(null);

    const { grouped, filteredCount } = useMemo(() => {
        // Filter out temporary conversations (historyEnabled === false) from history list
        const query = filter.toLowerCase();
        const nextGrouped: Partial<
            Record<ReturnType<typeof bucket>, AiConversationDto[]>
        > = {};
        let count = 0;
        for (const item of history) {
            if (item.historyEnabled === false) continue;
            if (query && !item.title.toLowerCase().includes(query)) continue;
            const key = bucket(item.updatedAt);
            (nextGrouped[key] ??= []).push(item);
            count += 1;
        }
        return { grouped: nextGrouped, filteredCount: count };
    }, [history, filter]);

    const sharedProps = {
        filter,
        onFilterChange: setFilter,
        grouped,
        filteredCount,
        historyLoaded,
        activeId,
        streamingConversationId,
        renamingId,
        onRenamingIdChange: setRenamingId,
        keepDrawerOpenOnSelect,
        onDrawerOpenChange,
        onCollapse,
        onSelectConversation,
        onNewConversation,
        onRenameConversation,
        onDeleteConversation,
    };

    return (
        <>
            <aside
                className="ask-sidebar flex h-full w-[var(--layout-ask-sidebar)] shrink-0 flex-col bg-[var(--surface-grouped-canvas)]"
                aria-label="历史对话"
            >
                <ConversationSidebarContent {...sharedProps} isSheet={false} />
            </aside>

            <WindowDrawer
                open={drawerOpen}
                onOpenChange={onDrawerOpenChange}
                side="left"
                variant="floating-sidebar"
                transparentBackdrop={transparentBackdrop}
                width={narrow ? "min(308px, 82cqi)" : "min(296px, 82cqi)"}
                label="历史对话"
                restoreFocusRef={restoreFocusRef}
                initialFocus={askDrawerInitialFocus}
                className="ask-history-drawer"
                bodyClassName="ask-history-drawer__inner flex min-h-0 flex-1 flex-col p-0"
                dataAttributes={{ "data-ask-drawer": "" }}
            >
                <ConversationSidebarContent {...sharedProps} isSheet />
            </WindowDrawer>
        </>
    );
});
