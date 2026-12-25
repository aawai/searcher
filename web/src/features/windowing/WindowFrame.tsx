import {
    type CSSProperties,
    Fragment,
    type PointerEvent,
    type ReactNode,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { Expand, Maximize2, Minimize2, Minus, Shrink, X } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
    ChromeIcon,
    type RetroPixelIconName,
} from "../../components/ui/retro-pixel-icons.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import {
    useEscapeLayer,
    useEscapeLayerStack,
} from "../../components/ui/escape-layer-stack.tsx";
import { usePresence } from "../../components/ui/presence.ts";
import {
    createWindowLockController,
    type WindowSurface,
    WindowSurfaceProvider,
} from "../../components/ui/window-surface.tsx";
import { BREAKPOINTS } from "../../design-system/breakpoints.ts";
import { isEditableShortcutTarget } from "../shortcuts/shortcut-catalog.ts";
import type { WindowId } from "./window-context.tsx";
import {
    type Direction,
    type Geometry,
    initialRect,
    presetRect,
    project,
    type Rect,
    resize,
    type WindowPreset,
} from "./window-geometry.ts";
import {
    backgroundLayer,
    useBackgroundTabSkip,
} from "./background-tab-order.ts";
import { useWindowPointerActivation } from "./window-pointer-activation.ts";
import {
    type OriginSnapshot,
    prefersReducedMotion,
    queryDockOriginRect,
    resolveExitOriginRect,
    runOriginEnterAnimation,
    runOriginExitAnimation,
    runPresetFlipAnimation,
} from "./window-motion.ts";
import { WindowFrameMenu } from "./WindowFrameMenu.tsx";
import { windowGlobalCoordinator } from "./window-global-coordinator.ts";
import "./window-frame.css";

type Operation = {
    kind: "move" | "resize";
    direction?: Direction;
    before: Rect;
    saved: Rect | null;
    /** `performance.now()` when the operation began. */
    startedAt: number;
};

type FocusVisibleOptions = FocusOptions & { focusVisible?: boolean };

function focusElement(element: HTMLElement, focusVisible: boolean) {
    const options: FocusVisibleOptions = focusVisible
        ? {}
        : { focusVisible: false };
    element.focus(options);
}

const ARROW_DELTAS: Record<string, readonly [number, number]> = {
    ArrowRight: [1, 0],
    ArrowLeft: [-1, 0],
    ArrowDown: [0, 1],
    ArrowUp: [0, -1],
};

const RESIZE_DIRECTIONS: readonly Direction[] = [
    "n",
    "s",
    "e",
    "w",
    "ne",
    "nw",
    "se",
    "sw",
];

function clearInteracting(node: HTMLElement | null) {
    if (!node) return;
    const hadTransform = node.style.transform !== "";
    node.style.transform = "";
    if (hadTransform && typeof getComputedStyle === "function") {
        void getComputedStyle(node).transform;
    }
    delete node.dataset.interacting;
}

function rectEqual(a: Rect | undefined, b: Rect | undefined): boolean {
    if (a === b) return true;
    return Boolean(
        a && b && a.x === b.x && a.y === b.y && a.width === b.width &&
            a.height === b.height,
    );
}

function geometryEqual(a: Geometry, b: Geometry): boolean {
    return rectEqual(a.area, b.area) &&
        a.wide === b.wide &&
        a.margin === b.margin &&
        a.step === b.step &&
        a.fine === b.fine &&
        a.minWidth === b.minWidth &&
        a.minHeight === b.minHeight &&
        a.defaultWidth === b.defaultWidth &&
        a.defaultHeight === b.defaultHeight &&
        a.anchor?.edge === b.anchor?.edge &&
        rectEqual(a.anchor?.rect, b.anchor?.rect);
}

function applyFrameDelta(
    base: Rect,
    direction: Direction | "move",
    dx: number,
    dy: number,
    geometry: Geometry,
): Rect {
    return direction === "move"
        ? project({ ...base, x: base.x + dx, y: base.y + dy }, geometry.area)
        : resize(base, direction, dx, dy, geometry);
}

const RESIZE_DIR_CLASS: Record<string, string> = {
    n: "inset-x-2 -top-1 h-2 cursor-ns-resize",
    s: "inset-x-2 -bottom-1 h-2 cursor-ns-resize",
    e: "inset-y-2 -right-1 w-2 cursor-ew-resize",
    w: "inset-y-2 -left-1 w-2 cursor-ew-resize",
    ne: "-top-1 -right-1 h-4 w-4 cursor-nesw-resize",
    nw: "-top-1 -left-1 h-4 w-4 cursor-nwse-resize",
    se: "-bottom-1 -right-1 h-4 w-4 cursor-nwse-resize",
    sw: "-bottom-1 -left-1 h-4 w-4 cursor-nesw-resize",
};

function FrameActionButton({
    label,
    tooltip,
    icon,
    pixelIcon,
    action,
    dismiss,
    onClick,
}: {
    label: string;
    tooltip: string;
    icon: typeof X;
    pixelIcon: RetroPixelIconName;
    action?: "minimize" | "maximize" | "restore" | "close";
    dismiss?: boolean;
    onClick: () => void;
}) {
    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="window-frame__button touch-target"
                        data-window-action={action}
                        data-window-dismiss={dismiss ? "" : undefined}
                        aria-label={label}
                        onClick={onClick}
                    />
                }
            >
                <ChromeIcon
                    name={pixelIcon}
                    fallback={icon}
                    size="1em"
                    className="icon-md"
                />
            </TooltipTrigger>
            <TooltipContent>{tooltip}</TooltipContent>
        </Tooltip>
    );
}

export interface WindowFrameProps {
    id: WindowId;
    title: string;
    open: boolean;
    minimized: boolean;
    active: boolean;
    /** Stacking index among open windows (0-based); keeps z-order without reordering DOM nodes. */
    stackOrder?: number;
    /** Dock item the window first opens beside; a moved window keeps its place. */
    anchorTo?: string;
    onActivate: () => void;
    onMinimize?: () => void;
    onClose: () => void;
    /** An apps or notes window: marks the frame while it is open. */
    libraryView?: "apps" | "notes";
    /** Host width is below the medium breakpoint. */
    narrow?: boolean;
    /** Full-screen focus mode (hides desktop chrome and window actions, keeps leading toggle and exit button). */
    fullScreen?: boolean;
    /** When provided, renders the built-in full-screen toggle inside the title bar. */
    onFullScreenChange?: (fullScreen: boolean) => void;
    /** Accessible label when entering full-screen mode (defaults to "全屏"). */
    fullScreenLabel?: string;
    /** Receives the leading mount point in the title bar, before the title. */
    leadingRef?: (node: HTMLElement | null) => void;
    /** Receives the mount point for the view's own controls in the title bar. */
    toolbarRef?: (node: HTMLElement | null) => void;
    onHostWidthChange: (width: number) => void;
    /** Reports the live viewport rectangle while visible and not exiting. */
    onVisibleRectChange?: (rect: Rect | null) => void;
    /** Returns the triggering element rect when opening from outside the Dock. */
    peekOriginRect?: () => Rect | null;
    /** Reports the frame's WindowSurface for portaled library windows. */
    onSurfaceChange?: (surface: WindowSurface | null) => void;
    children: ReactNode;
}

export function WindowFrame(
    {
        id,
        title,
        open,
        minimized,
        active,
        stackOrder,
        anchorTo,
        onActivate,
        onMinimize,
        onClose,
        libraryView,
        narrow,
        fullScreen = false,
        onFullScreenChange,
        fullScreenLabel = "全屏",
        leadingRef,
        toolbarRef,
        onHostWidthChange,
        onVisibleRectChange,
        peekOriginRect,
        onSurfaceChange,
        children,
    }: WindowFrameProps,
) {
    const frame = useRef<HTMLElement>(null);
    const titlebar = useRef<HTMLElement>(null);
    const host = useRef<HTMLDivElement>(null);
    const safe = useRef<HTMLDivElement>(null);
    const lastFocus = useRef<HTMLElement | null>(null);
    const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
    const [frameNode, setFrameNode] = useState<HTMLElement | null>(null);
    const lockControllerRef = useRef<
        ReturnType<typeof createWindowLockController> | null
    >(null);
    if (!lockControllerRef.current) {
        lockControllerRef.current = createWindowLockController(() =>
            frame.current
        );
    }
    const surface = useMemo<WindowSurface>(() => ({
        windowId: id,
        overlayHost,
        frameElement: frameNode,
        active,
        acquireModal: (onChange, parentId) =>
            lockControllerRef.current!.acquireModal(onChange, parentId),
        acquireDrawer: (layer) =>
            lockControllerRef.current!.acquireDrawer(layer),
        isTopModal: (el) => lockControllerRef.current!.isTopModal(el),
    }), [id, overlayHost, frameNode, active]);
    const onSurfaceChangeRef = useRef(onSurfaceChange);
    onSurfaceChangeRef.current = onSurfaceChange;
    useEffect(() => {
        onSurfaceChangeRef.current?.(surface);
    }, [surface]);
    useEffect(() => () => {
        onSurfaceChangeRef.current?.(null);
    }, []);
    useLayoutEffect(() => {
        const bar = titlebar.current;
        const root = frame.current;
        if (!open || minimized || !bar || !root) return;
        const sync = () => {
            const h = bar.offsetHeight;
            if (h > 0) {
                root.style.setProperty("--window-titlebar-height", `${h}px`);
            }
        };
        sync();
        if (typeof ResizeObserver !== "function") return;
        const observer = new ResizeObserver(sync);
        observer.observe(bar);
        return () => observer.disconnect();
    }, [open, minimized]);
    // Focus a page load put on the title bar: kept ringless until input (T8).
    const [restoredFocus, setRestoredFocus] = useState(false);
    // Frames mount with the window session, so focus placed before any input
    // reaches the document is a page load restoring the window. Sticky user
    // activation cannot tell: Chromium keeps it across reload and same-origin
    // navigation. Track the latest input modality so pointer-activated window
    // switches restore focus without flashing `:focus-visible`.
    const lastInputModality = useRef<"keyboard" | "pointer" | null>(null);
    useEffect(() => {
        const onPointerDown = () => {
            lastInputModality.current = "pointer";
        };
        const onKeyDown = () => {
            lastInputModality.current = "keyboard";
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        document.addEventListener("keydown", onKeyDown, true);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("keydown", onKeyDown, true);
        };
    }, []);
    const drag = useRef<
        | {
            pointerId: number;
            x: number;
            y: number;
            lastX: number;
            lastY: number;
            before: Rect;
            direction: Direction | "move";
        }
        | null
    >(null);
    const stopDragRef = useRef<(() => void) | null>(null);
    const pendingDragCommitRef = useRef(false);
    const [geometry, setGeometry] = useState<Geometry | null>(null);
    const [bounds, setBounds] = useState<Rect | null>(null);
    const [maximized, setMaximized] = useState(false);
    const [operation, setOperation] = useState<Operation | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [announcement, setAnnouncement] = useState("");
    const geometryRef = useRef(geometry);
    geometryRef.current = geometry;
    const operationRef = useRef(operation);
    operationRef.current = operation;
    const stack = useEscapeLayerStack();
    const anchorRef = useRef(anchorTo);
    anchorRef.current = anchorTo;
    const measureRef = useRef<() => void>(() => {});
    const pendingFlipRef = useRef<Rect | null>(null);
    const flipAnimationRef = useRef<Animation | null>(null);
    const originAnimationRef = useRef<Animation | null>(null);
    const lastOriginVisibleRef = useRef(false);
    const lastVisibleRectRef = useRef<Rect | null>(null);
    const lastCustomOriginRef = useRef<Rect | null>(null);
    const geometryReadyRef = useRef(false);
    const initialOpenRef = useRef(open && !minimized);
    const cancelDrag = useCallback(() => {
        stopDragRef.current?.();
        drag.current = null;
        pendingDragCommitRef.current = false;
        clearInteracting(frame.current);
    }, []);
    useEffect(() => () => {
        cancelDrag();
        flipAnimationRef.current?.cancel();
        flipAnimationRef.current = null;
        originAnimationRef.current?.cancel();
        originAnimationRef.current = null;
    }, [cancelDrag]);

    useLayoutEffect(() => {
        if (!open || minimized) {
            measureRef.current = () => {};
            return;
        }
        const measure = () => {
            const node = safe.current;
            if (!node) return;
            const css = getComputedStyle(node);
            const token = (name: string) =>
                parseFloat(css.getPropertyValue(name)) || 0;
            const gap = token("--window-margin");
            const topbarGap = token("--space-2");
            let left = parseFloat(css.paddingLeft) + gap,
                right = innerWidth - parseFloat(css.paddingRight) - gap;
            let top = parseFloat(css.paddingTop) + gap,
                bottom = innerHeight - parseFloat(css.paddingBottom) - gap;
            const dock = document.querySelector<HTMLElement>(
                ".dock-container:not([inert])",
            );
            const ball = document.querySelector<HTMLElement>(
                ".dock-ball:not([inert])",
            );
            const reserve = (
                element: HTMLElement,
                edge: string,
                margin = gap,
            ) => {
                const rect = element.getBoundingClientRect();
                if (
                    !rect.width || !rect.height ||
                    getComputedStyle(element).visibility === "hidden"
                ) return;
                if (edge === "left") left = Math.max(left, rect.right + margin);
                if (edge === "right") {
                    right = Math.min(right, rect.left - margin);
                }
                if (edge === "top") top = Math.max(top, rect.bottom + margin);
                if (edge === "bottom") {
                    bottom = Math.min(bottom, rect.top - margin);
                }
            };
            // Keep window chrome below the global topbar utility controls.
            const topbar = document.querySelector<HTMLElement>(".topbar");
            if (topbar) reserve(topbar, "top", topbarGap);
            if (dock && dock.dataset.autoHide !== "true") {
                reserve(dock, dock.dataset.edge ?? "bottom");
            }
            if (ball) reserve(ball, ball.dataset.ballSide ?? "left");
            // A connection banner is chrome with its own action; keep it usable.
            const banner = document.querySelector<HTMLElement>(
                ".connection-banner",
            );
            if (banner) reserve(banner, "top");
            const anchorItem = anchorRef.current
                ? document.querySelector<HTMLElement>(
                    `[data-dock-id="${anchorRef.current}"]`,
                )
                : null;
            const anchorRect = anchorItem && dock?.contains(anchorItem) &&
                    !anchorItem.closest("[inert]")
                ? anchorItem.getBoundingClientRect()
                : null;
            const anchor = anchorRect && anchorRect.width && anchorRect.height
                ? {
                    rect: {
                        x: anchorRect.x,
                        y: anchorRect.y,
                        width: anchorRect.width,
                        height: anchorRect.height,
                    },
                    edge: dock?.dataset.edge ?? "bottom",
                }
                : null;
            const minWidth = token("--window-min-width");
            const minHeight = token("--window-min-height");
            const area = {
                x: left,
                y: top,
                width: Math.max(0, right - left),
                height: Math.max(0, bottom - top),
            };
            const next: Geometry = {
                area,
                wide: innerWidth >= BREAKPOINTS.wide &&
                    area.width >= minWidth && area.height >= minHeight,
                margin: gap,
                step: token("--space-4"),
                fine: token("--space-1"),
                minWidth,
                minHeight,
                defaultWidth: token(`--window-${id}-width`),
                defaultHeight: token(`--window-${id}-height`),
                anchor,
            };
            setGeometry((previous) =>
                previous && geometryEqual(previous, next) ? previous : next
            );
        };
        measureRef.current = measure;
        measure();
        return windowGlobalCoordinator.subscribe(measure);
    }, [id, open, minimized]);

    // The Dock may have moved its anchor while the window is open.
    useLayoutEffect(() => {
        measureRef.current();
    }, [anchorTo]);

    useEffect(() => {
        if (!open) setMaximized(false);
    }, [open]);

    useEffect(() => {
        if (!open || minimized || !active || !geometry?.wide) {
            setOperation(null);
            cancelDrag();
        }
    }, [open, minimized, active, geometry?.wide, cancelDrag]);

    useLayoutEffect(() => {
        const node = host.current;
        if (!node || !open || minimized || (!geometry?.wide && !active)) return;
        const measure = () => onHostWidthChange(node.clientWidth);
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(node);
        return () => observer.disconnect();
    }, [open, minimized, active, geometry?.wide, onHostWidthChange]);

    // Background windows stay out of the Tab order; inactive windows remain
    // pointer-interactive.
    const inBackground = !active || !open || minimized;
    useBackgroundTabSkip(frame, inBackground, (target) => {
        lastFocus.current = target;
    });
    useWindowPointerActivation(
        frame,
        open && !minimized && !active,
        onActivate,
    );

    useLayoutEffect(() => {
        if (!active || !open || minimized) return;
        const node = frame.current;
        const target = lastFocus.current;
        let restoreCleanup: (() => void) | undefined;
        const raf = requestAnimationFrame(() => {
            if (!node || node.contains(document.activeElement)) return;
            const wantsVisibleFocus = lastInputModality.current === "keyboard";
            if (target && node.contains(target)) {
                const suppressRing = !wantsVisibleFocus &&
                    !isEditableShortcutTarget(target);
                if (suppressRing) {
                    target.dataset.focusOrigin = "restore";
                    const clearOrigin = () => {
                        if (target.dataset.focusOrigin === "restore") {
                            delete target.dataset.focusOrigin;
                        }
                        target.removeEventListener("blur", clearOrigin);
                        node.removeEventListener("keydown", clearOrigin, true);
                        restoreCleanup = undefined;
                    };
                    target.addEventListener("blur", clearOrigin);
                    node.addEventListener("keydown", clearOrigin, true);
                    restoreCleanup = clearOrigin;
                } else if (target.dataset.focusOrigin === "restore") {
                    delete target.dataset.focusOrigin;
                }
                focusElement(target, wantsVisibleFocus);
            }
            if (!node.contains(document.activeElement)) {
                const landing = titlebar.current ?? node;
                // Chromium 161 locks `:focus-visible` to false after
                // `focus({ focusVisible: false })` even across later key
                // presses. For the titlebar, `data-focus-origin="restore"`
                // keeps programmatic focus ringless until keydown without
                // suppressing native `:focus-visible`.
                focusElement(
                    landing,
                    landing === titlebar.current || wantsVisibleFocus,
                );
                // Without keyboard input leading here, keep this programmatic
                // focus ringless until a key press (T8).
                if (landing === titlebar.current) {
                    setRestoredFocus(!wantsVisibleFocus);
                }
            }
        });
        return () => {
            cancelAnimationFrame(raf);
            restoreCleanup?.();
        };
    }, [active, open, minimized]);

    const finishOperation = (canceled: boolean) => {
        const currentOp = operationRef.current;
        if (canceled && currentOp) setBounds(currentOp.saved);
        setOperation(null);
        setAnnouncement(canceled ? "已取消窗口调整" : "已完成窗口调整");
    };

    useEscapeLayer(
        Boolean(operation && active && open && !minimized),
        () => finishOperation(true),
    );
    useEscapeLayer(
        Boolean(
            fullScreen && onFullScreenChange && active && open && !minimized,
        ),
        () => {
            const focused = document.activeElement;
            if (
                id === "notes" &&
                focused instanceof HTMLElement &&
                focused.closest(".document-continuous-editor .ProseMirror")
            ) {
                focused.blur();
                return;
            }
            onFullScreenChange?.(false);
        },
        "host",
    );
    useLayoutEffect(() => {
        if (!operation || !geometry || !active || !open || minimized) return;
        const keydown = (event: KeyboardEvent) => {
            if (
                event.isComposing || stack.hasLayer("overlay") ||
                // The key press that chose the operation must not also commit it.
                event.timeStamp <= operation.startedAt ||
                isEditableShortcutTarget(event.target) ||
                (event.target instanceof Element &&
                    event.target.closest(".window-frame__operation"))
            ) return;
            if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                finishOperation(false);
                return;
            }
            const step = event.shiftKey ? geometry.fine : geometry.step;
            const delta = ARROW_DELTAS[event.key];
            if (!delta) return;
            const [dx, dy] = [delta[0] * step, delta[1] * step];
            event.preventDefault();
            event.stopPropagation();
            setBounds((previous) =>
                applyFrameDelta(
                    project(previous ?? operation.before, geometry.area),
                    operation.kind === "move"
                        ? "move"
                        : operation.direction ?? "se",
                    dx,
                    dy,
                    geometry,
                )
            );
            setAnnouncement(
                operation.kind === "move" ? "窗口位置已调整" : "窗口尺寸已调整",
            );
        };
        // The menu restores focus to its trigger; consume operation keys before
        // the focused button can reopen the menu on Enter.
        globalThis.addEventListener("keydown", keydown, true);
        return () => globalThis.removeEventListener("keydown", keydown, true);
    }, [operation, geometry, active, open, minimized, stack]);

    const area = geometry?.area;
    const initial = geometry && area ? initialRect(geometry, area) : null;
    const rect = geometry && area && initial
        ? (!geometry.wide || maximized
            ? area
            : project(bounds ?? initial, area))
        : null;
    const rectRef = useRef(rect);
    rectRef.current = rect;
    useLayoutEffect(() => {
        if (!pendingDragCommitRef.current) return;
        pendingDragCommitRef.current = false;
        clearInteracting(frame.current);
    }, [rect?.x, rect?.y, rect?.width, rect?.height]);
    const beginPointer = (
        event: PointerEvent,
        direction: Direction | "move",
    ) => {
        if (
            !rect || !geometry?.wide || maximized || fullScreen ||
            event.button !== 0 ||
            !event.isPrimary || drag.current
        ) return;
        event.preventDefault();
        pendingFlipRef.current = null;
        flipAnimationRef.current?.cancel();
        flipAnimationRef.current = null;
        if (frame.current) frame.current.dataset.interacting = "true";
        if (direction !== "move") setBounds((previous) => previous ?? rect);
        drag.current = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            lastX: event.clientX,
            lastY: event.clientY,
            before: rect,
            direction,
        };
        let pendingFrame = 0;
        const flushMove = () => {
            pendingFrame = 0;
            const current = drag.current;
            const g = geometryRef.current;
            if (!current || !g) return;
            const dx = current.lastX - current.x;
            const dy = current.lastY - current.y;
            if (!dx && !dy) return;
            const next = applyFrameDelta(
                current.before,
                current.direction,
                dx,
                dy,
                g,
            );
            if (current.direction === "move") {
                const node = frame.current;
                if (node) {
                    node.style.transform = `translate3d(${
                        next.x - current.before.x
                    }px, ${next.y - current.before.y}px, 0)`;
                }
            } else {
                setBounds(next);
            }
        };
        const move = (ev: globalThis.PointerEvent) => {
            const current = drag.current;
            if (!current || current.pointerId !== ev.pointerId) return;
            current.lastX = ev.clientX;
            current.lastY = ev.clientY;
            if (!pendingFrame) {
                pendingFrame = requestAnimationFrame(flushMove);
            }
        };
        const cleanup = () => {
            if (pendingFrame) {
                cancelAnimationFrame(pendingFrame);
                pendingFrame = 0;
            }
            globalThis.removeEventListener("pointermove", move);
            globalThis.removeEventListener("pointerup", end);
            globalThis.removeEventListener("pointercancel", end);
            if (stopDragRef.current === cleanup) stopDragRef.current = null;
        };
        const end = (ev: globalThis.PointerEvent) => {
            const current = drag.current;
            if (!current || current.pointerId !== ev.pointerId) return;
            if (ev.type === "pointerup") {
                current.lastX = ev.clientX;
                current.lastY = ev.clientY;
            }
            cleanup();
            drag.current = null;
            const g = geometryRef.current;
            if (current.direction === "move") {
                if (!g) {
                    clearInteracting(frame.current);
                    return;
                }
                const finalRect = applyFrameDelta(
                    current.before,
                    "move",
                    current.lastX - current.x,
                    current.lastY - current.y,
                    g,
                );
                const changed = !rectEqual(finalRect, current.before);
                const willLayout = changed &&
                    !rectEqual(finalRect, rectRef.current ?? undefined);
                pendingDragCommitRef.current = willLayout;
                if (changed) setBounds(finalRect);
                if (!willLayout) clearInteracting(frame.current);
            } else {
                if (
                    g &&
                    (current.lastX !== current.x || current.lastY !== current.y)
                ) {
                    setBounds(
                        applyFrameDelta(
                            current.before,
                            current.direction,
                            current.lastX - current.x,
                            current.lastY - current.y,
                            g,
                        ),
                    );
                }
                clearInteracting(frame.current);
            }
            if (ev.pointerType === "touch" && operationRef.current) {
                finishOperation(ev.type === "pointercancel");
            }
        };
        stopDragRef.current = cleanup;
        globalThis.addEventListener("pointermove", move);
        globalThis.addEventListener("pointerup", end);
        globalThis.addEventListener("pointercancel", end);
    };
    const beginOperation = (kind: "move" | "resize", direction?: Direction) => {
        if (!rect || !geometry?.wide || maximized) return;
        setBounds((previous) => previous ?? rect);
        setMenuOpen(false);
        setOperation({
            kind,
            direction,
            before: rect,
            saved: bounds,
            startedAt: performance.now(),
        });
        setAnnouncement(
            `${
                kind === "move"
                    ? "移动窗口"
                    : "调整窗口大小"
            }：拖动标题栏或按方向键调整，Shift 微调，Enter 确认，Esc 取消`,
        );
    };
    const visible = open && !minimized && Boolean(rect) &&
        (Boolean(geometry?.wide) || active);
    /** Maximizing keeps the normal rectangle so restoring returns to it. */
    const toggleMaximize = () => {
        if (rect && visible && !prefersReducedMotion()) {
            pendingFlipRef.current = rect;
        }
        if (!maximized && rect) setBounds((previous) => previous ?? rect);
        setMaximized((value) => !value);
    };
    /**
     * Places the window without dragging (WCAG 2.5.7). The result becomes the
     * remembered rectangle, as after a drag, and leaves maximized state.
     */
    const applyPreset = (preset: WindowPreset, announcement: string) => {
        if (!geometry?.wide || !area || !initial) return;
        if (rect && visible && !prefersReducedMotion()) {
            pendingFlipRef.current = rect;
        }
        setBounds(
            presetRect(preset, project(bounds ?? initial, area), geometry),
        );
        setMaximized(false);
        setOperation(null);
        setMenuOpen(false);
        setAnnouncement(announcement);
    };
    if (visible && rect) lastVisibleRectRef.current = rect;
    useLayoutEffect(() => {
        if (rect && !geometryReadyRef.current) {
            geometryReadyRef.current = true;
            if (initialOpenRef.current && visible) {
                lastOriginVisibleRef.current = true;
                return;
            }
        }
        const wasVisible = lastOriginVisibleRef.current;
        if (visible === wasVisible) return;
        lastOriginVisibleRef.current = visible;
        pendingFlipRef.current = null;
        flipAnimationRef.current?.cancel();
        flipAnimationRef.current = null;
        const node = frame.current;
        if (!node) return;
        let interrupted: OriginSnapshot | null = null;
        const prevAnim = originAnimationRef.current;
        if (prevAnim) {
            if (prevAnim.playState === "running") {
                const liveBox = node.getBoundingClientRect();
                const liveOpacity = Number.parseFloat(
                    getComputedStyle(node).opacity,
                );
                interrupted = {
                    rect: {
                        x: liveBox.left,
                        y: liveBox.top,
                        width: liveBox.width,
                        height: liveBox.height,
                    },
                    opacity: Number.isFinite(liveOpacity) ? liveOpacity : 1,
                };
            }
            prevAnim.cancel();
            originAnimationRef.current = null;
        }
        const clearMarker = (anim: Animation) => {
            if (originAnimationRef.current === anim) {
                delete node.dataset.originMotion;
            }
        };
        if (visible && rect) {
            const customOrigin = peekOriginRect?.() ?? null;
            if (customOrigin) {
                lastCustomOriginRef.current = customOrigin;
            } else {
                lastCustomOriginRef.current = null;
            }
            const origin = customOrigin ?? queryDockOriginRect(id);
            const anim = runOriginEnterAnimation(
                node,
                rect,
                origin,
                interrupted,
            );
            if (anim) {
                node.dataset.originMotion = "true";
                originAnimationRef.current = anim;
                anim.addEventListener("finish", () => {
                    clearMarker(anim);
                    if (originAnimationRef.current === anim) {
                        originAnimationRef.current = null;
                    }
                }, { once: true });
                anim.addEventListener("cancel", () => clearMarker(anim), {
                    once: true,
                });
            } else {
                delete node.dataset.originMotion;
            }
        } else if (!visible && lastVisibleRectRef.current) {
            const targetOrigin = resolveExitOriginRect({
                open,
                minimized,
                customOrigin: lastCustomOriginRef.current,
                dockOrigin: queryDockOriginRect(id),
            });
            if (!open) {
                lastCustomOriginRef.current = null;
            }
            const anim = runOriginExitAnimation(
                node,
                lastVisibleRectRef.current,
                targetOrigin,
                interrupted?.opacity ?? 1,
            );
            if (anim) {
                node.dataset.originMotion = "true";
                originAnimationRef.current = anim;
                anim.addEventListener("cancel", () => clearMarker(anim), {
                    once: true,
                });
            } else {
                delete node.dataset.originMotion;
            }
        }
    }, [
        visible,
        open,
        id,
        minimized,
        rect?.x,
        rect?.y,
        rect?.width,
        rect?.height,
    ]);
    useLayoutEffect(() => {
        const from = pendingFlipRef.current;
        if (!from || !rect || !visible || drag.current) {
            pendingFlipRef.current = null;
            return;
        }
        pendingFlipRef.current = null;
        const node = frame.current;
        if (!node) return;
        flipAnimationRef.current?.cancel();
        flipAnimationRef.current = runPresetFlipAnimation(node, from, rect);
    }, [rect?.x, rect?.y, rect?.width, rect?.height, visible]);
    const presence = usePresence<HTMLElement>(visible);
    useEffect(() => {
        if (!presence.mounted && originAnimationRef.current) {
            originAnimationRef.current.cancel();
            originAnimationRef.current = null;
            if (frame.current) delete frame.current.dataset.originMotion;
        }
    }, [presence.mounted]);
    const visibleRect = visible && !presence.ending ? rect : null;
    const reportRectRef = useRef(onVisibleRectChange);
    reportRectRef.current = onVisibleRectChange;
    useEffect(() => {
        reportRectRef.current?.(visibleRect);
    }, [
        visibleRect?.x,
        visibleRect?.y,
        visibleRect?.width,
        visibleRect?.height,
        Boolean(visibleRect),
    ]);
    useEffect(() => () => {
        reportRectRef.current?.(null);
    }, []);
    const prevOpenRef = useRef(open);
    const sessionKeyRef = useRef(0);
    if (open && !prevOpenRef.current) {
        sessionKeyRef.current += 1;
    }
    prevOpenRef.current = open;
    const sessionKey = sessionKeyRef.current;
    const lastStackOrder = useRef(0);
    if (stackOrder !== undefined) lastStackOrder.current = stackOrder;
    const effectiveStackOrder = stackOrder ?? lastStackOrder.current;
    const setFrameRef = useCallback((node: HTMLElement | null) => {
        frame.current = node;
        presence.ref.current = node;
        setFrameNode((prev) => (prev === node ? prev : node));
    }, []);
    const style:
        | (CSSProperties & { "--window-stack-index"?: number })
        | undefined = rect
            ? {
                left: rect.x,
                top: rect.y,
                width: rect.width,
                height: rect.height,
                "--window-stack-index": effectiveStackOrder,
            }
            : undefined;
    const resizeDisabled = !geometry?.wide || maximized;
    const windowMenu = geometry?.wide && (
        <WindowFrameMenu
            title={title}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            resizeDisabled={resizeDisabled}
            onApplyPreset={applyPreset}
            onBeginOperation={beginOperation}
        />
    );
    return (
        <>
            <div
                ref={safe}
                className="window-frame__safe-area pointer-events-none invisible fixed inset-0"
                aria-hidden="true"
            />
            <section
                ref={setFrameRef}
                tabIndex={-1}
                className="window-frame fixed box-border flex min-h-0 min-w-0 flex-col text-[var(--foreground)]"
                data-window-id={id}
                data-active={active ? "true" : "false"}
                data-host-narrow={narrow ? "true" : undefined}
                data-ending-style={presence.ending ? "" : undefined}
                inert={presence.ending || undefined}
                {...backgroundLayer(inBackground)}
                data-library={open ? libraryView : undefined}
                hidden={!presence.mounted}
                style={style}
                aria-hidden={active && !presence.ending ? undefined : true}
                aria-label={title}
            >
                <header
                    ref={titlebar}
                    tabIndex={-1}
                    className="window-frame__titlebar flex min-h-[var(--row-min-height)] flex-none cursor-move items-center select-none"
                    data-focus-origin={restoredFocus ? "restore" : undefined}
                    onBlur={() => setRestoredFocus(false)}
                    onKeyDown={() => setRestoredFocus(false)}
                    onPointerDown={(event) => {
                        const target = event.target as HTMLElement;
                        if (
                            event.target === event.currentTarget ||
                            target.closest(".window-frame__title") ||
                            (target.closest(".ask-header--in-titlebar") &&
                                !target.closest(
                                    "button, a, input, textarea, select, [role='button'], [role='menuitem']",
                                ))
                        ) {
                            beginPointer(
                                event,
                                operation?.kind === "resize"
                                    ? operation.direction ?? "se"
                                    : "move",
                            );
                        }
                    }}
                    onDoubleClick={() => {
                        if (geometry?.wide && !operation && !fullScreen) {
                            toggleMaximize();
                        }
                    }}
                >
                    {leadingRef && (
                        <div
                            ref={leadingRef}
                            className="window-frame__leading contents cursor-default"
                            onDoubleClick={(event) => event.stopPropagation()}
                        />
                    )}
                    <span className="window-frame__title min-w-0 flex-1 truncate">
                        {title}
                    </span>
                    {toolbarRef && (
                        <div
                            ref={toolbarRef}
                            className="window-frame__toolbar contents cursor-default"
                            onDoubleClick={(event) => event.stopPropagation()}
                        />
                    )}
                    {onFullScreenChange && (
                        <div
                            className="window-frame__fullscreen flex flex-none items-center cursor-default"
                            onDoubleClick={(event) => event.stopPropagation()}
                        >
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="window-frame__button touch-target"
                                            data-window-action="fullscreen"
                                            aria-label={fullScreen
                                                ? "退出全屏"
                                                : fullScreenLabel}
                                            aria-pressed={fullScreen}
                                            onClick={() =>
                                                onFullScreenChange(!fullScreen)}
                                        />
                                    }
                                >
                                    {fullScreen
                                        ? (
                                            <ChromeIcon
                                                name="shrink"
                                                fallback={Shrink}
                                                size="1em"
                                                className="icon-md"
                                                aria-hidden="true"
                                            />
                                        )
                                        : (
                                            <ChromeIcon
                                                name="expand"
                                                fallback={Expand}
                                                size="1em"
                                                className="icon-md"
                                                aria-hidden="true"
                                            />
                                        )}
                                </TooltipTrigger>
                                <TooltipContent>
                                    {fullScreen ? "退出全屏" : fullScreenLabel}
                                </TooltipContent>
                            </Tooltip>
                        </div>
                    )}
                    <div
                        className="window-frame__actions"
                        onDoubleClick={(event) => event.stopPropagation()}
                    >
                        {windowMenu}
                        {onMinimize && geometry?.wide && (
                            <FrameActionButton
                                label={`最小化${title}`}
                                tooltip="最小化"
                                icon={Minus}
                                pixelIcon="minimize"
                                action="minimize"
                                dismiss
                                onClick={onMinimize}
                            />
                        )}
                        {geometry?.wide && (
                            <FrameActionButton
                                label={`${
                                    maximized ? "还原" : "最大化"
                                }${title}`}
                                tooltip={maximized ? "还原" : "最大化"}
                                icon={maximized ? Minimize2 : Maximize2}
                                pixelIcon={maximized ? "shrink" : "maximize"}
                                action={maximized ? "restore" : "maximize"}
                                onClick={toggleMaximize}
                            />
                        )}
                        <FrameActionButton
                            label={`关闭${title}`}
                            tooltip="关闭"
                            icon={X}
                            pixelIcon="close"
                            action="close"
                            dismiss
                            onClick={onClose}
                        />
                    </div>
                </header>
                {operation && (
                    <div
                        className="window-frame__operation flex flex-none flex-wrap items-center gap-2 px-[var(--space-4)] py-[var(--space-2)]"
                        data-window-operation-bar=""
                    >
                        <span>
                            {operation.kind === "resize"
                                ? "拖动或按方向键调整大小"
                                : "拖动或按方向键移动"}
                        </span>
                        <Button
                            variant="ghost"
                            data-window-op-action="cancel"
                            onClick={() => finishOperation(true)}
                        >
                            取消
                        </Button>
                        <Button
                            variant="default"
                            data-window-op-action="confirm"
                            onClick={() => finishOperation(false)}
                        >
                            完成
                        </Button>
                    </div>
                )}
                <div
                    ref={host}
                    className="window-frame__content min-h-0 min-w-0 flex-1 overflow-auto"
                    data-window-fullscreen={fullScreen ? "" : undefined}
                >
                    {open || presence.ending
                        ? (
                            <WindowSurfaceProvider value={surface}>
                                <Fragment key={sessionKey}>{children}</Fragment>
                            </WindowSurfaceProvider>
                        )
                        : null}
                </div>
                <div
                    ref={setOverlayHost}
                    className="window-frame__overlays"
                    data-window-overlays=""
                />
                {geometry?.wide && !maximized && !fullScreen &&
                    RESIZE_DIRECTIONS.map((direction) => (
                        <div
                            key={direction}
                            aria-hidden="true"
                            className={`window-frame__resize window-frame__resize--${direction} absolute touch-none ${
                                RESIZE_DIR_CLASS[direction]
                            }`}
                            onPointerDown={(event) => {
                                if (event.pointerType !== "touch") {
                                    beginPointer(event, direction);
                                }
                            }}
                        />
                    ))}
            </section>
            <span className="window-frame__status sr-only" role="status">
                {announcement}
            </span>
        </>
    );
}
