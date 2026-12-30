import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { visibleMessageText } from "@shared/ai/projection.ts";
import { ChevronDown, ChevronUp, List, Search, X } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import { useOptionalEscapeLayerStack } from "../../components/ui/escape-layer-stack.tsx";
import type { AiMessageDto } from "./types.ts";
import {
    formatShortcut,
    type ShortcutPlatform,
    SHORTCUTS,
} from "../shortcuts/shortcut-catalog.ts";

export const SEARCH_HOVER_OPEN_DELAY_MS = 140;
export const SEARCH_HOVER_CLOSE_DELAY_MS = 220;

export interface ConversationInlineSearchProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    focusKey?: number;
    conversationId?: string | null;
    messages: AiMessageDto[];
    status?: string;
    onSelectMessage: (messageId: string) => void;
    platform?: ShortcutPlatform;
}

interface HighlightedSnippet {
    before: string;
    match: string;
    after: string;
    prefixEllipsis: boolean;
    suffixEllipsis: boolean;
}

export function buildHighlightedSnippet(
    content: string,
    queryLower: string,
): HighlightedSnippet {
    const normalized = content.replace(/\s+/g, " ").trim();
    const lower = normalized.toLowerCase();
    const idx = lower.indexOf(queryLower);
    if (idx < 0 || !queryLower) {
        return {
            before: normalized.slice(0, 88),
            match: "",
            after: "",
            prefixEllipsis: false,
            suffixEllipsis: normalized.length > 88,
        };
    }

    const start = Math.max(0, idx - 32);
    const matchEnd = idx + queryLower.length;
    const end = Math.min(normalized.length, matchEnd + 56);

    return {
        before: normalized.slice(start, idx),
        match: normalized.slice(idx, matchEnd),
        after: normalized.slice(matchEnd, end),
        prefixEllipsis: start > 0,
        suffixEllipsis: end < normalized.length,
    };
}

function isFineHoverPointer(): boolean {
    if (typeof globalThis.matchMedia !== "function") return true;
    const mq = globalThis.matchMedia("(hover: hover) and (pointer: fine)");
    return mq.matches;
}

export function ConversationInlineSearch({
    open,
    onOpenChange,
    focusKey = 0,
    conversationId = null,
    messages,
    status,
    onSelectMessage,
    platform,
}: ConversationInlineSearchProps) {
    const [query, setQuery] = useState("");
    const [hoverOpen, setHoverOpen] = useState(false);
    const [resultsOpen, setResultsOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(0);

    const rootRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const triggerRef = useRef<HTMLButtonElement | null>(null);
    const resultsListRef = useRef<HTMLDivElement | null>(null);
    const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const hasJumpedRef = useRef(false);
    const prevConversationIdRef = useRef<string | null>(conversationId);
    const onOpenChangeRef = useCommittedRef(onOpenChange);
    const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const escapeStack = useOptionalEscapeLayerStack();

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

    const clearFocusTimer = useCallback(() => {
        if (focusTimerRef.current !== null) {
            globalThis.clearTimeout(focusTimerRef.current);
            focusTimerRef.current = null;
        }
    }, []);

    const clearAllTimers = useCallback(() => {
        clearOpenTimer();
        clearCloseTimer();
        clearFocusTimer();
        if (restoreTimerRef.current !== null) {
            globalThis.clearTimeout(restoreTimerRef.current);
            restoreTimerRef.current = null;
        }
    }, [clearOpenTimer, clearCloseTimer, clearFocusTimer]);

    const closeSearch = useCallback(
        (restoreTriggerFocus = false) => {
            clearAllTimers();
            setHoverOpen(false);
            setResultsOpen(false);
            setQuery("");
            setActiveIndex(0);
            hasJumpedRef.current = false;
            onOpenChangeRef.current(false);
            if (restoreTriggerFocus) {
                restoreTimerRef.current = globalThis.setTimeout(() => {
                    restoreTimerRef.current = null;
                    triggerRef.current?.focus();
                }, 0);
            }
        },
        [clearAllTimers, onOpenChangeRef],
    );

    const isExpanded = open || hoverOpen;
    const trimmed = query.trim().toLowerCase();

    const searchable = !!trimmed && !status;
    const visible = useMemo(
        () => searchable
            ? messages.map((message) => ({
                id: message.id,
                role: message.role,
                createdAt: message.createdAt,
                content: visibleMessageText(message),
            }))
            : [],
        [messages, searchable],
    );
    const results = useMemo(
        () => visible.filter((m) => m.content.toLowerCase().includes(trimmed)),
        [visible, trimmed],
    );

    const safeActiveIndex = results.length > 0
        ? Math.min(activeIndex, results.length - 1)
        : 0;
    const searchHint = formatShortcut(SHORTCUTS.askFind.binding, platform);

    // Cleanup timers on unmount
    useEffect(() => clearAllTimers, [clearAllTimers]);

    // Reset & close when switching conversations
    useEffect(() => {
        const conversationChanged =
            prevConversationIdRef.current !== conversationId;
        prevConversationIdRef.current = conversationId;
        if (conversationChanged) {
            clearAllTimers();
            setHoverOpen(false);
            setResultsOpen(false);
            setQuery("");
            setActiveIndex(0);
            hasJumpedRef.current = false;
            if (open) {
                onOpenChangeRef.current(false);
            }
        }
    }, [conversationId, open, clearAllTimers, onOpenChangeRef]);

    // Focus input when opened or re-triggered via shortcut/menu
    useEffect(() => {
        if (!open) return;
        clearFocusTimer();
        // Short delay ensures closing DropdownMenu does not steal focus back
        focusTimerRef.current = globalThis.setTimeout(() => {
            focusTimerRef.current = null;
            const input = inputRef.current;
            if (!input) return;
            input.focus();
            if (input.value.length > 0) {
                input.select();
            }
        }, 30);
        if (trimmed) {
            setResultsOpen(true);
        }
        return clearFocusTimer;
    }, [open, focusKey, clearFocusTimer]);

    // Register with EscapeLayerStack so Escape closes inline search before the window
    useLayoutEffect(() => {
        if (!open || !escapeStack) return;
        return escapeStack.register("window-overlay", () => {
            closeSearch(true);
        });
    }, [open, escapeStack, closeSearch]);

    // Outside pointerdown: close if empty, otherwise fold dropdown while keeping bar open.
    // When clicking a sibling button inside the same `.ask-header__right` pill, defer closing
    // until after pointerup/click so the sibling does not shift away before receiving click.
    useEffect(() => {
        if (!open) return;
        let pendingTimer: ReturnType<typeof setTimeout> | null = null;
        let releaseHandler: (() => void) | null = null;

        const clearPendingClose = () => {
            if (releaseHandler) {
                document.removeEventListener("pointerup", releaseHandler, true);
                document.removeEventListener(
                    "pointercancel",
                    releaseHandler,
                    true,
                );
                releaseHandler = null;
            }
            if (pendingTimer !== null) {
                globalThis.clearTimeout(pendingTimer);
                pendingTimer = null;
            }
        };

        const handlePointerDown = (e: PointerEvent) => {
            const root = rootRef.current;
            const target = e.target as Node | null;
            if (!root || !target || root.contains(target)) return;
            if (!trimmed) {
                const headerRight = root.parentElement;
                if (
                    headerRight?.classList.contains("ask-header__right") &&
                    headerRight.contains(target)
                ) {
                    clearPendingClose();
                    releaseHandler = () => {
                        if (releaseHandler) {
                            document.removeEventListener(
                                "pointerup",
                                releaseHandler,
                                true,
                            );
                            document.removeEventListener(
                                "pointercancel",
                                releaseHandler,
                                true,
                            );
                            releaseHandler = null;
                        }
                        pendingTimer = globalThis.setTimeout(() => {
                            pendingTimer = null;
                            closeSearch(false);
                        }, 0);
                    };
                    document.addEventListener(
                        "pointerup",
                        releaseHandler,
                        true,
                    );
                    document.addEventListener(
                        "pointercancel",
                        releaseHandler,
                        true,
                    );
                    return;
                }
                closeSearch(false);
            } else {
                setResultsOpen(false);
            }
        };
        document.addEventListener("pointerdown", handlePointerDown);
        return () => {
            clearPendingClose();
            document.removeEventListener("pointerdown", handlePointerDown);
        };
    }, [open, trimmed, closeSearch]);

    // Scroll active result item into view when cycling with arrow keys
    useEffect(() => {
        if (!resultsOpen || results.length === 0) return;
        const list = resultsListRef.current;
        if (!list) return;
        const activeEl = list.querySelector<HTMLElement>(
            '[aria-selected="true"]',
        );
        activeEl?.scrollIntoView?.({ block: "nearest" });
    }, [safeActiveIndex, resultsOpen, results.length]);

    const stepMatch = useCallback(
        (delta: 1 | -1) => {
            if (results.length === 0) return;
            const nextIdx = hasJumpedRef.current
                ? (safeActiveIndex + delta + results.length) % results.length
                : delta > 0
                ? safeActiveIndex
                : results.length - 1;
            setActiveIndex(nextIdx);
            hasJumpedRef.current = true;
            onSelectMessage(results[nextIdx].id);
        },
        [results, safeActiveIndex, onSelectMessage],
    );

    const handleSelectResult = useCallback(
        (idx: number) => {
            const target = results[idx];
            if (!target) return;
            setActiveIndex(idx);
            hasJumpedRef.current = true;
            onSelectMessage(target.id);
            setResultsOpen(false);
            if (
                typeof globalThis.matchMedia === "function" &&
                globalThis.matchMedia("(pointer: coarse)").matches
            ) {
                inputRef.current?.blur();
            }
        },
        [results, onSelectMessage],
    );

    const handleMouseEnter = () => {
        if (!isFineHoverPointer()) return;
        clearCloseTimer();
        if (!open && !hoverOpen) {
            clearOpenTimer();
            openTimerRef.current = globalThis.setTimeout(() => {
                openTimerRef.current = null;
                setHoverOpen(true);
            }, SEARCH_HOVER_OPEN_DELAY_MS);
        }
    };

    const handleMouseLeave = () => {
        if (!isFineHoverPointer()) return;
        clearOpenTimer();
        if (!open && hoverOpen) {
            clearCloseTimer();
            closeTimerRef.current = globalThis.setTimeout(() => {
                closeTimerRef.current = null;
                setHoverOpen(false);
            }, SEARCH_HOVER_CLOSE_DELAY_MS);
        }
    };

    const handleTriggerClick = () => {
        clearAllTimers();
        if (!open) {
            onOpenChange(true);
            return;
        }
        if (trimmed) {
            inputRef.current?.focus();
            inputRef.current?.select();
            setResultsOpen(true);
            return;
        }
        closeSearch(false);
    };

    const handleRootKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        if (open && !escapeStack) {
            e.preventDefault();
            e.stopPropagation();
            closeSearch(true);
        } else if (hoverOpen && !open) {
            e.preventDefault();
            clearAllTimers();
            setHoverOpen(false);
        }
    };

    const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
            e.preventDefault();
            if (results.length > 0) {
                stepMatch(e.shiftKey ? -1 : 1);
            }
        } else if (e.key === "ArrowDown") {
            if (resultsOpen && results.length > 0) {
                e.preventDefault();
                setActiveIndex((prev) => (prev + 1) % results.length);
            }
        } else if (e.key === "ArrowUp") {
            if (resultsOpen && results.length > 0) {
                e.preventDefault();
                setActiveIndex(
                    (prev) => (prev - 1 + results.length) % results.length,
                );
            }
        }
    };

    return (
        <div
            ref={rootRef}
            className="ask-inline-search relative inline-flex min-w-0 items-center gap-1"
            data-expanded={isExpanded ? "true" : undefined}
            data-open={open ? "true" : undefined}
            data-has-query={trimmed ? "true" : undefined}
            onMouseEnter={handleMouseEnter}
            onMouseLeave={handleMouseLeave}
            onKeyDown={handleRootKeyDown}
        >
            <div className="ask-inline-search__bar inline-flex min-w-0 items-center rounded-[var(--radius-pill)]">
                <Button
                    ref={triggerRef}
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="ask-header__icon-btn ask-inline-search__trigger shrink-0"
                    onClick={handleTriggerClick}
                    aria-label={open
                        ? "聚焦搜索框"
                        : `对话内搜索（${searchHint}）`}
                    aria-expanded={isExpanded}
                >
                    <Search
                        size="1em"
                        className="icon-md"
                        aria-hidden="true"
                    />
                </Button>

                <div
                    className="ask-inline-search__collapsible flex min-w-0 items-center gap-1 overflow-hidden"
                    aria-hidden={!isExpanded}
                >
                    <Input
                        ref={inputRef}
                        type="search"
                        variant="search"
                        placeholder="查找当前对话…"
                        aria-label="搜索当前对话消息"
                        className="ask-inline-search__input w-full min-w-0 flex-1"
                        tabIndex={isExpanded ? 0 : -1}
                        value={query}
                        onFocus={() => {
                            clearAllTimers();
                            if (!open) onOpenChange(true);
                            if (trimmed) setResultsOpen(true);
                        }}
                        onChange={(e) => {
                            const next = e.target.value;
                            setQuery(next);
                            setActiveIndex(0);
                            hasJumpedRef.current = false;
                            setResultsOpen(next.trim().length > 0);
                            if (!open && next.length > 0) {
                                onOpenChange(true);
                            }
                        }}
                        onKeyDown={handleInputKeyDown}
                    />

                    {trimmed && (
                        <>
                            <div className="ask-inline-search__desktop-controls inline-flex shrink-0 items-center gap-0.5">
                                <span
                                    className="ask-inline-search__count px-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] whitespace-nowrap text-[var(--muted)] tabular-nums"
                                    data-empty={!status && results.length === 0
                                        ? "true"
                                        : undefined}
                                    aria-live="polite"
                                >
                                    {results.length > 0
                                        ? `${
                                            safeActiveIndex + 1
                                        }/${results.length}`
                                        : status ? "…" : "0/0"}
                                </span>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="ask-inline-search__nav-btn"
                                    aria-label="上一个匹配"
                                    disabled={results.length === 0}
                                    onClick={() => stepMatch(-1)}
                                >
                                    <ChromeIcon
                                        name="chevron-up"
                                        fallback={ChevronUp}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="ask-inline-search__nav-btn"
                                    aria-label="下一个匹配"
                                    disabled={results.length === 0}
                                    onClick={() => stepMatch(1)}
                                >
                                    <ChromeIcon
                                        name="chevron-down"
                                        fallback={ChevronDown}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </Button>
                            </div>

                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="ask-inline-search__clear-btn"
                                aria-label="清空搜索"
                                onClick={() => {
                                    setQuery("");
                                    setActiveIndex(0);
                                    setResultsOpen(false);
                                    hasJumpedRef.current = false;
                                    inputRef.current?.focus();
                                }}
                            >
                                <ChromeIcon
                                    name="close"
                                    fallback={X}
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                            </Button>
                        </>
                    )}

                    {open && (
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="ask-inline-search__close-btn"
                            aria-label="关闭搜索"
                            onClick={() => closeSearch(true)}
                        >
                            <ChromeIcon
                                name="close"
                                fallback={X}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Button>
                    )}
                </div>
            </div>

            {open && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="ask-inline-search__cancel-btn"
                    onClick={() => closeSearch(false)}
                >
                    取消
                </Button>
            )}

            {open && trimmed && !resultsOpen && (
                <div
                    className="ask-inline-search__mobile-stepper"
                    role="region"
                    aria-label="匹配结果导航"
                >
                    <span className="ask-inline-search__mobile-stepper-count text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums">
                        {results.length > 0
                            ? `第 ${safeActiveIndex + 1} / ${results.length} 条`
                            : status ?? "无匹配消息"}
                    </span>
                    <div className="ask-inline-search__mobile-stepper-actions inline-flex items-center gap-0.5">
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="ask-inline-search__mobile-nav-btn"
                            aria-label="上一个匹配"
                            disabled={results.length === 0}
                            onClick={() => stepMatch(-1)}
                        >
                            <ChevronUp
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="ask-inline-search__mobile-nav-btn"
                            aria-label="下一个匹配"
                            disabled={results.length === 0}
                            onClick={() => stepMatch(1)}
                        >
                            <ChevronDown
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Button>
                        {results.length > 0 && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="ask-inline-search__mobile-list-btn"
                                aria-label="展开匹配列表"
                                onClick={() => setResultsOpen(true)}
                            >
                                <List
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>列表</span>
                            </Button>
                        )}
                    </div>
                </div>
            )}

            {open && trimmed && resultsOpen && (
                <div
                    className="ask-inline-search__results-panel flex flex-col rounded-[var(--radius-lg)] p-2"
                    role="region"
                    aria-label="对话搜索结果"
                >
                    <div className="ask-inline-search__results-head mb-1 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-2 pt-1 pb-1.5 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                        <span className="ask-inline-search__results-summary font-medium text-[var(--foreground)] tabular-nums">
                            {results.length > 0
                                ? `找到 ${results.length} 条匹配`
                                : status ?? "无匹配消息"}
                        </span>
                        {results.length > 0 && (
                            <>
                                <span
                                    className="ask-inline-search__results-hint text-[var(--muted)]"
                                    aria-hidden="true"
                                >
                                    Enter 跳转
                                </span>
                                {results.length > 1 && (
                                    <div className="ask-inline-search__results-mobile-nav">
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="ask-inline-search__mobile-nav-btn"
                                            aria-label="上一个匹配"
                                            onClick={() => stepMatch(-1)}
                                        >
                                            <ChevronUp
                                                size="1em"
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                        </Button>
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="ask-inline-search__mobile-nav-btn"
                                            aria-label="下一个匹配"
                                            onClick={() => stepMatch(1)}
                                        >
                                            <ChevronDown
                                                size="1em"
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                        </Button>
                                    </div>
                                )}
                            </>
                        )}
                    </div>

                    <div
                        ref={resultsListRef}
                        className="ask-inline-search__results flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain"
                        role="listbox"
                        aria-label="匹配消息列表"
                    >
                        {results.map((m, idx) => {
                            const snippet = buildHighlightedSnippet(
                                m.content,
                                trimmed,
                            );
                            const isActive = idx === safeActiveIndex;
                            return (
                                <Button
                                    type="button"
                                    variant="content"
                                    role="option"
                                    aria-selected={isActive}
                                    key={m.id}
                                    onClick={() => handleSelectResult(idx)}
                                    className={`ask-search-result flex w-full flex-col items-stretch gap-1 rounded-[var(--control-radius)] px-2.5 py-2 text-left${
                                        isActive ? " is-active" : ""
                                    }`}
                                >
                                    <span className="ask-search-result__meta flex items-center justify-between gap-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                        <span className="ask-search-result__role font-medium text-[var(--foreground)]">
                                            {m.role === "user" ? "你" : "AI"}
                                        </span>
                                        <span>
                                            {new Date(m.createdAt)
                                                .toLocaleTimeString()}
                                        </span>
                                    </span>
                                    <span className="ask-search-result__snippet line-clamp-2 overflow-hidden">
                                        {snippet.prefixEllipsis ? "…" : ""}
                                        {snippet.before}
                                        {snippet.match && (
                                            <mark className="ask-search-highlight rounded-[3px] px-0.5 font-medium text-[var(--foreground)]">
                                                {snippet.match}
                                            </mark>
                                        )}
                                        {snippet.after}
                                        {snippet.suffixEllipsis ? "…" : ""}
                                    </span>
                                </Button>
                            );
                        })}
                        {!status && results.length === 0 && (
                            <div className="ask-inline-search__empty py-4 text-center text-[var(--muted)]">
                                无匹配消息
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
