import {
    type CSSProperties,
    type ReactNode,
    type RefObject,
    useEffect,
    useId,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { cn } from "../../lib/utils.ts";
import { Button } from "./button.tsx";
import { useEscapeLayer } from "./escape-layer-stack.tsx";
import { usePresence } from "./presence.ts";
import { useWindowSurface } from "./window-surface.tsx";

const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"])';

function isVisibleFocusable(element: HTMLElement): boolean {
    if (element.closest("[inert], [aria-hidden='true']")) return false;
    if (element.getClientRects().length > 0) return true;
    return !element.hidden && element.style.display !== "none";
}

export interface WindowDrawerProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    side: "left" | "right";
    width?: string;
    label: string;
    title?: ReactNode;
    headerActions?: ReactNode;
    footer?: ReactNode;
    restoreFocusRef?: RefObject<HTMLElement | null>;
    className?: string;
    bodyClassName?: string;
    dataAttributes?: Record<string, string | undefined>;
    children: ReactNode;
}

/**
 * Window-scoped side drawer positioned below the titlebar inside
 * `.window-frame__overlays`, keeping titlebar toggle controls interactive
 * while marking the underlying window content inert.
 */
export function WindowDrawer({
    open,
    onOpenChange,
    side,
    width = "min(340px, 88cqi)",
    label,
    title,
    headerActions,
    footer,
    restoreFocusRef,
    className,
    bodyClassName,
    dataAttributes,
    children,
}: WindowDrawerProps) {
    const surface = useWindowSurface();
    const inWindow = Boolean(surface?.overlayHost);
    const portalHost = surface?.overlayHost ??
        (typeof document !== "undefined" ? document.body : null);
    const panelRef = useRef<HTMLDivElement>(null);
    const onOpenChangeRef = useRef(onOpenChange);
    onOpenChangeRef.current = onOpenChange;
    const restoreRefLatest = useRef(restoreFocusRef);
    restoreRefLatest.current = restoreFocusRef;
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const backdropPointerDownActiveRef = useRef(false);
    const titleId = useId();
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

    useLayoutEffect(() => {
        if (!open || !surface) return;
        return surface.acquireDrawer();
    }, [open, surface]);

    useEscapeLayer(
        Boolean(open && (!surface || surface.active)),
        () => onOpenChangeRef.current(false),
        "window-overlay",
    );

    useEffect(() => {
        if (!open) return;
        previousFocusRef.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        const panel = panelRef.current;
        if (panel) {
            const first = Array.from(
                panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
            ).find(isVisibleFocusable);
            (first ?? panel).focus({ preventScroll: true });
        }
        return () => {
            const restore = restoreRefLatest.current?.current ??
                previousFocusRef.current;
            if (
                restore &&
                restore.isConnected &&
                isVisibleFocusable(restore)
            ) {
                restore.focus({ preventScroll: true });
            }
        };
    }, [open]);

    if (!presence.mounted || !portalHost) return null;

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "Tab") return;
        const activeEl = document.activeElement;
        if (activeEl instanceof Element && activeEl.closest("[popover]")) return;
        const panel = panelRef.current;
        if (!panel) return;
        const focusables = Array.from(
            panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter(isVisibleFocusable);
        if (focusables.length === 0) {
            event.preventDefault();
            panel.focus();
            return;
        }
        const index = focusables.indexOf(activeEl as HTMLElement);
        if (event.shiftKey && index <= 0) {
            event.preventDefault();
            focusables[focusables.length - 1].focus();
        } else if (!event.shiftKey && (index < 0 || index === focusables.length - 1)) {
            event.preventDefault();
            focusables[0].focus();
        }
    };

    return createPortal(
        <div
            className="window-drawer-layer"
            data-side={side}
            data-scope={inWindow ? "window" : "viewport"}
            data-open={open ? "" : undefined}
            data-starting-style={starting && open ? "" : undefined}
            data-ending-style={presence.ending ? "" : undefined}
            inert={presence.ending || undefined}
        >
            <div
                role="presentation"
                className="window-drawer-backdrop"
                onPointerDown={() => {
                    backdropPointerDownActiveRef.current = Boolean(
                        !surface || surface.active,
                    );
                }}
                onClick={(event) => {
                    if (
                        event.target === event.currentTarget &&
                        backdropPointerDownActiveRef.current
                    ) {
                        onOpenChangeRef.current(false);
                    }
                }}
            />
            <div
                ref={(node) => {
                    panelRef.current = node;
                    presence.ref.current = node;
                }}
                role="dialog"
                aria-modal="true"
                aria-labelledby={title ? titleId : undefined}
                aria-label={title ? undefined : label}
                tabIndex={-1}
                data-window-drawer=""
                data-side={side}
                className={cn("window-drawer-panel", className)}
                style={{ "--window-drawer-width": width } as CSSProperties}
                onKeyDown={handleKeyDown}
                {...dataAttributes}
            >
                {(title || headerActions) && (
                    <header className="window-drawer-header">
                        {title && (
                            <h2 id={titleId} className="window-drawer-title">
                                {title}
                            </h2>
                        )}
                        <div className="window-drawer-header-actions">
                            {headerActions}
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                aria-label="关闭"
                                onClick={() => onOpenChangeRef.current(false)}
                            >
                                <X size="1em" className="icon-md" aria-hidden="true" />
                            </Button>
                        </div>
                    </header>
                )}
                <div className={cn("window-drawer-body", bodyClassName)}>
                    {children}
                </div>
                {footer && <footer className="window-drawer-footer">{footer}</footer>}
            </div>
        </div>,
        portalHost,
    );
}
