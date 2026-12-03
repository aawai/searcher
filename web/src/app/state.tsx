import {
    type AccentPreference,
    type DarkWallpaperMode,
    DEFAULT_ACCENT,
    DEFAULT_DARK_WALLPAPER_MODE,
    DEFAULT_GLASS_INTENSITY,
    DEFAULT_GUEST_ACCENT,
    DEFAULT_TAB_ICON,
    DEFAULT_THEME,
    type GlassIntensity,
    normalizeAccent,
    normalizeDarkWallpaperMode,
    type PreferencesDto,
    type TabIcon,
    type ThemeId,
    type UserDto,
} from "@shared/contracts.ts";
import type { EngineId } from "@shared/engines.ts";
import {
    normalizeWallpaperPresentations,
    type WallpaperPresentation,
} from "@shared/wallpaper-presentation.ts";
import {
    type BotanicalSpecies,
    normalizeBotanicalSpecies,
    parseBotanicalSceneSource,
    parseWallpaperSource,
    type WallpaperComposition,
} from "@shared/wallpaper.ts";
import {
    createContext,
    type ReactNode,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
} from "react";
import {
    cleanupLegacyNoteDrafts,
    hasUnsyncedDocumentDrafts,
} from "../features/documents/local-drafts.ts";
import {
    createDocumentEventSubscriptions,
    type DocumentEventSubscriptions,
    scheduleIdleConnect,
} from "../features/documents/document-event-subscriptions.ts";
import type { ExtendedWebApp } from "../features/app-library/library-types.ts";
import {
    applyWallpaperAccent,
    useWallpaperAccent,
} from "../components/wallpaper/wallpaper-accent-source.ts";
import {
    type EffectiveWallpaper,
    resolveEffectiveWallpaper,
} from "../components/wallpaper/wallpaper-choices.ts";
import { type ColorScheme, resolveTheme } from "../design-system/theme.ts";
import type {
    MastheadBands,
    MastheadBandTone,
} from "../design-system/wallpaper-accent.ts";
import { api, ApiError, json } from "../lib/api.ts";
import { deleteLocal, getLocal, setLocal } from "../lib/local.ts";
import {
    clearAllSnapshots,
    clearUserSnapshots,
} from "../lib/offline-snapshot.ts";
import {
    applyStyleAttributes,
    applyTabIcon,
    applyTheme,
    firstFrameStorage,
    normalizeFirstFrame,
    readFirstFrame,
    readFirstFrameOwner,
    writeFirstFrame,
    writeFirstFrameOwner,
} from "./appearance-first-frame.ts";
import {
    type AppearanceOwnerStore,
    type AppearanceSyncQueue,
    createAppearanceOwnerStore,
    queueAppearanceSync,
} from "./appearance-sync.ts";

export type Appearance = {
    theme: ThemeId;
    /** 跟随壁纸取色（`wallpaper`）或手选的预设覆盖。 */
    accent: AccentPreference;
    shape: "rounded" | "pill";
    glassIntensity: GlassIntensity;
    /** 浏览器标签图标；安装图标不随此项变化。 */
    tabIcon: TabIcon;
    engine: EngineId;
    target: "current" | "new_tab";
    wallpaper: string;
    darkWallpaperMode: DarkWallpaperMode;
    darkWallpaper: string;
    botanicalScene: BotanicalSpecies | null;
    wallpaperPresentations: Record<string, WallpaperPresentation>;
    showAppLabels: boolean;
    /** 登录用户的跨设备偏好：首页是否显示应用库。 */
    showHomeApps: boolean;
    /** 登录用户的跨设备偏好：首页应用网格是否绘制底板。 */
    showHomeAppPlate: boolean;
    /** 首页“静”状态：搜索框上方的日期、时间与登录用户的“继续”行。 */
    showHomeDate: boolean;
    showHomeTime: boolean;
    showHomeContinue: boolean;
    /** 窄屏默认收起刊头。 */
    homeMastheadCollapsed: boolean;
};

const initial: Appearance = {
    theme: DEFAULT_THEME,
    accent: DEFAULT_ACCENT,
    shape: "rounded",
    glassIntensity: DEFAULT_GLASS_INTENSITY,
    tabIcon: DEFAULT_TAB_ICON,
    engine: "bing",
    target: "current",
    wallpaper: "",
    darkWallpaperMode: DEFAULT_DARK_WALLPAPER_MODE,
    darkWallpaper: "",
    botanicalScene: null,
    wallpaperPresentations: {},
    showAppLabels: true,
    showHomeApps: false,
    showHomeAppPlate: true,
    showHomeDate: true,
    showHomeTime: false,
    showHomeContinue: true,
    homeMastheadCollapsed: true,
};

function normalizeImageDataOrUrl(raw: unknown): string {
    const source = typeof raw === "string" ? raw : "";
    if (!source) return "";
    if (source.startsWith("data:")) {
        const comma = source.indexOf(",");
        const encodedLength = source.length - comma - 1;
        const padding = source.endsWith("==")
            ? 2
            : source.endsWith("=")
            ? 1
            : 0;
        if (
            /^data:image\/(png|jpeg|webp|avif);base64,/.test(source) &&
            encodedLength % 4 === 0 &&
            encodedLength / 4 * 3 - padding <= 5 * 1024 * 1024
        ) {
            return source;
        }
        return "";
    }
    return parseWallpaperSource(source)?.value ?? "";
}

export const DEFAULT_GUEST_BOTANICAL_SCENE: BotanicalSpecies = "plum";

function defaultAppearanceFor(userId: string | null): Appearance {
    if (userId === null) {
        return {
            ...initial,
            accent: DEFAULT_GUEST_ACCENT,
            botanicalScene: DEFAULT_GUEST_BOTANICAL_SCENE,
        };
    }
    return initial;
}

/** 旧设备缓存和旧 API 响应缺少字段时，仍生成有效的背景参数。 */
export function normalizeAppearance(
    raw: unknown,
    options?: { guest?: boolean },
): Appearance {
    const saved = raw && typeof raw === "object" && !Array.isArray(raw)
        ? raw as Record<string, unknown>
        : {};
    const defaults = defaultAppearanceFor(options?.guest ? null : "account");
    const result = {
        ...defaults,
        ...normalizeFirstFrame(saved, defaults.accent),
    };
    if (
        saved.engine === "bing" || saved.engine === "google" ||
        saved.engine === "baidu" || saved.engine === "duckduckgo"
    ) result.engine = saved.engine;
    if (saved.target === "current" || saved.target === "new_tab") {
        result.target = saved.target;
    }
    result.botanicalScene = saved.botanicalScene === null
        ? null
        : (normalizeBotanicalSpecies(saved.botanicalScene) ??
            defaults.botanicalScene);
    const source = typeof saved.wallpaper === "string" ? saved.wallpaper : "";
    const legacyScene = !source.startsWith("data:")
        ? parseBotanicalSceneSource(source)
        : null;
    if (legacyScene) {
        if (saved.botanicalScene === undefined) {
            result.botanicalScene = legacyScene;
        } else {
            result.botanicalScene ??= legacyScene;
        }
    } else {
        result.wallpaper = normalizeImageDataOrUrl(source);
    }
    result.darkWallpaperMode = normalizeDarkWallpaperMode(
        saved.darkWallpaperMode,
    );
    result.darkWallpaper = normalizeImageDataOrUrl(saved.darkWallpaper);
    result.wallpaperPresentations = normalizeWallpaperPresentations(
        saved.wallpaperPresentations,
        {
            currentSource: result.wallpaper,
            additionalSources: [result.darkWallpaper],
            legacy: saved,
            legacyCompositions: saved.wallpaperCompositions as
                | Record<string, WallpaperComposition>
                | undefined,
        },
    );
    if (typeof saved.showAppLabels === "boolean") {
        result.showAppLabels = saved.showAppLabels;
    }
    for (
        const key of [
            "showHomeApps",
            "showHomeAppPlate",
            "showHomeDate",
            "showHomeTime",
            "showHomeContinue",
            "homeMastheadCollapsed",
        ] as const
    ) {
        const value = saved[key];
        if (typeof value === "boolean") result[key] = value;
    }
    return result;
}
type AuthSession = {
    userId: string | null;
    isCurrent: () => boolean;
    documentEvents: DocumentEventSubscriptions;
};

type SearchContinuation = {
    query: string;
    focused: boolean;
    selectionStart: number | null;
    selectionEnd: number | null;
};

type State = {
    user: UserDto | null;
    authSession: AuthSession;
    searchContinuation: { current: SearchContinuation | null };
    ready: boolean;
    syncFailed: boolean;
    connectionError: boolean;
    retryConnection: () => Promise<void>;
    appearance: Appearance;
    resolvedScheme: ColorScheme;
    effectiveWallpaper: EffectiveWallpaper;
    wallpaperMastheadBands: MastheadBands | null;
    wallpaperLightness: number | null;
    wallpaperTopBand: MastheadBandTone | null;
    setAppearance: (
        next: Partial<Appearance>,
        options?: { sync?: boolean },
    ) => Promise<void>;
    settleAppearanceSync: () => Promise<void>;
    login: (user: UserDto) => void;
    updateProfile: (user: UserDto) => void;
    /** 登出：有未同步草稿时返回 false 并由调用方弹确认（V-003）。 */
    logout: (options?: { force?: boolean }) => Promise<boolean>;
    /** Session-scoped deduplicated /api/preferences loader. */
    loadPreferences: (
        options?: { force?: boolean },
    ) => Promise<PreferencesDto | null>;
    updatePreferencesCache: (prefs: PreferencesDto) => void;
    /** Session-scoped deduplicated /api/webapps loader. */
    loadWebApps: (options?: { force?: boolean }) => Promise<ExtendedWebApp[]>;
    updateWebAppsCache: (apps: ExtendedWebApp[]) => void;
};
const Context = createContext<State | null>(null);

export function useOptionalAppState(): State | null {
    return useContext(Context);
}

export function useAppState() {
    const state = useContext(Context);
    if (!state) throw new Error("AppState required");
    return state;
}

export function AppState({ children }: { children: ReactNode }) {
    const [firstFrame] = useState(firstFrameStorage);
    const [user, setUser] = useState<UserDto | null>(null);
    const [authReady, setAuthReady] = useState(false);
    const [ready, setReady] = useState(false);
    // Same snapshot the <head> boot script painted, so React does not repaint.
    const [appearance, setValue] = useState<Appearance>(() => {
        const owner = readFirstFrameOwner(firstFrame);
        return {
            ...defaultAppearanceFor(owner),
            ...readFirstFrame(firstFrame, owner),
        };
    });
    const [syncFailed, setSyncFailed] = useState(false);
    const [authConnectionError, setAuthConnectionError] = useState(false);
    const userRef = useRef<UserDto | null>(null);
    const searchContinuation = useRef<SearchContinuation | null>(null);
    const storeRef = useRef<AppearanceOwnerStore<Appearance> | null>(null);
    const getOrCreateStore = useCallback((userId: string | null) => {
        if (
            storeRef.current &&
            storeRef.current.isAlive() &&
            storeRef.current.userId === userId
        ) {
            return storeRef.current;
        }
        storeRef.current?.dispose();
        const store = createAppearanceOwnerStore<Appearance>({
            userId,
            initial: {
                ...defaultAppearanceFor(userId),
                ...readFirstFrame(firstFrame, userId),
            },
            normalize: (raw) =>
                normalizeAppearance(raw, { guest: userId === null }),
            readLocal: getLocal,
            writeLocal: setLocal,
            onChange: (value) => {
                setValue(value);
                writeFirstFrame(firstFrame, userId, value);
            },
            onHydrated: () => setReady(true),
        });
        storeRef.current = store;
        return store;
    }, [firstFrame]);
    const sessionRef = useRef<AuthSession | null>(null);
    if (sessionRef.current === null) {
        const session: AuthSession = {
            userId: null,
            isCurrent: () => sessionRef.current === session,
            documentEvents: createDocumentEventSubscriptions(undefined, {
                scheduleConnect: scheduleIdleConnect,
            }),
        };
        sessionRef.current = session;
    }
    const preferencesCacheRef = useRef<{
        ownerId: string | null;
        data: PreferencesDto | null;
        inFlight: Promise<PreferencesDto> | null;
    }>({ ownerId: null, data: null, inFlight: null });
    const webAppsCacheRef = useRef<{
        ownerId: string | null;
        data: ExtendedWebApp[] | null;
        inFlight: Promise<ExtendedWebApp[]> | null;
    }>({ ownerId: null, data: null, inFlight: null });

    const loadPreferences = useCallback(
        (options?: { force?: boolean }): Promise<PreferencesDto | null> => {
            const ownerId = userRef.current?.id ?? null;
            if (!ownerId) return Promise.resolve(null);
            const cache = preferencesCacheRef.current;
            if (cache.ownerId !== ownerId) {
                cache.ownerId = ownerId;
                cache.data = null;
                cache.inFlight = null;
            }
            if (!options?.force) {
                if (cache.data !== null) return Promise.resolve(cache.data);
                if (cache.inFlight !== null) return cache.inFlight;
            }
            const req = api<PreferencesDto>("/api/preferences").then(
                (prefs) => {
                    if (
                        preferencesCacheRef.current.ownerId === ownerId &&
                        preferencesCacheRef.current.inFlight === req
                    ) {
                        preferencesCacheRef.current.data = prefs;
                        preferencesCacheRef.current.inFlight = null;
                    }
                    return prefs;
                },
                (err) => {
                    if (
                        preferencesCacheRef.current.ownerId === ownerId &&
                        preferencesCacheRef.current.inFlight === req
                    ) {
                        preferencesCacheRef.current.inFlight = null;
                    }
                    throw err;
                },
            );
            cache.inFlight = req;
            return req;
        },
        [],
    );

    const updatePreferencesCache = useCallback((prefs: PreferencesDto) => {
        const ownerId = userRef.current?.id ?? null;
        if (!ownerId) return;
        const cache = preferencesCacheRef.current;
        cache.ownerId = ownerId;
        cache.data = prefs;
    }, []);

    const loadWebApps = useCallback(
        (options?: { force?: boolean }): Promise<ExtendedWebApp[]> => {
            const ownerId = userRef.current?.id ?? null;
            if (!ownerId) return Promise.resolve([]);
            const cache = webAppsCacheRef.current;
            if (cache.ownerId !== ownerId) {
                cache.ownerId = ownerId;
                cache.data = null;
                cache.inFlight = null;
            }
            if (!options?.force) {
                if (cache.data !== null) return Promise.resolve(cache.data);
                if (cache.inFlight !== null) return cache.inFlight;
            }
            const req = api<ExtendedWebApp[]>("/api/webapps").then(
                (apps) => {
                    if (
                        webAppsCacheRef.current.ownerId === ownerId &&
                        webAppsCacheRef.current.inFlight === req
                    ) {
                        webAppsCacheRef.current.data = apps;
                        webAppsCacheRef.current.inFlight = null;
                    }
                    return apps;
                },
                (err) => {
                    if (
                        webAppsCacheRef.current.ownerId === ownerId &&
                        webAppsCacheRef.current.inFlight === req
                    ) {
                        webAppsCacheRef.current.inFlight = null;
                    }
                    throw err;
                },
            );
            cache.inFlight = req;
            return req;
        },
        [],
    );

    const updateWebAppsCache = useCallback((apps: ExtendedWebApp[]) => {
        const ownerId = userRef.current?.id ?? null;
        if (!ownerId) return;
        const cache = webAppsCacheRef.current;
        cache.ownerId = ownerId;
        cache.data = apps;
    }, []);

    // Object identity is the auth epoch, renewed even when the same account logs in again.
    const updateUser = useCallback(
        (next: UserDto | null, renew = false, preserveSearch = false) => {
            const previousUserId = userRef.current?.id ?? null;
            const nextUserId = next?.id ?? null;
            if (previousUserId && previousUserId !== nextUserId) {
                void clearUserSnapshots(previousUserId);
            }
            if (previousUserId !== nextUserId) {
                setValue(getOrCreateStore(nextUserId).current());
            }
            if (renew || previousUserId !== nextUserId) {
                if (!preserveSearch) searchContinuation.current = null;
                preferencesCacheRef.current = {
                    ownerId: next?.id ?? null,
                    data: null,
                    inFlight: null,
                };
                webAppsCacheRef.current = {
                    ownerId: next?.id ?? null,
                    data: null,
                    inFlight: null,
                };
                sessionRef.current!.documentEvents.dispose();
                const session: AuthSession = {
                    userId: next?.id ?? null,
                    isCurrent: () => sessionRef.current === session,
                    documentEvents: createDocumentEventSubscriptions(
                        undefined,
                        { scheduleConnect: scheduleIdleConnect },
                    ),
                };
                sessionRef.current = session;
            }
            userRef.current = next;
            setUser(next);
        },
        [getOrCreateStore],
    );
    useEffect(() => {
        void cleanupLegacyNoteDrafts().catch(() => undefined);
        return () => sessionRef.current!.documentEvents.dispose();
    }, []);
    const sync = useRef<AppearanceSyncQueue>({
        owner: null,
        tail: Promise.resolve(),
        pending: {},
        reconciled: {},
    });
    // Per-owner revisions live inside storeRef.current.
    useEffect(() => {
        // 旧缓存未关联用户，不能作为匿名或账号偏好继续使用。
        try {
            localStorage.removeItem("visitor_appearance");
        } catch {
            // 浏览器可能禁用 localStorage。
        }
        void deleteLocal("visitor_appearance").catch(() => {});
    }, []);
    const retryAppearanceLoad = useRef<() => Promise<void>>(() =>
        Promise.resolve()
    );
    const sendPendingAppearance = useCallback((
        queue: AppearanceSyncQueue,
        owner: string,
    ) => queueAppearanceSync(
        queue,
        owner,
        () => sync.current === queue && userRef.current?.id === owner,
        async (patch) => {
            const updated = await api<PreferencesDto>(
                "/api/preferences",
                json("PATCH", patch),
            );
            if (userRef.current?.id === owner) {
                updatePreferencesCache(updated);
            }
        },
        () => {
            setSyncFailed(false);
        },
        (error) => {
            if (!(error instanceof ApiError && error.code === 401)) {
                setSyncFailed(true);
            }
        },
    ), [updatePreferencesCache]);

    const checkAuth = useCallback(async () => {
        const session = sessionRef.current!;
        try {
            const { user } = await api<{ user: UserDto | null }>(
                "/api/auth/session",
                {
                    signal: AbortSignal.timeout(5000),
                },
            );
            if (sessionRef.current !== session) return;
            const next = handleAuthCheckResult(
                { user: userRef.current, connectionError: false },
                { type: "success", user },
            );
            if (next.user === null) {
                void clearAllSnapshots();
            }
            updateUser(next.user);
            setAuthConnectionError(next.connectionError);
        } catch (error) {
            if (sessionRef.current !== session) return;
            const next = handleAuthCheckResult(
                { user: userRef.current, connectionError: true },
                { type: "error", error },
            );
            if (error instanceof ApiError && error.code === 401) {
                void clearAllSnapshots();
            }
            updateUser(next.user);
            setAuthConnectionError(next.connectionError);
        } finally {
            setAuthReady(true);
        }
    }, [updateUser]);

    const retryFailedAppearanceSync = useCallback(async () => {
        const queue = sync.current;
        const owner = queue.owner;
        if (!owner || userRef.current?.id !== owner) return;
        await sendPendingAppearance(queue, owner).catch(() => {});
        if (sync.current !== queue || userRef.current?.id !== owner) return;
        try {
            await retryAppearanceLoad.current();
        } catch (error) {
            if (
                sync.current === queue && userRef.current?.id === owner &&
                !(error instanceof ApiError && error.code === 401)
            ) {
                setSyncFailed(true);
            }
        }
    }, [sendPendingAppearance]);
    const retryConnection = useCallback(async () => {
        await checkAuth();
        await retryFailedAppearanceSync();
    }, [checkAuth, retryFailedAppearanceSync]);

    useEffect(() => {
        void checkAuth();
    }, [checkAuth]);

    // A connection error leaves the owner unknown, so the next load keeps its guess.
    useEffect(() => {
        if (!authReady || authConnectionError) return;
        writeFirstFrameOwner(firstFrame, user?.id ?? null);
    }, [authReady, authConnectionError, user?.id, firstFrame]);

    // 设备缓存按 owner 隔离；账号共享偏好始终以云端为准。
    useEffect(() => {
        if (!authReady) return;
        const userId = user?.id ?? null;
        const store = getOrCreateStore(userId);
        setValue(store.current());
        const active = () =>
            storeRef.current === store &&
            store.isAlive() &&
            (userRef.current?.id ?? null) === userId;
        const initialRevision = store.revision();
        sync.current = {
            owner: userId,
            tail: Promise.resolve(),
            pending: {},
            reconciled: {},
        };
        setSyncFailed(false);
        async function loadCloudAppearance(force = false) {
            if (!userId) return;
            const prefs = await loadPreferences({ force });
            if (!prefs || !active()) return;
            if (Object.keys(sync.current.pending).length === 0) {
                setSyncFailed(false);
            }
            await store.applyCloud(
                {
                    engine: prefs.defaultEngine,
                    theme: prefs.theme,
                    accent: normalizeAccent(prefs.accent),
                    shape: prefs.searchShape,
                    glassIntensity: prefs.glassIntensity,
                    tabIcon: prefs.tabIcon,
                    target: prefs.searchTarget === "new"
                        ? "new_tab"
                        : "current",
                    wallpaper: prefs.backgroundImage ?? "",
                    darkWallpaperMode: normalizeDarkWallpaperMode(
                        prefs.darkWallpaperMode,
                    ),
                    darkWallpaper: prefs.darkBackgroundImage ?? "",
                    botanicalScene: prefs.botanicalScene ?? null,
                    wallpaperPresentations: prefs.wallpaperPresentations,
                    showAppLabels: prefs.showAppLabels,
                    showHomeApps: prefs.showHomeApps,
                    showHomeAppPlate: prefs.showHomeAppPlate,
                    showHomeDate: prefs.showHomeDate,
                    showHomeTime: prefs.showHomeTime,
                    showHomeContinue: prefs.showHomeContinue,
                    homeMastheadCollapsed: prefs.homeMastheadCollapsed,
                },
                initialRevision,
            );
        }
        const retryLoad = () => loadCloudAppearance(true);
        retryAppearanceLoad.current = retryLoad;
        async function loadAppearance() {
            const hydrated = await store.hydrate();
            if (!hydrated || !active()) return;
            await loadCloudAppearance(false);
        }
        void loadAppearance().catch((err) => {
            if (active() && !(err instanceof ApiError && err.code === 401)) {
                setSyncFailed(true);
            }
        });
        return () => {
            store.dispose();
            if (retryAppearanceLoad.current === retryLoad) {
                retryAppearanceLoad.current = () => Promise.resolve();
            }
        };
    }, [authReady, user?.id, getOrCreateStore, loadPreferences]);

    useEffect(() => {
        const expired = () => {
            void clearAllSnapshots();
            updateUser(null, false, true);
            setSyncFailed(false);
            setAuthConnectionError(false);
        };
        globalThis.addEventListener("searcher:auth-expired", expired);
        return () =>
            globalThis.removeEventListener("searcher:auth-expired", expired);
    }, [updateUser]);

    const [prefersDark, setPrefersDark] = useState(() =>
        typeof globalThis.matchMedia === "function"
            ? globalThis.matchMedia("(prefers-color-scheme: dark)").matches
            : false
    );
    useEffect(() => {
        const media = matchMedia("(prefers-color-scheme: dark)");
        const apply = () => {
            setPrefersDark(media.matches);
            applyTheme(
                document.documentElement,
                appearance.theme,
                media.matches,
            );
        };
        apply();
        media.addEventListener("change", apply);
        return () => media.removeEventListener("change", apply);
    }, [appearance.theme]);

    const resolvedScheme = resolveTheme(appearance.theme, prefersDark).scheme;
    const accentSampleSource = resolvedScheme === "dark" &&
            appearance.darkWallpaperMode === "custom"
        ? appearance.darkWallpaper
        : resolvedScheme === "dark" &&
                appearance.darkWallpaperMode === "canvas"
        ? ""
        : appearance.wallpaper;
    // Derived even under a manual accent so "跟随壁纸" previews the active wallpaper colour
    // and adaptive backdrop polarity / ambient palette resolve before paint from cached summary.
    const wallpaperAccent = useWallpaperAccent(accentSampleSource);
    const effectiveWallpaper = resolveEffectiveWallpaper({
        scheme: resolvedScheme,
        wallpaper: appearance.wallpaper,
        darkWallpaper: appearance.darkWallpaper,
        darkWallpaperMode: appearance.darkWallpaperMode,
    });
    useEffect(() => {
        applyStyleAttributes(document.documentElement, {
            accent: appearance.accent,
            shape: appearance.shape,
            glassIntensity: appearance.glassIntensity,
        });
    }, [
        appearance.accent,
        appearance.shape,
        appearance.glassIntensity,
    ]);
    useEffect(() => {
        applyTabIcon(document, appearance.tabIcon);
    }, [appearance.tabIcon]);
    useEffect(() => {
        applyWallpaperAccent(document.documentElement, wallpaperAccent);
    }, [wallpaperAccent]);

    const setAppearance = (
        next: Partial<Appearance>,
        options?: { sync?: boolean },
    ): Promise<void> => {
        const currentUser = userRef.current ?? user;
        const store = getOrCreateStore(currentUser?.id ?? null);
        const localDone = store.update(next);
        if (currentUser) {
            const updates: Record<string, unknown> = {};
            if (next.theme !== undefined) updates.theme = next.theme;
            if (next.accent !== undefined) updates.accent = next.accent;
            if (next.shape !== undefined) updates.searchShape = next.shape;
            if (next.glassIntensity !== undefined) {
                updates.glassIntensity = next.glassIntensity;
            }
            if (next.tabIcon !== undefined) updates.tabIcon = next.tabIcon;
            if (next.engine !== undefined) updates.defaultEngine = next.engine;
            if (next.target !== undefined) {
                updates.searchTarget = next.target === "new_tab"
                    ? "new"
                    : "same";
            }
            if (next.wallpaper !== undefined) {
                updates.backgroundImage = next.wallpaper || null;
            }
            if (next.darkWallpaperMode !== undefined) {
                updates.darkWallpaperMode = next.darkWallpaperMode;
            }
            if (next.darkWallpaper !== undefined) {
                updates.darkBackgroundImage = next.darkWallpaper || null;
            }
            if (next.botanicalScene !== undefined) {
                updates.botanicalScene = next.botanicalScene;
            }
            if (next.wallpaperPresentations !== undefined) {
                updates.wallpaperPresentations = next.wallpaperPresentations;
            }
            if (next.showAppLabels !== undefined) {
                updates.showAppLabels = next.showAppLabels;
            }
            for (
                const key of [
                    "showHomeApps",
                    "showHomeAppPlate",
                    "showHomeDate",
                    "showHomeTime",
                    "showHomeContinue",
                    "homeMastheadCollapsed",
                ] as const
            ) {
                if (next[key] !== undefined) updates[key] = next[key];
            }
            if (Object.keys(updates).length === 0) return localDone;
            const owner = currentUser.id;
            const queue = sync.current;
            if (queue.owner !== owner) return localDone;
            if (options?.sync === false) {
                Object.assign(queue.reconciled, updates);
                for (const key of Object.keys(updates)) {
                    delete queue.pending[key];
                }
                if (Object.keys(queue.pending).length === 0) {
                    setSyncFailed(false);
                }
                return localDone;
            }
            for (const key of Object.keys(updates)) {
                delete queue.reconciled[key];
            }
            Object.assign(queue.pending, updates);
            const syncDone = sendPendingAppearance(queue, owner);
            return Promise.allSettled([localDone, syncDone]).then(
                ([localResult, syncResult]) => {
                    if (syncResult.status === "rejected") {
                        throw syncResult.reason;
                    }
                    if (localResult.status === "rejected") {
                        throw localResult.reason;
                    }
                },
            );
        }
        return localDone;
    };

    const logout = async (options?: { force?: boolean }) => {
        const session = sessionRef.current!;
        if (!session.userId) return true;
        if (!options?.force) {
            try {
                const hasDrafts = await hasUnsyncedDocumentDrafts(
                    session.userId,
                    session.isCurrent,
                );
                if (!session.isCurrent()) return true;
                if (hasDrafts) return false;
            } catch {
                if (!session.isCurrent()) return true;
                throw new Error(
                    "无法检查本地笔记草稿，尚未退出登录，请重试",
                );
            }
        }
        if (!session.isCurrent()) return true;
        await api("/api/auth/logout", { method: "POST" });
        if (!session.isCurrent()) return true;
        void clearAllSnapshots();
        updateUser(null);
        return true;
    };

    return (
        <Context.Provider
            value={{
                user,
                authSession: sessionRef.current!,
                searchContinuation,
                ready,
                syncFailed,
                connectionError: authConnectionError,
                retryConnection,
                appearance,
                resolvedScheme,
                effectiveWallpaper,
                wallpaperMastheadBands: wallpaperAccent?.mastheadBands ?? null,
                wallpaperLightness: wallpaperAccent?.darkTone.lightness ?? null,
                wallpaperTopBand: wallpaperAccent?.topBand ?? null,
                setAppearance,
                settleAppearanceSync: () =>
                    Promise.all([
                        storeRef.current?.settle() ?? Promise.resolve(),
                        sync.current.tail,
                    ]).then(() => {}),
                login: (user) => updateUser(user, true),
                updateProfile: (next) => {
                    if (userRef.current?.id === next.id) updateUser(next);
                },
                logout,
                loadPreferences,
                updatePreferencesCache,
                loadWebApps,
                updateWebAppsCache,
            }}
        >
            {children}
        </Context.Provider>
    );
}

export function errorMessage(error: unknown) {
    return error instanceof ApiError
        ? error.message
        : "连接失败，请检查网络后重试";
}

export function handleAuthCheckResult(
    previous: { user: UserDto | null; connectionError: boolean },
    outcome:
        | { type: "success"; user: UserDto | null }
        | { type: "error"; error: unknown },
): { user: UserDto | null; connectionError: boolean } {
    if (outcome.type === "success") {
        return { user: outcome.user, connectionError: false };
    }
    const error = outcome.error;
    if (error instanceof ApiError && error.code === 401) {
        return { user: null, connectionError: false };
    }
    // Network failure, 5xx, timeout: flag connectionError, do NOT wipe user if already logged in
    return { user: previous.user, connectionError: true };
}
