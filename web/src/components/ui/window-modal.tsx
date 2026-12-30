import {
    type ComponentProps,
    createContext,
    type ReactElement,
    type ReactNode,
    type RefObject,
    cloneElement,
    isValidElement,
    useCallback,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { createPortal } from "react-dom";
import { MEDIA_QUERIES } from "../../design-system/breakpoints.ts";
import { useEscapeLayer } from "./escape-layer-stack.tsx";
import type { CompatFinalFocus, CompatInitialFocus } from "./focus-target.ts";
import { usePresence } from "./presence.ts";
import { type ModalRegistration, useWindowSurface } from "./window-surface.tsx";

const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable]:not([contenteditable="false"]), [tabindex]:not([tabindex="-1"])';
const TEXT_ENTRY_SELECTOR =
    'textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"], [type="range"], [type="color"], [type="file"])';

// Tracks the most recent focus target outside ephemeral menus/popovers so
// dialogs triggered from menu items restore focus back to the menu opener.
let lastOpenerRef: WeakRef<HTMLElement> | null = null;
let lastOpenerFallback: HTMLElement | null = null;
let openerListenerInstalled = false;
function setLastOpener(element: HTMLElement | null) {
    if (!element) {
        lastOpenerRef = null;
        lastOpenerFallback = null;
        return;
    }
    if (typeof WeakRef === "function") {
        lastOpenerRef = new WeakRef(element);
        lastOpenerFallback = null;
    } else {
        lastOpenerFallback = element;
    }
}
function getLastOpener(): HTMLElement | null {
    if (lastOpenerRef) return lastOpenerRef.deref() ?? null;
    return lastOpenerFallback;
}
function ensureOpenerListener() {
    if (openerListenerInstalled || typeof document === "undefined") return;
    openerListenerInstalled = true;
    document.addEventListener(
        "focusin",
        (event) => {
            const target = event.target;
            if (!(target instanceof HTMLElement)) return;
            if (target.closest('[role="menu"], [role="listbox"], [popover]')) {
                return;
            }
            setLastOpener(target);
        },
        true,
    );
}

function isVisibleFocusable(element: HTMLElement): boolean {
    if (element.closest("[inert], [aria-hidden='true']")) return false;
    if (element.getClientRects().length > 0) return true;
    // jsdom fallback where layout boxes are empty
    return !element.hidden && element.style.display !== "none";
}

function isRefObject(
    value: unknown,
): value is RefObject<HTMLElement | null> {
    return typeof value === "object" && value !== null && "current" in value;
}

function resolveFocusOption(
    option: CompatInitialFocus | CompatFinalFocus | undefined,
): HTMLElement | null | "none" | "auto" {
    if (option === undefined || option === true || option === "auto") {
        return "auto";
    }
    if (option === false || option === "none") return "none";
    if (typeof option === "string") {
        if (option === "trigger") return "auto";
        if (typeof document !== "undefined") {
            return document.querySelector<HTMLElement>(option);
        }
        return null;
    }
    if (isRefObject(option)) return option.current;
    if (typeof option === "function") {
        const result = option();
        if (result === false) return "none";
        if (result === true || result === undefined) return "auto";
        return result;
    }
    return null;
}

export interface WindowModalContextValue {
    role: "dialog" | "alertdialog";
    open: boolean;
    mounted: boolean;
    ending: boolean;
    nested: boolean;
    depth: number;
    requestClose: (reason: "escape-key" | "outside-press" | "close") => void;
    setOpen: (open: boolean) => void;
    registerTrigger: (el: HTMLElement | null) => void;
    triggerRef: RefObject<HTMLElement | null>;
    titleId: string;
    descriptionId: string;
    hasTitle: boolean;
    hasDescription: boolean;
    registerTitle: () => () => void;
    registerDescription: () => () => void;
    registerChild: () => () => void;
    registrationId: symbol | undefined;
    overlayHost: HTMLElement | null;
    active: boolean;
    setLayerElement: (el: HTMLElement | null) => void;
    presenceRef: RefObject<HTMLElement | null>;
    backdropPointerDownActiveRef: RefObject<boolean>;
    dismissible: boolean;
    closeOnOutsidePress: boolean;
    side?:
        | "top"
        | "right"
        | "bottom"
        | "left"
        | "start"
        | "end"
        | "inline-start"
        | "inline-end";
}

const WindowModalContext = createContext<WindowModalContextValue | null>(null);

export function useWindowModalContext(): WindowModalContextValue | null {
    return useContext(WindowModalContext);
}

export interface WindowModalRootProps {
    role: "dialog" | "alertdialog";
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean, details?: unknown) => void;
    dismissible?: boolean;
    closeOnOutsidePress?: boolean;
    escapeLayer?: boolean;
    side?:
        | "top"
        | "right"
        | "bottom"
        | "left"
        | "start"
        | "end"
        | "inline-start"
        | "inline-end";
    children: ReactNode;
}

export function WindowModalRoot({
    role,
    open: controlledOpen,
    defaultOpen = false,
    onOpenChange,
    dismissible = true,
    closeOnOutsidePress,
    escapeLayer = true,
    side,
    children,
}: WindowModalRootProps) {
    const surface = useWindowSurface();
    const parentModal = useContext(WindowModalContext);
    const parentDepth = parentModal?.depth ?? 0;
    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const open = controlledOpen ?? uncontrolledOpen;
    const isControlled = controlledOpen !== undefined;
    const onOpenChangeRef = useCommittedRef(onOpenChange);

    const idBase = useId();
    const titleId = `${idBase}-title`;
    const descriptionId = `${idBase}-description`;
    const [titleCount, setTitleCount] = useState(0);
    const [descCount, setDescCount] = useState(0);
    const [childCount, setChildCount] = useState(0);
    const triggerRef = useRef<HTMLElement | null>(null);
    const backdropPointerDownActiveRef = useRef(false);
    const [depth, setDepth] = useState(parentDepth + 1);
    const [isTop, setIsTop] = useState(true);
    const [registrationId, setRegistrationId] = useState<symbol | undefined>(
        undefined,
    );
    const registrationRef = useRef<ModalRegistration | null>(null);
    const layerElementRef = useRef<HTMLElement | null>(null);
    const [starting, setStarting] = useState(false);

    const presence = usePresence<HTMLElement>(open);
    const mounted = presence.mounted;
    const ending = presence.ending;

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

    const setOpen = useCallback((next: boolean, reason = "imperative") => {
        const details = {
            reason,
            canceled: false,
            cancel() {
                this.canceled = true;
            },
        };
        onOpenChangeRef.current?.(next, details);
        if (!isControlled && !details.canceled) {
            setUncontrolledOpen(next);
        }
    }, [isControlled, onOpenChangeRef]);

    const effectiveOutsidePress = role === "alertdialog"
        ? false
        : (closeOnOutsidePress ?? true);

    const requestClose = useCallback(
        (reason: "escape-key" | "outside-press" | "close") => {
            if (reason === "outside-press" && (!dismissible || !effectiveOutsidePress)) {
                return;
            }
            if (reason === "escape-key" && !dismissible) {
                return;
            }
            setOpen(false, reason);
        },
        [dismissible, effectiveOutsidePress, setOpen],
    );

    const parentRegistrationId = parentModal?.registrationId;
    useLayoutEffect(() => {
        if (!open || !surface || !surface.overlayHost) return;
        const reg = surface.acquireModal((top, stackDepth) => {
            setIsTop(top);
            setDepth(Math.max(stackDepth, parentDepth + 1));
        }, parentRegistrationId);
        registrationRef.current = reg;
        setRegistrationId(reg.id);
        setDepth(Math.max(reg.depth, parentDepth + 1));
        setIsTop(reg.isTop);
        if (layerElementRef.current) {
            reg.setElement(layerElementRef.current);
        }
        return () => {
            registrationRef.current = null;
            setRegistrationId(undefined);
            reg.release();
        };
    }, [open, surface, surface?.overlayHost, parentDepth, parentRegistrationId]);

    const setLayerElement = useCallback((el: HTMLElement | null) => {
        layerElementRef.current = el;
        registrationRef.current?.setElement(el);
    }, []);

    const parentRegisterChild = parentModal?.registerChild;
    useLayoutEffect(() => {
        if (!open || !parentRegisterChild) return;
        return parentRegisterChild();
    }, [open, parentRegisterChild]);

    const effectiveTop = childCount === 0 && isTop;

    useEscapeLayer(
        Boolean(open && escapeLayer && surface?.active && effectiveTop && dismissible),
        () => requestClose("escape-key"),
        "window-overlay",
    );

    const registerChild = useCallback(() => {
        setChildCount((n) => n + 1);
        return () => setChildCount((n) => Math.max(0, n - 1));
    }, []);

    const registerTitle = useCallback(() => {
        setTitleCount((n) => n + 1);
        return () => setTitleCount((n) => Math.max(0, n - 1));
    }, []);

    const registerDescription = useCallback(() => {
        setDescCount((n) => n + 1);
        return () => setDescCount((n) => Math.max(0, n - 1));
    }, []);

    const registerTrigger = useCallback((el: HTMLElement | null) => {
        if (el) triggerRef.current = el;
    }, []);

    // Ensure nested modals always sit above their parent modal in z-order.
    // Inert locking on parent modals is owned solely by `surface.acquireModal`
    // (never mutated directly here, avoiding conflicting `hadInert` snapshots).
    const effectiveDepth = Math.max(depth, parentDepth + 1);
    const nested = effectiveDepth > 1;

    const value = useMemo<WindowModalContextValue>(() => ({
        role,
        open,
        mounted,
        ending,
        nested,
        depth: effectiveDepth,
        requestClose,
        setOpen: (next) => setOpen(next, "imperative"),
        registerTrigger,
        triggerRef,
        titleId,
        descriptionId,
        hasTitle: titleCount > 0,
        hasDescription: descCount > 0,
        registerTitle,
        registerDescription,
        registerChild,
        registrationId,
        overlayHost: surface?.overlayHost ?? null,
        active: Boolean(surface?.active),
        setLayerElement,
        presenceRef: presence.ref,
        backdropPointerDownActiveRef,
        dismissible,
        closeOnOutsidePress: effectiveOutsidePress,
        side,
    }), [
        role,
        open,
        mounted,
        ending,
        nested,
        effectiveDepth,
        requestClose,
        setOpen,
        registerTrigger,
        titleId,
        descriptionId,
        titleCount,
        descCount,
        registerTitle,
        registerDescription,
        registerChild,
        registrationId,
        surface?.overlayHost,
        surface?.active,
        setLayerElement,
        presence.ref,
        dismissible,
        effectiveOutsidePress,
        side,
    ]);

    return (
        <WindowModalContext.Provider value={value}>
            <StartingStateContext.Provider value={starting}>
                {children}
            </StartingStateContext.Provider>
        </WindowModalContext.Provider>
    );
}

const StartingStateContext = createContext(false);

export function WindowModalTrigger({
    render,
    onClick,
    children,
    ...props
}: ComponentProps<"button"> & { render?: ReactElement }) {
    const ctx = useWindowModalContext();
    const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(event);
        if (event.defaultPrevented || !ctx) return;
        ctx.registerTrigger(event.currentTarget);
        ctx.setOpen(!ctx.open);
    };
    const triggerProps = {
        ...props,
        "aria-haspopup": "dialog" as const,
        "aria-expanded": ctx?.role === "alertdialog"
            ? undefined
            : ctx?.open
            ? true
            : false,
        "data-open": ctx?.open ? "" : undefined,
        onClick: handleClick,
    };
    if (render && isValidElement(render)) {
        const renderProps = render.props as Record<string, unknown>;
        return cloneElement(render, {
            ...triggerProps,
            ...renderProps,
            onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
                (renderProps.onClick as ((e: React.MouseEvent<HTMLButtonElement>) => void) | undefined)?.(event);
                if (!event.defaultPrevented) handleClick(event);
            },
            children: renderProps.children ?? children,
        } as Record<string, unknown>);
    }
    return (
        <button type="button" {...triggerProps}>
            {children}
        </button>
    );
}

export function WindowModalBackdrop({
    className,
    slot,
    onPointerDown,
    onClick,
    ...props
}: ComponentProps<"div"> & { slot?: string }) {
    const ctx = useWindowModalContext();
    const starting = useContext(StartingStateContext);
    if (!ctx || !ctx.mounted || !ctx.overlayHost) return null;

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        onPointerDown?.(event);
        // Only allow backdrop click dismissal when this window was ALREADY
        // active at pointerdown (clicking a background window scrim only
        // activates the window without closing its dialog).
        ctx.backdropPointerDownActiveRef.current = ctx.active;
    };

    const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        if (event.target !== event.currentTarget) return;
        if (!ctx.backdropPointerDownActiveRef.current) return;
        ctx.requestClose("outside-press");
    };

    return createPortal(
        <div
            {...props}
            role="presentation"
            data-slot={slot}
            data-open={ctx.open ? "" : undefined}
            data-starting-style={starting && ctx.open ? "" : undefined}
            data-ending-style={ctx.ending ? "" : undefined}
            data-nested={ctx.nested ? "true" : undefined}
            data-window-modal-backdrop=""
            style={{
                ...props.style,
                zIndex: 10 + ctx.depth * 2,
            }}
            className={className}
            onPointerDown={handlePointerDown}
            onClick={handleClick}
        />,
        ctx.overlayHost,
    );
}

export function WindowModalContent({
    className,
    slot,
    initialFocus,
    finalFocus,
    children,
    onKeyDown,
    style,
    ...props
}: Omit<ComponentProps<"div">, "role"> & {
    slot: string;
    initialFocus?: CompatInitialFocus;
    finalFocus?: CompatFinalFocus;
}) {
    const ctx = useWindowModalContext();
    const starting = useContext(StartingStateContext);
    const panelRef = useRef<HTMLDivElement>(null);
    const initialFocusRef = useCommittedRef(initialFocus);
    const finalFocusRef = useCommittedRef(finalFocus);
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const wasOpenRef = useRef(false);
    const triggerRef = ctx?.triggerRef;

    useLayoutEffect(() => {
        if (!ctx || !ctx.mounted || !ctx.overlayHost) {
            ctx?.setLayerElement(null);
            return;
        }
        ctx.setLayerElement(panelRef.current);
        return () => ctx.setLayerElement(null);
    }, [ctx?.mounted, ctx?.overlayHost, ctx?.setLayerElement]);

    // Capture focus before opening, set initial focus, and restore on close.
    useEffect(() => {
        ensureOpenerListener();
        if (!ctx) return;
        if (ctx.open && !wasOpenRef.current) {
            const panel = panelRef.current;
            if (!panel) return;
            wasOpenRef.current = true;
            const active = document.activeElement instanceof HTMLElement
                ? document.activeElement
                : null;
            const fromMenu = active?.closest(
                '[role="menu"], [role="listbox"], [popover]',
            );
            previousFocusRef.current = fromMenu || !active ||
                    active === document.body
                ? getLastOpener()
                : active;

            const preferred = resolveFocusOption(initialFocusRef.current);
            if (preferred === "none") return;

            let target: HTMLElement | null = null;
            if (preferred instanceof HTMLElement && isVisibleFocusable(preferred)) {
                target = preferred;
            } else {
                const focusables = Array.from(
                    panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
                ).filter(isVisibleFocusable);
                const autoFocusEl = focusables.find((el) =>
                    el.hasAttribute("autofocus") ||
                    el.getAttribute("data-autofocus") !== null
                );
                if (ctx.role === "alertdialog") {
                    const cancelBtn = focusables.find((el) =>
                        el.getAttribute("data-slot") === "alert-dialog-cancel"
                    );
                    target = cancelBtn ?? autoFocusEl ?? focusables[0] ?? panel;
                } else {
                    target = autoFocusEl ?? focusables[0] ?? panel;
                }
            }

            if (target) {
                const isTouch = globalThis.matchMedia?.(MEDIA_QUERIES.touchTarget)
                    .matches;
                if (
                    isTouch &&
                    ctx.role === "alertdialog" &&
                    target.matches(TEXT_ENTRY_SELECTOR)
                ) {
                    panel.focus({ preventScroll: true });
                } else {
                    target.focus({ preventScroll: true });
                }
            }
        } else if (!ctx.open && wasOpenRef.current) {
            wasOpenRef.current = false;
            const explicitFinal = resolveFocusOption(finalFocusRef.current);
            if (explicitFinal === "none") return;
            const restoreTarget = explicitFinal instanceof HTMLElement
                ? explicitFinal
                : previousFocusRef.current ?? ctx.triggerRef.current;
            if (restoreTarget && restoreTarget.isConnected) {
                const attempt = () => {
                    if (
                        restoreTarget.isConnected &&
                        isVisibleFocusable(restoreTarget)
                    ) {
                        restoreTarget.focus({ preventScroll: true });
                    }
                };
                attempt();
                if (
                    document.activeElement !== restoreTarget &&
                    typeof requestAnimationFrame === "function"
                ) {
                    requestAnimationFrame(attempt);
                }
            }
        }
    }, [
        ctx?.open, ctx?.mounted, ctx?.role, ctx?.overlayHost, ctx?.triggerRef,
        initialFocusRef, finalFocusRef,
    ]);

    // Ensure unmount while open also restores focus if possible.
    useEffect(() => () => {
        if (!wasOpenRef.current || !triggerRef) return;
        wasOpenRef.current = false;
        const explicitFinal = resolveFocusOption(finalFocusRef.current);
        if (explicitFinal === "none") return;
        const restoreTarget = explicitFinal instanceof HTMLElement
            ? explicitFinal
            : previousFocusRef.current ?? triggerRef.current;
        if (
            restoreTarget &&
            restoreTarget.isConnected &&
            isVisibleFocusable(restoreTarget)
        ) {
            restoreTarget.focus({ preventScroll: true });
        }
    }, [triggerRef, finalFocusRef]);

    if (!ctx || !ctx.mounted || !ctx.overlayHost) return null;

    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || event.key !== "Tab") return;

        // If focus is currently inside a portaled Top Layer popup (e.g. Select /
        // DropdownMenu opened from inside this modal), let that popup manage Tab.
        const activeEl = document.activeElement;
        if (activeEl instanceof Element && activeEl.closest("[popover]")) {
            return;
        }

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
        if (event.shiftKey) {
            if (index <= 0) {
                event.preventDefault();
                focusables[focusables.length - 1].focus();
            }
        } else {
            if (index < 0 || index === focusables.length - 1) {
                event.preventDefault();
                focusables[0].focus();
            }
        }
    };

    const ariaLabelledBy = props["aria-labelledby"] ??
        (props["aria-label"] ? undefined : ctx.hasTitle ? ctx.titleId : undefined);
    const ariaDescribedBy = props["aria-describedby"] ??
        (ctx.hasDescription ? ctx.descriptionId : undefined);

    return createPortal(
        <div
            {...props}
            ref={(node) => {
                panelRef.current = node;
                ctx.presenceRef.current = node;
            }}
            role={ctx.role}
            aria-modal="true"
            aria-labelledby={ariaLabelledBy}
            aria-describedby={ariaDescribedBy}
            data-slot={slot}
            data-side={ctx.side}
            data-open={ctx.open ? "" : undefined}
            data-starting-style={starting && ctx.open ? "" : undefined}
            data-ending-style={ctx.ending ? "" : undefined}
            data-nested={ctx.nested ? "true" : undefined}
            data-window-modal=""
            data-window-modal-id={ctx.titleId}
            tabIndex={-1}
            inert={ctx.ending || undefined}
            style={{
                ...style,
                zIndex: 11 + ctx.depth * 2,
            }}
            className={className}
            onKeyDown={handleKeyDown}
        >
            {children}
        </div>,
        ctx.overlayHost,
    );
}

export function WindowModalTitle({
    className,
    slot,
    id,
    children,
    ...props
}: ComponentProps<"h2"> & { slot: string }) {
    const ctx = useWindowModalContext();
    useLayoutEffect(() => ctx?.registerTitle(), [ctx?.registerTitle]);
    return (
        <h2
            {...props}
            id={id ?? ctx?.titleId}
            data-slot={slot}
            className={className}
        >
            {children}
        </h2>
    );
}

export function WindowModalDescription({
    className,
    slot,
    id,
    children,
    ...props
}: ComponentProps<"p"> & { slot: string }) {
    const ctx = useWindowModalContext();
    useLayoutEffect(() => ctx?.registerDescription(), [ctx?.registerDescription]);
    return (
        <p
            {...props}
            id={id ?? ctx?.descriptionId}
            data-slot={slot}
            className={className}
        >
            {children}
        </p>
    );
}

export function WindowModalClose({
    className,
    slot,
    render,
    onClick,
    children,
    ...props
}: ComponentProps<"button"> & { slot?: string; render?: ReactElement }) {
    const ctx = useWindowModalContext();
    const handleClick = (event: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(event);
        if (event.defaultPrevented || !ctx) return;
        ctx.requestClose("close");
    };
    if (render && isValidElement(render)) {
        const renderProps = render.props as Record<string, unknown>;
        return cloneElement(render, {
            ...props,
            ...renderProps,
            "data-slot": slot ?? renderProps["data-slot"],
            className: [renderProps.className, className].filter(Boolean).join(" ") || undefined,
            onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
                (renderProps.onClick as ((e: React.MouseEvent<HTMLButtonElement>) => void) | undefined)?.(event);
                if (!event.defaultPrevented) handleClick(event);
            },
            children: renderProps.children ?? children,
        } as Record<string, unknown>);
    }
    return (
        <button
            type="button"
            data-slot={slot}
            className={className}
            onClick={handleClick}
            {...props}
        >
            {children}
        </button>
    );
}
