import { useCallback, useEffect, useRef, useState } from "react";
import "./history-search.css";
import { ListTree, Star } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from "../../components/ui/popover.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import {
    CONVERSATION_MAP_MIN_TURNS,
    type ConversationMapTurn,
} from "./conversation-map.ts";

export const MAP_HOVER_OPEN_DELAY_MS = 100;
export const MAP_HOVER_CLOSE_DELAY_MS = 180;

function formatTurnNumber(index: number): string {
    return String(index).padStart(2, "0");
}

function useTurnJump(
    turns: readonly ConversationMapTurn[],
    active: string | null,
    select: (id: string) => void,
) {
    const [origin, setOrigin] = useState<string | null>(null);
    const previous = origin && origin !== active
        ? turns.find((turn) => turn.userMessageId === origin)
        : undefined;
    return {
        jump: (id: string) => {
            if (id !== active) setOrigin(active);
            select(id);
        },
        back: previous && (
            <Button
                variant="ghost"
                onClick={() => {
                    setOrigin(null);
                    select(previous.userMessageId);
                }}
            >
                返回第 {previous.index} 轮
            </Button>
        ),
    };
}

function navigateTurns(event: React.KeyboardEvent<HTMLDivElement>) {
    const { key, currentTarget } = event;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) return;
    const items = currentTarget.querySelectorAll<HTMLButtonElement>(".ask-map-item");
    if (!items.length) return;
    event.preventDefault();
    const index = Array.prototype.indexOf.call(items, document.activeElement);
    const next = key === "Home" ? 0 : key === "End" ? items.length - 1
        : (index + (key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next].focus();
}

function ConversationMapList({
    turns,
    activeTurnId,
    onSelectTurn,
    listRef,
}: {
    turns: readonly ConversationMapTurn[];
    activeTurnId: string | null;
    onSelectTurn: (userMessageId: string) => void;
    listRef?: React.RefObject<HTMLDivElement | null>;
}) {
    return (
        <div
            ref={listRef}
            className="ask-map-list flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain"
            role="listbox"
            aria-label="对话轮次列表"
            onKeyDown={navigateTurns}
        >
            {turns.map((turn) => {
                const isActive = turn.userMessageId === activeTurnId;
                const isFailed = turn.status === "failed";
                const isInterrupted = turn.status === "interrupted";
                return (
                    <button
                        key={turn.userMessageId}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        tabIndex={isActive || (!activeTurnId && turn === turns[0]) ? 0 : -1}
                        data-turn-id={turn.userMessageId}
                        className={`ask-map-item flex w-full cursor-pointer items-center gap-2 rounded-[var(--control-radius)] border-0 bg-transparent px-2 py-1.5 text-left font-[inherit] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--foreground)]${
                            isActive ? " is-active" : ""
                        }${isFailed ? " is-failed" : ""}${
                            isInterrupted ? " is-interrupted" : ""
                        }`}
                        onClick={() => onSelectTurn(turn.userMessageId)}
                        title={
                            turn.conclusion
                                ? turn.preview + "\n" + turn.conclusion
                                : turn.preview
                        }
                    >
                        <span className="ask-map-item__index shrink-0 font-medium text-[var(--muted)] tabular-nums">
                            {formatTurnNumber(turn.index)}
                        </span>
                        <span className="ask-map-item__text min-w-0 flex-1 truncate">
                            {turn.preview}
                            {turn.conclusion && (
                                <span className="ask-map-conclusion">
                                    {turn.conclusion}
                                </span>
                            )}
                        </span>
                        {turn.favorite && (
                            <Star
                                role="img"
                                aria-label="已收藏"
                                className="icon-sm shrink-0 text-[var(--accent)]"
                            />
                        )}
                        {turn.branchCount > 1 && (
                            <span
                                className="ask-map-item__badge shrink-0 rounded-[var(--radius-pill)] bg-[var(--surface-chip)] px-[5px] text-[0.6875rem] text-[var(--muted)] tabular-nums"
                                aria-label={`第 ${turn.branchIndex} 个版本，共 ${turn.branchCount} 个`}
                            >
                                {turn.branchIndex}/{turn.branchCount}
                            </span>
                        )}
                    </button>
                );
            })}
        </div>
    );
}

/**
 * Desktop edge tick rail with hover-intent / keyboard-focus / pinned directory.
 * Hidden automatically via container query on narrow viewports and touch devices.
 */
export function ConversationMapRail({
    conversationId = null,
    turns,
    activeTurnId,
    onSelectTurn,
}: {
    conversationId?: string | null;
    turns: readonly ConversationMapTurn[];
    activeTurnId: string | null;
    onSelectTurn: (userMessageId: string) => void;
}) {
    const { jump, back } = useTurnJump(turns, activeTurnId, onSelectTurn);
    const [hoverOpen, setHoverOpen] = useState(false);
    const [focusOpen, setFocusOpen] = useState(false);
    const [pinned, setPinned] = useState(false);
    const open = pinned || hoverOpen || focusOpen;

    const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pointerResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    );
    const lastInteractionWasPointerRef = useRef(false);
    const wasOpenRef = useRef(false);
    const navRef = useRef<HTMLElement | null>(null);
    const listRef = useRef<HTMLDivElement | null>(null);

    const clearOpenTimer = useCallback(() => {
        if (openTimerRef.current !== null) {
            globalThis.clearTimeout(openTimerRef.current);
            openTimerRef.current = null;
        }
    }, []);

    const clearCloseTimer = useCallback(() => {
        if (closeTimerRef.current !== null) {
            globalThis.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    }, []);

    const clearPointerResetTimer = useCallback(() => {
        if (pointerResetTimerRef.current !== null) {
            globalThis.clearTimeout(pointerResetTimerRef.current);
            pointerResetTimerRef.current = null;
        }
    }, []);

    const closeAll = useCallback(() => {
        clearOpenTimer();
        clearCloseTimer();
        setPinned(false);
        setHoverOpen(false);
        setFocusOpen(false);
    }, [clearOpenTimer, clearCloseTimer]);

    useEffect(() => {
        return () => {
            clearOpenTimer();
            clearCloseTimer();
            clearPointerResetTimer();
        };
    }, [clearOpenTimer, clearCloseTimer, clearPointerResetTimer]);

    // Reset popover state when switching conversations.
    useEffect(() => {
        closeAll();
    }, [conversationId, closeAll]);

    useEscapeLayer(open, closeAll, "overlay");

    // Close pinned directory on outside pointer interaction.
    useEffect(() => {
        if (!pinned) return;
        const handleOutsidePointerDown = (e: Event) => {
            const target = e.target as Node | null;
            if (navRef.current && target && !navRef.current.contains(target)) {
                closeAll();
            }
        };
        document.addEventListener("pointerdown", handleOutsidePointerDown);
        return () => {
            document.removeEventListener(
                "pointerdown",
                handleOutsidePointerDown,
            );
        };
    }, [pinned, closeAll]);

    // Scroll the active turn into view inside the directory when opening.
    useEffect(() => {
        const justOpened = open && !wasOpenRef.current;
        wasOpenRef.current = open;
        if (!justOpened) return;
        const activeItem = listRef.current?.querySelector<HTMLElement>(
            ".ask-map-item.is-active",
        );
        if (typeof activeItem?.scrollIntoView === "function") {
            activeItem.scrollIntoView({ block: "nearest" });
        }
    }, [open]);

    if (turns.length < CONVERSATION_MAP_MIN_TURNS) return null;

    const markPointerInteraction = () => {
        lastInteractionWasPointerRef.current = true;
        clearPointerResetTimer();
        pointerResetTimerRef.current = globalThis.setTimeout(() => {
            lastInteractionWasPointerRef.current = false;
            pointerResetTimerRef.current = null;
        }, 0);
    };

    const handleMouseEnter = () => {
        clearCloseTimer();
        if (open) return;
        clearOpenTimer();
        openTimerRef.current = globalThis.setTimeout(() => {
            openTimerRef.current = null;
            setHoverOpen(true);
        }, MAP_HOVER_OPEN_DELAY_MS);
    };

    const handleMouseLeave = () => {
        clearOpenTimer();
        clearCloseTimer();
        if (!hoverOpen) return;
        closeTimerRef.current = globalThis.setTimeout(() => {
            closeTimerRef.current = null;
            setHoverOpen(false);
        }, MAP_HOVER_CLOSE_DELAY_MS);
    };

    const handleFocus = () => {
        if (lastInteractionWasPointerRef.current) return;
        clearCloseTimer();
        setFocusOpen(true);
    };

    const handleBlur = (e: React.FocusEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setFocusOpen(false);
        }
    };

    const handleTickClick = (userMessageId: string) => {
        clearOpenTimer();
        if (!open) {
            if (userMessageId === activeTurnId) {
                setPinned(true);
            } else {
                jump(userMessageId);
            }
            return;
        }
        jump(userMessageId);
    };

    return (
        <nav
            ref={navRef}
            className="ask-map-rail"
            aria-label="会话地图"
            data-open={open ? "true" : undefined}
            data-pinned={pinned ? "true" : undefined}
            onPointerDownCapture={markPointerInteraction}
            onMouseDownCapture={markPointerInteraction}
            onKeyDownCapture={() => {
                clearPointerResetTimer();
                lastInteractionWasPointerRef.current = false;
            }}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            onFocus={handleFocus}
            onBlur={handleBlur}
        >
            <div className="ask-map-rail__ticks flex max-h-full flex-col items-end gap-0.5 overflow-y-auto">
                {turns.map((turn) => {
                    const isActive = turn.userMessageId === activeTurnId;
                    const isFailed = turn.status === "failed";
                    return (
                        <button
                            key={turn.userMessageId}
                            type="button"
                            className={`ask-map-rail__tick flex h-2.5 w-6 cursor-pointer items-center justify-end rounded-[var(--radius-sm)] border-0 bg-transparent px-0.5${
                                isActive ? " is-active" : ""
                            }${isFailed ? " is-failed" : ""}`}
                            aria-label={
                                isActive && !open
                                    ? `打开会话地图（当前第 ${turn.index} 轮：${turn.preview}）`
                                    : `跳至第 ${turn.index} 轮：${turn.preview}`
                            }
                            data-favorite={turn.favorite || undefined}
                            aria-description={
                                [turn.favorite ? "已收藏" : "", turn.conclusion]
                                    .filter(Boolean)
                                    .join("，") || undefined
                            }
                            aria-current={isActive ? "location" : undefined}
                            onClick={() => handleTickClick(turn.userMessageId)}
                        >
                            <span
                                className="ask-map-rail__bar block h-0.5 w-2 rounded-[var(--radius-pill)]"
                                aria-hidden="true"
                            />
                        </button>
                    );
                })}
            </div>

            {open && (
                <div
                    className="ask-map-popover flex flex-col rounded-[var(--radius-lg)] p-2"
                    role="region"
                    aria-label="会话地图目录"
                >
                    <div className="ask-map-popover__head mb-1 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2 pt-1 pb-1.5">
                        <span className="ask-map-popover__title text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-semibold text-[var(--foreground)]">
                            会话地图
                        </span>
                        <span className="ask-map-popover__count text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums">
                            {turns.length} 轮
                        </span>
                    </div>
                    {back}
                    <ConversationMapList
                        turns={turns}
                        activeTurnId={activeTurnId}
                        onSelectTurn={jump}
                        listRef={listRef}
                    />
                </div>
            )}
        </nav>
    );
}

/**
 * Header popover fallback for narrow containers and coarse-pointer devices.
 */
export function ConversationMapHeaderButton({
    turns,
    activeTurnId,
    onSelectTurn,
    className,
}: {
    turns: readonly ConversationMapTurn[];
    activeTurnId: string | null;
    onSelectTurn: (userMessageId: string) => void;
    className?: string;
}) {
    const [open, setOpen] = useState(false);
    const { jump, back } = useTurnJump(turns, activeTurnId, (id) => {
        onSelectTurn(id);
        setOpen(false);
    });

    if (turns.length < CONVERSATION_MAP_MIN_TURNS) return null;

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <Tooltip>
                <TooltipTrigger
                    render={
                        <PopoverTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className={className}
                                    aria-label="会话地图"
                                />
                            }
                        />
                    }
                >
                    <ListTree size="1em" className="icon-md" />
                </TooltipTrigger>
                <TooltipContent>会话地图</TooltipContent>
            </Tooltip>
            <PopoverContent
                align="end"
                sideOffset={6}
                className="ask-map-header-popover flex flex-col p-2"
                aria-label="会话地图"
            >
                <div className="ask-map-popover__head mb-1 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2 pt-1 pb-1.5">
                    <span className="ask-map-popover__title text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-semibold text-[var(--foreground)]">
                        会话地图
                    </span>
                    <span className="ask-map-popover__count text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums">
                        {turns.length} 轮
                    </span>
                </div>
                {back}
                <ConversationMapList
                    turns={turns}
                    activeTurnId={activeTurnId}
                    onSelectTurn={jump}
                />
            </PopoverContent>
        </Popover>
    );
}
