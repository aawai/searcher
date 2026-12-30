import {
    type CSSProperties,
    type ReactNode,
    type RefObject,
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { createPortal } from "react-dom";
import { cn } from "../../lib/utils.ts";
import { useEscapeLayer } from "./escape-layer-stack.tsx";
import { usePresence } from "./presence.ts";
import { useWindowSurface } from "./window-surface.tsx";

const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"])';

function isFocusableElement(
    element: HTMLElement | null | undefined,
): element is HTMLElement {
    return Boolean(
        element &&
            element.isConnected &&
            !element.closest("[inert], [aria-hidden='true']") &&
            (element.matches(FOCUSABLE_SELECTOR) || element.tabIndex >= 0),
    );
}

export interface WindowPopoverProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    anchorRef: RefObject<HTMLElement | null>;
    side?: "bottom" | "top" | "left" | "right";
    align?: "start" | "center" | "end";
    sideOffset?: number;
    padding?: number;
    width?: number | string;
    label: string;
    className?: string;
    restoreFocusRef?: RefObject<HTMLElement | null>;
    autoFocus?: boolean;
    closeOnOutsidePress?: boolean;
    dataAttributes?: Record<string, string | undefined>;
    children: ReactNode;
}

interface PopoverCoords {
    top: number;
    left: number;
    maxHeight: number;
    side: "bottom" | "top" | "left" | "right";
}

function isAnchorOutOfScrollView(
    anchor: HTMLElement,
    boundary: HTMLElement,
): boolean {
    const anchorRect = anchor.getBoundingClientRect();
    let parent = anchor.parentElement;
    while (parent && parent !== boundary) {
        const style = globalThis.getComputedStyle?.(parent);
        if (style && /(auto|scroll)/.test(`${style.overflowY} ${style.overflowX}`)) {
            const clip = parent.getBoundingClientRect();
            if (
                anchorRect.bottom < clip.top ||
                anchorRect.top > clip.bottom ||
                anchorRect.right < clip.left ||
                anchorRect.left > clip.right
            ) {
                return true;
            }
        }
        parent = parent.parentElement;
    }
    return false;
}

export function WindowPopover({
    open,
    onOpenChange,
    anchorRef,
    side = "bottom",
    align = "end",
    sideOffset = 6,
    padding = 12,
    width,
    label,
    className,
    restoreFocusRef,
    autoFocus = true,
    closeOnOutsidePress = true,
    dataAttributes,
    children,
}: WindowPopoverProps) {
    const surface = useWindowSurface();
    const portalHost = surface?.overlayHost ??
        (typeof document !== "undefined" ? document.body : null);
    const inWindow = Boolean(surface?.overlayHost);
    const panelRef = useRef<HTMLDivElement>(null);
    const onOpenChangeRef = useCommittedRef(onOpenChange);
    const anchorRefLatest = useCommittedRef(anchorRef);
    const closeOnOutsidePressRef = useCommittedRef(closeOnOutsidePress);
    const autoFocusRef = useCommittedRef(autoFocus);
    const restoreFocusRefLatest = useCommittedRef(restoreFocusRef);
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const closedByOutsidePressRef = useRef(false);
    const [coords, setCoords] = useState<PopoverCoords>({
        top: padding,
        left: padding,
        maxHeight: 400,
        side,
    });
    const [starting, setStarting] = useState(false);

    const presence = usePresence<HTMLDivElement>(open);

    useLayoutEffect(() => {
        if (!open) {
            setStarting(false);
            return;
        }
        setStarting(true);
        const raf = typeof requestAnimationFrame === "function"
            ? requestAnimationFrame(() => setStarting(false))
            : 0;
        return () => {
            if (raf && typeof cancelAnimationFrame === "function") {
                cancelAnimationFrame(raf);
            }
        };
    }, [open]);

    const computePosition = useCallback(() => {
        const anchor = anchorRef.current;
        const panel = panelRef.current;
        if (!anchor || !panel) return;

        const host = surface?.overlayHost;
        if (host && isAnchorOutOfScrollView(anchor, surface?.frameElement ?? host)) {
            onOpenChangeRef.current(false);
            return;
        }

        const anchorRect = anchor.getBoundingClientRect();
        const hostRect = host
            ? host.getBoundingClientRect()
            : {
                top: 0,
                left: 0,
                width: globalThis.innerWidth || 1200,
                height: globalThis.innerHeight || 800,
            };

        const hostWidth = hostRect.width || (globalThis.innerWidth || 1200);
        const hostHeight = hostRect.height || (globalThis.innerHeight || 800);
        const panelWidth = Math.min(
            panel.offsetWidth || 320,
            Math.max(160, hostWidth - padding * 2),
        );
        const panelHeight = panel.offsetHeight || 160;

        const localTop = anchorRect.top - hostRect.top;
        const localBottom = anchorRect.bottom - hostRect.top;
        const localLeft = anchorRect.left - hostRect.left;
        const localRight = anchorRect.right - hostRect.left;

        let resolvedSide = side;
        const spaceBelow = hostHeight - localBottom - sideOffset - padding;
        const spaceAbove = localTop - sideOffset - padding;
        const spaceRight = hostWidth - localRight - sideOffset - padding;
        const spaceLeft = localLeft - sideOffset - padding;

        if (side === "bottom" && spaceBelow < panelHeight && spaceAbove > spaceBelow) {
            resolvedSide = "top";
        } else if (side === "top" && spaceAbove < panelHeight && spaceBelow > spaceAbove) {
            resolvedSide = "bottom";
        } else if (side === "right" && spaceRight < panelWidth && spaceLeft > spaceRight) {
            resolvedSide = "left";
        } else if (side === "left" && spaceLeft < panelWidth && spaceRight > spaceLeft) {
            resolvedSide = "right";
        }

        let top = padding;
        let left = padding;
        let maxHeight = Math.max(120, hostHeight - padding * 2);

        if (resolvedSide === "bottom" || resolvedSide === "top") {
            if (align === "start") left = localLeft;
            else if (align === "center") {
                left = localLeft + (anchorRect.width - panelWidth) / 2;
            } else left = localRight - panelWidth;

            if (resolvedSide === "bottom") {
                top = localBottom + sideOffset;
                maxHeight = Math.max(120, spaceBelow);
            } else {
                top = localTop - panelHeight - sideOffset;
                maxHeight = Math.max(120, spaceAbove);
            }
        } else {
            if (align === "start") top = localTop;
            else if (align === "center") {
                top = localTop + (anchorRect.height - panelHeight) / 2;
            } else top = localBottom - panelHeight;

            if (resolvedSide === "right") left = localRight + sideOffset;
            else left = localLeft - panelWidth - sideOffset;
        }

        const clampedLeft = Math.max(
            padding,
            Math.min(Math.max(padding, hostWidth - panelWidth - padding), left),
        );
        const clampedTop = Math.max(
            padding,
            Math.min(Math.max(padding, hostHeight - Math.min(panelHeight, maxHeight) - padding), top),
        );

        setCoords({
            top: clampedTop,
            left: clampedLeft,
            maxHeight,
            side: resolvedSide,
        });
    }, [anchorRef, onOpenChangeRef, align, padding, side, sideOffset, surface?.frameElement, surface?.overlayHost]);

    useLayoutEffect(() => {
        if (!open) return;
        computePosition();
        const host = surface?.overlayHost;
        const panel = panelRef.current;
        const observer = typeof ResizeObserver === "function"
            ? new ResizeObserver(() => computePosition())
            : null;
        if (host) observer?.observe(host);
        if (panel) observer?.observe(panel);
        if (anchorRef.current) observer?.observe(anchorRef.current);

        const scrollRoot = surface?.frameElement ?? document;
        const onScroll = () => computePosition();
        const onResize = () => computePosition();
        scrollRoot.addEventListener("scroll", onScroll, true);
        globalThis.addEventListener?.("resize", onResize);
        return () => {
            observer?.disconnect();
            scrollRoot.removeEventListener("scroll", onScroll, true);
            globalThis.removeEventListener?.("resize", onResize);
        };
    }, [open, computePosition, surface?.overlayHost, surface?.frameElement, anchorRef]);

    useEscapeLayer(
        Boolean(open && (!surface || surface.active)),
        () => onOpenChangeRef.current(false),
        "window-overlay",
    );

    useEffect(() => {
        if (!open) return;
        closedByOutsidePressRef.current = false;
        previousFocusRef.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;

        if (autoFocusRef.current && panelRef.current) {
            const target = panelRef.current.querySelector<HTMLElement>(
                "[autofocus], " + FOCUSABLE_SELECTOR,
            ) ?? panelRef.current;
            target.focus({ preventScroll: true });
        }

        const handlePointerDown = (event: PointerEvent) => {
            if (!closeOnOutsidePressRef.current) return;
            const target = event.target;
            if (!(target instanceof Node)) return;
            if (panelRef.current?.contains(target)) return;
            if (anchorRefLatest.current.current?.contains(target)) return;
            if (target instanceof Element && target.closest("[popover]")) return;
            closedByOutsidePressRef.current = true;
            onOpenChangeRef.current(false);
        };
        document.addEventListener("pointerdown", handlePointerDown, true);
        return () => {
            document.removeEventListener("pointerdown", handlePointerDown, true);
            if (closedByOutsidePressRef.current) {
                closedByOutsidePressRef.current = false;
                return;
            }
            const candidates = [
                restoreFocusRefLatest.current?.current,
                anchorRefLatest.current.current,
                previousFocusRef.current,
            ];
            const restore = candidates.find(isFocusableElement);
            if (restore) {
                restore.focus({ preventScroll: true });
            }
        };
    }, [
        open, anchorRefLatest, autoFocusRef, closeOnOutsidePressRef,
        onOpenChangeRef, restoreFocusRefLatest,
    ]);

    if (!presence.mounted || !portalHost) return null;

    const style: CSSProperties = {
        position: inWindow ? "absolute" : "fixed",
        top: `${coords.top}px`,
        left: `${coords.left}px`,
        width: width !== undefined
            ? (typeof width === "number" ? `${width}px` : width)
            : undefined,
        maxWidth: `calc(100% - ${padding * 2}px)`,
        maxHeight: `${coords.maxHeight}px`,
        pointerEvents: presence.ending ? "none" : "auto",
    };

    return createPortal(
        <div
            ref={(node) => {
                panelRef.current = node;
                presence.ref.current = node;
            }}
            role="dialog"
            aria-label={label}
            tabIndex={-1}
            data-window-popover=""
            data-side={coords.side}
            data-open={open ? "" : undefined}
            data-starting-style={starting && open ? "" : undefined}
            data-ending-style={presence.ending ? "" : undefined}
            inert={presence.ending || undefined}
            className={cn("window-popover", className)}
            style={style}
            {...dataAttributes}
        >
            {children}
        </div>,
        portalHost,
    );
}
