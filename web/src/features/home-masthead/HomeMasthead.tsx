import { ChevronDown, ChevronUp } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import {
    type CSSProperties,
    type JSX,
    lazy,
    Suspense,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import type { HomeContinueDto, UserDto, VisualStyle } from "@shared/contracts.ts";
import type { DocumentDto } from "@shared/documents.ts";
import type { WallpaperPresentation } from "@shared/wallpaper-presentation.ts";
import { ApiError } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { usePageHost } from "../../app/page-host.tsx";
import { routes } from "../../app/routes.ts";
import { Button } from "../../components/ui/button.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { focusContainer } from "../../components/ui/focus-recovery.ts";
import {
    type BackdropPolarity,
    type MastheadBands,
    type MastheadBandTone,
    resolveBackdropPolarity,
    resolveMastheadBackdrop,
} from "../../design-system/wallpaper-accent.ts";
import { calmDateTimeAttribute } from "../home-calm/calm-clock.ts";
import { continueEntries } from "../home-calm/continue-line.ts";
import { useCalmClock } from "../home-calm/useHomeCalm.ts";
import type { HomeNoteItem } from "../home-layouts/home-notes.ts";
import { submitHomeTask } from "../home-layouts/home-inbox.ts";
import {
    captureDocumentWrite,
    captureUnresolvedWrite,
    READ_ONLY_MESSAGE,
} from "../documents/document-readonly.ts";
import type { SafeRect } from "../home-layouts/home-viewport.ts";
import { appendTaskToMarkdown } from "./masthead-quick-todo.ts";
import {
    buildMastheadStamp,
    mastheadDateParts,
    mastheadPeekMetrics,
    mastheadPlacement,
    mastheadSideAnchor,
    type MastheadStorage,
    readMastheadSideCollapsed,
    resolveMastheadSwipe,
    writeMastheadSideCollapsed,
} from "./masthead-layout.ts";
import "./home-masthead.css";

const MastheadSections = lazy(() =>
    import("./MastheadSections.tsx").then((m) => ({
        default: m.MastheadSections,
    }))
);

/** The home wallpaper as the wallpaper surface renders it. */
export interface MastheadWallpaper {
    /** Empty when the home has no image wallpaper overlay. */
    source: string;
    mastheadBands?: MastheadBands | null;
    topBand?: MastheadBandTone | null;
    lightness?: number | null;
    presentation: WallpaperPresentation;
}

export interface HomeMastheadProps {
    user: UserDto | null;
    notes: readonly HomeNoteItem[];
    inboxNote?: HomeNoteItem | null;
    notesLoading: boolean;
    onTaskDocumentUpdated?: (document: DocumentDto) => void;
    showDate: boolean;
    showTime: boolean;
    /** Signed in and showHomeContinue. */
    showContinue: boolean;
    continueCandidates: HomeContinueDto | null;
    /** appearance.homeMastheadCollapsed — initial state in narrow mode. */
    collapsedByDefault: boolean;
    visualStyle: VisualStyle;
    /** Active resolved theme polarity (`"light"` or `"dark"`). */
    scheme: "light" | "dark";
    /**
     * The home wallpaper: its focal point picks the side, and an active image
     * enables the zero-blur ambient cushion and optical text soft shadows.
     */
    wallpaper: MastheadWallpaper;
    viewportWidth: number;
    availableRect: SafeRect;
    /** Undocked search target in viewport px; null before first measure. */
    searchRect: SafeRect | null;
    onOpenNote: (note: HomeNoteItem, origin?: HTMLElement | null) => void;
    onOpenDocument: (id: string, origin?: HTMLElement | null) => void;
    onOpenConversationOrigin?: (origin: HTMLElement | null) => void;
    onOpenNotes: (origin?: HTMLElement | null) => void;
    onToggleTask: (note: HomeNoteItem, index: number, checked: boolean) => void;
    onUnpin: (note: HomeNoteItem) => void;
    onDelete: (note: HomeNoteItem) => Promise<void>;
    /** Full new id order; resolves after save, rejects after rollback. */
    onReorder: (ids: string[]) => Promise<void>;
    /**
     * Narrow mode only: the rect the search box docks to while the expanded
     * sheet covers the home; null when the sheet is closed or in side mode.
     */
    onSearchDockChange: (dock: SafeRect | null) => void;
}

const SWIPE_IGNORE_SELECTOR =
    "input, textarea, select, button, a, [role='dialog'], [role='menu'], [role='listbox'], .window-frame";

function browserLocalStorage(): MastheadStorage | null {
    try {
        return typeof localStorage === "undefined" ? null : localStorage;
    } catch {
        return null;
    }
}

export function HomeMasthead({
    user,
    notes,
    inboxNote = null,
    notesLoading,
    onTaskDocumentUpdated,
    showDate,
    showTime,
    showContinue,
    continueCandidates,
    collapsedByDefault,
    visualStyle,
    scheme,
    wallpaper,
    viewportWidth,
    availableRect,
    searchRect,
    onOpenNote,
    onOpenDocument,
    onOpenConversationOrigin,
    onOpenNotes,
    onToggleTask,
    onUnpin,
    onDelete,
    onReorder,
    onSearchDockChange,
}: HomeMastheadProps): JSX.Element | null {
    const { Link, active: hostActive } = usePageHost();
    const editorial = visualStyle === "vivid";
    const now = useCalmClock(showTime ? "minute" : "day");
    const dateParts = useMemo(() => mastheadDateParts(now), [now]);

    const focalX = wallpaper.source
        ? wallpaper.presentation.composition.focalX
        : 0.5;
    const placement = useMemo(
        () =>
            mastheadPlacement({
                viewportWidth,
                availableRect,
                searchRect,
                focalX,
                editorial,
            }),
        [viewportWidth, availableRect, searchRect, focalX, editorial],
    );

    // Narrow mode collapse follows cloud preference (`appearance.homeMastheadCollapsed`).
    const [collapsed, setCollapsed] = useState(collapsedByDefault);
    useEffect(() => {
        setCollapsed(collapsedByDefault);
    }, [collapsedByDefault]);

    // Wide side mode collapse is device-local, isolated by user identity (`user?.id ?? "guest"`).
    const identityId = user?.id ?? null;
    const [sideCollapsed, setSideCollapsed] = useState(() =>
        readMastheadSideCollapsed(browserLocalStorage(), identityId)
    );
    const [sideMotion, setSideMotion] = useState(false);
    useEffect(() => {
        setSideMotion(false);
        setSideCollapsed(
            readMastheadSideCollapsed(browserLocalStorage(), identityId),
        );
    }, [identityId]);

    const sideFocusIntentRef = useRef<"stamp" | "column" | null>(null);
    const sideStampRef = useRef<HTMLButtonElement>(null);
    const sideCollapseRef = useRef<HTMLButtonElement>(null);
    const sideColumnRef = useRef<HTMLDivElement>(null);

    const toggleSideCollapsed = useCallback((next: boolean) => {
        sideFocusIntentRef.current = next ? "stamp" : "column";
        setSideMotion(true);
        setSideCollapsed(next);
        writeMastheadSideCollapsed(browserLocalStorage(), identityId, next);
    }, [identityId]);

    useEffect(() => {
        if (placement.mode !== "side") return;
        const intent = sideFocusIntentRef.current;
        if (!intent) return;
        if (sideCollapsed && intent === "stamp") {
            sideFocusIntentRef.current = null;
            sideStampRef.current?.focus();
        } else if (!sideCollapsed && intent === "column") {
            sideFocusIntentRef.current = null;
            (sideCollapseRef.current ?? sideColumnRef.current)?.focus();
        }
    }, [placement.mode, sideCollapsed]);

    const taskSources = useMemo(() => {
        const list: HomeNoteItem[] = [];
        if (inboxNote) list.push(inboxNote);
        for (const note of notes) {
            if (note.id !== inboxNote?.id) list.push(note);
        }
        return list;
    }, [inboxNote, notes]);

    const [openTaskCount, setOpenTaskCount] = useState(0);
    useEffect(() => {
        if (!user || taskSources.length === 0) {
            setOpenTaskCount(0);
            return;
        }
        // When collapsed in wide mode, MastheadSections is unmounted; lazily
        // count open tasks so the collapsed date stamp stays accurate on reload.
        if (!(placement.mode === "side" && sideCollapsed)) return;
        let cancelled = false;
        void import("./masthead-notes.ts").then(
            ({ aggregateMastheadTasks }) => {
                if (!cancelled) {
                    setOpenTaskCount(aggregateMastheadTasks(taskSources).open);
                }
            },
        ).catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [user, taskSources, placement.mode, sideCollapsed]);

    const quickAddQueueRef = useRef<Map<string, Promise<unknown>>>(new Map());
    const ownerRef = useCommittedRef(identityId);
    const inboxIdRef = useCommittedRef(inboxNote?.id);

    const handleQuickAddTask = useCallback(
        (
            targetNoteId: string | null,
            rawText: string,
        ): Promise<
            | { ok: true; document: DocumentDto }
            | { ok: false; conflict?: boolean; message: string }
        > => {
            if (!appendTaskToMarkdown("", rawText)) {
                return Promise.resolve({
                    ok: false,
                    message: "请输入待办内容",
                });
            }

            const targetId = targetNoteId || inboxNote?.id;
            const queueKey = targetId ?? "__inbox__";
            const rejected = { ok: false, message: READ_ONLY_MESSAGE } as const;
            if (!identityId) return Promise.resolve(rejected);
            const gate = targetId
                ? captureDocumentWrite(identityId, targetId)
                : captureUnresolvedWrite(identityId);
            const canWrite = (id = targetId) =>
                ownerRef.current === identityId && (!id || gate(id));
            if (!canWrite()) return Promise.resolve(rejected);
            const run = async (): Promise<
                | { ok: true; document: DocumentDto }
                | { ok: false; conflict?: boolean; message: string }
            > => {
                try {
                    if (!canWrite()) return rejected;
                    const updated = await submitHomeTask(
                        identityId,
                        targetId,
                        rawText,
                        () => inboxIdRef.current,
                        canWrite,
                    );
                    if (!updated || ownerRef.current !== identityId) {
                        return rejected;
                    }
                    onTaskDocumentUpdated?.(updated);
                    return { ok: true, document: updated };
                } catch (cause: unknown) {
                    if (cause instanceof ApiError && cause.code === 409) {
                        return {
                            ok: false,
                            conflict: true,
                            message: "文档已在别处修改，请重试",
                        };
                    }
                    if (cause instanceof ApiError && cause.code === 404) {
                        return {
                            ok: false,
                            message: "目标文档不存在或已删除",
                        };
                    }
                    return {
                        ok: false,
                        message: cause instanceof Error
                            ? cause.message
                            : "添加待办失败",
                    };
                }
            };

            // Serialize quick-add mutations per target so rapid consecutive Enters
            // never race on the same document version.
            const prev = quickAddQueueRef.current.get(queueKey) ??
                Promise.resolve();
            const current = prev.catch(() => {}).then(run);
            quickAddQueueRef.current.set(queueKey, current);
            void current.finally(() => {
                if (quickAddQueueRef.current.get(queueKey) === current) {
                    quickAddQueueRef.current.delete(queueKey);
                }
            });
            return current;
        },
        [identityId, inboxNote?.id, onTaskDocumentUpdated, ownerRef, inboxIdRef],
    );

    const continueList = useMemo(
        () => user && showContinue ? continueEntries(continueCandidates) : [],
        [user, showContinue, continueCandidates],
    );
    const hasHeader = showDate || showTime;
    const hasNotes = Boolean(user) && !notesLoading && notes.length > 0;
    const showMastheadSections = Boolean(user) && !notesLoading;
    const hasSignedInContent = Boolean(user) &&
        (continueList.length > 0 || showMastheadSections);
    const isCompactSide = placement.mode === "side" && !hasSignedInContent;

    const scrollRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const sheetRef = useRef<HTMLDivElement>(null);
    const peekRef = useRef<HTMLButtonElement>(null);
    const [overflowBottom, setOverflowBottom] = useState(false);

    const updateOverflow = useCallback(() => {
        const element = scrollRef.current;
        if (!element || isCompactSide) {
            setOverflowBottom(false);
            return;
        }
        const hasOverflow = element.scrollHeight > element.clientHeight + 2 &&
            element.scrollTop + element.clientHeight < element.scrollHeight - 2;
        setOverflowBottom(hasOverflow);
    }, [isCompactSide]);

    // Watch both scroll container and inner content (lazy sections, tasks, web
    // fonts, and height transitions) to drive the bottom scroll-fade mask.
    useLayoutEffect(() => {
        updateOverflow();
        const element = scrollRef.current;
        if (!element) return;
        const observer = new ResizeObserver(updateOverflow);
        observer.observe(element);
        if (contentRef.current) observer.observe(contentRef.current);
        return () => observer.disconnect();
    }, [
        updateOverflow,
        placement.mode,
        collapsed,
        sideCollapsed,
        hasNotes,
        notes.length,
        showDate,
        showTime,
        showContinue,
    ]);

    const isNarrow = placement.mode === "narrow";
    const isGuest = user === null;
    const effectiveCollapsed = isNarrow ? (isGuest ? true : collapsed) : false;
    const canSideCollapse = placement.mode === "side" && hasSignedInContent;
    const effectiveSideCollapsed = canSideCollapse && sideCollapsed;
    const sheetOpen = isNarrow && !effectiveCollapsed;
    const searchDock = placement.mode === "narrow" && sheetOpen
        ? placement.searchDock
        : null;

    // Collapsed, the narrow masthead shows only its first block; the peek is
    // that block's height (plus room for the text halo), capped above the
    // search box.
    const [peekBlockHeight, setPeekBlockHeight] = useState<number | null>(
        null,
    );
    useLayoutEffect(() => {
        const block = contentRef.current?.firstElementChild;
        if (!isNarrow || !block) {
            setPeekBlockHeight(null);
            return;
        }
        const measure = () =>
            setPeekBlockHeight(block.getBoundingClientRect().height);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(block);
        return () => observer.disconnect();
    }, [isNarrow, effectiveCollapsed, showDate, showTime, showContinue, notes.length]);

    const peekMetrics = placement.mode === "narrow"
        ? mastheadPeekMetrics(placement.peek.height, peekBlockHeight)
        : null;
    const peekHeight = peekMetrics?.height ?? 0;
    const peekFadeTail = peekMetrics?.fadeTail ?? 0;
    const peekHidden = isNarrow &&
        effectiveCollapsed &&
        (peekMetrics?.hidden ?? false);

    useLayoutEffect(() => {
        const desktopHidden = Boolean(
            contentRef.current?.closest("[hidden]") ??
                sideColumnRef.current?.closest("[hidden]") ??
                sideStampRef.current?.closest("[hidden]"),
        );
        if (!desktopHidden && placement.mode === "side") {
            document.documentElement.dataset.mastheadSide = placement.side;
        } else {
            delete document.documentElement.dataset.mastheadSide;
        }
        return () => {
            delete document.documentElement.dataset.mastheadSide;
        };
    }, [hostActive, placement, effectiveSideCollapsed]);

    useLayoutEffect(() => {
        const sheet = sheetRef.current;
        if (!sheet) return;
        if (isNarrow && effectiveCollapsed) {
            sheet.style.setProperty("--peek-fade-tail", `${peekFadeTail}px`);
        } else {
            sheet.style.removeProperty("--peek-fade-tail");
        }
    }, [isNarrow, effectiveCollapsed, peekFadeTail]);

    useLayoutEffect(() => {
        onSearchDockChange(searchDock);
    }, [onSearchDockChange, searchDock]);

    // The peek is the expand control; focus it again once the sheet closes by
    // Escape or 收起. Collapsing also scrolls the masthead back to its top so
    // the peek shows the date block.
    const focusPeekOnCollapse = useRef(false);
    useEffect(() => {
        if (!effectiveCollapsed) return;
        scrollRef.current?.scrollTo({ top: 0 });
        if (!focusPeekOnCollapse.current) return;
        focusPeekOnCollapse.current = false;
        const target = peekRef.current ??
            sheetRef.current?.closest(".home")?.querySelector<HTMLInputElement>("#search-query");
        target?.focus({ preventScroll: true });
    }, [effectiveCollapsed]);

    // Focusing the docked search box closes the sheet; the box returns to its
    // anchor with focus kept, and suggestions open in their usual place.
    useEffect(() => {
        if (!sheetOpen) return;
        const onFocusIn = (event: FocusEvent) => {
            if (
                event.target instanceof Element &&
                event.target.closest(".search-form-wrap")
            ) {
                setCollapsed(true);
            }
        };
        document.addEventListener("focusin", onFocusIn);
        return () => document.removeEventListener("focusin", onFocusIn);
    }, [sheetOpen]);

    // The open sheet is not modal: the Dock and undo feedback stay usable.
    useEscapeLayer(hostActive && sheetOpen, () => {
        focusPeekOnCollapse.current = true;
        setCollapsed(true);
    });

    // Narrow mode touch swipe: swipe down on home blank area expands; swipe up collapses when scrolled to top.
    useEffect(() => {
        if (!hostActive || !isNarrow || isGuest) return;
        let startX = 0;
        let startY = 0;
        let tracking = false;

        const canStartSwipe = (target: EventTarget | null): boolean => {
            if (!(target instanceof Element)) return false;
            // The peek is a button but swiping down on it is the main way in.
            if (target.closest(".home-masthead__peek")) return true;
            if (target.closest(SWIPE_IGNORE_SELECTOR)) return false;
            if (effectiveCollapsed) {
                return Boolean(target.closest(".home, .app-shell"));
            }
            return true;
        };

        const beginSwipe = (
            target: EventTarget | null,
            x: number,
            y: number,
        ) => {
            tracking = canStartSwipe(target);
            if (tracking) {
                startX = x;
                startY = y;
            }
        };
        const endSwipe = (x: number, y: number) => {
            if (!tracking) return;
            tracking = false;
            const action = resolveMastheadSwipe({
                deltaX: x - startX,
                deltaY: y - startY,
                collapsed: effectiveCollapsed,
                panelScrollTop: scrollRef.current?.scrollTop ?? 0,
            });
            if (action === "expand") setCollapsed(false);
            else if (action === "collapse") setCollapsed(true);
        };
        const onTouchStart = (event: TouchEvent) => {
            if (event.touches.length === 1) {
                beginSwipe(
                    event.target,
                    event.touches[0].clientX,
                    event.touches[0].clientY,
                );
            }
        };
        const onTouchEnd = (event: TouchEvent) => {
            const touch = event.changedTouches[0];
            if (touch) endSwipe(touch.clientX, touch.clientY);
        };
        const onPointerDown = (event: PointerEvent) => {
            if (event.pointerType === "touch") {
                beginSwipe(event.target, event.clientX, event.clientY);
            }
        };
        const onPointerUp = (event: PointerEvent) => {
            if (event.pointerType === "touch") {
                endSwipe(event.clientX, event.clientY);
            }
        };

        document.addEventListener("touchstart", onTouchStart, {
            passive: true,
        });
        document.addEventListener("touchend", onTouchEnd, { passive: true });
        document.addEventListener("pointerdown", onPointerDown, {
            passive: true,
        });
        document.addEventListener("pointerup", onPointerUp, { passive: true });
        return () => {
            document.removeEventListener("touchstart", onTouchStart);
            document.removeEventListener("touchend", onTouchEnd);
            document.removeEventListener("pointerdown", onPointerDown);
            document.removeEventListener("pointerup", onPointerUp);
        };
    }, [hostActive, isNarrow, isGuest, effectiveCollapsed]);

    if (!hasHeader && !hasSignedInContent && (!user || isNarrow && isGuest)) {
        return null;
    }

    // Collapsed masthead (narrow or wide): the open task count rides on the time line.
    // Visual only; the expand button's accessible name carries it for assistive tech.
    const peekTaskCount =
        user && (isNarrow ? effectiveCollapsed : effectiveSideCollapsed)
            ? openTaskCount
            : 0;
    const showPeekChevron = isNarrow && effectiveCollapsed && !isGuest;
    const peekChevron = showPeekChevron && (
        <ChromeIcon
            name="chevron-down"
            fallback={ChevronDown}
            size="1em"
            className="icon-sm home-masthead__peek-chevron shrink-0 inline-block align-middle text-[var(--muted)]"
            aria-hidden="true"
        />
    );
    const peekTasks = peekTaskCount > 0 && (
        <span className="home-masthead__peek-tasks text-[var(--accent)]" aria-hidden="true">
            {peekTaskCount} 待办
        </span>
    );
    const peekSeparator = peekTasks && (
        <span className="home-masthead__time-sep mx-[var(--space-1)] text-[var(--muted)]" aria-hidden="true">
            ·
        </span>
    );

    const sideCollapseButton = canSideCollapse && !effectiveSideCollapsed && (
        <Button
            ref={sideCollapseRef}
            type="button"
            variant="ghost"
            size="icon"
            className="home-masthead__side-collapse ui-focus-ring"
            aria-label="收起今日概览"
            aria-expanded="true"
            onClick={() => toggleSideCollapsed(true)}
        >
            <ChromeIcon
                name="chevron-up"
                fallback={ChevronUp}
                size="1em"
                className="icon-sm"
                aria-hidden="true"
            />
        </Button>
    );

    const clockTime = showTime && (visualStyle === "pebble"
        ? (
            <span className="home-masthead__digits">
                <span>{dateParts.time.slice(0, 2)}</span>:<span>{dateParts.time.slice(3)}</span>
            </span>
        )
        : dateParts.time);
    const clockElement = hasHeader && (
        <time
            className="home-masthead__clock grid grid-cols-[auto_1fr] gap-x-[var(--space-4)] items-end min-w-0"
            dateTime={calmDateTimeAttribute(now, showTime)}
        >
            {showDate
                ? (
                    <>
                        <span className="home-masthead__day font-normal tracking-[-0.05em] tabular-nums">
                            {dateParts.day}
                        </span>
                        <span className="home-masthead__date-side flex flex-col gap-[var(--space-1)] pb-[var(--space-2)]">
                            <span className="home-masthead__weekday tracking-[0.16em] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                                {dateParts.weekday}
                            </span>
                            <span className="home-masthead__month font-semibold">
                                {dateParts.month}
                                {!showTime && !peekTasks && peekChevron && (
                                    <>
                                        {" "}
                                        {peekChevron}
                                    </>
                                )}
                            </span>
                            {(showTime || peekTasks) && (
                                <span className="home-masthead__time inline-flex items-center gap-[var(--space-1)] font-medium tabular-nums text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                                    {clockTime}
                                    {showTime && peekSeparator}
                                    {peekTasks}
                                    {peekChevron}
                                </span>
                            )}
                        </span>
                    </>
                )
                : (
                    <span className="home-masthead__time home-masthead__time--solo inline-flex items-center gap-[var(--space-1)] font-medium tabular-nums">
                        {clockTime}
                        {peekSeparator}
                        {peekTasks}
                        {peekChevron}
                    </span>
                )}
        </time>
    );

    const continueNav = continueList.length > 0
        ? (
            <nav className="home-masthead__continue flex min-w-0 items-baseline" aria-label="继续">
                {continueList.map((entry) => {
                    const isConv = entry.kind === "conversation";
                    const inner = (
                        <>
                            <span className="home-masthead__continue-verb shrink-0">
                                {isConv ? "继续对话" : "继续编辑"}
                            </span>{" "}
                            <span className="home-masthead__continue-title min-w-0 truncate text-[var(--foreground)] font-medium">
                                {entry.title}
                            </span>
                        </>
                    );
                    return isConv
                        ? (
                            <Link
                                key={`conversation:${entry.id}`}
                                className="home-masthead__continue-item ui-focus-ring touch-target"
                                to={routes.askConversation(entry.id)}
                                viewTransition
                                onClick={(event) =>
                                    onOpenConversationOrigin?.(
                                        event.currentTarget,
                                    )}
                            >
                                {inner}
                            </Link>
                        )
                        : (
                            <Button
                                key={`document:${entry.id}`}
                                type="button"
                                variant="link"
                                className="home-masthead__continue-item ui-focus-ring touch-target"
                                onClick={(event) =>
                                    onOpenDocument(
                                        entry.id,
                                        event.currentTarget,
                                    )}
                            >
                                {inner}
                            </Button>
                        );
                })}
            </nav>
        )
        : null;

    const showDek = !isGuest &&
        (continueList.length > 0 ||
            (!hasHeader && (Boolean(sideCollapseButton) || showPeekChevron)));
    const bodyContent = (
        <>
            {clockElement && (
                <header className="home-masthead__header m-0 flex items-start justify-between gap-[var(--space-3)]">
                    {clockElement}
                    {sideCollapseButton}
                </header>
            )}

            {showDek && (
                <div className="home-masthead__dek">
                    <div className="home-masthead__dek-row flex items-baseline justify-between gap-[var(--space-2)] pt-[var(--space-3)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                        {continueNav}
                        {!hasHeader && (
                            <>
                                {sideCollapseButton}
                                {peekChevron && (
                                    <span className="inline-flex items-center gap-[var(--space-1)]">
                                        {peekTasks}
                                        {peekChevron}
                                    </span>
                                )}
                            </>
                        )}
                    </div>
                </div>
            )}

            {showMastheadSections && (
                <Suspense fallback={null}>
                    <MastheadSections
                        key={identityId}
                        userId={identityId}
                        notes={notes}
                        inboxNote={inboxNote}
                        taskSources={taskSources}
                        defaultTodoTarget="inbox"
                        now={now}
                        onOpenNote={onOpenNote}
                        onToggleTask={onToggleTask}
                        onQuickAddTask={handleQuickAddTask}
                        onUnpin={onUnpin}
                        onDelete={onDelete}
                        onReorder={onReorder}
                        onOpenTaskCountChange={setOpenTaskCount}
                    />
                </Suspense>
            )}
        </>
    );

    // Only the body scrolls; 全部笔记 stays below it so a long list never
    // hides the way to the notes library.
    const scrollArea = (
        <div
            ref={scrollRef}
            className="home-masthead__scroll flex-[0_1_auto] min-h-0 overflow-x-hidden overflow-y-auto"
            data-overflow-bottom={overflowBottom ? "true" : undefined}
            onScroll={updateOverflow}
        >
            <div ref={contentRef} className="home-masthead__content">
                {bodyContent}
            </div>
        </div>
    );

    const allNotesButton = hasNotes && (
        <Button
            type="button"
            variant="link"
            className="home-masthead__all-notes ui-focus-ring touch-target"
            onClick={(event) => onOpenNotes(event.currentTarget)}
        >
            全部文档 →
        </Button>
    );

    if (placement.mode === "side") {
        const columnAnchorStyle = mastheadSideAnchor(
            viewportWidth,
            placement.column,
            placement.side,
        );
        const sideColumnStyle: CSSProperties & {
            "--masthead-edge-gap": string;
        } = {
            ...columnAnchorStyle,
            width: isCompactSide ? undefined : placement.column.width,
            maxWidth: placement.column.width,
            maxHeight: placement.column.height,
            "--masthead-edge-gap": `${placement.edgeGap}px`,
        };
        const backdrop = wallpaper.source
            ? resolveMastheadBackdrop({
                scheme,
                band: wallpaper.mastheadBands
                    ? wallpaper.mastheadBands[placement.side]
                    : null,
            })
            : null;
        const backdropTone = backdrop?.tone;
        const sideInkPolarity: BackdropPolarity | undefined = backdrop
            ?.polarity;
        const stamp = effectiveSideCollapsed
            ? buildMastheadStamp({
                dateParts,
                showDate,
                showTime,
                signedIn: Boolean(user),
                openTaskCount,
                notesCount: hasNotes ? notes.length : 0,
            })
            : null;

        const sideContent = effectiveSideCollapsed && stamp && !hasHeader
            ? (
                <button
                    ref={sideStampRef}
                    type="button"
                    className="home-masthead__stamp ui-focus-ring fixed z-[var(--elevation-canvas)] isolate inline-flex items-center gap-2.5 w-fit max-w-[var(--layout-masthead-stamp-max)] border-0 bg-transparent shadow-none text-[var(--foreground)] text-left overflow-visible cursor-pointer"
                    data-ink-polarity={sideInkPolarity}
                    aria-expanded="false"
                    aria-label={stamp.ariaLabel}
                    data-animate={sideMotion ? "true" : undefined}
                    style={columnAnchorStyle}
                    onClick={() => toggleSideCollapsed(false)}
                >
                    <span
                        className="home-masthead__stamp-primary shrink-0 tabular-nums"
                        data-kind="fallback"
                        aria-hidden="true"
                    >
                        {stamp.primary}
                    </span>
                    {(stamp.tasksLabel || stamp.notesLabel) && (
                        <span
                            className="home-masthead__stamp-sub inline-flex items-baseline gap-1.5 leading-[1.25] whitespace-nowrap"
                            aria-hidden="true"
                        >
                            {stamp.tasksLabel && (
                                <span className="home-masthead__stamp-tasks shrink-0 tabular-nums font-medium text-[var(--accent)] text-[length:var(--font-metadata-size)]">
                                    {stamp.tasksLabel}
                                </span>
                            )}
                            {stamp.tasksLabel && stamp.notesLabel && (
                                <span className="home-masthead__stamp-sep shrink-0 text-[var(--muted)] opacity-45">
                                    ·
                                </span>
                            )}
                            {stamp.notesLabel && (
                                <span className="home-masthead__stamp-notes shrink-0 tabular-nums text-[var(--muted)] text-[length:var(--font-metadata-size)]">
                                    {stamp.notesLabel}
                                </span>
                            )}
                        </span>
                    )}
                    <ChromeIcon
                        name="chevron-down"
                        fallback={ChevronDown}
                        size={14}
                        className="home-masthead__stamp-chevron shrink-0 ml-0.5 text-[var(--muted)]"
                        aria-hidden="true"
                    />
                </button>
            )
            : (
                <div
                    ref={sideColumnRef}
                    tabIndex={-1}
                    className="home-masthead__column fixed z-[var(--elevation-canvas)] flex flex-col text-[var(--foreground)]"
                    data-ink-polarity={sideInkPolarity}
                    data-animate={sideMotion
                        ? (effectiveSideCollapsed
                            ? "collapse"
                            : (hasHeader ? "body" : "true"))
                        : undefined}
                    style={sideColumnStyle}
                >
                    {effectiveSideCollapsed && stamp && clockElement
                        ? (
                            <div
                                ref={scrollRef}
                                className="home-masthead__scroll flex-[0_1_auto] min-h-0 overflow-x-hidden overflow-y-auto"
                            >
                                <div
                                    ref={contentRef}
                                    className="home-masthead__content"
                                >
                                    <header className="home-masthead__header m-0 flex items-start justify-between gap-[var(--space-3)]">
                                        <button
                                            ref={sideStampRef}
                                            type="button"
                                            className="home-masthead__stamp-header flex items-start justify-between gap-[var(--space-3)] w-full p-0 border-0 rounded-[var(--control-radius)] bg-transparent text-inherit font-[inherit] text-left cursor-pointer"
                                            aria-expanded="false"
                                            aria-label={stamp.ariaLabel}
                                            onClick={() =>
                                                toggleSideCollapsed(false)}
                                        >
                                            {clockElement}
                                            <span
                                                className="home-masthead__stamp-toggle inline-flex items-center justify-center shrink-0"
                                                aria-hidden="true"
                                            >
                                                <ChromeIcon
                                                    name="chevron-down"
                                                    fallback={ChevronDown}
                                                    size="1em"
                                                    className="icon-sm"
                                                />
                                            </span>
                                        </button>
                                    </header>
                                </div>
                            </div>
                        )
                        : (
                            <>
                                {scrollArea}
                                {allNotesButton && (
                                    <footer className="home-masthead__footer shrink-0 flex items-center justify-between">
                                        {allNotesButton}
                                    </footer>
                                )}
                            </>
                        )}
                </div>
            );

        return (
            <section
                className="home-masthead"
                aria-label="今日概览"
                {...focusContainer}
                data-mode="side"
                data-side={placement.side}
                data-collapsed={effectiveSideCollapsed ? "true" : "false"}
                data-compact={isCompactSide ||
                        (effectiveSideCollapsed && hasHeader)
                    ? "true"
                    : undefined}
                data-wallpaper-image={wallpaper.source ? "true" : undefined}
                data-backdrop-tone={backdropTone}
            >
                {sideContent}
            </section>
        );
    }

    // Narrow mode (<768px or when neither side has enough width)
    if (isGuest && !hasHeader) {
        return null;
    }

    const narrowPeekPolarity: BackdropPolarity | undefined =
        wallpaper.source && effectiveCollapsed
            ? resolveBackdropPolarity({
                scheme,
                lightness: wallpaper.topBand?.lightness ?? wallpaper.lightness,
            })
            : undefined;
    const peekLabel = peekTaskCount > 0
        ? `展开今日概览，${peekTaskCount} 项待办`
        : "展开今日概览";
    return (
        <section
            className="home-masthead"
            aria-label="今日概览"
            {...focusContainer}
            data-mode="narrow"
            data-collapsed={effectiveCollapsed ? "true" : "false"}
            data-peek-hidden={peekHidden ? "true" : undefined}
            data-wallpaper-image={wallpaper.source ? "true" : undefined}
        >
            <div
                ref={sheetRef}
                className="home-masthead__column home-masthead__sheet fixed z-[var(--elevation-canvas)] flex flex-col text-[var(--foreground)]"
                data-open={!effectiveCollapsed ? "true" : "false"}
                data-ink-polarity={narrowPeekPolarity}
                inert={effectiveCollapsed}
                style={{
                    left: placement.sheet.x,
                    top: placement.sheet.y,
                    width: placement.sheet.width,
                    maxHeight: placement.sheet.height,
                    "--masthead-peek-height": `${peekHeight}px`,
                } as CSSProperties}
            >
                {scrollArea}
                {!isGuest && (
                    <div className="home-masthead__sheet-bar shrink-0 flex items-center justify-between gap-[var(--space-3)] pt-[var(--space-4)]">
                        {allNotesButton}
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="home-masthead__collapse ui-focus-ring"
                            aria-expanded={!effectiveCollapsed}
                            aria-label="收起今日概览"
                            onClick={() => {
                                focusPeekOnCollapse.current = true;
                                setCollapsed(true);
                            }}
                        >
                            <ChromeIcon
                                name="chevron-up"
                                fallback={ChevronUp}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>收起</span>
                        </Button>
                    </div>
                )}
            </div>
            {!isGuest && effectiveCollapsed && !peekHidden && (
                <Button
                    ref={peekRef}
                    type="button"
                    variant="content"
                    className="home-masthead__peek ui-focus-ring"
                    aria-expanded="false"
                    aria-label={peekLabel}
                    onClick={() => setCollapsed(false)}
                    style={{
                        left: placement.peek.x,
                        top: placement.peek.y,
                        width: placement.peek.width,
                        height: peekHeight,
                    }}
                />
            )}
        </section>
    );
}
