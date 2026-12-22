import { type RefObject, useState } from "react";
import {
    MoreHorizontal,
    PanelLeftClose,
    Pencil,
    SquarePen,
    Trash2,
} from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import { SearchField } from "../../components/searcher/semantic.tsx";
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

function ConversationSidebarItem({
    item,
    isSelected,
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
    filter: string;
    renaming: boolean;
    onSelect: () => void;
    onStartRename: () => void;
    onCommitRename: (nextTitle: string) => Promise<void>;
    onCancelRename: () => void;
    onDelete: () => void;
}) {
    const [contextMenuOpen, setContextMenuOpen] = useState(false);
    const [dropdownMenuOpen, setDropdownMenuOpen] = useState(false);
    const menuOpen = contextMenuOpen || dropdownMenuOpen;
    const titleSegments = splitHighlightSegments(item.title, filter);

    const renderMenuItems = (kind: "context" | "dropdown") => {
        const Item = kind === "context" ? ContextMenuItem : DropdownMenuItem;
        const Separator = kind === "context"
            ? ContextMenuSeparator
            : DropdownMenuSeparator;
        return (
            <>
                <Item data-ask-action="rename" onClick={onStartRename}>
                    <Pencil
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
                    onClick={onDelete}
                >
                    <Trash2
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
                }relative flex min-w-0 items-center rounded-[var(--control-radius)]`}
                data-menu-open={menuOpen ? "true" : undefined}
            >
                {renaming
                    ? (
                        <div className="min-w-0 flex-1 px-1 py-0.5">
                            <InlineRenameInput
                                initialValue={item.title}
                                ariaLabel="对话标题"
                                placeholder="对话标题"
                                variant="row"
                                onCommit={onCommitRename}
                                onCancel={onCancelRename}
                            />
                        </div>
                    )
                    : (
                        <Button
                            type="button"
                            variant="content"
                            className="ask-sidebar__item-title flex min-h-[var(--control-height)] min-w-0 flex-1 items-center justify-start rounded-[inherit] px-2 text-left"
                            onClick={onSelect}
                            aria-current={isSelected ? "page" : undefined}
                            title={item.title}
                        >
                            <span className="ask-sidebar__item-text min-w-0 truncate">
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
                        <MoreHorizontal size="1em" className="icon-sm" />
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
}

export function ConversationSidebar({
    history,
    historyLoaded = true,
    activeId,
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

    // Filter out temporary conversations (historyEnabled === false) from history list
    const visibleHistory = history.filter((item) =>
        item.historyEnabled !== false
    );

    const filtered = visibleHistory.filter((item) =>
        item.title.toLowerCase().includes(filter.toLowerCase())
    );

    const grouped: Partial<
        Record<ReturnType<typeof bucket>, AiConversationDto[]>
    > = {};
    for (const item of filtered) {
        const key = bucket(item.updatedAt);
        (grouped[key] ??= []).push(item);
    }

    const renderContent = (isSheet: boolean) => (
        <div className="ask-sidebar__content flex h-full min-h-0 min-w-0 flex-col gap-3 p-3">
            <div className="ask-sidebar__top flex shrink-0 flex-col gap-2">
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
                        <SquarePen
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
                                <PanelLeftClose
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                            </TooltipTrigger>
                            <TooltipContent>收起侧栏</TooltipContent>
                        </Tooltip>
                    )}
                </div>

                <SearchField
                    wrapperClassName="ask-sidebar__search"
                    value={filter}
                    onValueChange={setFilter}
                    clearLabel="清空搜索"
                    placeholder="搜索"
                    aria-label="搜索历史对话"
                />
            </div>

            <div
                className="ask-sidebar__list flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-x-hidden overflow-y-auto overscroll-contain px-0.5 pt-1 pb-3"
                role="navigation"
                aria-label="历史对话列表"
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
                                            filter={filter}
                                            renaming={renamingId === item.id}
                                            onSelect={() => {
                                                onSelectConversation(item.id);
                                                if (!keepDrawerOpenOnSelect) {
                                                    onDrawerOpenChange(false);
                                                }
                                            }}
                                            onStartRename={() =>
                                                setRenamingId(item.id)}
                                            onCommitRename={async (
                                                nextTitle,
                                            ) => {
                                                await onRenameConversation(
                                                    item.id,
                                                    nextTitle,
                                                );
                                                setRenamingId(null);
                                            }}
                                            onCancelRename={() =>
                                                setRenamingId(null)}
                                            onDelete={() =>
                                                void onDeleteConversation(
                                                    item.id,
                                                    item.title,
                                                )}
                                        />
                                    ))}
                                </div>
                            </div>
                        );
                    },
                )}

                {filtered.length === 0 &&
                    (historyLoaded || filter.trim() !== "") && (
                    <div className="ask-sidebar__empty px-3 py-6 text-center text-[var(--muted)]">
                        {filter ? "无匹配对话" : "暂无对话"}
                    </div>
                )}
            </div>
        </div>
    );

    return (
        <>
            <aside
                className="ask-sidebar flex h-full w-[var(--layout-ask-sidebar)] shrink-0 flex-col bg-[var(--surface-grouped-canvas)]"
                aria-label="历史对话"
            >
                {renderContent(false)}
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
                {renderContent(true)}
            </WindowDrawer>
        </>
    );
}
