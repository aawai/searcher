import type { Location } from "react-router-dom";
import { askConversationId, routes, settingsTab } from "../../app/routes.ts";
import type { WindowId } from "./window-context.tsx";

export interface WindowRecord {
    id: WindowId;
    status: "visible" | "minimized";
    location: Location;
}

export interface WindowState {
    /** Least recently used first; index determines window stacking order. */
    windows: WindowRecord[];
    activeId: WindowId | null;
}

/** A user minimize or close that has navigated and awaits its destination. */
export interface PendingWindowAction {
    kind: "minimize" | "close";
    id: WindowId;
    target: string;
    sourceKey: string;
}

/** The window an address shows; `/` shows none. */
export function windowForLocation(
    location: Pick<Location, "pathname" | "search">,
    authenticated = true,
): WindowId | null {
    const { pathname, search } = location;
    if (!authenticated) {
        return settingsTab(pathname) !== null ? "settings" : null;
    }
    if (pathname === routes.home) {
        const view = new URLSearchParams(search).get("view");
        return view === "apps" || view === "notes" ? view : null;
    }
    if (pathname === routes.account || settingsTab(pathname) !== null) {
        return "settings";
    }
    if (pathname === routes.ask || askConversationId(pathname) !== null) {
        return "ai";
    }
    return pathname === routes.trash ? "trash" : null;
}

export function windowUrl(id: WindowId): string {
    return id === "settings"
        ? routes.settings()
        : id === "trash"
        ? routes.trash
        : id === "ai"
        ? routes.ask
        : `${routes.home}?view=${id}`;
}

export function locationUrl(
    location: Pick<Location, "pathname" | "search" | "hash">,
): string {
    return `${location.pathname}${location.search}${location.hash}`;
}

/**
 * Address shown inside a window frame. While a closed window plays its exit
 * transition, its record is already gone from `WindowState` and the router has
 * moved elsewhere; retaining its last address prevents content (such as
 * settings tabs or an AI conversation) from switching or flashing a 404 before
 * unmounting.
 */
export function resolveWindowLocation(
    record: Pick<WindowRecord, "location"> | undefined,
    retained: Location | undefined,
    fallback: Location,
): Location {
    return record?.location ?? retained ?? fallback;
}

export function applyWindowLeave(
    windows: readonly WindowRecord[],
    id: WindowId,
    kind: "minimize" | "close",
): WindowRecord[] {
    return kind === "close"
        ? windows.filter((window) => window.id !== id)
        : windows.map((window) =>
            window.id === id
                ? { ...window, status: "minimized" as const }
                : window
        );
}

/**
 * Window state after the address changed. The address decides the focused
 * window; a pending minimize or close completes once its destination commits.
 */
export function stateForLocation(
    state: WindowState,
    location: Location,
    action: PendingWindowAction | null,
    authenticated = true,
): WindowState {
    let windows = state.windows;
    if (
        action && action.sourceKey !== location.key &&
        action.target === locationUrl(location)
    ) {
        windows = applyWindowLeave(windows, action.id, action.kind);
    }
    const id = windowForLocation(location, authenticated);
    if (id) {
        const current: WindowRecord = { id, status: "visible", location };
        return {
            windows: [
                ...windows.filter((window) => window.id !== id),
                current,
            ],
            activeId: id,
        };
    }
    if (!authenticated) {
        return { windows: [], activeId: null };
    }
    if (location.pathname === routes.home) {
        return {
            windows: windows.map((window) => ({
                ...window,
                status: "minimized" as const,
            })),
            activeId: null,
        };
    }
    // Independent pages hide the desktop without destroying or minimizing it.
    return { windows, activeId: null };
}
