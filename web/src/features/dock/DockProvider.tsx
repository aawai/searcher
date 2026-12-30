import {
    createContext,
    type ReactNode,
    useCallback,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    DEFAULT_DOCK_LAYOUT,
    DEFAULT_DOCK_PREFERENCES,
    DOCK_SYSTEM_IDS,
    type DockBallSide,
    type DockEdge,
    type DockLayout,
    type DockPreferences,
    type DockSystemId,
    isValidDockSystemId,
    normalizeDockLayout,
    normalizeDockPreferences,
} from "@shared/dock.ts";
import type { PreferencesDto } from "@shared/contracts.ts";
import { errorMessage, useAppState } from "../../app/state.tsx";
import type { ExtendedWebApp } from "../app-library/library-types.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { deleteLocal, getLocal, setLocal } from "../../lib/local.ts";
import {
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
    writeSnapshot,
} from "../../lib/offline-snapshot.ts";

export type {
    DockBallSide,
    DockEdge,
    DockLayout,
    DockPreferences,
    DockSystemId,
    ExtendedWebApp,
};
export { DOCK_SYSTEM_IDS };

export interface DockContextValue {
    preferences: DockPreferences;
    apps: ExtendedWebApp[];
    ready: boolean;
    error: string;
    layout: DockLayout;
    setLayout: (patch: Partial<DockLayout>) => void;
    setSystemOrder: (ids: DockSystemId[]) => Promise<void>;
    setSystemVisible: (id: DockSystemId, visible: boolean) => Promise<void>;
    setAppOrder: (ids: string[]) => Promise<void>;
    setPinned: (id: string, pinned: boolean) => Promise<void>;
    refreshApps: () => Promise<void>;
    suppressed: boolean;
    setSuppressed: (value: boolean) => void;
}

const DockContext = createContext<DockContextValue | null>(null);

export function useDock(): DockContextValue {
    const ctx = useContext(DockContext);
    if (!ctx) {
        throw new Error("useDock must be used within a DockProvider");
    }
    return ctx;
}

const FOCUS_REFRESH_COOLDOWN_MS = 30_000;

function toggleInList<T>(list: readonly T[], item: T, include: boolean): T[] {
    if (include) return list.includes(item) ? [...list] : [...list, item];
    return list.filter((entry) => entry !== item);
}

export interface DockSessionProps {
    userId: string | null;
    isSessionCurrent?: () => boolean;
    authConfirmed?: boolean;
    awaitSessionConfirmed?: () => Promise<boolean>;
    loadPreferences?: (options?: {
        force?: boolean;
    }) => Promise<PreferencesDto | null>;
    updatePreferencesCache?: (prefs: PreferencesDto) => void;
    loadWebApps?: (options?: { force?: boolean }) => Promise<ExtendedWebApp[]>;
    deviceLocalOverride?: boolean;
    children: ReactNode;
}

export function DockProviderSession({
    userId,
    isSessionCurrent,
    authConfirmed = true,
    awaitSessionConfirmed,
    loadPreferences,
    updatePreferencesCache,
    loadWebApps,
    deviceLocalOverride = false,
    children,
}: DockSessionProps) {
    const ownerRef = useCommittedRef(userId);
    const authConfirmedRef = useCommittedRef(authConfirmed);
    const awaitSessionConfirmedRef = useCommittedRef(awaitSessionConfirmed);
    const deviceLocalOverrideRef = useCommittedRef(deviceLocalOverride);
    const prevDeviceLocalOverrideRef = useRef(deviceLocalOverride);
    const prevOverrideOwnerRef = useRef<string | null>(userId);
    const prefsLoadedRef = useRef(false);
    const localPrefsLoadedRef = useRef(false);
    const sessionRef = useRef(0);
    const isActive = useCallback(
        (s: number) => sessionRef.current === s && ownerRef.current === userId &&
            (isSessionCurrent?.() ?? true),
        [userId, ownerRef, isSessionCurrent],
    );

    const [preferences, setPreferences] = useState<DockPreferences>({
        ...DEFAULT_DOCK_PREFERENCES,
    });
    const [apps, setApps] = useState<ExtendedWebApp[]>([]);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState("");
    const [layout, setLayoutState] = useState<DockLayout>({
        ...DEFAULT_DOCK_LAYOUT,
    });
    const [suppressed, setSuppressed] = useState(false);

    const layoutLoadedRef = useRef(false);
    const layoutRevisionRef = useRef(0);
    const [emptyQueue] = useState(() => Promise.resolve());
    const layoutQueueRef = useRef(emptyQueue);

    const confirmedPreferencesRef = useRef<DockPreferences>({
        ...DEFAULT_DOCK_PREFERENCES,
    });
    const latestPreferencesRef = useRef<DockPreferences>(preferences);

    const mutationRevisionRef = useRef(0);
    const pendingMutationsRef = useRef(0);
    const syncQueueRef = useRef(emptyQueue);
    const refreshEpochRef = useRef(0);
    const lastRefreshAtRef = useRef(0);

    const layoutKey = `dock_layout:${userId ?? "guest"}`;
    const localPrefsKey = `dock_local_prefs:${userId ?? "guest"}`;

    const persistLocalOverridePrefs = useCallback(
        (
            prefs: DockPreferences,
            revision: number,
            currentSession: number,
            options: {
                writeSnapshotCopy: boolean;
                requireNoPending: boolean;
                confirmPromise?: Promise<boolean> | null;
            },
        ) => {
            if (!userId) return;
            const writeIfValid = () => {
                if (
                    !isActive(currentSession) ||
                    !deviceLocalOverrideRef.current ||
                    mutationRevisionRef.current !== revision ||
                    (options.requireNoPending &&
                        pendingMutationsRef.current !== 0)
                ) {
                    return;
                }
                if (options.writeSnapshotCopy) {
                    void writeSnapshot(userId, "dock-prefs", prefs);
                }
                void setLocal(localPrefsKey, prefs).catch(() => {});
            };
            const confirmPromise =
                options.confirmPromise !== undefined
                    ? options.confirmPromise
                    : authConfirmedRef.current
                      ? null
                      : (awaitSessionConfirmedRef.current?.() ??
                        Promise.resolve(false));
            if (!confirmPromise) {
                writeIfValid();
            } else {
                void confirmPromise.then((ok) => {
                    if (ok) writeIfValid();
                });
            }
        },
        [
            userId,
            localPrefsKey,
            isActive,
            deviceLocalOverrideRef,
            authConfirmedRef,
            awaitSessionConfirmedRef,
        ],
    );

    // 1. Initial layout load per session with revision guard against early setLayout
    useEffect(() => {
        const currentSession = ++sessionRef.current;
        setPreferences({ ...DEFAULT_DOCK_PREFERENCES });
        setApps([]);
        setReady(!userId);
        setError("");
        setLayoutState({ ...DEFAULT_DOCK_LAYOUT });
        setSuppressed(false);
        layoutLoadedRef.current = false;
        prefsLoadedRef.current = false;
        localPrefsLoadedRef.current = false;
        confirmedPreferencesRef.current = { ...DEFAULT_DOCK_PREFERENCES };
        latestPreferencesRef.current = { ...DEFAULT_DOCK_PREFERENCES };
        mutationRevisionRef.current = 0;
        pendingMutationsRef.current = 0;
        syncQueueRef.current = emptyQueue;
        refreshEpochRef.current = 0;
        lastRefreshAtRef.current = 0;
        const initialRevision = ++layoutRevisionRef.current;
        getLocal<unknown>(layoutKey)
            .then((saved) => {
                if (!isActive(currentSession)) return;
                if (layoutRevisionRef.current === initialRevision && saved) {
                    setLayoutState(normalizeDockLayout(saved));
                }
                layoutLoadedRef.current = true;
            })
            .catch(() => {
                if (!isActive(currentSession)) return;
                layoutLoadedRef.current = true;
                setError("读取任务栏设置失败");
            });
        return () => {
            sessionRef.current++;
        };
    }, [userId, layoutKey, emptyQueue, isActive]);
    // 2. Persist layout changes via sequential queue
    useEffect(() => {
        if (!layoutLoadedRef.current) return;
        const currentLayout = layout;
        const currentSession = sessionRef.current;
        layoutQueueRef.current = layoutQueueRef.current.then(async () => {
            if (!isActive(currentSession)) return;
            try {
                await setLocal(layoutKey, currentLayout);
            } catch {
                if (isActive(currentSession)) {
                    setError("保存任务栏设置失败");
                }
            }
        });
    }, [layout, layoutKey, isActive]);

    // 3. Refresh apps and preferences with revision and pending mutation barrier
    const runRefresh = useCallback(
        async (force: boolean): Promise<void> => {
            const currentSession = sessionRef.current;
            if (!isActive(currentSession)) return;
            if (!userId) {
                setReady(true);
                return;
            }

            const epoch = ++refreshEpochRef.current;
            const startRevision = mutationRevisionRef.current;
            const isCurrent = () =>
                isActive(currentSession) && refreshEpochRef.current === epoch;

            const confirmPromise = authConfirmedRef.current
                ? null
                : (awaitSessionConfirmedRef.current?.() ??
                  Promise.resolve(false));
            lastRefreshAtRef.current = Date.now();
            let networkAppsSettled = false;
            let serverPrefsApplied = false;
            const shouldReadLocalOverridePrefs =
                deviceLocalOverrideRef.current && !localPrefsLoadedRef.current;
            const shouldReadCachedPrefs =
                !force || shouldReadLocalOverridePrefs;
            const readLocalPrefs =
                async (): Promise<DockPreferences | null> => {
                    if (deviceLocalOverrideRef.current) {
                        const [localSaved, snapshotSaved] = await Promise.all([
                            getLocal<unknown>(localPrefsKey).catch(
                                () => undefined,
                            ),
                            readSnapshot<DockPreferences>(userId, "dock-prefs"),
                        ]);
                        if (
                            localSaved &&
                            typeof localSaved === "object" &&
                            !Array.isArray(localSaved)
                        ) {
                            return normalizeDockPreferences(localSaved);
                        }
                        if (snapshotSaved) {
                            const normalized =
                                normalizeDockPreferences(snapshotSaved);
                            persistLocalOverridePrefs(
                                normalized,
                                startRevision,
                                currentSession,
                                {
                                    writeSnapshotCopy: false,
                                    requireNoPending: true,
                                    confirmPromise,
                                },
                            );
                            return normalized;
                        }
                        return null;
                    }
                    const snapshotSaved = await readSnapshot<DockPreferences>(
                        userId,
                        "dock-prefs",
                    );
                    return snapshotSaved
                        ? normalizeDockPreferences(snapshotSaved)
                        : null;
                };
            const applyCachedPrefs = (
                cached: DockPreferences | null,
            ): boolean => {
                if (
                    !isCurrent() ||
                    serverPrefsApplied ||
                    mutationRevisionRef.current !== startRevision ||
                    pendingMutationsRef.current !== 0
                ) {
                    return false;
                }
                if (deviceLocalOverrideRef.current) {
                    localPrefsLoadedRef.current = true;
                }
                if (!cached) return false;
                confirmedPreferencesRef.current = cached;
                latestPreferencesRef.current = cached;
                prefsLoadedRef.current = true;
                setPreferences(cached);
                return true;
            };
            const hydrateLocalOverridePrefs = async (): Promise<void> => {
                if (
                    !deviceLocalOverrideRef.current ||
                    localPrefsLoadedRef.current
                ) {
                    return;
                }
                const cachedPrefs = shouldReadLocalOverridePrefs
                    ? await cachedPrefsPromise
                    : await readLocalPrefs();
                if (!isCurrent()) return;
                applyCachedPrefs(cachedPrefs);
            };
            const cachedAppsPromise = !force
                ? readSnapshot<{ apps: ExtendedWebApp[] }>(
                      userId,
                      OFFLINE_SNAPSHOT_KEYS.WEBAPPS,
                  )
                : Promise.resolve(null);
            const cachedPrefsPromise = shouldReadCachedPrefs
                ? readLocalPrefs()
                : Promise.resolve(null);
            if (!force) {
                void Promise.all([cachedAppsPromise, cachedPrefsPromise]).then(
                    ([cachedApps, cachedPrefs]) => {
                        if (!isCurrent()) return;
                        const appliedPrefs = applyCachedPrefs(cachedPrefs);
                        if (
                            !networkAppsSettled &&
                            cachedApps &&
                            Array.isArray(cachedApps.apps)
                        ) {
                            setApps(cachedApps.apps);
                            if (
                                appliedPrefs ||
                                deviceLocalOverrideRef.current
                            ) {
                                setReady(true);
                            }
                        }
                    },
                );
            }
            try {
                const [prefs, webappsList] = await Promise.all([
                    loadPreferences
                        ? loadPreferences({ force })
                        : api<PreferencesDto>("/api/preferences"),
                    loadWebApps
                        ? loadWebApps({ force })
                        : api<ExtendedWebApp[]>("/api/webapps"),
                ]);
                networkAppsSettled = true;
                if (!isCurrent()) return;

                // Only apply server dock preferences if no mutations occurred while or before GET was in flight
                // and device-local appearance/layout override is disabled.
                if (
                    !deviceLocalOverrideRef.current &&
                    mutationRevisionRef.current === startRevision &&
                    pendingMutationsRef.current === 0 &&
                    prefs?.dock
                ) {
                    serverPrefsApplied = true;
                    prefsLoadedRef.current = true;
                    const normalized = normalizeDockPreferences(prefs.dock);
                    confirmedPreferencesRef.current = normalized;
                    latestPreferencesRef.current = normalized;
                    setPreferences(normalized);
                    if (!confirmPromise) {
                        void writeSnapshot(userId, "dock-prefs", normalized);
                    } else {
                        void confirmPromise.then((ok) => {
                            if (
                                ok &&
                                isCurrent() &&
                                !deviceLocalOverrideRef.current &&
                                mutationRevisionRef.current === startRevision &&
                                pendingMutationsRef.current === 0
                            ) {
                                void writeSnapshot(
                                    userId,
                                    "dock-prefs",
                                    normalized,
                                );
                            }
                        });
                    }
                } else {
                    await hydrateLocalOverridePrefs();
                    if (!isCurrent()) return;
                }
                if (Array.isArray(webappsList)) setApps(webappsList);
                setError("");
            } catch (err) {
                networkAppsSettled = true;
                if (!isCurrent()) return;
                if (!(err instanceof ApiError)) {
                    const shouldFallbackPrefs =
                        !prefsLoadedRef.current ||
                        (deviceLocalOverrideRef.current &&
                            !localPrefsLoadedRef.current);
                    const [cachedApps, cachedPrefs] = await Promise.all([
                        !force
                            ? cachedAppsPromise
                            : readSnapshot<{ apps: ExtendedWebApp[] }>(
                                  userId,
                                  OFFLINE_SNAPSHOT_KEYS.WEBAPPS,
                              ),
                        shouldFallbackPrefs
                            ? shouldReadCachedPrefs &&
                              (!deviceLocalOverrideRef.current ||
                                  shouldReadLocalOverridePrefs)
                                ? cachedPrefsPromise
                                : readLocalPrefs()
                            : Promise.resolve(null),
                    ]);
                    if (!isCurrent()) return;
                    if (cachedApps && Array.isArray(cachedApps.apps)) {
                        setApps(cachedApps.apps);
                    }
                    if (shouldFallbackPrefs) {
                        applyCachedPrefs(cachedPrefs);
                    }
                } else {
                    await hydrateLocalOverridePrefs();
                    if (!isCurrent()) return;
                }
                setError(errorMessage(err));
            } finally {
                if (isCurrent()) setReady(true);
            }
        },
        [
            userId,
            localPrefsKey,
            loadPreferences,
            loadWebApps,
            isActive,
            authConfirmedRef,
            awaitSessionConfirmedRef,
            deviceLocalOverrideRef,
            persistLocalOverridePrefs,
        ],
    );

    const refreshApps = useCallback(
        (): Promise<void> => runRefresh(true),
        [runRefresh],
    );

    // 4. Initial load of preferences and webapps (reuses shared in-flight/cached requests)
    useEffect(() => {
        void runRefresh(false);
    }, [runRefresh]);

    // 5. Window focus triggers refresh with 30s minimum cooldown
    useEffect(() => {
        const onFocus = () => {
            if (!userId || ownerRef.current !== userId) return;
            if (
                Date.now() - lastRefreshAtRef.current <
                FOCUS_REFRESH_COOLDOWN_MS
            ) {
                return;
            }
            void runRefresh(true);
        };
        globalThis.addEventListener("focus", onFocus);
        return () => {
            globalThis.removeEventListener("focus", onFocus);
        };
    }, [userId, runRefresh, ownerRef]);

    // 5.5 Sync local override storage when toggling device-local override for the same user
    useEffect(() => {
        const wasLocal = prevDeviceLocalOverrideRef.current;
        const prevUser = prevOverrideOwnerRef.current;
        prevDeviceLocalOverrideRef.current = deviceLocalOverride;
        prevOverrideOwnerRef.current = userId;
        if (!userId || prevUser !== userId) return;

        if (wasLocal && !deviceLocalOverride) {
            localPrefsLoadedRef.current = false;
            void deleteLocal(localPrefsKey).catch(() => {});
            void runRefresh(true);
        } else if (!wasLocal && deviceLocalOverride) {
            if (prefsLoadedRef.current || mutationRevisionRef.current > 0) {
                const snapshot = latestPreferencesRef.current;
                const startRevision = mutationRevisionRef.current;
                const currentSession = sessionRef.current;
                localPrefsLoadedRef.current = true;
                persistLocalOverridePrefs(
                    snapshot,
                    startRevision,
                    currentSession,
                    {
                        writeSnapshotCopy: true,
                        requireNoPending: false,
                    },
                );
            }
        }
    }, [
        deviceLocalOverride,
        userId,
        localPrefsKey,
        runRefresh,
        persistLocalOverridePrefs,
    ]);

    // 6. Sequential preferences mutations with barrier, synchronous ref chaining and rollback
    const mutatePreferences = useCallback(
        async (
            updater: (prev: DockPreferences) => DockPreferences,
        ): Promise<void> => {
            if (!isActive(sessionRef.current)) return;
            if (!userId) {
                const next = updater(latestPreferencesRef.current);
                latestPreferencesRef.current = next;
                setPreferences(next);
                return;
            }

            if (deviceLocalOverrideRef.current) {
                const revision = ++mutationRevisionRef.current;
                localPrefsLoadedRef.current = true;
                prefsLoadedRef.current = true;
                const next = updater(latestPreferencesRef.current);
                latestPreferencesRef.current = next;
                confirmedPreferencesRef.current = next;
                setPreferences(next);
                setError("");
                persistLocalOverridePrefs(next, revision, sessionRef.current, {
                    writeSnapshotCopy: true,
                    requireNoPending: false,
                });
                return;
            }

            const revision = ++mutationRevisionRef.current;
            pendingMutationsRef.current++;
            const prev = latestPreferencesRef.current;
            const next = updater(prev);
            // Synchronously update latestPreferencesRef so consecutive synchronous calls chain accurately
            latestPreferencesRef.current = next;
            setPreferences(next);
            setError("");

            const currentSession = sessionRef.current;
            const confirmPromise = authConfirmedRef.current
                ? null
                : (awaitSessionConfirmedRef.current?.() ??
                  Promise.resolve(false));
            const task = async () => {
                if (!isActive(currentSession)) return;
                try {
                    const res = await api<PreferencesDto>(
                        "/api/preferences",
                        json("PATCH", {
                            dock: next,
                        }),
                    );
                    if (!isActive(currentSession)) return;
                    if (res) {
                        updatePreferencesCache?.(res);
                    }
                    if (res?.dock && !deviceLocalOverrideRef.current) {
                        prefsLoadedRef.current = true;
                        const normalized = normalizeDockPreferences(res.dock);
                        confirmedPreferencesRef.current = normalized;
                        if (!confirmPromise) {
                            void writeSnapshot(
                                userId,
                                "dock-prefs",
                                normalized,
                            );
                        } else {
                            void confirmPromise.then((ok) => {
                                if (
                                    ok &&
                                    isActive(currentSession) &&
                                    !deviceLocalOverrideRef.current
                                ) {
                                    void writeSnapshot(
                                        userId,
                                        "dock-prefs",
                                        normalized,
                                    );
                                }
                            });
                        }
                        if (mutationRevisionRef.current === revision) {
                            latestPreferencesRef.current = normalized;
                            setPreferences(normalized);
                        }
                    }
                } catch (err) {
                    if (!isActive(currentSession)) return;
                    if (!deviceLocalOverrideRef.current) {
                        setError(errorMessage(err));
                        if (mutationRevisionRef.current === revision) {
                            latestPreferencesRef.current =
                                confirmedPreferencesRef.current;
                            setPreferences(confirmedPreferencesRef.current);
                        }
                    }
                } finally {
                    if (isActive(currentSession)) {
                        pendingMutationsRef.current--;
                    }
                }
            };

            syncQueueRef.current = syncQueueRef.current.then(task, task);
            await syncQueueRef.current;
        },
        [
            userId,
            updatePreferencesCache,
            persistLocalOverridePrefs,
            isActive,
            authConfirmedRef,
            awaitSessionConfirmedRef,
            deviceLocalOverrideRef,
        ],
    );

    const setPinned = useCallback(
        (id: string, pinned: boolean) =>
            mutatePreferences((prev) => ({
                ...prev,
                appIds: toggleInList(prev.appIds, id, pinned),
            })),
        [mutatePreferences],
    );

    const setSystemOrder = useCallback(
        async (ids: DockSystemId[]) => {
            if (
                !Array.isArray(ids) ||
                ids.length !== DOCK_SYSTEM_IDS.length ||
                new Set(ids).size !== DOCK_SYSTEM_IDS.length ||
                !ids.every(isValidDockSystemId)
            ) {
                setError("系统入口顺序无效");
                return;
            }
            await mutatePreferences((prev) => ({
                ...prev,
                systemOrder: [...ids],
            }));
        },
        [mutatePreferences],
    );

    const setSystemVisible = useCallback(
        async (id: DockSystemId, visible: boolean) => {
            if (!isValidDockSystemId(id)) {
                setError("系统入口无效");
                return;
            }
            await mutatePreferences((prev) => ({
                ...prev,
                hiddenSystemIds: toggleInList(
                    prev.hiddenSystemIds,
                    id,
                    !visible,
                ),
            }));
        },
        [mutatePreferences],
    );

    const setAppOrder = useCallback(
        async (ids: string[]) => {
            if (!Array.isArray(ids)) {
                setError("应用顺序无效");
                return;
            }
            const validIds = Array.from(
                new Set(
                    ids.filter(
                        (id) => typeof id === "string" && id.trim().length > 0,
                    ),
                ),
            );
            await mutatePreferences((prev) => ({
                ...prev,
                appIds: validIds,
            }));
        },
        [mutatePreferences],
    );

    const setLayout = useCallback((patch: Partial<DockLayout>) => {
        layoutRevisionRef.current++;
        layoutLoadedRef.current = true;
        setLayoutState((prev) => normalizeDockLayout({ ...prev, ...patch }));
    }, []);

    const value = useMemo<DockContextValue>(
        () => ({
            preferences,
            apps,
            ready,
            error,
            layout,
            setLayout,
            setSystemOrder,
            setSystemVisible,
            setAppOrder,
            setPinned,
            refreshApps,
            suppressed,
            setSuppressed,
        }),
        [
            preferences,
            apps,
            ready,
            error,
            layout,
            setLayout,
            setSystemOrder,
            setSystemVisible,
            setAppOrder,
            setPinned,
            refreshApps,
            suppressed,
            setSuppressed,
        ],
    );

    return (
        <DockContext.Provider value={value}>{children}</DockContext.Provider>
    );
}

export interface DockProviderProps {
    children: ReactNode;
}

export function DockProvider({ children }: DockProviderProps) {
    const {
        user,
        authSession,
        authConfirmed,
        awaitSessionConfirmed,
        loadPreferences,
        updatePreferencesCache,
        loadWebApps,
        deviceLocalAppearanceOverride,
    } = useAppState();
    return (
        <DockProviderSession
            userId={user?.id ?? null}
            isSessionCurrent={authSession.isPreferenceSessionCurrent}
            authConfirmed={authConfirmed}
            awaitSessionConfirmed={awaitSessionConfirmed}
            loadPreferences={loadPreferences}
            updatePreferencesCache={updatePreferencesCache}
            loadWebApps={loadWebApps}
            deviceLocalOverride={deviceLocalAppearanceOverride}
        >
            {children}
        </DockProviderSession>
    );
}
