import {
    type Dispatch,
    type SetStateAction,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import type { ExtendedWebApp, WebAppGroup } from "./library-types.ts";
import { buildWebAppIconUrl } from "@shared/webapp-icon-presentation.ts";
import { errorMessage } from "../../app/state.tsx";
import { api } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    createLibraryActions,
    type LibraryActions,
} from "./library-actions.ts";

export type AppsStatus = "loading" | "ready" | "offline" | "error";

export interface AppLibraryController {
    actions: LibraryActions;
    /** Last failed folder or move operation; cleared by the next action. */
    actionError: string;
    dismissActionError: () => void;
    /** Persisting an arrangement failed; local state follows the server again. */
    layoutError: string;
    dismissLayoutError: () => void;
    iconProgress: string;
    iconBusy: boolean;
    backfillIcons: () => void;
}

function needsWebsiteIcon(app: ExtendedWebApp): boolean {
    return (
        app.iconSource === "default" ||
        (!app.iconAssetId && (!app.iconSource || app.iconSource === "website"))
    );
}

/** Fetches website icons for apps that still show the generic glyph. */
function useIconBackfill(
    apps: ExtendedWebApp[],
    status: AppsStatus,
    setApps: Dispatch<SetStateAction<ExtendedWebApp[]>>,
) {
    const [progress, setProgress] = useState("");
    const [busy, setBusy] = useState(false);
    const source = useCommittedRef({ apps, status });
    const queue = useRef({
        mounted: false,
        running: false,
        attempted: new Set<string>(),
        controller: null as AbortController | null,
    });

    const run = useCallback(async () => {
        const state = queue.current;
        if (
            !state.mounted ||
            state.running ||
            source.current.status !== "ready"
        ) {
            return;
        }
        state.running = true;
        setBusy(true);
        let completed = 0;
        let failed = 0;
        try {
            while (state.mounted && source.current.status === "ready") {
                const candidate = source.current.apps.find(
                    (app) =>
                        !state.attempted.has(app.id) && needsWebsiteIcon(app),
                );
                if (!candidate) break;
                state.attempted.add(candidate.id);
                const controller = new AbortController();
                state.controller = controller;
                setProgress(`补全图标：${candidate.name}`);
                try {
                    const updated = await api<ExtendedWebApp>(
                        `/api/webapps/${candidate.id}/fetch-icon`,
                        { method: "POST", signal: controller.signal },
                    );
                    if (!state.mounted || controller.signal.aborted) {
                        state.attempted.delete(candidate.id);
                        break;
                    }
                    setApps((current) =>
                        current.map((app) =>
                            app.id === updated.id &&
                            app.url === candidate.url &&
                            app.iconAssetId === candidate.iconAssetId &&
                            app.iconSource === candidate.iconSource
                                ? {
                                      ...app,
                                      iconAssetId: updated.iconAssetId,
                                      iconSource: updated.iconSource,
                                      iconPresentation:
                                          updated.iconPresentation,
                                      iconUrl: updated.iconAssetId
                                          ? buildWebAppIconUrl(
                                                updated.iconAssetId,
                                            )
                                          : null,
                                  }
                                : app,
                        ),
                    );
                    completed++;
                } catch {
                    if (!state.mounted || controller.signal.aborted) {
                        state.attempted.delete(candidate.id);
                        break;
                    }
                    failed++;
                }
            }
        } finally {
            state.running = false;
            state.controller = null;
            if (state.mounted) {
                setBusy(false);
                setProgress(
                    failed > 0
                        ? `已补全 ${completed} 个，失败 ${failed} 个`
                        : completed > 0
                          ? `已补全 ${completed} 个图标`
                          : "",
                );
                if (
                    source.current.status === "ready" &&
                    source.current.apps.some(
                        (app) =>
                            !state.attempted.has(app.id) &&
                            needsWebsiteIcon(app),
                    )
                )
                    void run();
            }
        }
    }, [setApps, source]);

    useEffect(() => {
        const state = queue.current;
        state.mounted = true;
        return () => {
            state.mounted = false;
            state.controller?.abort();
        };
    }, []);
    useEffect(() => {
        void run();
    }, [apps, status, run]);

    return {
        progress,
        busy,
        retry: useCallback(() => {
            queue.current.attempted.clear();
            void run();
        }, [run]),
    };
}

/**
 * Wires the library's folder CRUD, moves and order writes to React state and
 * owns the icon backfill queue. `persist` is the layout persistence owner
 * (`useAppsLayoutPersistence`); `onFolderDeleted` lets the UI close the folder.
 */
export function useAppLibraryActions({
    apps,
    groups,
    status,
    setApps,
    setGroups,
    persist,
    layoutError,
    dismissLayoutError,
    onFolderDeleted,
}: {
    apps: ExtendedWebApp[];
    groups: WebAppGroup[];
    status: AppsStatus;
    setApps: Dispatch<SetStateAction<ExtendedWebApp[]>>;
    setGroups: Dispatch<SetStateAction<WebAppGroup[]>>;
    persist: (path: string, init: RequestInit) => Promise<void>;
    layoutError: string;
    dismissLayoutError: () => void;
    onFolderDeleted?: (groupId: string) => void;
}): AppLibraryController {
    const [actionError, setActionError] = useState("");
    const latest = useCommittedRef({ apps, groups, persist, onFolderDeleted });
    const actions = useMemo(
        () =>
            createLibraryActions({
                getApps: () => latest.current.apps,
                getGroups: () => latest.current.groups,
                setApps,
                setGroups,
                persist: (path, init) => latest.current.persist(path, init),
                request: api,
                clearError: () => setActionError(""),
                reportError: (cause) => setActionError(errorMessage(cause)),
                onFolderDeleted: (id) => latest.current.onFolderDeleted?.(id),
            }),
        [setApps, setGroups, latest],
    );
    const icons = useIconBackfill(apps, status, setApps);
    return {
        actions,
        actionError,
        dismissActionError: () => setActionError(""),
        layoutError,
        dismissLayoutError,
        iconProgress: icons.progress,
        iconBusy: icons.busy,
        backfillIcons: icons.retry,
    };
}
