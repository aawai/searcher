import {
    type CSSProperties,
    type KeyboardEvent as ReactKeyboardEvent,
    type MouseEvent as ReactMouseEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import {
    AlertCircle,
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    ChevronRight,
    ExternalLink,
    EyeOff,
    type Home,
    Minimize2,
    PinOff,
    Settings2,
    SlidersHorizontal,
    SquareArrowOutUpRight,
} from "lucide-react";
import {
    type DockBallSide,
    type DockEdge,
    type DockSystemId,
} from "@shared/dock.ts";
import { routes } from "../../app/routes.ts";
import { openWebAppUrl, useAppState } from "../../app/state.tsx";
import { WebAppGlyph } from "../../components/searcher/WebAppIcon.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { QUICK_CAPTURE_EVENT } from "../../components/searcher/quick-capture-feedback.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { useEscapeLayerActive } from "../../components/ui/escape-layer-stack.tsx";
import { usePresence } from "../../components/ui/presence.ts";
import { Switch } from "../../components/ui/switch.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { MEDIA_QUERIES } from "../../design-system/breakpoints.ts";
import type { ExtendedWebApp } from "../app-library/library-types.ts";
import { useWindowManager } from "../windowing/window-context.tsx";
import { preloadAskWindow } from "../windowing/DesktopCoordinator.tsx";
import { DOCK_EDGE_OPTIONS, DOCK_SYSTEM_ITEMS } from "./DockOrderList.tsx";
import { useDock } from "./DockProvider.tsx";
import {
    canTriggerDockFocusShortcut,
    resolveDockRouteFlags,
} from "./dock-shortcut.ts";
import {
    captureDockFocusTarget,
    type DockFocusTarget,
    findDockFocusable,
    LazyChunkLoader,
    moveArrayItem,
} from "./dock-dnd-loader.ts";
import { computeMobileSystemGroupWidth } from "./mobile-dock-layout.ts";
import type {
    DockDragEndDetail,
    DockItemButtonProps,
    WorkspaceDockDndPrimitives,
} from "./WorkspaceDockDnd.tsx";
import "./dock.css";

const TOUCH_HOLD_MS = 250;
const TOUCH_TOLERANCE = 8;
const COMPAT_MOUSE_WINDOW_MS = 500;
const IDLE_DND_LOAD_TIMEOUT_MS = 1500;
const FALLBACK_DND_LOAD_DELAY_MS = 200;
const DOCK_ITEM_SELECTOR =
    "button[data-dock-id], button[data-dock-app-id], button[data-dock-action], button.dock-item--error";
/** One arrow press moves the collapsed ball this share of its vertical range. */
const BALL_KEY_STEP = 0.05;

interface IdleScheduler {
    requestIdleCallback?: (
        callback: () => void,
        options?: { timeout?: number },
    ) => number;
    cancelIdleCallback?: (handle: number) => void;
}

const defaultDockDndLoader = new LazyChunkLoader<WorkspaceDockDndPrimitives>(
    () => import("./WorkspaceDockDnd.tsx").then((mod) => mod.dockDndPrimitives),
);

const OPPOSITE_SIDE: Record<DockEdge, DockEdge> = {
    bottom: "top",
    top: "bottom",
    left: "right",
    right: "left",
};

const BALL_SIDE_OPTIONS: ReadonlyArray<readonly [DockBallSide, string]> = [
    ["left", "左侧"],
    ["right", "右侧"],
];

const BALL_Y_OPTIONS: ReadonlyArray<readonly [string, string]> = [
    ["0", "上"],
    ["0.5", "中"],
    ["1", "下"],
];

function MenuIcon({
    icon: Icon,
    className = "icon-sm",
    strokeWidth,
}: {
    icon: typeof Home;
    className?: string;
    strokeWidth?: number;
}) {
    return (
        <Icon
            size="1em"
            strokeWidth={strokeWidth}
            className={className}
            aria-hidden="true"
        />
    );
}

function parseDockSortableId(raw: string): DockItem | null {
    if (raw.startsWith("system:")) {
        return {
            kind: "system",
            id: raw.slice("system:".length) as DockSystemId,
        };
    }
    if (raw.startsWith("app:")) {
        return { kind: "app", id: raw.slice("app:".length) };
    }
    return null;
}

function reorderInOrder<T>(
    order: readonly T[],
    fromId: T,
    toId: T,
    persist: (next: T[]) => Promise<void>,
) {
    const from = order.indexOf(fromId);
    const to = order.indexOf(toId);
    if (from !== -1 && to !== -1 && from !== to) {
        void persist(moveArrayItem(order, from, to));
    }
}

function moveInOrder<T>(
    visible: readonly T[],
    order: readonly T[],
    id: T,
    delta: -1 | 1,
    persist: (next: T[]) => Promise<void>,
) {
    const visibleIndex = visible.indexOf(id);
    const neighbor = visible[visibleIndex + delta];
    if (visibleIndex >= 0 && neighbor !== undefined) {
        reorderInOrder(order, id, neighbor, persist);
    }
}

function useDockGroupOverflow(
    ref: { current: HTMLDivElement | null },
    {
        enabled,
        itemCount,
        vertical,
        trackVertical,
        remountKey,
        onOverflowChange,
    }: {
        enabled: boolean;
        itemCount: number;
        vertical: boolean;
        trackVertical: boolean;
        remountKey?: boolean;
        onOverflowChange?: (overflowing: boolean) => void;
    },
) {
    useLayoutEffect(() => {
        const group = ref.current;
        if (
            !group ||
            !enabled ||
            itemCount === 0 ||
            (vertical && !trackVertical)
        ) {
            if (group && !trackVertical) {
                group.removeAttribute("data-overflow-start");
                group.removeAttribute("data-overflow-end");
            }
            onOverflowChange?.(false);
            return;
        }
        const markEdges = () => {
            const scroll = vertical ? group.scrollTop : group.scrollLeft;
            const end = vertical
                ? group.scrollHeight - group.clientHeight
                : group.scrollWidth - group.clientWidth;
            const startOverflow = scroll > 1;
            const endOverflow = scroll < end - 1;
            group.toggleAttribute("data-overflow-start", startOverflow);
            group.toggleAttribute("data-overflow-end", endOverflow);
            onOverflowChange?.(startOverflow || endOverflow);
        };
        markEdges();
        const observer = new ResizeObserver(markEdges);
        observer.observe(group);
        for (const child of group.children) observer.observe(child);
        const onWheel = (event: WheelEvent) => {
            if (
                Math.abs(event.deltaY) > Math.abs(event.deltaX) &&
                group.scrollWidth > group.clientWidth
            ) {
                event.preventDefault();
                group.scrollLeft += event.deltaY;
            }
        };
        if (!vertical) {
            group.addEventListener("wheel", onWheel, { passive: false });
        }
        group.addEventListener("scroll", markEdges, { passive: true });
        return () => {
            observer.disconnect();
            group.removeEventListener("scroll", markEdges);
            if (!vertical) group.removeEventListener("wheel", onWheel);
        };
    }, [
        ref,
        enabled,
        itemCount,
        vertical,
        trackVertical,
        remountKey,
        onOverflowChange,
    ]);
}

function DockMoveMenuItems({
    vertical,
    disablePrev,
    disableNext,
    onMovePrev,
    onMoveNext,
}: {
    vertical: boolean;
    disablePrev: boolean;
    disableNext: boolean;
    onMovePrev: () => void;
    onMoveNext: () => void;
}) {
    return (
        <>
            <DropdownMenuItem
                data-dock-action="move-prev"
                disabled={disablePrev}
                onClick={onMovePrev}
            >
                <MenuIcon icon={vertical ? ArrowUp : ArrowLeft} />
                {vertical ? "上移" : "左移"}
            </DropdownMenuItem>
            <DropdownMenuItem
                data-dock-action="move-next"
                disabled={disableNext}
                onClick={onMoveNext}
            >
                <MenuIcon icon={vertical ? ArrowDown : ArrowRight} />
                {vertical ? "下移" : "右移"}
            </DropdownMenuItem>
        </>
    );
}

function mayComeFromTouch(event: MouseEvent): boolean {
    const capabilities =
        "sourceCapabilities" in event ? event.sourceCapabilities : null;
    return (
        !capabilities ||
        typeof capabilities !== "object" ||
        !("firesTouchEvents" in capabilities) ||
        capabilities.firesTouchEvents !== false
    );
}

type DockItem =
    | { kind: "system"; id: DockSystemId }
    | { kind: "app"; id: string };
type DockItemMenu = DockItem & { anchor: HTMLElement; touch: boolean };
type OptionsMenuAnchor = HTMLElement | { x: number; y: number } | null;

function DockStaticItem({
    className,
    tooltipText,
    tooltipSide,
    buttonProps,
    children,
}: {
    className: string;
    tooltipText: string;
    tooltipSide: DockEdge;
    buttonProps: DockItemButtonProps;
    children: ReactNode;
}) {
    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <button
                        type="button"
                        className={className}
                        {...buttonProps}
                    >
                        {children}
                    </button>
                }
            />
            <TooltipContent side={tooltipSide} sideOffset={10}>
                {tooltipText}
            </TooltipContent>
        </Tooltip>
    );
}

function DockSystemItem({
    id,
    isActive,
    windowStatus,
    aiDisabled,
    tooltipSide,
    capturePulse,
    SortableItem,
    onClick,
    onContextMenu,
}: {
    id: DockSystemId;
    isActive: boolean;
    windowStatus?: "visible" | "minimized";
    aiDisabled: boolean;
    tooltipSide: DockEdge;
    capturePulse?: "a" | "b";
    SortableItem: WorkspaceDockDndPrimitives["SortableItem"] | null;
    onClick: () => void;
    onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
    const { label, icon, pixelIcon } = DOCK_SYSTEM_ITEMS[id];
    const tooltipText =
        id === "ai" && aiDisabled
            ? "AI（未配置模型）"
            : windowStatus
              ? `${label}（${
                    isActive
                        ? "当前窗口"
                        : windowStatus === "minimized"
                          ? "已最小化"
                          : "已打开"
                }）`
              : label;
    const className =
        "dock-item dock-item--system ui-focus-ring relative flex flex-col items-center justify-center p-0 border-0 bg-transparent cursor-pointer no-underline box-border w-[var(--dock-item-size)] h-[var(--dock-item-size)] min-w-[var(--dock-item-size)] min-h-[var(--dock-item-size)] rounded-[var(--shape-dock-inner-radius)]";
    const buttonProps: DockItemButtonProps = {
        "data-dock-id": id,
        "data-active": isActive ? "true" : undefined,
        "data-window-status": windowStatus,
        "data-capture-pulse": capturePulse,
        "aria-current": isActive ? "page" : undefined,
        "aria-label": windowStatus ? tooltipText : label,
        onPointerEnter: id === "ai" ? preloadAskWindow : undefined,
        onFocus: id === "ai" ? preloadAskWindow : undefined,
        onClick,
        onContextMenu,
    };
    const content = (
        <>
            <ChromeIcon
                name={pixelIcon}
                fallback={icon}
                size="1em"
                className="icon-lg"
                strokeWidth={1.75}
            />
            <span className="sr-only">{label}</span>
        </>
    );

    if (SortableItem) {
        return (
            <SortableItem
                sortableId={`system:${id}`}
                className={className}
                tooltipText={tooltipText}
                tooltipSide={tooltipSide}
                buttonProps={buttonProps}
            >
                {content}
            </SortableItem>
        );
    }

    return (
        <DockStaticItem
            className={className}
            tooltipText={tooltipText}
            tooltipSide={tooltipSide}
            buttonProps={buttonProps}
        >
            {content}
        </DockStaticItem>
    );
}

function DockAppItem({
    app,
    tooltipSide,
    SortableItem,
    onOpen,
    onContextMenu,
}: {
    app: ExtendedWebApp;
    tooltipSide: DockEdge;
    SortableItem: WorkspaceDockDndPrimitives["SortableItem"] | null;
    onOpen: (app: ExtendedWebApp) => void;
    onContextMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}) {
    const className =
        "dock-item dock-item--app ui-focus-ring relative flex flex-col items-center justify-center p-0 border-0 bg-transparent cursor-pointer no-underline box-border w-[var(--dock-item-size)] h-[var(--dock-item-size)] min-w-[var(--dock-item-size)] min-h-[var(--dock-item-size)] rounded-[var(--shape-dock-inner-radius)]";
    const buttonProps: DockItemButtonProps = {
        "data-dock-app-id": app.id,
        "aria-label": app.name,
        onClick: () => onOpen(app),
        onContextMenu,
    };
    const content = (
        <>
            <WebAppGlyph app={app} variant="dock" className="dock-glyph" />
            <span className="sr-only">{app.name}</span>
        </>
    );

    if (SortableItem) {
        return (
            <SortableItem
                sortableId={`app:${app.id}`}
                className={className}
                tooltipText={app.name}
                tooltipSide={tooltipSide}
                buttonProps={buttonProps}
            >
                {content}
            </SortableItem>
        );
    }

    return (
        <DockStaticItem
            className={className}
            tooltipText={app.name}
            tooltipSide={tooltipSide}
            buttonProps={buttonProps}
        >
            {content}
        </DockStaticItem>
    );
}

export function WorkspaceDock({
    aiAvailable = true,
    dndLoader = defaultDockDndLoader,
}: {
    aiAvailable?: boolean;
    dndLoader?: LazyChunkLoader<WorkspaceDockDndPrimitives>;
}): ReactNode {
    const { user, appearance } = useAppState();
    const location = useLocation();
    const navigate = useNavigate();
    const windowManager = useWindowManager();
    const {
        preferences,
        apps,
        ready,
        error,
        layout,
        setLayout,
        setSystemOrder,
        setAppOrder,
        setPinned,
        refreshApps,
        suppressed,
    } = useDock();

    const modalActive = useEscapeLayerActive("overlay");
    const [keyboardOpen, setKeyboardOpen] = useState(false);
    const [optionsMenuOpen, setOptionsMenuOpen] = useState(false);
    const [optionsMenuAnchor, setOptionsMenuAnchor] =
        useState<OptionsMenuAnchor>(null);
    const [isDraggingItem, setIsDraggingItem] = useState(false);
    const [appsOverflowing, setAppsOverflowing] = useState(false);
    const [systemOverflowing, setSystemOverflowing] = useState(false);
    const [itemMenu, setItemMenu] = useState<DockItemMenu | null>(null);
    const [ballMenuOpen, setBallMenuOpen] = useState(false);
    const [autoHidden, setAutoHidden] = useState(false);
    const [notesCapturePulse, setNotesCapturePulse] = useState(0);
    const [loadedDnd, setLoadedDnd] =
        useState<WorkspaceDockDndPrimitives | null>(() =>
            dndLoader.getCached(),
        );
    const [dndActive, setDndActive] = useState<boolean>(
        () => dndLoader.getCached() !== null,
    );
    const loadedDndRef = useCommittedRef(loadedDnd);
    const dndActiveRef = useCommittedRef(dndActive);
    const mountedRef = useRef(true);
    const focusFrame = useRef<number | null>(null);
    const pendingFocusTargetRef = useRef<DockFocusTarget>(null);
    const pendingDndSwapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    );
    const notesCaptureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
        null,
    );
    const optionsRef = useRef<HTMLButtonElement | null>(null);
    const dockHoveredRef = useRef(false);
    const dockFocusedRef = useRef(false);
    const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const barHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const barHoldStartRef = useRef<{ x: number; y: number } | null>(null);
    const itemHoldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const itemHoldStartRef = useRef<{ x: number; y: number } | null>(null);
    const staticPressRef = useRef<number | null>(null);
    const touchActiveRef = useRef(false);
    const multipleTouchRef = useRef(false);
    const touchContextDeadlineRef = useRef(0);
    const touchReleaseRef = useRef<{ x: number; y: number } | null>(null);
    const suppressTouchMouseRef = useRef(false);
    const touchMovedRef = useRef(false);

    const isTouchCompatMouse = useCallback(
        (event: Event | undefined): boolean => {
            const release = touchReleaseRef.current;
            return (
                event instanceof MouseEvent &&
                release !== null &&
                Date.now() < touchContextDeadlineRef.current &&
                mayComeFromTouch(event) &&
                Math.hypot(
                    event.clientX - release.x,
                    event.clientY - release.y,
                ) < TOUCH_TOLERANCE
            );
        },
        [],
    );

    // The browser may synthesize mouse events on the menu backdrop after a touch drag.
    useEffect(() => {
        const suppressCompatibilityMouse = (event: MouseEvent) => {
            if (!suppressTouchMouseRef.current || !isTouchCompatMouse(event))
                return;
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.type === "click") suppressTouchMouseRef.current = false;
        };
        for (const type of ["mousedown", "mouseup", "click"] as const) {
            globalThis.addEventListener(type, suppressCompatibilityMouse, true);
        }
        return () => {
            for (const type of ["mousedown", "mouseup", "click"] as const) {
                globalThis.removeEventListener(
                    type,
                    suppressCompatibilityMouse,
                    true,
                );
            }
        };
    }, [isTouchCompatMouse]);

    // Track mobile viewport using MEDIA_QUERIES.belowMedium
    const [isMobile, setIsMobile] = useState(() =>
        typeof globalThis.matchMedia !== "undefined"
            ? globalThis.matchMedia(MEDIA_QUERIES.belowMedium).matches
            : false,
    );

    useEffect(() => {
        if (typeof globalThis.matchMedia === "undefined") return;
        const media = globalThis.matchMedia(MEDIA_QUERIES.belowMedium);
        const change = () => setIsMobile(media.matches);
        media.addEventListener("change", change);
        return () => media.removeEventListener("change", change);
    }, []);

    const clearBarHoldTimer = useCallback(() => {
        if (barHoldTimerRef.current !== null) {
            clearTimeout(barHoldTimerRef.current);
            barHoldTimerRef.current = null;
        }
        barHoldStartRef.current = null;
    }, []);

    const clearItemHoldTimer = useCallback(() => {
        if (itemHoldTimerRef.current !== null) {
            clearTimeout(itemHoldTimerRef.current);
            itemHoldTimerRef.current = null;
        }
        itemHoldStartRef.current = null;
    }, []);

    const clearHoldTimers = useCallback(() => {
        clearBarHoldTimer();
        clearItemHoldTimer();
    }, [clearBarHoldTimer, clearItemHoldTimer]);

    useEffect(() => clearHoldTimers, [clearHoldTimers]);

    // Mobile visualViewport keyboard detection
    useEffect(() => {
        const vv =
            typeof globalThis.window !== "undefined"
                ? globalThis.visualViewport
                : null;
        if (!vv) return;
        const checkKeyboard = () =>
            setKeyboardOpen(
                isMobile && vv.height < globalThis.innerHeight - 80,
            );
        checkKeyboard();
        vv.addEventListener("resize", checkKeyboard);
        globalThis.addEventListener("resize", checkKeyboard);
        return () => {
            vv.removeEventListener("resize", checkKeyboard);
            globalThis.removeEventListener("resize", checkKeyboard);
        };
    }, [isMobile]);

    const { isHomePage, isAiPage, isDockRoute } = resolveDockRouteFlags(
        location.pathname,
    );
    const isMounted =
        Boolean(user) && isDockRoute && !suppressed && !keyboardOpen && ready;

    // The focused window, else the page the pathname shows.
    const activeSystemId: DockSystemId | null = useMemo(() => {
        if (windowManager?.activeId) return windowManager.activeId;
        if (isAiPage) return "ai";
        return isHomePage ? "home" : null;
    }, [isAiPage, isHomePage, windowManager?.activeId]);

    const effectiveEdge: DockEdge = isMobile ? "bottom" : layout.edge;
    const isCollapsed = layout.collapsed;
    const effectiveAutoHide = !isMobile && layout.autoHide && !isCollapsed;
    const keepDockRevealed =
        optionsMenuOpen ||
        Boolean(itemMenu) ||
        isDraggingItem ||
        Boolean(error);
    useLayoutEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (focusFrame.current !== null) {
                cancelAnimationFrame(focusFrame.current);
                focusFrame.current = null;
            }
            if (pendingDndSwapTimerRef.current !== null) {
                clearTimeout(pendingDndSwapTimerRef.current);
                pendingDndSwapTimerRef.current = null;
            }
        };
    }, []);

    const requestDockDnd = useCallback(() => {
        if (loadedDndRef.current) return;
        const cached = dndLoader.getCached();
        if (cached) {
            setLoadedDnd(cached);
            return;
        }
        void dndLoader.load().then(
            (primitives) => {
                if (mountedRef.current) setLoadedDnd(primitives);
            },
            () => {
                // Keep static dock functional if lazy DnD chunk fails to load.
            },
        );
    }, [dndLoader, loadedDndRef]);

    const barPresence = usePresence<HTMLElement>(isMounted && !isCollapsed);
    const ballPresence = usePresence<HTMLButtonElement>(
        isMounted && isCollapsed,
    );
    const systemGroupRef = useRef<HTMLDivElement | null>(null);
    const appsGroupRef = useRef<HTMLDivElement | null>(null);
    const [systemGroupEl, setSystemGroupEl] = useState<HTMLDivElement | null>(
        null,
    );
    const [appsGroupEl, setAppsGroupEl] = useState<HTMLDivElement | null>(null);
    const setSystemGroupRef = useCallback((el: HTMLDivElement | null) => {
        systemGroupRef.current = el;
        setSystemGroupEl((prev) => (prev === el ? prev : el));
    }, []);
    const setAppsGroupRef = useCallback((el: HTMLDivElement | null) => {
        appsGroupRef.current = el;
        setAppsGroupEl((prev) => (prev === el ? prev : el));
    }, []);

    const clearHideTimer = useCallback(() => {
        if (hideTimerRef.current !== null) {
            clearTimeout(hideTimerRef.current);
            hideTimerRef.current = null;
        }
    }, []);

    const revealDock = useCallback(() => {
        clearHideTimer();
        setAutoHidden(false);
    }, [clearHideTimer]);

    const canAutoHide = useCallback(
        () =>
            effectiveAutoHide &&
            !keepDockRevealed &&
            !dockHoveredRef.current &&
            !dockFocusedRef.current,
        [effectiveAutoHide, keepDockRevealed],
    );

    const scheduleHide = useCallback(
        (delay = 320) => {
            clearHideTimer();
            if (!canAutoHide()) return;
            hideTimerRef.current = setTimeout(() => {
                hideTimerRef.current = null;
                if (canAutoHide()) setAutoHidden(true);
            }, delay);
        },
        [clearHideTimer, canAutoHide],
    );

    useEffect(() => {
        if (!effectiveAutoHide) {
            clearHideTimer();
            setAutoHidden(false);
            return;
        }
        if (keepDockRevealed) revealDock();
        else if (canAutoHide()) scheduleHide(400);
    }, [
        effectiveAutoHide,
        keepDockRevealed,
        canAutoHide,
        clearHideTimer,
        revealDock,
        scheduleHide,
    ]);

    useEffect(() => () => clearHideTimer(), [clearHideTimer]);

    useEffect(() => {
        const handleQuickCapture = () => {
            if (notesCaptureTimerRef.current !== null) {
                clearTimeout(notesCaptureTimerRef.current);
            }
            setNotesCapturePulse((prev) => prev + 1);
            notesCaptureTimerRef.current = setTimeout(() => {
                notesCaptureTimerRef.current = null;
                setNotesCapturePulse(0);
            }, 340);
        };
        globalThis.addEventListener(QUICK_CAPTURE_EVENT, handleQuickCapture);
        return () => {
            globalThis.removeEventListener(
                QUICK_CAPTURE_EVENT,
                handleQuickCapture,
            );
            if (notesCaptureTimerRef.current !== null) {
                clearTimeout(notesCaptureTimerRef.current);
                notesCaptureTimerRef.current = null;
            }
        };
    }, []);

    // Visible system items in configured order
    const visibleSystemIds = useMemo(
        () =>
            preferences.systemOrder.filter(
                (id) => !preferences.hiddenSystemIds.includes(id),
            ),
        [preferences.systemOrder, preferences.hiddenSystemIds],
    );
    // Hydrate pinned apps
    const pinnedApps = useMemo(
        () =>
            preferences.appIds
                .map((id) => apps.find((a) => a.id === id))
                .filter((app): app is NonNullable<typeof app> => Boolean(app)),
        [preferences.appIds, apps],
    );

    useEffect(() => {
        if (!itemMenu) return;
        const available =
            itemMenu.kind === "system"
                ? visibleSystemIds.includes(itemMenu.id)
                : pinnedApps.some((app) => app.id === itemMenu.id);
        if (!isMounted || isCollapsed || !available) {
            setItemMenu(null);
        }
    }, [itemMenu, isMounted, isCollapsed, pinnedApps, visibleSystemIds]);

    const vertical = effectiveEdge === "left" || effectiveEdge === "right";
    const hasError = Boolean(error);
    useLayoutEffect(() => {
        const systemGroup = systemGroupRef.current;
        if (!systemGroup) return;
        const reset = () => {
            if (systemGroup.style.width) systemGroup.style.width = "";
            if (systemGroup.style.flexShrink) systemGroup.style.flexShrink = "";
        };
        if (
            !barPresence.mounted ||
            !isMobile ||
            vertical ||
            visibleSystemIds.length === 0
        ) {
            reset();
            return;
        }
        const bar = barPresence.ref.current;
        const container = bar?.closest<HTMLElement>(".dock-container");
        if (!bar || !container) {
            reset();
            return;
        }
        const syncSystemWidth = () => {
            const containerMax = parseFloat(
                getComputedStyle(container).maxWidth,
            );
            const maxBarWidth =
                Number.isFinite(containerMax) && containerMax > 0
                    ? Math.floor(containerMax)
                    : Math.max(0, globalThis.innerWidth - 16);
            const barStyle = getComputedStyle(bar);
            const barPadding =
                (parseFloat(barStyle.paddingLeft) || 0) +
                (parseFloat(barStyle.paddingRight) || 0);
            const barGap =
                parseFloat(barStyle.columnGap) || parseFloat(barStyle.gap) || 0;
            let fixedChildrenWidth = 0;
            for (const child of bar.children) {
                if (
                    child === systemGroup ||
                    child === appsGroupRef.current ||
                    !(child instanceof HTMLElement)
                ) {
                    continue;
                }
                const cs = getComputedStyle(child);
                fixedChildrenWidth +=
                    child.offsetWidth +
                    (parseFloat(cs.marginLeft) || 0) +
                    (parseFloat(cs.marginRight) || 0);
            }
            const totalGaps = Math.max(0, bar.children.length - 1) * barGap;
            const availableWidth = Math.floor(
                maxBarWidth - barPadding - fixedChildrenWidth - totalGaps,
            );
            const firstSys =
                systemGroup.querySelector<HTMLElement>(".dock-item--system");
            const itemSize = firstSys?.offsetWidth || 44;
            const sysStyle = getComputedStyle(systemGroup);
            const groupGap =
                parseFloat(sysStyle.columnGap) || parseFloat(sysStyle.gap) || 4;
            const snapped = computeMobileSystemGroupWidth({
                availableWidth,
                systemCount: visibleSystemIds.length,
                appCount: pinnedApps.length,
                itemSize,
                gap: groupGap,
            });
            const nextWidth = snapped === null ? "" : `${snapped}px`;
            const nextShrink = snapped === null ? "" : "0";
            if (systemGroup.style.width !== nextWidth) {
                systemGroup.style.width = nextWidth;
            }
            if (systemGroup.style.flexShrink !== nextShrink) {
                systemGroup.style.flexShrink = nextShrink;
            }
        };
        syncSystemWidth();
        const observer =
            typeof ResizeObserver !== "undefined"
                ? new ResizeObserver(syncSystemWidth)
                : null;
        observer?.observe(container);
        globalThis.addEventListener("resize", syncSystemWidth);
        return () => {
            observer?.disconnect();
            globalThis.removeEventListener("resize", syncSystemWidth);
        };
    }, [
        barPresence.mounted,
        barPresence.ref,
        isMobile,
        vertical,
        visibleSystemIds.length,
        pinnedApps.length,
        hasError,
        dndActive,
    ]);
    useDockGroupOverflow(systemGroupRef, {
        enabled: barPresence.mounted,
        itemCount: visibleSystemIds.length,
        vertical,
        trackVertical: false,
        remountKey: Boolean(
            dndActive && loadedDnd && systemGroupEl?.isConnected,
        ),
        onOverflowChange: setSystemOverflowing,
    });
    useDockGroupOverflow(appsGroupRef, {
        enabled: barPresence.mounted,
        itemCount: pinnedApps.length,
        vertical,
        trackVertical: true,
        remountKey: Boolean(dndActive && loadedDnd && appsGroupEl?.isConnected),
        onOverflowChange: setAppsOverflowing,
    });

    const prevActiveSystemIdRef = useRef<DockSystemId | null>(null);
    // Keep the active system entry visible when mobile system group overflows
    useEffect(() => {
        const prevActive = prevActiveSystemIdRef.current;
        prevActiveSystemIdRef.current = activeSystemId;
        if (!isMobile || vertical || !barPresence.mounted || !activeSystemId) {
            return;
        }
        const group = systemGroupRef.current;
        if (!group || group.scrollWidth <= group.clientWidth + 1) return;
        const activeEl = group.querySelector<HTMLElement>(
            `[data-dock-id="${activeSystemId}"]`,
        );
        if (!activeEl) return;
        const groupRect = group.getBoundingClientRect();
        const elRect = activeEl.getBoundingClientRect();
        let targetLeft: number | null = null;
        if (elRect.left < groupRect.left - 0.5) {
            targetLeft = group.scrollLeft + (elRect.left - groupRect.left);
        } else if (elRect.right > groupRect.right + 0.5) {
            targetLeft = group.scrollLeft + (elRect.right - groupRect.right);
        }
        if (targetLeft === null) return;
        const reducedMotion =
            typeof globalThis.matchMedia !== "undefined" &&
            globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const shouldSmooth =
            !reducedMotion &&
            prevActive !== null &&
            prevActive !== activeSystemId;
        group.scrollTo({
            left: Math.max(0, targetLeft),
            behavior: shouldSmooth ? "smooth" : "auto",
        });
    }, [
        isMobile,
        vertical,
        barPresence.mounted,
        activeSystemId,
        visibleSystemIds,
        pinnedApps.length,
        dndActive,
        systemOverflowing,
    ]);

    // Portalled mobile panels inherit geometry from :root, not AppShell.
    useEffect(() => {
        const shell = document.querySelector<HTMLElement>(".app-shell");
        const root = document.documentElement;
        const edges = ["top", "right", "bottom", "left"] as const;
        const clear = () => {
            for (const edge of edges) {
                root.style.removeProperty(`--dock-inset-${edge}`);
            }
            shell?.removeAttribute("data-dock-edge");
        };
        if (!isMounted || isCollapsed || !barPresence.mounted) {
            clear();
            return clear;
        }
        const container =
            document.querySelector<HTMLElement>(".dock-container");
        if (!container) return clear;
        const measure = () => {
            const rect = effectiveAutoHide
                ? null
                : container.getBoundingClientRect();
            const insets = rect
                ? {
                      top: rect.bottom,
                      right: globalThis.innerWidth - rect.left,
                      bottom: globalThis.innerHeight - rect.top,
                      left: rect.right,
                  }
                : null;
            for (const edge of edges) {
                const px =
                    insets && edge === effectiveEdge
                        ? Math.max(0, insets[edge])
                        : 0;
                root.style.setProperty(`--dock-inset-${edge}`, `${px}px`);
            }
            shell?.setAttribute("data-dock-edge", effectiveEdge);
        };
        const observer = new ResizeObserver(measure);
        observer.observe(container);
        globalThis.addEventListener("resize", measure);
        measure();
        return () => {
            observer.disconnect();
            globalThis.removeEventListener("resize", measure);
            clear();
        };
    }, [
        isMounted,
        isCollapsed,
        barPresence.mounted,
        effectiveEdge,
        effectiveAutoHide,
    ]);

    // Mod+. global keyboard shortcut
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.isComposing) return;
            if (!((e.metaKey || e.ctrlKey) && e.key === ".")) return;

            if (
                !canTriggerDockFocusShortcut({
                    hasUser: Boolean(user),
                    isDockRoute,
                    suppressed,
                    modalActive,
                    keyboardOpen,
                    ready,
                })
            )
                return;

            // Guard: not editing inside form controls or contenteditable
            const activeEl = document.activeElement as HTMLElement | null;
            if (activeEl && activeEl.id !== "search-query") {
                const tag = activeEl.tagName;
                if (
                    tag === "INPUT" ||
                    tag === "TEXTAREA" ||
                    activeEl.isContentEditable ||
                    activeEl.getAttribute("role") === "textbox"
                ) {
                    return;
                }
            }

            e.preventDefault();
            if (layout.collapsed) {
                setLayout({ collapsed: false });
            }
            revealDock();
            if (focusFrame.current !== null) {
                cancelAnimationFrame(focusFrame.current);
            }
            focusFrame.current = requestAnimationFrame(() => {
                focusFrame.current = null;
                const dockNav = barPresence.ref.current;
                if (dockNav) {
                    const target =
                        dockNav.querySelector<HTMLElement>(
                            "[data-active='true']",
                        ) ??
                        dockNav.querySelector<HTMLElement>(
                            "button, [tabindex='0']",
                        );
                    target?.focus();
                }
            });
        };

        globalThis.addEventListener("keydown", handleKeyDown);
        return () => globalThis.removeEventListener("keydown", handleKeyDown);
    }, [
        user,
        isDockRoute,
        suppressed,
        modalActive,
        keyboardOpen,
        ready,
        layout.collapsed,
        setLayout,
        revealDock,
        barPresence.ref,
    ]);

    // Navigation handler
    const handleSystemNavigate = useCallback(
        (id: DockSystemId) => {
            if (id === "home") {
                windowManager?.showDesktop();
            } else {
                windowManager?.open(id);
            }
        },
        [windowManager],
    );

    // App open handler
    const handleOpenApp = useCallback(
        (app: ExtendedWebApp, explicitTarget?: "current" | "new_tab") => {
            openWebAppUrl(app, appearance.target, explicitTarget);
        },
        [appearance.target],
    );

    const openItemContextMenu = (
        event: ReactMouseEvent<HTMLButtonElement>,
        item: DockItem,
    ) => {
        event.preventDefault();
        const native = event.nativeEvent;
        if (
            touchActiveRef.current ||
            Date.now() < touchContextDeadlineRef.current ||
            ("pointerType" in native && native.pointerType === "touch")
        )
            return;
        setItemMenu({ ...item, anchor: event.currentTarget, touch: false });
    };

    const closeItemMenu = () => {
        const anchor = itemMenu?.anchor;
        setItemMenu(null);
        if (focusFrame.current !== null) cancelAnimationFrame(focusFrame.current);
        focusFrame.current = requestAnimationFrame(() => {
            focusFrame.current = null;
            const fallback = optionsRef.current?.isConnected
                ? optionsRef.current
                : barPresence.ref.current?.querySelector<HTMLElement>("button");
            (anchor?.isConnected ? anchor : fallback)?.focus();
        });
    };

    const handleMoveApp = useCallback(
        (id: string, delta: -1 | 1) =>
            moveInOrder(
                pinnedApps.map((a) => a.id),
                preferences.appIds,
                id,
                delta,
                setAppOrder,
            ),
        [pinnedApps, preferences.appIds, setAppOrder],
    );

    const handleMoveSystem = useCallback(
        (id: DockSystemId, delta: -1 | 1) =>
            moveInOrder(
                visibleSystemIds,
                preferences.systemOrder,
                id,
                delta,
                setSystemOrder,
            ),
        [visibleSystemIds, preferences.systemOrder, setSystemOrder],
    );

    const handleDragEnd = useCallback(
        (detail: DockDragEndDetail) => {
            const activeItem = parseDockSortableId(detail.activeId);
            const isTouch = detail.activatorEventType === "touchstart";
            if (isTouch) suppressTouchMouseRef.current = true;
            if (
                isTouch &&
                !multipleTouchRef.current &&
                !touchMovedRef.current &&
                Math.hypot(detail.delta.x, detail.delta.y) < TOUCH_TOLERANCE
            ) {
                const target = detail.activatorEventTarget;
                const anchor =
                    target instanceof Element ? target.closest("button") : null;
                if (anchor && activeItem) {
                    setItemMenu({ ...activeItem, anchor, touch: true });
                }
                return;
            }
            if (
                (isTouch && multipleTouchRef.current) ||
                !detail.overId ||
                detail.activeId === detail.overId ||
                !activeItem
            )
                return;
            const overItem = parseDockSortableId(detail.overId);
            if (!overItem || overItem.kind !== activeItem.kind) return;

            if (activeItem.kind === "system" && overItem.kind === "system") {
                reorderInOrder(
                    preferences.systemOrder,
                    activeItem.id,
                    overItem.id,
                    setSystemOrder,
                );
            } else if (activeItem.kind === "app" && overItem.kind === "app") {
                reorderInOrder(
                    preferences.appIds,
                    activeItem.id,
                    overItem.id,
                    setAppOrder,
                );
            }
        },
        [
            preferences.systemOrder,
            preferences.appIds,
            setSystemOrder,
            setAppOrder,
        ],
    );

    const handleDndStart = useCallback(() => {
        touchMovedRef.current = false;
        setIsDraggingItem(true);
    }, []);

    const handleDndMove = useCallback((delta: { x: number; y: number }) => {
        if (Math.hypot(delta.x, delta.y) >= TOUCH_TOLERANCE) {
            touchMovedRef.current = true;
        }
    }, []);

    const handleDndCancel = useCallback(() => {
        setIsDraggingItem(false);
    }, []);

    const handleDndEnd = useCallback(
        (detail: DockDragEndDetail) => {
            setIsDraggingItem(false);
            handleDragEnd(detail);
        },
        [handleDragEnd],
    );

    // Collapsed floating ball real-time drag state
    const [ballDragState, setBallDragState] = useState<{
        isDragging: boolean;
        currentX: number;
        currentY: number;
    } | null>(null);

    const ballDragRef = useRef<{
        startX: number;
        startY: number;
        pointerId: number;
        dragged: boolean;
        startedAt: number;
        touch: boolean;
    } | null>(null);
    const ballJustDraggedRef = useRef(false);

    const handleBallPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        ballJustDraggedRef.current = false;
        ballDragRef.current = {
            startX: e.clientX,
            startY: e.clientY,
            pointerId: e.pointerId,
            startedAt: Date.now(),
            touch: e.pointerType === "touch",
            dragged: false,
        };
    };

    const handleBallPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (!ballDragRef.current) return;
        const dx = e.clientX - ballDragRef.current.startX;
        const dy = e.clientY - ballDragRef.current.startY;
        if (Math.hypot(dx, dy) > 5) {
            ballDragRef.current.dragged = true;
            setBallDragState({
                isDragging: true,
                currentX: e.clientX,
                currentY: e.clientY,
            });
        }
    };

    const handleBallPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
        if (!ballDragRef.current) return;
        try {
            e.currentTarget.releasePointerCapture(
                ballDragRef.current.pointerId,
            );
        } catch {
            // ignore if capture was lost
        }
        const wasDragging = ballDragRef.current.dragged;
        const held =
            ballDragRef.current.touch &&
            Date.now() - ballDragRef.current.startedAt >= TOUCH_HOLD_MS &&
            !wasDragging;
        ballJustDraggedRef.current = wasDragging || held;
        ballDragRef.current = null;
        setBallDragState(null);
        if (held) {
            touchReleaseRef.current = { x: e.clientX, y: e.clientY };
            touchContextDeadlineRef.current =
                Date.now() + COMPAT_MOUSE_WINDOW_MS;
            suppressTouchMouseRef.current = true;
            setBallMenuOpen(true);
            return;
        }
        // A tap expands from the ball's own click. Expanding here would make
        // the ball inert before the touch's compatibility click, which would
        // then land on whatever lies beneath (e.g. a home note).
        if (!wasDragging) return;

        const side: DockBallSide =
            e.clientX < globalThis.innerWidth / 2 ? "left" : "right";
        const ballSize = e.currentTarget.offsetHeight || 44;
        const computed = globalThis.getComputedStyle(e.currentTarget);
        const cssPx = (prop: string, fallback: number) =>
            Number.parseFloat(computed.getPropertyValue(prop)) || fallback;
        const minTop = cssPx("--dock-ball-inset-top", 60);
        const maxTop = Math.max(
            minTop + 1,
            globalThis.innerHeight -
                cssPx("--dock-ball-inset-bottom", ballSize + 12),
        );
        const normalizedY =
            (e.clientY - ballSize / 2 - minTop) / (maxTop - minTop);
        setLayout({
            ballSide: side,
            ballY: Math.max(0, Math.min(1, normalizedY)),
        });
    };

    const handleBallPointerCancel = () => {
        ballDragRef.current = null;
        setBallDragState(null);
    };

    // The keyboard path for the drag (2.1.1): left / right pick the side,
    // up / down step along it within the same safe range.
    const handleBallKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
            e.preventDefault();
            setBallMenuOpen(true);
            return;
        }
        const y = layout.ballY ?? 0.5;
        const next =
            e.key === "ArrowLeft"
                ? { ballSide: "left" as const }
                : e.key === "ArrowRight"
                  ? { ballSide: "right" as const }
                  : e.key === "ArrowUp"
                    ? { ballY: Math.max(0, y - BALL_KEY_STEP) }
                    : e.key === "ArrowDown"
                      ? { ballY: Math.min(1, y + BALL_KEY_STEP) }
                      : null;
        if (!next) return;
        e.preventDefault();
        setLayout(next);
    };

    // Load lazy DnD chunk during idle time when dock bar is mounted.
    useEffect(() => {
        if (!barPresence.mounted || loadedDnd) return;
        const scheduler = globalThis as typeof globalThis & IdleScheduler;
        if (typeof scheduler.requestIdleCallback === "function") {
            const handle = scheduler.requestIdleCallback(requestDockDnd, {
                timeout: IDLE_DND_LOAD_TIMEOUT_MS,
            });
            return () => scheduler.cancelIdleCallback?.(handle);
        }
        const timer = setTimeout(requestDockDnd, FALLBACK_DND_LOAD_DELAY_MS);
        return () => clearTimeout(timer);
    }, [barPresence.mounted, loadedDnd, requestDockDnd]);

    const swapBlocked = !barPresence.mounted ||
        barPresence.ending ||
        itemMenu !== null ||
        optionsMenuOpen ||
        isDraggingItem ||
        Boolean(ballDragState?.isDragging);
    // A long press blocks the swap synchronously, before its menu commits.
    const swapBlockedRef = useRef(swapBlocked);
    useLayoutEffect(() => {
        swapBlockedRef.current = swapBlocked;
    }, [swapBlocked]);

    const activateDndIfSafe = useCallback(() => {
        if (
            !loadedDndRef.current ||
            dndActiveRef.current ||
            swapBlockedRef.current ||
            staticPressRef.current !== null ||
            pendingDndSwapTimerRef.current !== null ||
            touchActiveRef.current
        )
            return;
        pendingFocusTargetRef.current = captureDockFocusTarget(
            barPresence.ref.current,
            document.activeElement,
        );
        setDndActive(true);
    }, [barPresence.ref, loadedDndRef, dndActiveRef, swapBlockedRef]);

    useLayoutEffect(() => {
        if (loadedDnd && !dndActive) activateDndIfSafe();
    }, [
        loadedDnd,
        dndActive,
        barPresence.mounted,
        barPresence.ending,
        itemMenu,
        optionsMenuOpen,
        isDraggingItem,
        ballDragState?.isDragging,
        activateDndIfSafe,
    ]);

    const scheduleDndSwapAfterPress = useCallback(() => {
        if (dndActiveRef.current) return;
        if (pendingDndSwapTimerRef.current !== null) {
            clearTimeout(pendingDndSwapTimerRef.current);
        }
        pendingDndSwapTimerRef.current = setTimeout(() => {
            pendingDndSwapTimerRef.current = null;
            activateDndIfSafe();
        }, 0);
    }, [activateDndIfSafe, dndActiveRef]);

    // Replacing a pressed button cancels its native click. Track releases
    // outside the bar too, then let the click run before swapping buttons.
    useLayoutEffect(() => {
        if (!barPresence.mounted || dndActive) return;
        const finish = (event: PointerEvent | FocusEvent) => {
            if (
                staticPressRef.current === null ||
                ("pointerId" in event &&
                    event.pointerId !== staticPressRef.current)
            ) return;
            staticPressRef.current = null;
            scheduleDndSwapAfterPress();
        };
        globalThis.addEventListener("pointerup", finish, true);
        globalThis.addEventListener("pointercancel", finish, true);
        globalThis.addEventListener("blur", finish);
        return () => {
            staticPressRef.current = null;
            globalThis.removeEventListener("pointerup", finish, true);
            globalThis.removeEventListener("pointercancel", finish, true);
            globalThis.removeEventListener("blur", finish);
        };
    }, [barPresence.mounted, dndActive, scheduleDndSwapAfterPress]);

    useLayoutEffect(() => {
        if (!dndActive || !pendingFocusTargetRef.current) return;
        const target = pendingFocusTargetRef.current;
        pendingFocusTargetRef.current = null;
        findDockFocusable(barPresence.ref.current, target)?.focus();
    }, [dndActive, barPresence.ref]);

    if (!barPresence.mounted && !ballPresence.mounted) return null;

    const topRatio = Math.max(0, Math.min(1, layout.ballY ?? 0.5));
    const ballStyle: CSSProperties = ballDragState?.isDragging
        ? {
              left: `calc(${ballDragState.currentX}px - var(--dock-ball-size) / 2)`,
              top: `calc(${ballDragState.currentY}px - var(--dock-ball-size) / 2)`,
          }
        : {
              top: `calc(var(--dock-ball-inset-top) + (100dvh - var(--dock-ball-inset-top) - var(--dock-ball-inset-bottom)) * ${topRatio})`,
          };

    const activeDnd = dndActive && loadedDnd ? loadedDnd : null;
    const SortableGroup = activeDnd?.SortableGroup ?? null;
    const SortableItem = activeDnd?.SortableItem ?? null;
    const DndWrapper = activeDnd?.DndWrapper ?? null;
    const useSystemPortal = Boolean(
        DndWrapper &&
        SortableGroup &&
        systemGroupEl?.isConnected &&
        visibleSystemIds.length > 0,
    );
    const useAppsPortal = Boolean(
        DndWrapper &&
        SortableGroup &&
        appsGroupEl?.isConnected &&
        pinnedApps.length > 0,
    );
    const menuApp =
        itemMenu?.kind === "app"
            ? pinnedApps.find((app) => app.id === itemMenu.id)
            : undefined;
    const menuLabel =
        itemMenu?.kind === "system"
            ? DOCK_SYSTEM_ITEMS[itemMenu.id].label
            : menuApp?.name;
    const menuIndex =
        itemMenu?.kind === "system"
            ? visibleSystemIds.indexOf(itemMenu.id)
            : pinnedApps.findIndex((app) => app.id === itemMenu?.id);
    const menuCount =
        itemMenu?.kind === "system"
            ? visibleSystemIds.length
            : pinnedApps.length;
    const menuSide = OPPOSITE_SIDE[effectiveEdge];
    const activeEdgeOption =
        DOCK_EDGE_OPTIONS.find((item) => item.edge === layout.edge) ??
        DOCK_EDGE_OPTIONS[0];
    const moveMenuItem = (delta: -1 | 1) => {
        if (!itemMenu) return;
        if (itemMenu.kind === "system") handleMoveSystem(itemMenu.id, delta);
        else handleMoveApp(itemMenu.id, delta);
    };

    const ballButton = ballPresence.mounted && (
        <button
            ref={ballPresence.ref}
            type="button"
            className="dock-ball ui-focus-ring fixed flex items-center justify-center border-0 rounded-[var(--radius-pill)] cursor-pointer pointer-events-auto select-none touch-none w-[var(--dock-ball-size)] h-[var(--dock-ball-size)] min-w-[var(--touch-hit-size)] min-h-[var(--touch-hit-size)]"
            data-dock-action="expand"
            data-ball-side={layout.ballSide}
            data-dragging={ballDragState?.isDragging ? "true" : undefined}
            data-modal-active={modalActive ? "true" : undefined}
            data-ending-style={ballPresence.ending ? "" : undefined}
            inert={ballPresence.ending || undefined}
            style={ballStyle}
            aria-label="展开任务栏"
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
            onKeyDown={handleBallKeyDown}
            onPointerDown={handleBallPointerDown}
            onPointerMove={handleBallPointerMove}
            onPointerUp={handleBallPointerUp}
            onPointerCancel={handleBallPointerCancel}
            onContextMenu={(event) => {
                event.preventDefault();
                if (
                    ballDragRef.current?.touch ||
                    Date.now() < touchContextDeadlineRef.current
                )
                    return;
                setBallMenuOpen(true);
            }}
            onClick={() => {
                if (ballJustDraggedRef.current) {
                    ballJustDraggedRef.current = false;
                    return;
                }
                setBallMenuOpen(false);
                setLayout({ collapsed: false });
            }}
        >
            <MenuIcon icon={activeEdgeOption.icon} className="icon-lg" />
        </button>
    );

    const ballMenu = isCollapsed && ballPresence.mounted && ballMenuOpen && (
        <DropdownMenu
            open
            onOpenChange={(open, details) => {
                if (!open && isTouchCompatMouse(details.event)) return;
                setBallMenuOpen(open);
            }}
        >
            <DropdownMenuContent
                anchor={ballPresence.ref}
                side={layout.ballSide === "left" ? "right" : "left"}
                sideOffset={12}
                aria-label="悬浮球位置"
                className="dock-context-menu"
            >
                <DropdownMenuRadioGroup
                    aria-label="停靠侧"
                    value={layout.ballSide}
                    onValueChange={(side) => {
                        if (side === "left" || side === "right") {
                            setLayout({ ballSide: side });
                        }
                    }}
                >
                    {BALL_SIDE_OPTIONS.map(([side, label]) => (
                        <DropdownMenuRadioItem
                            key={side}
                            value={side}
                            data-ball-side={side}
                            closeOnClick
                        >
                            {label}
                        </DropdownMenuRadioItem>
                    ))}
                </DropdownMenuRadioGroup>
                <DropdownMenuSeparator />
                <DropdownMenuRadioGroup
                    aria-label="纵向位置"
                    value={String(layout.ballY ?? 0.5)}
                    onValueChange={(value) =>
                        setLayout({ ballY: Number(value) })
                    }
                >
                    {BALL_Y_OPTIONS.map(([value, label]) => (
                        <DropdownMenuRadioItem
                            key={value}
                            value={value}
                            data-ball-y={value}
                            closeOnClick
                        >
                            {label}
                        </DropdownMenuRadioItem>
                    ))}
                </DropdownMenuRadioGroup>
            </DropdownMenuContent>
        </DropdownMenu>
    );

    const notesCapturePhase: "a" | "b" | undefined =
        notesCapturePulse === 0
            ? undefined
            : notesCapturePulse % 2 === 1
              ? "a"
              : "b";

    const systemItemNodes = visibleSystemIds.map((id) => (
        <DockSystemItem
            key={id}
            id={id}
            isActive={activeSystemId === id}
            windowStatus={
                id !== "home"
                    ? windowManager?.windows.find((w) => w.id === id)?.status
                    : undefined
            }
            aiDisabled={id === "ai" && !aiAvailable}
            tooltipSide={menuSide}
            capturePulse={id === "notes" ? notesCapturePhase : undefined}
            SortableItem={SortableItem}
            onClick={() => handleSystemNavigate(id)}
            onContextMenu={(event) =>
                openItemContextMenu(event, { kind: "system", id })
            }
        />
    ));

    const dockSystemGroup = visibleSystemIds.length > 0 && (
        <div
            ref={setSystemGroupRef}
            className={`dock-group dock-group--system flex items-center gap-1 box-border shrink-0 ${
                vertical ? "flex-col" : "flex-row"
            }`}
        >
            {!useSystemPortal && systemItemNodes}
        </div>
    );

    const appItemNodes = pinnedApps.map((app) => (
        <DockAppItem
            key={app.id}
            app={app}
            tooltipSide={menuSide}
            SortableItem={SortableItem}
            onOpen={handleOpenApp}
            onContextMenu={(event) =>
                openItemContextMenu(event, {
                    kind: "app",
                    id: app.id,
                })
            }
        />
    ));

    const dockAppsGroup = pinnedApps.length > 0 && (
        <div
            ref={setAppsGroupRef}
            className={`dock-group dock-group--apps flex items-center gap-1 box-border [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-md:flex-[0_1_auto] max-md:min-w-[var(--dock-item-size)] max-md:max-w-none ${
                vertical
                    ? "flex-col min-w-0 shrink overflow-x-hidden overflow-y-auto max-h-[min(45vh,400px)] max-w-none"
                    : effectiveEdge === "top"
                      ? "flex-row flex-[0_1_auto] min-w-[var(--dock-item-size)] overflow-x-auto overflow-y-hidden max-w-[min(52vw,480px)]"
                      : "flex-row min-w-0 shrink overflow-x-auto overflow-y-hidden max-w-[min(52vw,480px)]"
            }`}
        >
            {!useAppsPortal && appItemNodes}
        </div>
    );

    const isEmptyDock =
        visibleSystemIds.length === 0 && pinnedApps.length === 0;
    const hasDivider = visibleSystemIds.length > 0 && pinnedApps.length > 0;

    const handleBarContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest(DOCK_ITEM_SELECTOR)) return;
        event.preventDefault();
        const native = event.nativeEvent;
        if (
            touchActiveRef.current ||
            Date.now() < touchContextDeadlineRef.current ||
            ("pointerType" in native && native.pointerType === "touch")
        )
            return;
        setItemMenu(null);
        setOptionsMenuAnchor({ x: event.clientX, y: event.clientY });
        setOptionsMenuOpen(true);
    };

    const dockAside = (
        <aside
            className={`dock-container fixed box-border pointer-events-none ${
                vertical
                    ? "top-1/2 -translate-y-1/2"
                    : "left-1/2 -translate-x-1/2"
            }`}
            data-edge={effectiveEdge}
            data-auto-hide={effectiveAutoHide ? "true" : undefined}
            data-auto-hidden={
                effectiveAutoHide && autoHidden ? "true" : undefined
            }
            data-modal-active={modalActive ? "true" : undefined}
            aria-hidden={modalActive ? "true" : undefined}
            inert={barPresence.ending || undefined}
            onPointerDownCapture={(event) => {
                if (
                    !dndActive && event.button === 0 &&
                    event.pointerType !== "touch"
                ) {
                    staticPressRef.current = event.pointerId;
                }
            }}
            onPointerEnter={() => {
                dockHoveredRef.current = true;
                requestDockDnd();
                if (effectiveAutoHide) revealDock();
            }}
            onPointerLeave={() => {
                dockHoveredRef.current = false;
                if (effectiveAutoHide) scheduleHide();
            }}
            onFocusCapture={() => {
                dockFocusedRef.current = true;
                requestDockDnd();
                if (effectiveAutoHide) revealDock();
            }}
            onBlurCapture={(event) => {
                if (
                    event.relatedTarget instanceof Node &&
                    event.currentTarget.contains(event.relatedTarget)
                )
                    return;
                dockFocusedRef.current = false;
                if (effectiveAutoHide) scheduleHide();
            }}
            onTouchStartCapture={(event) => {
                requestDockDnd();
                if (event.touches.length === 1) {
                    suppressTouchMouseRef.current = false;
                }
                touchActiveRef.current = true;
                multipleTouchRef.current = event.touches.length !== 1;
            }}
            onTouchEndCapture={(event) => {
                touchActiveRef.current = event.touches.length > 0;
                const touch = event.changedTouches[0];
                touchReleaseRef.current = touch
                    ? { x: touch.clientX, y: touch.clientY }
                    : null;
                touchContextDeadlineRef.current =
                    Date.now() + COMPAT_MOUSE_WINDOW_MS;
                if (event.touches.length === 0) {
                    scheduleDndSwapAfterPress();
                }
            }}
            onTouchCancelCapture={() => {
                touchActiveRef.current = false;
                touchContextDeadlineRef.current =
                    Date.now() + COMPAT_MOUSE_WINDOW_MS;
                scheduleDndSwapAfterPress();
            }}
        >
            {effectiveAutoHide && (
                <div
                    className={`dock-edge-trigger absolute flex items-center justify-center pointer-events-none ${
                        vertical
                            ? "top-1/2 -translate-y-1/2 w-[14px] h-[min(44vh,220px)]"
                            : "left-1/2 -translate-x-1/2 h-[14px] w-[min(44vw,240px)]"
                    } ${
                        effectiveEdge === "right"
                            ? "right-0"
                            : effectiveEdge === "left"
                              ? "left-0"
                              : effectiveEdge === "top"
                                ? "top-0"
                                : "bottom-0"
                    }`}
                    data-visible={autoHidden ? "true" : undefined}
                    onPointerEnter={revealDock}
                    onClick={revealDock}
                    aria-hidden="true"
                >
                    <span
                        className={`dock-peek-handle block rounded-full ${
                            vertical ? "w-[3px] h-12" : "w-12 h-[3px]"
                        }`}
                    />
                </div>
            )}
            <nav
                ref={barPresence.ref}
                className={`dock-bar flex items-center gap-1 p-1 box-border pointer-events-auto select-none rounded-[var(--shape-dock-radius)] max-w-full ${
                    vertical
                        ? "flex-col md:w-[var(--dock-size)]"
                        : "flex-row md:h-[var(--dock-size)]"
                }`}
                data-ending-style={barPresence.ending ? "" : undefined}
                aria-label="任务栏"
                onContextMenu={handleBarContextMenu}
                onTouchStart={(event) => {
                    requestDockDnd();
                    clearHoldTimers();
                    if (event.touches.length !== 1) return;
                    const target =
                        event.target instanceof Element ? event.target : null;
                    const touch = event.touches[0];
                    if (!touch) return;
                    const start = { x: touch.clientX, y: touch.clientY };
                    const itemBtn = target?.closest<HTMLButtonElement>(
                        "button[data-dock-id], button[data-dock-app-id]",
                    );
                    if (itemBtn) {
                        if (!dndActiveRef.current) {
                            const sysId = itemBtn.getAttribute("data-dock-id");
                            const appId =
                                itemBtn.getAttribute("data-dock-app-id");
                            const item: DockItem | null = sysId
                                ? {
                                      kind: "system",
                                      id: sysId as DockSystemId,
                                  }
                                : appId
                                  ? { kind: "app", id: appId }
                                  : null;
                            if (item) {
                                itemHoldStartRef.current = start;
                                itemHoldTimerRef.current = setTimeout(() => {
                                    itemHoldTimerRef.current = null;
                                    itemHoldStartRef.current = null;
                                    touchReleaseRef.current = start;
                                    touchContextDeadlineRef.current =
                                        Date.now() + COMPAT_MOUSE_WINDOW_MS;
                                    suppressTouchMouseRef.current = true;
                                    swapBlockedRef.current = true;
                                    setItemMenu({
                                        ...item,
                                        anchor: itemBtn,
                                        touch: true,
                                    });
                                }, TOUCH_HOLD_MS);
                            }
                        }
                        return;
                    }
                    if (target?.closest(DOCK_ITEM_SELECTOR)) return;
                    barHoldStartRef.current = start;
                    barHoldTimerRef.current = setTimeout(() => {
                        barHoldTimerRef.current = null;
                        barHoldStartRef.current = null;
                        touchReleaseRef.current = start;
                        touchContextDeadlineRef.current =
                            Date.now() + COMPAT_MOUSE_WINDOW_MS;
                        suppressTouchMouseRef.current = true;
                        swapBlockedRef.current = true;
                        setItemMenu(null);
                        setOptionsMenuAnchor(start);
                        setOptionsMenuOpen(true);
                    }, TOUCH_HOLD_MS);
                }}
                onTouchMove={(event) => {
                    if (event.touches.length !== 1) {
                        clearHoldTimers();
                        return;
                    }
                    const touch = event.touches[0];
                    if (itemHoldStartRef.current) {
                        if (
                            !touch ||
                            Math.hypot(
                                touch.clientX - itemHoldStartRef.current.x,
                                touch.clientY - itemHoldStartRef.current.y,
                            ) >= TOUCH_TOLERANCE
                        ) {
                            clearItemHoldTimer();
                        }
                    }
                    if (barHoldStartRef.current) {
                        if (
                            !touch ||
                            Math.hypot(
                                touch.clientX - barHoldStartRef.current.x,
                                touch.clientY - barHoldStartRef.current.y,
                            ) >= TOUCH_TOLERANCE
                        ) {
                            clearBarHoldTimer();
                        }
                    }
                }}
                onTouchEnd={clearHoldTimers}
                onTouchCancel={clearHoldTimers}
            >
                {dockSystemGroup}
                {hasDivider &&
                    (isMobile ? (
                        <div
                            className="dock-divider shrink-0 rounded-full w-px h-[18px] mx-1"
                            aria-hidden="true"
                        />
                    ) : (
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <button
                                        ref={optionsRef}
                                        type="button"
                                        className={`dock-divider dock-divider--interactive ui-focus-ring relative flex items-center justify-center p-0 m-0 border-0 bg-transparent cursor-pointer shrink-0 ${
                                            vertical
                                                ? "h-[10px] w-7"
                                                : "w-[10px] h-7"
                                        }`}
                                        aria-label="任务栏选项"
                                        aria-haspopup="menu"
                                        aria-expanded={optionsMenuOpen}
                                        data-dock-action="menu"
                                        data-open={
                                            optionsMenuOpen ? "" : undefined
                                        }
                                        onClick={(event) => {
                                            setItemMenu(null);
                                            setOptionsMenuAnchor(
                                                event.currentTarget,
                                            );
                                            setOptionsMenuOpen((open) => !open);
                                        }}
                                        onContextMenu={(event) => {
                                            event.preventDefault();
                                            const native = event.nativeEvent;
                                            if (
                                                touchActiveRef.current ||
                                                Date.now() <
                                                    touchContextDeadlineRef.current ||
                                                ("pointerType" in native &&
                                                    native.pointerType ===
                                                        "touch")
                                            )
                                                return;
                                            setItemMenu(null);
                                            setOptionsMenuAnchor(
                                                event.currentTarget,
                                            );
                                            setOptionsMenuOpen(true);
                                        }}
                                    />
                                }
                            />
                            <TooltipContent side={menuSide} sideOffset={10}>
                                任务栏选项
                            </TooltipContent>
                        </Tooltip>
                    ))}
                {dockAppsGroup}
                {isEmptyDock && (
                    <button
                        ref={optionsRef}
                        type="button"
                        className="dock-item dock-item--action ui-focus-ring relative flex flex-col items-center justify-center p-0 border-0 bg-transparent cursor-pointer no-underline box-border shrink-0 w-[var(--dock-item-size)] h-[var(--dock-item-size)] min-w-[var(--dock-item-size)] min-h-[var(--dock-item-size)] rounded-[var(--shape-dock-inner-radius)]"
                        aria-label="任务栏选项"
                        aria-haspopup="menu"
                        aria-expanded={optionsMenuOpen}
                        data-dock-action="menu"
                        onClick={(event) => {
                            setOptionsMenuAnchor(event.currentTarget);
                            setOptionsMenuOpen((open) => !open);
                        }}
                    >
                        <MenuIcon
                            icon={SlidersHorizontal}
                            className="icon-md"
                            strokeWidth={1.75}
                        />
                    </button>
                )}
                {error && (
                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <button
                                    type="button"
                                    className="dock-item dock-item--error ui-focus-ring relative flex flex-col items-center justify-center p-0 border-0 bg-transparent cursor-pointer no-underline box-border w-[var(--dock-item-size)] h-[var(--dock-item-size)] min-w-[var(--dock-item-size)] min-h-[var(--dock-item-size)] rounded-[var(--shape-dock-inner-radius)]"
                                    role="alert"
                                    aria-label={`任务栏同步错误：${error}，重试`}
                                    onClick={() => void refreshApps()}
                                >
                                    <MenuIcon
                                        icon={AlertCircle}
                                        className="icon-lg"
                                    />
                                </button>
                            }
                        />
                        <TooltipContent side={menuSide} sideOffset={10}>
                            {error}（点击重试）
                        </TooltipContent>
                    </Tooltip>
                )}
            </nav>
            {(useSystemPortal || useAppsPortal) &&
                DndWrapper &&
                SortableGroup && (
                    <DndWrapper
                        touchHoldMs={TOUCH_HOLD_MS}
                        touchTolerance={TOUCH_TOLERANCE}
                        onDragStart={handleDndStart}
                        onDragMove={handleDndMove}
                        onDragCancel={handleDndCancel}
                        onDragEnd={handleDndEnd}
                    >
                        {useSystemPortal &&
                            systemGroupEl &&
                            createPortal(
                                <SortableGroup
                                    items={visibleSystemIds.map(
                                        (id) => `system:${id}`,
                                    )}
                                    vertical={vertical}
                                >
                                    {systemItemNodes}
                                </SortableGroup>,
                                systemGroupEl,
                            )}
                        {useAppsPortal &&
                            appsGroupEl &&
                            createPortal(
                                <SortableGroup
                                    items={pinnedApps.map((a) => `app:${a.id}`)}
                                    vertical={vertical}
                                >
                                    {appItemNodes}
                                </SortableGroup>,
                                appsGroupEl,
                            )}
                    </DndWrapper>
                )}
        </aside>
    );

    const optionsMenu = (
        <DropdownMenu
            open={optionsMenuOpen}
            onOpenChange={(open, details) => {
                if (!open && isTouchCompatMouse(details.event)) return;
                setOptionsMenuOpen(open);
                if (!open) setOptionsMenuAnchor(null);
            }}
        >
            <DropdownMenuContent
                anchor={optionsMenuAnchor ?? barPresence.ref}
                side={menuSide}
                align="center"
                sideOffset={12}
                className="dock-options-menu dock-control-popover overflow-y-auto"
            >
                {!isMobile && (
                    <>
                        <div
                            className="flex flex-col gap-2 px-1 pt-1 pb-2"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex items-center justify-between px-1 font-medium text-[var(--muted)] text-[length:var(--font-metadata-size)]/[var(--font-metadata-line-height)]">
                                <span>位置</span>
                            </div>
                            <div
                                className="dock-edge-grid grid grid-cols-4 gap-[3px] p-[3px]"
                                role="group"
                                aria-label="停靠位置"
                            >
                                {DOCK_EDGE_OPTIONS.map(
                                    ({ edge, label, icon }) => (
                                        <button
                                            key={edge}
                                            type="button"
                                            className="dock-edge-btn flex items-center justify-center h-8 p-0 border-0 bg-transparent cursor-pointer"
                                            data-active={
                                                layout.edge === edge
                                                    ? "true"
                                                    : undefined
                                            }
                                            data-dock-quick-edge={edge}
                                            aria-label={`停靠${label}`}
                                            aria-pressed={layout.edge === edge}
                                            title={label}
                                            onClick={() => setLayout({ edge })}
                                        >
                                            <MenuIcon
                                                icon={icon}
                                                className="icon-md"
                                                strokeWidth={1.75}
                                            />
                                        </button>
                                    ),
                                )}
                            </div>
                            <div className="flex items-center justify-between gap-2 min-h-8 px-1">
                                <span className="inline-flex items-center gap-2 text-[var(--foreground)] text-[length:var(--font-body-size)]">
                                    <MenuIcon
                                        icon={EyeOff}
                                        className="icon-sm text-[var(--muted)]"
                                    />
                                    自动隐藏
                                </span>
                                <Switch
                                    size="sm"
                                    checked={layout.autoHide}
                                    onCheckedChange={(autoHide) =>
                                        setLayout({ autoHide })
                                    }
                                    aria-label="自动隐藏任务栏"
                                    data-dock-quick-auto-hide
                                />
                            </div>
                        </div>
                        <DropdownMenuSeparator />
                    </>
                )}
                <DropdownMenuItem
                    data-dock-action="collapse"
                    onClick={() => setLayout({ collapsed: true })}
                >
                    <MenuIcon icon={Minimize2} />
                    收起
                </DropdownMenuItem>
                <DropdownMenuItem
                    data-dock-action="manage"
                    onClick={() => {
                        setOptionsMenuOpen(false);
                        setOptionsMenuAnchor(null);
                        navigate(routes.settings("general"), {
                            state: { focusDockSettings: Date.now() },
                        });
                    }}
                >
                    <MenuIcon icon={Settings2} />
                    <span className="flex-1">管理</span>
                    <MenuIcon
                        icon={ChevronRight}
                        className="icon-sm ms-auto text-[var(--muted)] opacity-70"
                    />
                </DropdownMenuItem>
                {appsOverflowing && pinnedApps.length > 0 && (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuGroup>
                            <DropdownMenuLabel>固定应用</DropdownMenuLabel>
                            {pinnedApps.map((app, appIndex) => (
                                <DropdownMenuSub key={app.id}>
                                    <DropdownMenuSubTrigger
                                        data-dock-overflow-app={app.id}
                                    >
                                        <WebAppGlyph
                                            app={app}
                                            variant="dock"
                                            className="dock-glyph"
                                        />
                                        <span className="truncate">
                                            {app.name}
                                        </span>
                                    </DropdownMenuSubTrigger>
                                    <DropdownMenuSubContent>
                                        <DropdownMenuItem
                                            onClick={() => handleOpenApp(app)}
                                        >
                                            <MenuIcon icon={ExternalLink} />
                                            打开
                                        </DropdownMenuItem>
                                        <DockMoveMenuItems
                                            vertical={vertical}
                                            disablePrev={appIndex === 0}
                                            disableNext={
                                                appIndex ===
                                                pinnedApps.length - 1
                                            }
                                            onMovePrev={() =>
                                                handleMoveApp(app.id, -1)
                                            }
                                            onMoveNext={() =>
                                                handleMoveApp(app.id, 1)
                                            }
                                        />
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                            data-dock-action="unpin"
                                            onClick={() =>
                                                void setPinned(app.id, false)
                                            }
                                        >
                                            <MenuIcon icon={PinOff} />
                                            取消固定
                                        </DropdownMenuItem>
                                    </DropdownMenuSubContent>
                                </DropdownMenuSub>
                            ))}
                        </DropdownMenuGroup>
                    </>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );

    const itemContextMenu = itemMenu && menuLabel && menuIndex >= 0 && (
        <DropdownMenu
            open
            onOpenChange={(open, details) => {
                const fromRelease =
                    itemMenu.touch && isTouchCompatMouse(details.event);
                if (!open && !fromRelease) closeItemMenu();
            }}
        >
            <DropdownMenuContent
                anchor={itemMenu.anchor}
                side={menuSide}
                sideOffset={12}
                aria-label={`${menuLabel} 的操作`}
                className="dock-context-menu"
                data-dock-item-menu
            >
                {itemMenu.touch && (
                    <div className="menu-label flex items-center gap-2">
                        {menuApp && (
                            <WebAppGlyph
                                app={menuApp}
                                variant="dock"
                                className="dock-glyph"
                            />
                        )}
                        <span>{menuLabel}</span>
                    </div>
                )}
                {menuApp && !itemMenu.touch && (
                    <>
                        <DropdownMenuItem
                            onClick={() => handleOpenApp(menuApp, "new_tab")}
                        >
                            <MenuIcon icon={SquareArrowOutUpRight} />
                            新标签页打开
                        </DropdownMenuItem>
                        <DropdownMenuItem
                            onClick={() => handleOpenApp(menuApp, "current")}
                        >
                            <MenuIcon icon={ExternalLink} />
                            当前页打开
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                    </>
                )}
                <DockMoveMenuItems
                    vertical={vertical}
                    disablePrev={menuIndex === 0}
                    disableNext={menuIndex === menuCount - 1}
                    onMovePrev={() => moveMenuItem(-1)}
                    onMoveNext={() => moveMenuItem(1)}
                />
                {menuApp && (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                            data-dock-action="unpin"
                            onClick={() => {
                                closeItemMenu();
                                void setPinned(menuApp.id, false);
                            }}
                        >
                            <MenuIcon icon={PinOff} />
                            取消固定
                        </DropdownMenuItem>
                    </>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                    data-dock-action="open-options"
                    onClick={() => {
                        const anchor = itemMenu.anchor;
                        setItemMenu(null);
                        setOptionsMenuAnchor(anchor);
                        setOptionsMenuOpen(true);
                    }}
                >
                    <MenuIcon icon={SlidersHorizontal} />
                    任务栏…
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );

    return (
        <>
            {ballButton}
            {ballMenu}
            {barPresence.mounted && (
                <>
                    {dockAside}
                    {optionsMenu}
                </>
            )}
            {itemContextMenu}
        </>
    );
}
