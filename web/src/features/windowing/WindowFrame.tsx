import {
    type CSSProperties,
    Fragment,
    type PointerEvent,
    type ReactNode,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import {
    ArrowDown,
    ArrowDownLeft,
    ArrowDownRight,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    ArrowUpLeft,
    ArrowUpRight,
    LayoutTemplate,
    Maximize2,
    Minimize2,
    Minus,
    MoreHorizontal,
    Move,
    X,
} from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuGroup,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    useEscapeLayer,
    useEscapeLayerStack,
} from "../../components/ui/escape-layer-stack.tsx";
import { usePresence } from "../../components/ui/presence.ts";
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

const PRESETS: readonly (readonly [WindowPreset, string, string])[] = [
    ["center", "居中", "窗口已居中"],
    ["left", "左半屏", "窗口已移到左半屏"],
    ["right", "右半屏", "窗口已移到右半屏"],
    ["default", "恢复默认大小", "窗口已恢复默认大小"],
];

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
    onMinimize: () => void;
    onClose: () => void;
    /** An apps or notes window: marks the frame while it is open. */
    libraryView?: "apps" | "notes";
    /** Receives the mount point for the view's own controls in the title bar. */
    toolbarRef?: (node: HTMLElement | null) => void;
    onHostWidthChange: (width: number) => void;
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
        toolbarRef,
        onHostWidthChange,
        children,
    }: WindowFrameProps,
) {
    const frame = useRef<HTMLElement>(null);
    const titlebar = useRef<HTMLElement>(null);
    const host = useRef<HTMLDivElement>(null);
    const safe = useRef<HTMLDivElement>(null);
    const lastFocus = useRef<HTMLElement | null>(null);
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
            before: Rect;
            direction: Direction | "move";
        }
        | null
    >(null);
    const [geometry, setGeometry] = useState<Geometry | null>(null);
    const [bounds, setBounds] = useState<Rect | null>(null);
    const [maximized, setMaximized] = useState(false);
    const [operation, setOperation] = useState<Operation | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [announcement, setAnnouncement] = useState("");
    const stack = useEscapeLayerStack();
    const anchorRef = useRef(anchorTo);
    anchorRef.current = anchorTo;
    const measureRef = useRef<() => void>(() => {});

    useLayoutEffect(() => {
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
                if (edge === "left") {
                    left = Math.max(left, rect.right + margin);
                }
                if (edge === "right") {
                    right = Math.min(right, rect.left - margin);
                }
                if (edge === "top") {
                    top = Math.max(top, rect.bottom + margin);
                }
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
                previous && previous.area.x === area.x &&
                    previous.area.y === area.y &&
                    previous.area.width === area.width &&
                    previous.area.height === area.height &&
                    previous.wide === next.wide &&
                    previous.margin === next.margin &&
                    previous.step === next.step &&
                    previous.fine === next.fine &&
                    previous.minWidth === minWidth &&
                    previous.minHeight === minHeight &&
                    previous.defaultWidth === next.defaultWidth &&
                    previous.defaultHeight === next.defaultHeight &&
                    previous.anchor?.edge === anchor?.edge &&
                    previous.anchor?.rect.x === anchor?.rect.x &&
                    previous.anchor?.rect.y === anchor?.rect.y &&
                    previous.anchor?.rect.width === anchor?.rect.width &&
                    previous.anchor?.rect.height === anchor?.rect.height
                    ? previous
                    : next
            );
        };
        measureRef.current = measure;
        measure();
        globalThis.addEventListener("resize", measure);
        const CHROME_SELECTOR =
            ".topbar, .dock-container, .dock-ball, .connection-banner";
        const resizeObserver = new ResizeObserver(measure);
        const ballStyleObserver = new MutationObserver(measure);
        const observeDock = () => {
            resizeObserver.disconnect();
            ballStyleObserver.disconnect();
            document.querySelectorAll(CHROME_SELECTOR).forEach((node) => {
                resizeObserver.observe(node);
                if (node.classList.contains("dock-ball")) {
                    ballStyleObserver.observe(node, {
                        attributes: true,
                        attributeFilter: ["style"],
                    });
                }
            });
            measure();
        };
        observeDock();
        const isChromeNode = (node: Node): boolean =>
            node instanceof Element &&
            (node.matches(CHROME_SELECTOR) ||
                Boolean(node.closest(CHROME_SELECTOR)) ||
                Boolean(node.querySelector(CHROME_SELECTOR)));
        const observer = new MutationObserver((records) => {
            const affectsChrome = records.some((record) => {
                if (record.type === "attributes") {
                    return isChromeNode(record.target);
                }
                return Array.from(record.addedNodes).some(isChromeNode) ||
                    Array.from(record.removedNodes).some(isChromeNode);
            });
            if (affectsChrome) observeDock();
        });
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: [
                "data-edge",
                "data-auto-hide",
                "data-ball-side",
                "inert",
            ],
        });
        return () => {
            globalThis.removeEventListener("resize", measure);
            resizeObserver.disconnect();
            ballStyleObserver.disconnect();
            observer.disconnect();
        };
    }, [id]);

    // The Dock may have moved its icon while the window was away.
    useLayoutEffect(() => {
        measureRef.current();
    }, [open, minimized, anchorTo]);

    useEffect(() => {
        if (!open) setMaximized(false);
    }, [open]);

    useEffect(() => {
        if (!open || minimized || !active || !geometry?.wide) {
            setOperation(null);
            drag.current = null;
        }
    }, [open, minimized, active, geometry?.wide]);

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
                focusElement(landing, wantsVisibleFocus);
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

    useEscapeLayer(Boolean(operation && active && open && !minimized), () => {
        if (!operation) return;
        setBounds(operation.saved);
        setOperation(null);
        setAnnouncement("已取消窗口调整");
    });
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
                setOperation(null);
                setAnnouncement("已完成窗口调整");
                return;
            }
            const step = event.shiftKey ? geometry.fine : geometry.step;
            const dx = event.key === "ArrowRight"
                ? step
                : event.key === "ArrowLeft"
                ? -step
                : 0;
            const dy = event.key === "ArrowDown"
                ? step
                : event.key === "ArrowUp"
                ? -step
                : 0;
            if (!dx && !dy) return;
            event.preventDefault();
            event.stopPropagation();
            setBounds((previous) => {
                const current = project(
                    previous ?? operation.before,
                    geometry.area,
                );
                return operation.kind === "move"
                    ? project({
                        ...current,
                        x: current.x + dx,
                        y: current.y + dy,
                    }, geometry.area)
                    : resize(
                        current,
                        operation.direction ?? "se",
                        dx,
                        dy,
                        geometry,
                    );
            });
            setAnnouncement(
                operation.kind === "move" ? "窗口位置已调整" : "窗口尺寸已调整",
            );
        };
        // The menu restores focus to its trigger; consume operation keys before
        // the focused button can reopen the menu on Enter.
        globalThis.addEventListener("keydown", keydown, true);
        return () => globalThis.removeEventListener("keydown", keydown, true);
    }, [operation, geometry, active, open, minimized, stack]);

    useEffect(() => {
        let pendingFrame = 0;
        let pendingPoint:
            | { pointerId: number; clientX: number; clientY: number }
            | null = null;
        const flushMove = () => {
            pendingFrame = 0;
            const next = pendingPoint;
            pendingPoint = null;
            const current = drag.current;
            if (
                !next || !current || current.pointerId !== next.pointerId ||
                !geometry
            ) {
                return;
            }
            const dx = next.clientX - current.x;
            const dy = next.clientY - current.y;
            if (!dx && !dy) return;
            setBounds(
                current.direction === "move"
                    ? project({
                        ...current.before,
                        x: current.before.x + dx,
                        y: current.before.y + dy,
                    }, geometry.area)
                    : resize(
                        current.before,
                        current.direction,
                        dx,
                        dy,
                        geometry,
                    ),
            );
        };
        const move = (event: globalThis.PointerEvent) => {
            const current = drag.current;
            if (
                !current || current.pointerId !== event.pointerId || !geometry
            ) {
                return;
            }
            pendingPoint = {
                pointerId: event.pointerId,
                clientX: event.clientX,
                clientY: event.clientY,
            };
            if (!pendingFrame) {
                pendingFrame = requestAnimationFrame(flushMove);
            }
        };
        const end = (event: globalThis.PointerEvent) => {
            if (drag.current?.pointerId !== event.pointerId) return;
            if (pendingFrame) {
                cancelAnimationFrame(pendingFrame);
                flushMove();
            }
            drag.current = null;
            if (event.pointerType !== "touch" || !operation) return;
            const canceled = event.type === "pointercancel";
            if (canceled) setBounds(operation.saved);
            setOperation(null);
            setAnnouncement(canceled ? "已取消窗口调整" : "已完成窗口调整");
        };
        globalThis.addEventListener("pointermove", move);
        globalThis.addEventListener("pointerup", end);
        globalThis.addEventListener("pointercancel", end);
        return () => {
            if (pendingFrame) cancelAnimationFrame(pendingFrame);
            globalThis.removeEventListener("pointermove", move);
            globalThis.removeEventListener("pointerup", end);
            globalThis.removeEventListener("pointercancel", end);
        };
    }, [geometry, operation]);

    const area = geometry?.area;
    const initial = geometry && area ? initialRect(geometry, area) : null;
    const rect = geometry && area && initial
        ? (!geometry.wide || maximized
            ? area
            : project(bounds ?? initial, area))
        : null;
    const beginPointer = (
        event: PointerEvent,
        direction: Direction | "move",
    ) => {
        if (
            !rect || !geometry?.wide || maximized || event.button !== 0 ||
            !event.isPrimary || drag.current
        ) return;
        event.preventDefault();
        // Pin the rectangle the user sees before the first move, so the frame
        // never falls back to its initial placement between press and move.
        setBounds((previous) => previous ?? rect);
        drag.current = {
            pointerId: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            before: rect,
            direction,
        };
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
    /** Maximizing keeps the normal rectangle so restoring returns to it. */
    const toggleMaximize = () => {
        if (!maximized && rect) setBounds((previous) => previous ?? rect);
        setMaximized((value) => !value);
    };
    /**
     * Places the window without dragging (WCAG 2.5.7). The result becomes the
     * remembered rectangle, as after a drag, and leaves maximized state.
     */
    const applyPreset = (preset: WindowPreset, announcement: string) => {
        if (!geometry?.wide || !area || !initial) return;
        setBounds(
            presetRect(preset, project(bounds ?? initial, area), geometry),
        );
        setMaximized(false);
        setOperation(null);
        setMenuOpen(false);
        setAnnouncement(announcement);
    };
    const visible = open && !minimized && Boolean(rect) &&
        (Boolean(geometry?.wide) || active);
    const presence = usePresence<HTMLElement>(visible);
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
    const setFrameRef = (node: HTMLElement | null) => {
        frame.current = node;
        presence.ref.current = node;
    };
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
    return (
        <>
            <div
                ref={safe}
                className="window-frame__safe-area"
                aria-hidden="true"
            />
            <section
                ref={setFrameRef}
                tabIndex={-1}
                className="window-frame"
                data-window-id={id}
                data-active={active ? "true" : "false"}
                data-ending-style={presence.ending ? "" : undefined}
                inert={presence.ending || undefined}
                {...backgroundLayer(inBackground)}
                data-library={open ? libraryView : undefined}
                hidden={!presence.mounted}
                style={style}
                aria-hidden={active && !presence.ending ? undefined : true}
                aria-label={title}
                onPointerDownCapture={(event) => {
                    if (active) return;
                    // Closing or minimizing a background window must not
                    // activate it, change history, or steal the current focus.
                    if (
                        event.target instanceof Element &&
                        event.target.closest("[data-window-dismiss]")
                    ) {
                        event.preventDefault();
                        return;
                    }
                    onActivate();
                }}
            >
                <header
                    ref={titlebar}
                    tabIndex={-1}
                    className="window-frame__titlebar"
                    data-focus-origin={restoredFocus ? "restore" : undefined}
                    onBlur={() => setRestoredFocus(false)}
                    onKeyDown={() => setRestoredFocus(false)}
                    onPointerDown={(event) => {
                        if (
                            event.target === event.currentTarget ||
                            (event.target as HTMLElement).closest(
                                ".window-frame__title",
                            )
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
                        if (geometry?.wide && !operation) toggleMaximize();
                    }}
                >
                    <span className="window-frame__title">{title}</span>
                    {toolbarRef && (
                        <div
                            ref={toolbarRef}
                            className="window-frame__toolbar"
                            onDoubleClick={(event) => event.stopPropagation()}
                        />
                    )}
                    <div
                        className="window-frame__actions"
                        onDoubleClick={(event) => event.stopPropagation()}
                    >
                        {geometry?.wide && (
                            <DropdownMenu
                                open={menuOpen}
                                onOpenChange={setMenuOpen}
                            >
                                <Tooltip disabled={menuOpen}>
                                    <TooltipTrigger
                                        render={
                                            <DropdownMenuTrigger
                                                render={
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="icon"
                                                        className="window-frame__button touch-target"
                                                        aria-label={`${title}窗口菜单`}
                                                    />
                                                }
                                            />
                                        }
                                    >
                                        <MoreHorizontal
                                            size="1em"
                                            className="icon-md"
                                        />
                                    </TooltipTrigger>
                                    <TooltipContent>窗口菜单</TooltipContent>
                                </Tooltip>
                                <DropdownMenuContent>
                                    <DropdownMenuGroup>
                                        <DropdownMenuLabel>
                                            布局预设
                                        </DropdownMenuLabel>
                                        {PRESETS.map((
                                            [preset, label, announcement],
                                        ) => (
                                            <DropdownMenuItem
                                                key={preset}
                                                onClick={() =>
                                                    applyPreset(
                                                        preset,
                                                        announcement,
                                                    )}
                                            >
                                                <LayoutTemplate
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                                <span>{label}</span>
                                            </DropdownMenuItem>
                                        ))}
                                    </DropdownMenuGroup>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuGroup>
                                        <DropdownMenuLabel>
                                            移动与调整
                                        </DropdownMenuLabel>
                                        <DropdownMenuItem
                                            disabled={!geometry?.wide ||
                                                maximized}
                                            onClick={() =>
                                                beginOperation("move")}
                                        >
                                            <Move
                                                size="1em"
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                            <span>移动窗口</span>
                                        </DropdownMenuItem>
                                        {([
                                            ["n", "上边", ArrowUp],
                                            ["s", "下边", ArrowDown],
                                            ["w", "左边", ArrowLeft],
                                            ["e", "右边", ArrowRight],
                                        ] as const).map((
                                            [direction, label, DirIcon],
                                        ) => (
                                            <DropdownMenuItem
                                                key={direction}
                                                disabled={!geometry?.wide ||
                                                    maximized}
                                                onClick={() =>
                                                    beginOperation(
                                                        "resize",
                                                        direction,
                                                    )}
                                            >
                                                <DirIcon
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                                <span>调整{label}</span>
                                            </DropdownMenuItem>
                                        ))}
                                    </DropdownMenuGroup>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuGroup>
                                        <DropdownMenuLabel>
                                            调整边角
                                        </DropdownMenuLabel>
                                        {([
                                            ["nw", "左上角", ArrowUpLeft],
                                            ["ne", "右上角", ArrowUpRight],
                                            ["sw", "左下角", ArrowDownLeft],
                                            ["se", "右下角", ArrowDownRight],
                                        ] as const).map((
                                            [direction, label, DirIcon],
                                        ) => (
                                            <DropdownMenuItem
                                                key={direction}
                                                disabled={!geometry?.wide ||
                                                    maximized}
                                                onClick={() =>
                                                    beginOperation(
                                                        "resize",
                                                        direction,
                                                    )}
                                            >
                                                <DirIcon
                                                    size="1em"
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                                <span>调整{label}</span>
                                            </DropdownMenuItem>
                                        ))}
                                    </DropdownMenuGroup>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="window-frame__button touch-target"
                                        data-window-dismiss
                                        aria-label={`最小化${title}`}
                                        onClick={onMinimize}
                                    />
                                }
                            >
                                <Minus size="1em" className="icon-md" />
                            </TooltipTrigger>
                            <TooltipContent>最小化</TooltipContent>
                        </Tooltip>
                        {geometry?.wide && (
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="window-frame__button touch-target"
                                            aria-label={`${
                                                maximized ? "还原" : "最大化"
                                            }${title}`}
                                            onClick={toggleMaximize}
                                        />
                                    }
                                >
                                    {maximized
                                        ? (
                                            <Minimize2
                                                size="1em"
                                                className="icon-md"
                                            />
                                        )
                                        : (
                                            <Maximize2
                                                size="1em"
                                                className="icon-md"
                                            />
                                        )}
                                </TooltipTrigger>
                                <TooltipContent>
                                    {maximized ? "还原" : "最大化"}
                                </TooltipContent>
                            </Tooltip>
                        )}
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="window-frame__button touch-target"
                                        data-window-dismiss
                                        aria-label={`关闭${title}`}
                                        onClick={onClose}
                                    />
                                }
                            >
                                <X size="1em" className="icon-md" />
                            </TooltipTrigger>
                            <TooltipContent>关闭</TooltipContent>
                        </Tooltip>
                    </div>
                </header>
                {operation && (
                    <div className="window-frame__operation">
                        <span>
                            {operation.kind === "resize"
                                ? "拖动标题栏或按方向键调整大小"
                                : "拖动标题栏或按方向键移动窗口"}
                        </span>
                        <Button
                            variant="ghost"
                            onClick={() => {
                                setBounds(operation.saved);
                                setOperation(null);
                                setAnnouncement("已取消窗口调整");
                            }}
                        >
                            取消
                        </Button>
                        <Button
                            variant="default"
                            onClick={() => {
                                setOperation(null);
                                setAnnouncement("已完成窗口调整");
                            }}
                        >
                            完成
                        </Button>
                    </div>
                )}
                <div ref={host} className="window-frame__content">
                    {open || presence.ending
                        ? <Fragment key={sessionKey}>{children}</Fragment>
                        : null}
                </div>
                {geometry?.wide && !maximized &&
                    ([
                        "n",
                        "s",
                        "e",
                        "w",
                        "ne",
                        "nw",
                        "se",
                        "sw",
                    ] as Direction[]).map((direction) => (
                        <div
                            key={direction}
                            aria-hidden="true"
                            className={`window-frame__resize window-frame__resize--${direction}`}
                            onPointerDown={(event) => {
                                if (event.pointerType !== "touch") {
                                    beginPointer(event, direction);
                                }
                            }}
                        />
                    ))}
            </section>
            <span className="window-frame__status" role="status">
                {announcement}
            </span>
        </>
    );
}
