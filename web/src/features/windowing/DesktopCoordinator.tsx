import {
    createContext,
    lazy,
    type ReactNode,
    Suspense,
    useCallback,
    useContext,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    Link,
    type Location,
    type NavigateFunction,
    type NavigateOptions,
    parsePath,
    type To,
    useNavigationType,
} from "react-router-dom";
import { DesktopHost } from "../../app/SearchHome.tsx";
import type { AppOutletContext } from "../../app/outlet-context.ts";
import { historyKey, useNavigationPending } from "../../app/navigation-guards.tsx";
import { type PageHost, usePagePresenter } from "../../app/page-host.tsx";
import {
    RouteErrorBoundary,
    RouteLoadingFallback,
} from "../../app/RouteErrorBoundary.tsx";
import { askConversationId, routes } from "../../app/routes.ts";
import { useAuthState } from "../../app/state.tsx";
import {
    BREAKPOINTS,
    hasPersistentNotesSidebar,
} from "../../design-system/breakpoints.ts";
import { useDock } from "../dock/DockProvider.tsx";
import { WindowFrame } from "./WindowFrame.tsx";
import type { WindowSurface } from "../../components/ui/window-surface.tsx";
import {
    backgroundLayer,
    useBackgroundTabSkip,
} from "./background-tab-order.ts";
import {
    isLibraryWindow,
    type LibraryWindows,
    NO_LIBRARY_WINDOWS,
} from "./library-windows.ts";
import {
    type CloseGuard,
    type WindowId,
    type WindowManager,
    WindowManagerContext,
    type WindowOpenOptions,
} from "./window-context.tsx";
import { DEFAULT_WINDOW_WIDTHS, type Rect } from "./window-geometry.ts";
import {
    applyDesktopOcclusion,
    computeDesktopOcclusion,
} from "./window-occlusion.ts";
import {
    applyWindowLeave,
    locationUrl,
    type PendingWindowAction,
    resolveWindowLocation,
    stateForLocation,
    windowForLocation,
    type WindowState,
    windowUrl,
} from "./window-state.ts";

const SettingsWindowContent = lazy(() =>
    import("../../app/SettingsWindowContent.tsx").then((module) => ({
        default: module.SettingsWindowContent,
    }))
);
const TrashContent = lazy(() =>
    import("../../app/TrashPage.tsx").then((module) => ({
        default: module.TrashContent,
    }))
);
const loadAskPage = () => import("../../app/AskPage.tsx");
const AskContent = lazy(() =>
    loadAskPage().then((module) => ({
        default: module.AskContent,
    }))
);

/** Warms the AskPage chunk before the user opens the AI window for the first time. */
export function preloadAskWindow(): void {
    void loadAskPage().catch(() => {});
}

const NOOP_FULLSCREEN = () => {};

const WINDOW_IDS: readonly WindowId[] = [
    "apps",
    "notes",
    "ai",
    "settings",
    "trash",
];
const GUEST_WINDOW_IDS: readonly WindowId[] = ["settings"];
const WINDOW_TITLES: Record<WindowId, string> = {
    apps: "应用",
    notes: "文档",
    ai: "AI",
    settings: "设置",
    trash: "回收站",
};

type DesktopFocus = "opener" | null;

interface StageValue {
    authenticated: boolean;
    host: PageHost;
    aiModels: AppOutletContext["aiModels"];
    aiModelsLoaded?: boolean;
    state: WindowState;
    manager: WindowManager;
    widths: Record<WindowId, number>;
    setWidth: (id: WindowId, width: number) => void;
    /** Navigation for a window's content; see `WindowSession.navigateWindow`. */
    navigateWindow: (id: WindowId) => NavigateFunction;
    peekOriginRect: (id: WindowId) => Rect | null;
    fullScreenWindowId: "notes" | "ai" | null;
    setWindowFullScreen: (id: "notes" | "ai", fullScreen: boolean) => void;
}

const ORIGIN_TTL_MS = 800;

const StageContext = createContext<StageValue | null>(null);

/** A session owns one desktop and one instance of each window. */
export function DesktopCoordinator(
    { aiModels, aiModelsLoaded, children }: {
        aiModels: AppOutletContext["aiModels"];
        aiModelsLoaded?: boolean;
        children: ReactNode;
    },
) {
    const { user, authSession } = useAuthState();
    const authenticated = Boolean(user);
    return (
        <WindowSession
            key={authSession.generation}
            authenticated={authenticated}
            aiModels={aiModels}
            aiModelsLoaded={aiModelsLoaded}
        >
            {children}
        </WindowSession>
    );
}

function WindowSession(
    { authenticated, aiModels, aiModelsLoaded, children }: {
        authenticated: boolean;
        aiModels: AppOutletContext["aiModels"];
        aiModelsLoaded?: boolean;
        children: ReactNode;
    },
) {
    const host = usePagePresenter();
    const { location, navigate } = host;
    const dock = useDock();
    const navigationType = useNavigationType();
    const navigationPending = useNavigationPending();
    const [fullScreenWindowId, setFullScreenWindowId] = useState<
        "notes" | "ai" | null
    >(null);
    const setWindowFullScreen = useCallback(
        (id: "notes" | "ai", fullScreen: boolean) => {
            setFullScreenWindowId((prev) =>
                fullScreen ? id : (prev === id ? null : prev)
            );
        },
        [],
    );
    const [state, setState] = useState<WindowState>(() =>
        stateForLocation(
            { windows: [], activeId: null },
            location,
            null,
            authenticated,
        )
    );
    const [widths, setWidths] = useState<Record<WindowId, number>>(
        DEFAULT_WINDOW_WIDTHS,
    );
    const stateRef = useRef(state);
    // AI naming must publish synchronously to subsequent dock actions.
    useLayoutEffect(() => {
        stateRef.current = state;
    }, [state]);
    const navigateRef = useCommittedRef(navigate);
    const locationRef = useCommittedRef(location);
    const pending = useRef<PendingWindowAction | null>(null);
    const focusDesktop = useRef<DesktopFocus>(null);
    const closeGuards = useRef(new Map<WindowId, CloseGuard>());
    const desktopFocus = useRef<(() => HTMLElement | null) | null>(null);
    const originRectsRef = useRef<
        Partial<Record<WindowId, { rect: Rect; at: number }>>
    >({});
    const recordOrigin = useCallback((id: WindowId, rect: Rect | null) => {
        if (!rect || rect.width <= 0 || rect.height <= 0) {
            delete originRectsRef.current[id];
            return;
        }
        originRectsRef.current[id] = { rect, at: performance.now() };
    }, []);
    const peekOriginRect = useCallback((id: WindowId): Rect | null => {
        const entry = originRectsRef.current[id];
        if (!entry) return null;
        if (performance.now() - entry.at > ORIGIN_TTL_MS) {
            delete originRectsRef.current[id];
            return null;
        }
        return entry.rect;
    }, []);
    /**
     * A conversation that got its id while its window was in the background
     * has no history entry of its own: remember which entry was current, so
     * returning to it by Back or Forward lands on the conversation again.
     */
    const askEntries = useRef(new Map<string, { from: string; to: string }>());

    useLayoutEffect(() => {
        const action = pending.current;
        if (action && action.sourceKey !== location.key) pending.current = null;
        const askEntry = navigationType === "POP" &&
                windowForLocation(location, authenticated) === "ai" &&
                stateRef.current.windows.some((window) => window.id === "ai")
            ? askEntries.current.get(location.key)
            : undefined;
        // Returning to the entry where a background conversation was named:
        // show that conversation at once, so the window never flashes a new one.
        const aligned = askEntry && askEntry.from === locationUrl(location)
            ? askEntry
            : undefined;
        if (aligned) navigateRef.current(aligned.to, { replace: true });
        const shown: Location = aligned
            ? { ...location, ...parsePath(aligned.to), state: null }
            : location;
        setState((current) =>
            stateForLocation(current, shown, action, authenticated)
        );
        const focus = focusDesktop.current;
        if (focus && location.pathname === routes.home && !location.search) {
            focusDesktop.current = null;
            const frame = requestAnimationFrame(() => {
                const opener = desktopFocus.current?.();
                const guestSettingsTrigger = !authenticated
                    ? document.querySelector<HTMLElement>(
                        '.topbar a[aria-label="设置"]',
                    )
                    : null;
                const isFocusable = (
                    el: HTMLElement | null | undefined,
                ): el is HTMLElement =>
                    Boolean(
                        el && el.id !== "search-query" && el.isConnected &&
                            !el.closest("[inert]") && el.checkVisibility(),
                    );
                // A hidden or removed opener cannot receive focus.
                const target = isFocusable(opener)
                    ? opener
                    : isFocusable(guestSettingsTrigger)
                    ? guestSettingsTrigger
                    : document.querySelector<HTMLElement>(".wordmark-small");
                target?.focus();
            });
            return () => cancelAnimationFrame(frame);
        } else if (location.pathname !== routes.home) {
            focusDesktop.current = null;
        }
    }, [location, navigationType, authenticated, navigateRef]);

    const destination = useCallback((id: WindowId) => {
        const record = stateRef.current.windows.find((window) =>
            window.id === id
        );
        return record ? locationUrl(record.location) : windowUrl(id);
    }, []);

    const activate = useCallback(
        (id: WindowId, options?: WindowOpenOptions) => {
            if (!authenticated && id !== "settings") return;
            if (options?.originRect !== undefined) {
                recordOrigin(id, options.originRect);
            }
            if (
                navigationPending ||
                windowForLocation(locationRef.current, authenticated) === id
            ) return;
            pending.current = null;
            navigate(destination(id));
        },
        [authenticated, destination, navigate, navigationPending, recordOrigin],
    );

    const showDesktop = useCallback(() => {
        if (navigationPending) return;
        const current = locationRef.current;
        if (
            current.pathname === routes.home && !current.search && !current.hash
        ) return;
        pending.current = null;
        focusDesktop.current = null;
        navigate(routes.home);
    }, [navigate, navigationPending]);

    const leaveWindow = useCallback(
        (
            id: WindowId,
            kind: "minimize" | "close",
            focus: DesktopFocus = isLibraryWindow(id) || !authenticated
                ? "opener"
                : null,
        ) => {
            if (navigationPending) return;
            const current = stateRef.current;
            const record = current.windows.find((window) => window.id === id);
            if (!record) return;
            if (windowForLocation(locationRef.current, authenticated) !== id) {
                setState((previous) => ({
                    ...previous,
                    windows: applyWindowLeave(previous.windows, id, kind),
                }));
                return;
            }
            const next = current.windows.findLast((window) =>
                window.id !== id && window.status === "visible"
            );
            const target = next ? locationUrl(next.location) : routes.home;
            pending.current = {
                kind,
                id,
                target,
                sourceKey: locationRef.current.key,
            };
            focusDesktop.current = next ? null : focus;
            navigate(target);
        },
        [authenticated, navigate, navigationPending],
    );

    const minimize = useCallback(
        (id: WindowId) => leaveWindow(id, authenticated ? "minimize" : "close"),
        [authenticated, leaveWindow],
    );
    const close = useCallback(
        (id: WindowId, options?: { confirmed?: boolean }) => {
            if (!options?.confirmed && closeGuards.current.get(id)?.()) return;
            leaveWindow(id, "close");
        },
        [leaveWindow],
    );
    /** Dock/command entry: the focused window collapses, any other is shown. */
    const open = useCallback((id: WindowId, options?: WindowOpenOptions) => {
        const current = stateRef.current;
        const record = current.windows.find((window) => window.id === id);
        if (record?.status === "visible" && current.activeId === id) {
            if (authenticated) minimize(id);
            else close(id);
            return;
        }
        activate(id, options);
    }, [activate, authenticated, close, minimize]);
    const registerCloseGuard = useCallback(
        (id: WindowId, guard: CloseGuard) => {
            closeGuards.current.set(id, guard);
            return () => {
                if (closeGuards.current.get(id) === guard) {
                    closeGuards.current.delete(id);
                }
            };
        },
        [],
    );
    /**
     * A window's own navigation. A conversation that is named while the AI
     * window is in the background only updates that window's local address:
     * it must not change the page address or take the focus.
     */
    const aiNavigate = useCallback<NavigateFunction>(
        (to: To | number, options?: NavigateOptions) => {
            if (typeof to === "number") return navigate(to);
            const record = stateRef.current.windows.find((w) => w.id === "ai");
            if (!record || !options?.replace) return navigate(to, options);
            // The browser may already own a different entry while React is
            // still rendering its previous location. Never replace that entry.
            const foreground = historyKey() === record.location.key;
            const target = typeof to === "string" ? parsePath(to) : to;
            const next: Location = {
                ...record.location,
                pathname: target.pathname ?? record.location.pathname,
                search: target.search ?? "",
                hash: target.hash ?? "",
                state: options.state ?? null,
            };
            // A dock activation may supersede the router transition after the URL
            // changed but before React committed the assigned conversation id.
            const naming = record.location.pathname === routes.ask && askConversationId(next.pathname);
            if (windowForLocation(next, authenticated) !== "ai" || (foreground && !naming)) {
                return navigate(to, options);
            }
            const key = record.location.key;
            if (!foreground) askEntries.current.set(key, {
                from: askEntries.current.get(key)?.from ??
                    locationUrl(record.location),
                to: locationUrl(next),
            });
            const updateWindows = (windows: WindowState["windows"]) =>
                windows.map((w) =>
                    w.id === "ai" && w.location.key === key ? { ...w, location: next } : w
                );
            stateRef.current = {
                ...stateRef.current,
                windows: updateWindows(stateRef.current.windows),
            };
            setState((current) => ({
                ...current,
                windows: updateWindows(current.windows),
            }));
            if (foreground) return navigate(to, options);
        },
        [authenticated, navigate],
    );
    const navigateWindow = useCallback(
        (id: WindowId) => (id === "ai" ? aiNavigate : navigate),
        [aiNavigate, navigate],
    );
    const registerDesktopFocus = useCallback(
        (target: () => HTMLElement | null) => {
            desktopFocus.current = target;
            return () => {
                if (desktopFocus.current === target) {
                    desktopFocus.current = null;
                }
            };
        },
        [],
    );
    const setWidth = useCallback((id: WindowId, width: number) => {
        setWidths((previous) =>
            previous[id] === width ? previous : { ...previous, [id]: width }
        );
    }, []);
    const activeWindowId = windowForLocation(location, authenticated);
    useEffect(() => {
        if (!fullScreenWindowId) return;
        const record = state.windows.find((w) => w.id === fullScreenWindowId);
        if (
            !record ||
            record.status !== "visible" ||
            activeWindowId !== fullScreenWindowId
        ) {
            setFullScreenWindowId(null);
        }
    }, [activeWindowId, fullScreenWindowId, state.windows]);
    useEffect(() => {
        dock.setSuppressed(fullScreenWindowId !== null);
        return () => dock.setSuppressed(false);
    }, [fullScreenWindowId, dock.setSuppressed]);

    const manager = useMemo<WindowManager>(
        () => ({
            windows: state.windows.map(({ id, status }) => ({ id, status })),
            activeId: state.activeId,
            fullScreenWindowId,
            open,
            activate,
            minimize,
            close,
            showDesktop,
            recordOrigin,
            registerCloseGuard,
            registerDesktopFocus,
        }),
        [
            state.windows,
            state.activeId,
            fullScreenWindowId,
            open,
            activate,
            minimize,
            close,
            showDesktop,
            recordOrigin,
            registerCloseGuard,
            registerDesktopFocus,
        ],
    );
    const stageValue = useMemo<StageValue>(
        () => ({
            authenticated,
            host,
            aiModels,
            aiModelsLoaded,
            state,
            manager,
            widths,
            setWidth,
            navigateWindow,
            peekOriginRect,
            fullScreenWindowId,
            setWindowFullScreen,
        }),
        [
            authenticated,
            host,
            aiModels,
            aiModelsLoaded,
            state,
            manager,
            widths,
            setWidth,
            navigateWindow,
            peekOriginRect,
            fullScreenWindowId,
            setWindowFullScreen,
        ],
    );
    return (
        <WindowManagerContext value={manager}>
            <StageContext value={stageValue}>
                {children}
            </StageContext>
        </WindowManagerContext>
    );
}

/** Rendered once inside the application shell; independent routes hide, not unmount it. */
export function DesktopStage() {
    const stage = useContext(StageContext);
    if (!stage) return null;
    if (
        !stage.authenticated &&
        stage.host.location.pathname !== routes.home &&
        windowForLocation(stage.host.location, false) === null
    ) return null;
    return <ActiveDesktopStage {...stage} />;
}

function ActiveDesktopStage(
    {
        authenticated,
        host,
        aiModels,
        aiModelsLoaded,
        state,
        manager,
        widths,
        setWidth,
        navigateWindow,
        peekOriginRect,
        fullScreenWindowId,
        setWindowFullScreen,
    }: StageValue,
) {
    const { location } = host;
    const currentId = windowForLocation(location, authenticated);
    const isHome = location.pathname === routes.home;
    const visible = isHome || currentId !== null;
    const desktopHost: PageHost = { ...host, active: isHome && !currentId };
    // Behind an active window the desktop is a background layer like any
    // other window: Tab passes over it (2.4.11).
    const desktop = useRef<HTMLDivElement>(null);
    useBackgroundTabSkip(desktop, currentId !== null);
    const lastLocations = useRef<Partial<Record<WindowId, Location>>>({});
    // Exit animations may only retain addresses that actually reached the screen.
    useLayoutEffect(() => {
        for (const record of state.windows) {
            lastLocations.current[record.id] = record.location;
        }
    }, [state.windows]);
    const [nodes, setNodes] = useState<Record<string, HTMLElement | null>>({});
    const [surfaces, setSurfaces] = useState<
        Partial<Record<WindowId, WindowSurface | null>>
    >({});
    const surfaceReporters = useMemo(() => {
        const make = (id: WindowId) => (surface: WindowSurface | null) =>
            setSurfaces((previous) =>
                previous[id] === surface
                    ? previous
                    : { ...previous, [id]: surface }
            );
        return {
            apps: make("apps"),
            notes: make("notes"),
            ai: make("ai"),
            settings: make("settings"),
            trash: make("trash"),
        } satisfies Record<WindowId, (surface: WindowSurface | null) => void>;
    }, []);
    const windowRectsRef = useRef<Partial<Record<WindowId, Rect>>>({});
    const syncOcclusionRef = useRef<() => void>(() => {});
    const rectReporters = useMemo(() => {
        const make = (id: WindowId) => (rect: Rect | null) => {
            const current = windowRectsRef.current;
            const prev = current[id];
            if (!rect) {
                if (!prev) return;
                delete current[id];
                syncOcclusionRef.current();
                return;
            }
            if (
                prev && prev.x === rect.x && prev.y === rect.y &&
                prev.width === rect.width && prev.height === rect.height
            ) {
                return;
            }
            current[id] = rect;
            syncOcclusionRef.current();
        };
        return {
            apps: make("apps"),
            notes: make("notes"),
            ai: make("ai"),
            settings: make("settings"),
            trash: make("trash"),
        } satisfies Record<WindowId, (rect: Rect | null) => void>;
    }, []);
    const widthReporters = useMemo(() => {
        const make = (id: WindowId) => (width: number) => setWidth(id, width);
        return {
            apps: make("apps"),
            notes: make("notes"),
            ai: make("ai"),
            settings: make("settings"),
            trash: make("trash"),
        } satisfies Record<WindowId, (width: number) => void>;
    }, [setWidth]);
    const hasVisibleWindow = state.windows.some((w) => w.status === "visible");
    // Keep desktop occlusion attributes synced without rerendering on drag/resize.
    useEffect(() => {
        const shell = desktop.current?.closest<HTMLElement>(".app-shell");
        if (!shell) return;
        const clear = () =>
            applyDesktopOcclusion(shell.dataset, {
                mastheadOccluded: false,
                heroOccluded: false,
            });
        if (!visible || !hasVisibleWindow) {
            clear();
            syncOcclusionRef.current = () => {};
            return;
        }
        const toRect = (el: Element | null): Rect | null => {
            if (!el) return null;
            const box = el.getBoundingClientRect();
            if (box.width <= 0 || box.height <= 0) return null;
            return {
                x: box.left,
                y: box.top,
                width: box.width,
                height: box.height,
            };
        };
        let observedMasthead: Element | null = null;
        let observedHero: Element | null = null;
        let rafId: number | null = null;
        const sync = () => {
            const activeRects = Object.values(windowRectsRef.current);
            if (activeRects.length === 0) {
                clear();
                return;
            }
            applyDesktopOcclusion(
                shell.dataset,
                computeDesktopOcclusion(
                    activeRects,
                    toRect(observedMasthead),
                    toRect(observedHero),
                ),
            );
        };
        const scheduleSync = () => {
            if (typeof requestAnimationFrame !== "function") {
                sync();
                return;
            }
            if (rafId !== null) return;
            rafId = requestAnimationFrame(() => {
                rafId = null;
                sync();
            });
        };
        const observer = typeof ResizeObserver === "function"
            ? new ResizeObserver(scheduleSync)
            : null;
        const refreshObservers = (): boolean => {
            const mastheadEl = shell.querySelector(
                ".home-masthead__column, .home-masthead__stamp",
            );
            const heroEl = shell.querySelector(".hero .search-frame");
            let changed = false;
            if (mastheadEl !== observedMasthead) {
                if (observedMasthead) observer?.unobserve(observedMasthead);
                if (mastheadEl) observer?.observe(mastheadEl);
                observedMasthead = mastheadEl;
                changed = true;
            }
            if (heroEl !== observedHero) {
                if (observedHero) observer?.unobserve(observedHero);
                if (heroEl) observer?.observe(heroEl);
                observedHero = heroEl;
                changed = true;
            }
            return changed;
        };
        refreshObservers();
        sync();
        syncOcclusionRef.current = scheduleSync;
        globalThis.addEventListener("resize", scheduleSync);
        const occlusionTargets =
            ".home-masthead__column, .home-masthead__stamp, .search-frame";
        const hasOcclusionTarget = (list: NodeList): boolean => {
            for (let i = 0; i < list.length; i++) {
                const n = list[i];
                if (
                    n instanceof Element &&
                    (n.matches(occlusionTargets) ||
                        n.querySelector(occlusionTargets) !== null)
                ) return true;
            }
            return false;
        };
        // Only recompute layout when lazy masthead/stamp or hero nodes actually swap.
        const mutationObserver = typeof MutationObserver === "function" &&
                desktop.current
            ? new MutationObserver((records) => {
                const relevant = records.some((r) =>
                    !(r.target instanceof Element &&
                        r.target.closest(
                            '[role="listbox"], .ProseMirror, .ask-thread',
                        )) &&
                    (hasOcclusionTarget(r.addedNodes) ||
                        hasOcclusionTarget(r.removedNodes))
                );
                if (
                    relevant &&
                    refreshObservers() &&
                    Object.keys(windowRectsRef.current).length > 0
                ) {
                    scheduleSync();
                }
            })
            : null;
        if (mutationObserver && desktop.current) {
            mutationObserver.observe(desktop.current, {
                childList: true,
                subtree: true,
            });
        }
        return () => {
            if (rafId !== null && typeof cancelAnimationFrame === "function") {
                cancelAnimationFrame(rafId);
            }
            globalThis.removeEventListener("resize", scheduleSync);
            mutationObserver?.disconnect();
            observer?.disconnect();
            syncOcclusionRef.current = () => {};
            clear();
        };
    }, [visible, hasVisibleWindow]);
    // Stable ref callbacks: a changing identity would re-run them every render.
    const mounts = useMemo(() => {
        const mount = (key: string) => (node: HTMLElement | null) =>
            setNodes((previous) =>
                previous[key] === node ? previous : { ...previous, [key]: node }
            );
        return {
            "apps:content": mount("apps:content"),
            "apps:toolbar": mount("apps:toolbar"),
            "notes:content": mount("notes:content"),
            "notes:leading": mount("notes:leading"),
            "notes:toolbar": mount("notes:toolbar"),
            "ai:leading": mount("ai:leading"),
            "ai:toolbar": mount("ai:toolbar"),
        };
    }, []);
    const fullScreenCallbacks = useMemo(() => ({
        notes: (next: boolean) => setWindowFullScreen("notes", next),
        ai: (next: boolean) => setWindowFullScreen("ai", next),
    }), [setWindowFullScreen]);
    const libraryWindows: LibraryWindows = authenticated
        ? Object.fromEntries(
            (["apps", "notes"] as const).map((id) => {
                const record = state.windows.find((window) => window.id === id);
                return [
                    id,
                    record
                        ? {
                            node: nodes[`${id}:content`] ?? null,
                            leading: id === "notes"
                                ? (nodes["notes:leading"] ?? null)
                                : null,
                            toolbar: nodes[`${id}:toolbar`] ?? null,
                            surface: surfaces[id] ?? null,
                            minimized: record.status === "minimized",
                            active: visible && currentId === id &&
                                record.status === "visible",
                            narrow: widths[id] < BREAKPOINTS.medium,
                            hostWidth: widths[id],
                            persistentSidebar: hasPersistentNotesSidebar(
                                widths[id],
                            ),
                            fullScreen: id === "notes" &&
                                fullScreenWindowId === "notes",
                            onFullScreenChange: id === "notes"
                                ? fullScreenCallbacks.notes
                                : NOOP_FULLSCREEN,
                        }
                        : null,
                ];
            }),
        ) as LibraryWindows
        : NO_LIBRARY_WINDOWS;
    const windowIds = authenticated ? WINDOW_IDS : GUEST_WINDOW_IDS;
    return (
        <>
            <div
                ref={desktop}
                {...backgroundLayer(currentId !== null)}
                hidden={!visible}
                onPointerDownCapture={(event) => {
                    // Portaled window content and Top Layer overlays bubble
                    // through React here; only a press on the desktop itself
                    // returns to it.
                    const targetElement = event.target instanceof Element
                        ? event.target
                        : event.target instanceof Node
                        ? event.target.parentElement
                        : null;
                    if (
                        currentId &&
                        event.currentTarget.contains(event.target as Node) &&
                        !targetElement?.closest("[popover]")
                    ) manager.showDesktop();
                }}
            >
                <DesktopHost
                    host={desktopHost}
                    libraryWindows={libraryWindows}
                    aiModels={aiModels}
                />
            </div>
            <div hidden={!visible}>
                {windowIds.map((id) => {
                    const stackIndex = state.windows.findIndex((window) =>
                        window.id === id
                    );
                    const record = stackIndex >= 0
                        ? state.windows[stackIndex]
                        : undefined;
                    const active = visible && currentId === id &&
                        record?.status === "visible";
                    const windowLocation = resolveWindowLocation(
                        record,
                        lastLocations.current[id],
                        location,
                    );
                    const localHost: PageHost = {
                        ...host,
                        inWindow: true,
                        navigate: navigateWindow(id),
                        location: windowLocation,
                        Link,
                        narrow: widths[id] < BREAKPOINTS.medium,
                        active: Boolean(active),
                    };
                    const content = isLibraryWindow(id)
                        ? (
                            <div
                                ref={mounts[`${id}:content`]}
                                className="window-frame__slot flex h-full min-h-0 flex-col"
                            />
                        )
                        : (
                            <RouteErrorBoundary
                                locationKey={id === "ai"
                                    ? id
                                    : localHost.location.pathname}
                            >
                                <Suspense fallback={<RouteLoadingFallback />}>
                                    {id === "trash"
                                        ? <TrashContent host={localHost} />
                                        : id === "ai"
                                        ? (
                                            <AskContent
                                                host={localHost}
                                                routeId={askConversationId(
                                                    localHost.location.pathname,
                                                ) ?? undefined}
                                                aiModels={aiModels}
                                                aiModelsLoaded={aiModelsLoaded}
                                                windowLeading={nodes[
                                                    "ai:leading"
                                                ] ?? null}
                                                windowToolbar={nodes[
                                                    "ai:toolbar"
                                                ] ?? null}
                                                fullScreen={fullScreenWindowId ===
                                                    "ai"}
                                            />
                                        )
                                        : (
                                            <SettingsWindowContent
                                                host={localHost}
                                            />
                                        )}
                                </Suspense>
                            </RouteErrorBoundary>
                        );
                    return (
                        <WindowFrame
                            key={id}
                            id={id}
                            title={WINDOW_TITLES[id]}
                            open={Boolean(record)}
                            minimized={record?.status === "minimized"}
                            active={Boolean(active)}
                            stackOrder={stackIndex >= 0
                                ? stackIndex
                                : undefined}
                            anchorTo={id === "apps" ? "apps" : undefined}
                            onActivate={() => manager.activate(id)}
                            onMinimize={authenticated
                                ? () => manager.minimize(id)
                                : undefined}
                            onClose={() => manager.close(id)}
                            onHostWidthChange={widthReporters[id]}
                            onVisibleRectChange={rectReporters[id]}
                            onSurfaceChange={isLibraryWindow(id)
                                ? surfaceReporters[id]
                                : undefined}
                            peekOriginRect={() => peekOriginRect(id)}
                            libraryView={isLibraryWindow(id) ? id : undefined}
                            narrow={widths[id] < BREAKPOINTS.medium}
                            fullScreen={id === "notes" || id === "ai"
                                ? fullScreenWindowId === id
                                : false}
                            onFullScreenChange={id === "notes" || id === "ai"
                                ? fullScreenCallbacks[id]
                                : undefined}
                            fullScreenLabel={id === "notes"
                                ? "全屏编辑"
                                : "全屏"}
                            leadingRef={id === "ai"
                                ? mounts["ai:leading"]
                                : id === "notes"
                                ? mounts["notes:leading"]
                                : undefined}
                            toolbarRef={id === "ai"
                                ? mounts["ai:toolbar"]
                                : isLibraryWindow(id)
                                ? mounts[`${id}:toolbar`]
                                : undefined}
                        >
                            {content}
                        </WindowFrame>
                    );
                })}
            </div>
        </>
    );
}
