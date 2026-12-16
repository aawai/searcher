import { useCallback, useEffect, useRef, useState } from "react";
import { ListTree } from "lucide-react";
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

function formatTurnNumber(index: number): string {
    return String(index).padStart(2, "0");
}

function ConversationMapList({
    turns,
    activeTurnId,
    onSelectTurn,
    onKeyDown,
    listRef,
}: {
    turns: readonly ConversationMapTurn[];
    activeTurnId: string | null;
    onSelectTurn: (userMessageId: string) => void;
    onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
    listRef?: React.RefObject<HTMLDivElement | null>;
}) {
    return (
        <div
            ref={listRef}
            className="ask-map-list"
            role="listbox"
            aria-label="对话轮次列表"
            onKeyDown={onKeyDown}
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
                        data-turn-id={turn.userMessageId}
                        className={`ask-map-item${
                            isActive ? " is-active" : ""
                        }${isFailed ? " is-failed" : ""}${
                            isInterrupted ? " is-interrupted" : ""
                        }`}
                        onClick={() => onSelectTurn(turn.userMessageId)}
                        title={turn.preview}
                    >
                        <span className="ask-map-item__index">
                            {formatTurnNumber(turn.index)}
                        </span>
                        <span className="ask-map-item__text">
                            {turn.preview}
                        </span>
                        {turn.branchCount > 1 && (
                            <span
                                className="ask-map-item__badge"
                                aria-label={`第 ${turn.branchIndex} 个分支，共 ${turn.branchCount} 个`}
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
 * Desktop edge tick rail with hover/focus floating popover directory.
 * Hidden automatically via container query on narrow viewports and touch devices.
 */
export function ConversationMapRail({
    turns,
    activeTurnId,
    onSelectTurn,
}: {
    turns: readonly ConversationMapTurn[];
    activeTurnId: string | null;
    onSelectTurn: (userMessageId: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const listRef = useRef<HTMLDivElement | null>(null);

    const clearCloseTimer = useCallback(() => {
        if (closeTimerRef.current !== null) {
            globalThis.clearTimeout(closeTimerRef.current);
            closeTimerRef.current = null;
        }
    }, []);

    useEffect(() => clearCloseTimer, [clearCloseTimer]);

    useEscapeLayer(open, () => setOpen(false), "overlay");

    if (turns.length < CONVERSATION_MAP_MIN_TURNS) return null;

    const handleEnter = () => {
        clearCloseTimer();
        setOpen(true);
    };

    const handleLeave = () => {
        clearCloseTimer();
        closeTimerRef.current = globalThis.setTimeout(() => {
            setOpen(false);
        }, 140);
    };

    const handleSelect = (userMessageId: string) => {
        onSelectTurn(userMessageId);
        setOpen(false);
    };

    const handleListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const container = listRef.current;
        if (!container) return;
        const items = Array.from(
            container.querySelectorAll<HTMLButtonElement>(".ask-map-item"),
        );
        if (items.length === 0) return;
        e.preventDefault();
        const currentIndex = items.indexOf(
            document.activeElement as HTMLButtonElement,
        );
        const delta = e.key === "ArrowDown" ? 1 : -1;
        const nextIndex = currentIndex < 0
            ? 0
            : (currentIndex + delta + items.length) % items.length;
        items[nextIndex]?.focus();
    };

    return (
        <nav
            className="ask-map-rail"
            aria-label="会话地图"
            data-open={open ? "true" : undefined}
            onMouseEnter={handleEnter}
            onMouseLeave={handleLeave}
            onFocus={handleEnter}
            onBlur={(e) => {
                if (
                    !e.currentTarget.contains(e.relatedTarget as Node | null)
                ) {
                    setOpen(false);
                }
            }}
        >
            <div className="ask-map-rail__ticks">
                {turns.map((turn) => {
                    const isActive = turn.userMessageId === activeTurnId;
                    const isFailed = turn.status === "failed";
                    return (
                        <button
                            key={turn.userMessageId}
                            type="button"
                            className={`ask-map-rail__tick${
                                isActive ? " is-active" : ""
                            }${isFailed ? " is-failed" : ""}`}
                            aria-label={`跳至第 ${turn.index} 轮：${turn.preview}`}
                            aria-current={isActive ? "location" : undefined}
                            onClick={() => handleSelect(turn.userMessageId)}
                        >
                            <span
                                className="ask-map-rail__bar"
                                aria-hidden="true"
                            />
                        </button>
                    );
                })}
            </div>

            {open && (
                <div
                    className="ask-map-popover"
                    role="region"
                    aria-label="会话地图目录"
                >
                    <div className="ask-map-popover__head">
                        <span className="ask-map-popover__title">会话地图</span>
                        <span className="ask-map-popover__count">
                            {turns.length} 轮
                        </span>
                    </div>
                    <ConversationMapList
                        turns={turns}
                        activeTurnId={activeTurnId}
                        onSelectTurn={handleSelect}
                        onKeyDown={handleListKeyDown}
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
                className="ask-map-header-popover"
                aria-label="会话地图"
            >
                <div className="ask-map-popover__head">
                    <span className="ask-map-popover__title">会话地图</span>
                    <span className="ask-map-popover__count">
                        {turns.length} 轮
                    </span>
                </div>
                <ConversationMapList
                    turns={turns}
                    activeTurnId={activeTurnId}
                    onSelectTurn={(id) => {
                        onSelectTurn(id);
                        setOpen(false);
                    }}
                />
            </PopoverContent>
        </Popover>
    );
}
