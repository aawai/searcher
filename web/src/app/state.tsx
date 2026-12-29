import { ConfirmedAccountProvider } from "./confirmed-account.tsx";
import { AiHandoff } from "../features/inline-ai/ai-handoff.ts";
import {
    type AccentPreference,
    type DarkWallpaperMode,
    DEFAULT_ACCENT,
    DEFAULT_BOTANICAL_SCENE,
    DEFAULT_DARK_WALLPAPER_MODE,
    DEFAULT_GLASS_INTENSITY,
    DEFAULT_GUEST_ACCENT,
    DEFAULT_TAB_ICON,
    DEFAULT_THEME,
    DEFAULT_VISUAL_STYLE,
    normalizeAccent,
    normalizeDarkWallpaperMode,
    normalizeVisualStyle,
    type PreferencesDto,
    type RegistrationInitialPreferences,
    type TabIcon,
    type ThemeId,
    type UserDto,
    type VisualStyle,
    WALLPAPER_MAX_BYTES,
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
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { StatusBanner } from "../components/searcher/semantic.tsx";
import { Button } from "../components/ui/button.tsx";
import {
    cleanupLegacyNoteDrafts,
    LOGOUT_DRAFT_WARNING as DOCUMENT_LOGOUT_WARNING,
    type DraftCleanup,
    prepareDraftCleanup,
    clearDocumentDrafts,
    revokeDraftAccount,
    hasUnsyncedDocumentDrafts,
} from "../features/documents/local-drafts.ts";
import { captureDraftCleanup, epochKey, hasAccountDrafts, renewDraftSession, resumeDraftEpoch } from "./session-drafts.ts";
import {
    createDocumentEventSubscriptions,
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
import {
    applyResolvedTheme,
    type ColorScheme,
    type ResolvedTheme,
    resolveTheme,
} from "../design-system/theme.ts";
import { runThemeIrisTransition } from "../design-system/theme-transition.ts";
import {
    type MastheadBands,
    type MastheadBandTone,
    resolveStyledWallpaperAccent,
} from "../design-system/wallpaper-accent.ts";
import { api, ApiError, bindApiAccount, json, sessionConfirmGate } from "../lib/api.ts";
import { createDeferred } from "../lib/deferred.ts";
import { deleteLocal, getLocal, setLocal } from "../lib/local.ts";
import {
    clearAllSnapshots,
    clearUserSnapshots,
} from "../lib/offline-snapshot.ts";
import {
    applyFirstFrameWallpaperAccent,
    applyStyleAttributes,
    applyTabIcon,
    compactWallpaperAccent,
    firstFrameStorage,
    normalizeFirstFrame,
    normalizeUiGlassIntensity,
    readFirstFrame,
    readFirstFrameOwner,
    readFirstFrameUser,
    type UiGlassIntensity,
    writeFirstFrame,
    writeFirstFrameOwner,
    writeFirstFrameUser,
    writeFirstFrameWallpaperAccent,
} from "./appearance-first-frame.ts";
import {
    type AppearanceOwnerStore,
    appearanceStorageKey,
    type AppearanceSyncQueue,
    createAppearanceOwnerStore,
    queueAppearanceSync,
} from "./appearance-sync.ts";

export type Appearance = {
    theme: ThemeId;
    /** 跟随壁纸取色（`wallpaper`）或手选的预设覆盖。 */
    accent: AccentPreference;
    shape: "rounded" | "pill";
    glassIntensity: UiGlassIntensity;
    /** 视觉风格偏好（`standard` | `vivid`），默认随云端同步；开启「仅本设备生效」时按本机隔离。 */
    visualStyle: VisualStyle;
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
    glassIntensity: normalizeUiGlassIntensity(DEFAULT_GLASS_INTENSITY),
    visualStyle: DEFAULT_VISUAL_STYLE,
    tabIcon: DEFAULT_TAB_ICON,
    engine: "bing",
    target: "current",
    wallpaper: "",
    darkWallpaperMode: DEFAULT_DARK_WALLPAPER_MODE,
    darkWallpaper: "",
    botanicalScene: DEFAULT_BOTANICAL_SCENE,
    wallpaperPresentations: {},
    showAppLabels: true,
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
            (encodedLength / 4) * 3 - padding <= WALLPAPER_MAX_BYTES
        ) {
            return source;
        }
        return "";
    }
    return parseWallpaperSource(source)?.value ?? "";
}

export const DEFAULT_GUEST_BOTANICAL_SCENE: BotanicalSpecies =
    DEFAULT_BOTANICAL_SCENE;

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

const BOOLEAN_APPEARANCE_KEYS = [
    "showAppLabels",
    "showHomeDate",
    "showHomeTime",
    "showHomeContinue",
    "homeMastheadCollapsed",
] as const;

const DIRECT_SYNC_KEYS = [
    "theme",
    "accent",
    "glassIntensity",
    "visualStyle",
    "tabIcon",
    "darkWallpaperMode",
    "botanicalScene",
    "wallpaperPresentations",
    ...BOOLEAN_APPEARANCE_KEYS,
] as const;

function appearanceToPatch(next: Partial<Appearance>): Record<string, unknown> {
    const updates: Record<string, unknown> = {};
    for (const key of DIRECT_SYNC_KEYS) {
        if (next[key] !== undefined) updates[key] = next[key];
    }
    if (next.shape !== undefined) updates.searchShape = next.shape;
    if (next.engine !== undefined) updates.defaultEngine = next.engine;
    if (next.target !== undefined) {
        updates.searchTarget = next.target === "new_tab" ? "new" : "same";
    }
    if (next.wallpaper !== undefined) {
        updates.backgroundImage = next.wallpaper || null;
    }
    if (next.darkWallpaper !== undefined) {
        updates.darkBackgroundImage = next.darkWallpaper || null;
    }
    return updates;
}

/** 开启「仅本设备生效」时隔离在本地、不参与云端拉取/回写的外观与设备形态布局字段。 */
const DEVICE_LOCAL_APPEARANCE_KEYS = new Set<keyof Appearance>([
    "theme",
    "accent",
    "visualStyle",
    "shape",
    "glassIntensity",
    "tabIcon",
    "wallpaper",
    "darkWallpaperMode",
    "darkWallpaper",
    "botanicalScene",
    "wallpaperPresentations",
    ...BOOLEAN_APPEARANCE_KEYS,
]);

const DEVICE_LOCAL_SENTINEL: Partial<Appearance> = {};
for (const key of DEVICE_LOCAL_APPEARANCE_KEYS) {
    (DEVICE_LOCAL_SENTINEL as Record<string, unknown>)[key] = initial[key];
}

const DEVICE_LOCAL_PATCH_KEYS = new Set<string>(
    Object.keys(appearanceToPatch(DEVICE_LOCAL_SENTINEL)),
);

function deviceLocalOverrideKey(userId: string | null): string {
    return "appearance:device-override:" + (userId ?? "anonymous");
}

function readDeviceLocalOverride(
    storage: Storage | null,
    userId: string | null,
): boolean {
    if (!storage) return false;
    try {
        return storage.getItem(deviceLocalOverrideKey(userId)) === "1";
    } catch {
        return false;
    }
}

function writeDeviceLocalOverride(
    storage: Storage | null,
    userId: string | null,
    enabled: boolean,
): void {
    if (!storage) return;
    try {
        const key = deviceLocalOverrideKey(userId);
        if (enabled) storage.setItem(key, "1");
        else storage.removeItem(key);
    } catch {
        // 浏览器可能禁用 localStorage 或配额已满。
    }
}

function omitDeviceLocalAppearance(
    patch: Partial<Appearance>,
): Partial<Appearance> {
    const filtered: Partial<Appearance> = {};
    for (const [key, value] of Object.entries(patch)) {
        if (!DEVICE_LOCAL_APPEARANCE_KEYS.has(key as keyof Appearance)) {
            (filtered as Record<string, unknown>)[key] = value;
        }
    }
    return filtered;
}

function omitDeviceLocalPatch(
    patch: Record<string, unknown>,
): Record<string, unknown> {
    const filtered: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
        if (!DEVICE_LOCAL_PATCH_KEYS.has(key)) filtered[key] = value;
    }
    return filtered;
}

const VALID_ENGINES = new Set<string>([
    "bing",
    "google",
    "baidu",
    "duckduckgo",
]);

const isUnauthorized = (error: unknown) =>
    error instanceof ApiError && error.code === 401;

const emptySyncQueue = (owner: string | null): AppearanceSyncQueue => ({
    owner,
    tail: Promise.resolve(),
    pending: {},
    reconciled: {},
});

function appearanceFromPreferences(prefs: PreferencesDto): Partial<Appearance> {
    const patch: Partial<Appearance> = {
        engine: prefs.defaultEngine,
        theme: prefs.theme,
        accent: normalizeAccent(prefs.accent),
        shape: "rounded",
        glassIntensity: normalizeUiGlassIntensity(prefs.glassIntensity),
        visualStyle: normalizeVisualStyle(prefs.visualStyle),
        tabIcon: prefs.tabIcon,
        target: prefs.searchTarget === "new" ? "new_tab" : "current",
        wallpaper: prefs.backgroundImage ?? "",
        darkWallpaperMode: normalizeDarkWallpaperMode(prefs.darkWallpaperMode),
        darkWallpaper: prefs.darkBackgroundImage ?? "",
        botanicalScene:
            prefs.botanicalScene === undefined
                ? DEFAULT_BOTANICAL_SCENE
                : prefs.botanicalScene,
        wallpaperPresentations: prefs.wallpaperPresentations,
    };
    for (const key of BOOLEAN_APPEARANCE_KEYS) patch[key] = prefs[key];
    return patch;
}

/**
 * Extracts pure scalar appearance preferences to seed a newly registered
 * account from the current anonymous browser session. Intentionally excludes
 * anonymous wallpaper blobs/URLs and account-only settings.
 */
export function extractGuestRegistrationPreferences(
    appearance: Appearance,
): RegistrationInitialPreferences {
    return {
        defaultEngine: appearance.engine,
        theme: appearance.theme,
        accent: appearance.accent,
        searchShape: appearance.shape,
        glassIntensity: appearance.glassIntensity,
        visualStyle: appearance.visualStyle,
        tabIcon: appearance.tabIcon,
        darkWallpaperMode: appearance.darkWallpaperMode,
        botanicalScene: appearance.botanicalScene,
        searchTarget: appearance.target === "new_tab" ? "new" : "same",
        showHomeDate: appearance.showHomeDate,
        showHomeTime: appearance.showHomeTime,
        homeMastheadCollapsed: appearance.homeMastheadCollapsed,
    };
}

export function appearanceFromInitialPreferences(
    prefs: RegistrationInitialPreferences,
): Partial<Appearance> {
    const patch: Partial<Appearance> = {};
    if (prefs.defaultEngine !== undefined) patch.engine = prefs.defaultEngine;
    if (prefs.theme !== undefined) patch.theme = prefs.theme;
    if (prefs.accent !== undefined) {
        patch.accent = normalizeAccent(prefs.accent);
    }
    if (prefs.searchShape !== undefined) patch.shape = "rounded";
    if (prefs.glassIntensity !== undefined) {
        patch.glassIntensity = normalizeUiGlassIntensity(prefs.glassIntensity);
    }
    if (prefs.visualStyle !== undefined) {
        patch.visualStyle = normalizeVisualStyle(prefs.visualStyle);
    }
    if (prefs.tabIcon !== undefined) patch.tabIcon = prefs.tabIcon;
    if (prefs.darkWallpaperMode !== undefined) {
        patch.darkWallpaperMode = normalizeDarkWallpaperMode(
            prefs.darkWallpaperMode,
        );
    }
    if (prefs.botanicalScene !== undefined) {
        patch.botanicalScene = prefs.botanicalScene;
    }
    if (prefs.searchTarget !== undefined) {
        patch.target = prefs.searchTarget === "new" ? "new_tab" : "current";
    }
    if (prefs.showHomeDate !== undefined) {
        patch.showHomeDate = prefs.showHomeDate;
    }
    if (prefs.showHomeTime !== undefined) {
        patch.showHomeTime = prefs.showHomeTime;
    }
    if (prefs.homeMastheadCollapsed !== undefined) {
        patch.homeMastheadCollapsed = prefs.homeMastheadCollapsed;
    }
    return patch;
}

/** Validates and opens a web app URL according to its configured target. */
export function openWebAppUrl(
    app: {
        url: string;
        openMode?: "current" | "new_tab" | "global" | null;
    },
    defaultTarget: "current" | "new_tab",
    explicitTarget?: "current" | "new_tab",
): boolean {
    const raw = /^https?:\/\//i.test(app.url) ? app.url : `https://${app.url}`;
    try {
        const url = new URL(raw);
        if (url.protocol !== "http:" && url.protocol !== "https:") {
            return false;
        }
        const target =
            explicitTarget ??
            ((app.openMode ?? "global") === "global"
                ? defaultTarget
                : app.openMode === "new_tab"
                  ? "new_tab"
                  : "current");
        if (target === "new_tab") {
            globalThis.open(url.href, "_blank", "noopener,noreferrer");
        } else {
            globalThis.location.assign(url.href);
        }
        return true;
    } catch {
        return false;
    }
}

interface SessionCache<T, Empty> {
    load: (options?: { force?: boolean }) => Promise<T | Empty>;
    update: (data: T) => void;
    reset: (ownerId: string | null) => void;
}

function createSessionCache<T, Empty>(
    getOwnerId: () => string | null,
    fetchData: () => Promise<T>,
    empty: () => Empty,
): SessionCache<T, Empty> {
    const cache = {
        ownerId: null as string | null,
        data: null as T | null,
        inFlight: null as Promise<T> | null,
    };
    return {
        load(options) {
            const ownerId = getOwnerId();
            if (!ownerId) return Promise.resolve(empty());
            if (cache.ownerId !== ownerId) {
                cache.ownerId = ownerId;
                cache.data = null;
                cache.inFlight = null;
            }
            if (!options?.force) {
                if (cache.data !== null) return Promise.resolve(cache.data);
                if (cache.inFlight !== null) return cache.inFlight;
            }
            const req = fetchData().then(
                (data) => {
                    if (cache.ownerId === ownerId && cache.inFlight === req) {
                        cache.data = data;
                        cache.inFlight = null;
                    }
                    return data;
                },
                (err) => {
                    if (cache.ownerId === ownerId && cache.inFlight === req) {
                        cache.inFlight = null;
                    }
                    throw err;
                },
            );
            cache.inFlight = req;
            return req;
        },
        update(data) {
            const ownerId = getOwnerId();
            if (!ownerId) return;
            cache.ownerId = ownerId;
            cache.data = data;
        },
        reset(ownerId) {
            cache.ownerId = ownerId;
            cache.data = null;
            cache.inFlight = null;
        },
    };
}

let authGeneration = 0;
function createAuthSession(
    userId: string | null,
    isCurrent: (session: AuthSession) => boolean,
): AuthSession {
    bindApiAccount(userId);
    const session: AuthSession = {
        generation: ++authGeneration,
        draftEpoch: userId ? readDraftEpoch(userId) : null,
        userId,
        isCurrent: () => isCurrent(session),
        aiHandoff: null,
        documentEvents: createDocumentEventSubscriptions(undefined, {
            scheduleConnect: scheduleIdleConnect,
        }),
    };
    return session;
}

/** 旧设备缓存和旧 API 响应缺少字段时，仍生成有效的背景参数。 */
export function normalizeAppearance(
    raw: unknown,
    options?: { guest?: boolean },
): Appearance {
    const saved =
        raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : {};
    const defaults = defaultAppearanceFor(options?.guest ? null : "account");
    const { wallpaperAccent: _wallpaperAccent, ...frame } = normalizeFirstFrame(
        saved,
        defaults.accent,
    );
    const result = {
        ...defaults,
        ...frame,
    };
    result.visualStyle = normalizeVisualStyle(saved.visualStyle);
    result.glassIntensity = normalizeUiGlassIntensity(saved.glassIntensity);
    result.shape = "rounded";
    if (typeof saved.engine === "string" && VALID_ENGINES.has(saved.engine)) {
        result.engine = saved.engine as EngineId;
    }
    if (saved.target === "current" || saved.target === "new_tab") {
        result.target = saved.target;
    }
    result.botanicalScene =
        saved.botanicalScene === null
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
    for (const key of BOOLEAN_APPEARANCE_KEYS) {
        const value = saved[key];
        if (typeof value === "boolean") result[key] = value;
    }
    return result;
}
function readDraftEpoch(id: string) {
    try {
        return resumeDraftEpoch(window.localStorage, id);
    } catch {
        return null;
    }
}
type AuthSession = {
    generation: number;
    draftEpoch: string | null;
    userId: string | null;
    isCurrent: () => boolean;
    documentEvents: ReturnType<typeof createDocumentEventSubscriptions>;
    aiHandoff: AiHandoff | null;
};

type SearchContinuation = {
    query: string;
    focused: boolean;
    selectionStart: number | null;
    selectionEnd: number | null;
};

export type AppearancePrefetch = {
    readonly owner: string | null;
    readonly key: string;
    consume: (
        confirmedOwner: string | null,
        fallbackRead: (key: string) => Promise<unknown>,
    ) => Promise<unknown>;
    discard: () => void;
};

/**
 * Starts an IndexedDB appearance read for the predicted first-frame owner in
 * parallel with `/api/auth/session`. The resolved payload is only handed to
 * the store after auth confirms `confirmedOwner === predictedOwner`; on any
 * mismatch the prefetched value is discarded without touching state.
 */
export function startAppearancePrefetch(
    predictedOwner: string | null,
    readLocal: (key: string) => Promise<unknown>,
): AppearancePrefetch {
    const key = appearanceStorageKey(predictedOwner);
    let consumed = false;
    let prefetched: Promise<unknown>;
    try {
        prefetched = Promise.resolve(readLocal(key)).catch(() => undefined);
    } catch {
        prefetched = Promise.resolve(undefined);
    }
    return {
        owner: predictedOwner,
        key,
        consume(
            confirmedOwner: string | null,
            fallbackRead: (targetKey: string) => Promise<unknown>,
        ): Promise<unknown> {
            const matched = !consumed && confirmedOwner === predictedOwner;
            consumed = true;
            if (matched) return prefetched;
            return fallbackRead(appearanceStorageKey(confirmedOwner));
        },
        discard(): void {
            consumed = true;
        },
    };
}

export type AppearanceState = {
    appearance: Appearance;
    resolvedTheme: ResolvedTheme;
    resolvedScheme: ColorScheme;
    effectiveWallpaper: EffectiveWallpaper;
    wallpaperMastheadBands: MastheadBands | null;
    wallpaperLightness: number | null;
    wallpaperTopBand: MastheadBandTone | null;
    wallpaperTopEdgeColor: string | null;
    setAppearance: (
        next: Partial<Appearance>,
        options?: { sync?: boolean },
    ) => Promise<void>;
    settleAppearanceSync: () => Promise<void>;
    deviceLocalAppearanceOverride: boolean;
    setDeviceLocalAppearanceOverride: (enabled: boolean) => Promise<void>;
};

export type AuthState = {
    user: UserDto | null;
    authSession: AuthSession;
    aiHandoff: AiHandoff | null;
    searchContinuation: { current: SearchContinuation | null };
    ready: boolean;
    authConfirmed: boolean;
    awaitSessionConfirmed: () => Promise<boolean>;
    syncFailed: boolean;
    connectionError: boolean;
    retryConnection: () => Promise<void>;
    login: (
        user: UserDto,
        options?: { initialPreferences?: RegistrationInitialPreferences },
    ) => void;
    updateProfile: (user: UserDto) => void;
    /** 登出：有未同步草稿时返回 false 并由调用方弹确认（V-003）。 */
    logout: (options?: { force?: boolean; passwordChanged?: boolean }) => Promise<boolean>;
    /** Session-scoped deduplicated /api/preferences loader. */
    loadPreferences: (options?: {
        force?: boolean;
    }) => Promise<PreferencesDto | null>;
    updatePreferencesCache: (prefs: PreferencesDto) => void;
    /** Session-scoped deduplicated /api/webapps loader. */
    loadWebApps: (options?: { force?: boolean }) => Promise<ExtendedWebApp[]>;
    updateWebAppsCache: (apps: ExtendedWebApp[]) => void;
};

type State = AuthState & AppearanceState;
const Context = createContext<State | null>(null);
const AuthSessionContext = createContext<AuthState | null>(null);
export const AppearanceContext = createContext<AppearanceState | null>(null);

export function useOptionalAppState(): State | null {
    return useContext(Context);
}

export function useAppState() {
    const state = useContext(Context);
    if (!state) throw new Error("AppState required");
    return state;
}

export function useOptionalAppearance(): AppearanceState | null {
    return useContext(AppearanceContext);
}

export function useAppearance(): AppearanceState {
    const state = useContext(AppearanceContext);
    if (!state) throw new Error("AppState required");
    return state;
}

export function useAuthState(): AuthState {
    const state = useContext(AuthSessionContext);
    if (!state) throw new Error("AppState required");
    return state;
}

export function AuthGate({
    children,
    fallback,
}: {
    children: ReactNode;
    fallback: ReactNode;
}) {
    return useAppState().authConfirmed ? children : fallback;
}

export const LOGOUT_DRAFT_WARNING =
    DOCUMENT_LOGOUT_WARNING + "本机未发送的 AI 草稿也将被清除。";

const AUTH_CHANGE = "searcher:auth-change";

function listenForAccountChange(changed: () => void) {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(AUTH_CHANGE);
    channel.addEventListener("message", changed);
    return () => {
        channel.removeEventListener("message", changed);
        channel.close();
    };
}

function notifyAccountChange() {
    try {
        localStorage.setItem(AUTH_CHANGE, crypto.randomUUID());
    } catch {
        // Storage may be disabled while cookies and BroadcastChannel still work.
        if (typeof BroadcastChannel !== "undefined") {
            const channel = new BroadcastChannel(AUTH_CHANGE);
            channel.postMessage(null);
            channel.close();
        }
    }
}

export function AppState({ children }: { children: ReactNode }) {
    const [firstFrame] = useState(firstFrameStorage);
    const [initialUser] = useState<UserDto | null>(() => {
        const cached = readFirstFrameUser(firstFrame);
        const matched =
            cached && cached.id === readFirstFrameOwner(firstFrame)
                ? cached
                : null;
        if (matched) sessionConfirmGate.hold();
        return matched;
    });
    const [user, setUser] = useState<UserDto | null>(initialUser);
    const [authReady, setAuthReady] = useState(false);
    const [authConfirmed, setAuthConfirmed] = useState(false);
    const authConfirmedRef = useRef(false);
    const confirmDeferredRef = useRef(createDeferred<boolean>());
    const awaitSessionConfirmed = useCallback(
        () => confirmDeferredRef.current.promise,
        [],
    );
    const [hydrated, setHydrated] = useState(false);
    // Gate release requires both auth resolution and owner-matched IDB hydration.
    const ready = authReady && hydrated;
    const [hydratedOwner, setHydratedOwner] = useState<
        string | null | undefined
    >(undefined);
    const prefetchRef = useRef<AppearancePrefetch | null>(null);
    // Same snapshot the <head> boot script painted, so React does not repaint.
    const [appearance, setValue] = useState<Appearance>(() => {
        const owner = readFirstFrameOwner(firstFrame);
        const { wallpaperAccent: _wallpaperAccent, ...frame } = readFirstFrame(
            firstFrame,
            owner,
        );
        return {
            ...defaultAppearanceFor(owner),
            ...frame,
        };
    });
    const [deviceLocalAppearanceOverride, setDeviceLocalOverrideState] =
        useState<boolean>(() =>
            readDeviceLocalOverride(
                firstFrame,
                readFirstFrameOwner(firstFrame),
            ),
        );
    const deviceLocalOverrideRef = useRef(deviceLocalAppearanceOverride);
    deviceLocalOverrideRef.current = deviceLocalAppearanceOverride;
    const [syncFailed, setSyncFailed] = useState(false);
    const [authConnectionError, setAuthConnectionError] = useState(false);
    const userRef = useRef<UserDto | null>(initialUser);
    const searchContinuation = useRef<SearchContinuation | null>(null);
    const storeRef = useRef<AppearanceOwnerStore<Appearance> | null>(null);
    const pendingFirstFrameRef = useRef<{
        userId: string | null;
        value: Appearance;
    } | null>(null);
    const firstFrameScheduledRef = useRef(false);
    const scheduleWriteFirstFrame = useCallback(
        (userId: string | null, value: Appearance) => {
            pendingFirstFrameRef.current = { userId, value };
            if (firstFrameScheduledRef.current) return;
            firstFrameScheduledRef.current = true;
            queueMicrotask(() => {
                firstFrameScheduledRef.current = false;
                const pending = pendingFirstFrameRef.current;
                pendingFirstFrameRef.current = null;
                if (pending) {
                    writeFirstFrame(firstFrame, pending.userId, pending.value);
                }
            });
        },
        [firstFrame],
    );
    const getOrCreateStore = useCallback(
        (userId: string | null, seed?: Partial<Appearance>) => {
            if (
                storeRef.current &&
                storeRef.current.isAlive() &&
                storeRef.current.userId === userId
            ) {
                return storeRef.current;
            }
            storeRef.current?.dispose();
            const { wallpaperAccent: _wallpaperAccent, ...frame } =
                readFirstFrame(firstFrame, userId);
            const store = createAppearanceOwnerStore<Appearance>({
                userId,
                initial: {
                    ...defaultAppearanceFor(userId),
                    ...frame,
                    ...seed,
                },
                normalize: (raw) => {
                    const saved =
                        raw && typeof raw === "object" && !Array.isArray(raw)
                            ? (raw as Record<string, unknown>)
                            : {};
                    const fallbackVisualStyle = readFirstFrame(
                        firstFrame,
                        userId,
                    ).visualStyle;
                    return normalizeAppearance(
                        saved.visualStyle === undefined
                            ? { ...saved, visualStyle: fallbackVisualStyle }
                            : saved,
                        { guest: userId === null },
                    );
                },
                readLocal: (key) => {
                    const prefetch = prefetchRef.current;
                    if (prefetch) {
                        prefetchRef.current = null;
                        return prefetch.consume(userId, getLocal);
                    }
                    return getLocal(key);
                },
                writeLocal: setLocal,
                onChange: (value) => {
                    setValue(value);
                    scheduleWriteFirstFrame(userId, value);
                },
                onHydrated: () => {
                    setHydrated(true);
                    setHydratedOwner(userId);
                },
            });
            storeRef.current = store;
            return store;
        },
        [firstFrame, scheduleWriteFirstFrame],
    );
    const sessionRef = useRef<AuthSession | null>(null);
    sessionRef.current ??= createAuthSession(
        initialUser?.id ?? null,
        (s) => sessionRef.current === s,
    );
    const [preferencesCache] = useState(() =>
        createSessionCache(
            () => userRef.current?.id ?? null,
            () => api<PreferencesDto>("/api/preferences"),
            () => null,
        ),
    );
    const [webAppsCache] = useState(() =>
        createSessionCache(
            () => userRef.current?.id ?? null,
            () => api<ExtendedWebApp[]>("/api/webapps"),
            (): ExtendedWebApp[] => [],
        ),
    );
    const { load: loadPreferences, update: updatePreferencesCache } =
        preferencesCache;
    const { load: loadWebApps, update: updateWebAppsCache } = webAppsCache;

    // Object identity is the auth epoch, renewed even when the same account logs in again.
    const updateUser = useCallback(
        (
            next: UserDto | null,
            renew = false,
            preserveSearch = false,
            seedAppearance?: Partial<Appearance>,
        ) => {
            const previousUserId = userRef.current?.id ?? null;
            const nextUserId = next?.id ?? null;
            if (previousUserId && (renew || previousUserId !== nextUserId)) {
                revokeDraftAccount(previousUserId);
            }
            if (previousUserId && previousUserId !== nextUserId) {
                void clearUserSnapshots(previousUserId);
            }
            if (previousUserId !== nextUserId) {
                const nextOverride = readDeviceLocalOverride(
                    firstFrame,
                    nextUserId,
                );
                deviceLocalOverrideRef.current = nextOverride;
                setDeviceLocalOverrideState(nextOverride);
                setHydratedOwner(undefined);
                setValue(
                    getOrCreateStore(nextUserId, seedAppearance).current(),
                );
                if (typeof document !== "undefined") {
                    applyFirstFrameWallpaperAccent(
                        document.documentElement,
                        readFirstFrame(firstFrame, nextUserId).wallpaperAccent,
                    );
                }
            }
            if (renew || previousUserId !== nextUserId) {
                if (!preserveSearch) searchContinuation.current = null;
                preferencesCache.reset(nextUserId);
                webAppsCache.reset(nextUserId);
                sessionRef.current!.documentEvents.dispose();
                sessionRef.current!.aiHandoff?.dispose();
                sessionRef.current = createAuthSession(
                    nextUserId,
                    (s) => sessionRef.current === s,
                );
            }
            // An optimistic cached identity must never receive a transfer channel.
            if (authConfirmedRef.current && nextUserId)
                sessionRef.current!.aiHandoff ??= new AiHandoff(nextUserId);
            // A same-object login still replaced every session-scoped capability.
            userRef.current = next;
            setUser(renew && next ? { ...next } : next);
        },
        [firstFrame, getOrCreateStore, preferencesCache, webAppsCache],
    );
    useEffect(() => {
        void cleanupLegacyNoteDrafts().catch(() => undefined);
        return () => sessionRef.current!.documentEvents.dispose();
    }, []);
    const sync = useRef<AppearanceSyncQueue>(
        emptySyncQueue(initialUser?.id ?? null),
    );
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
        Promise.resolve(),
    );
    const sendPendingAppearance = useCallback(
        (queue: AppearanceSyncQueue, owner: string) =>
            queueAppearanceSync(
                queue,
                owner,
                () => sync.current === queue && userRef.current?.id === owner,
                async (patch) => {
                    const payload = deviceLocalOverrideRef.current
                        ? omitDeviceLocalPatch(patch)
                        : patch;
                    if (Object.keys(payload).length === 0) return;
                    const updated = await api<PreferencesDto>(
                        "/api/preferences",
                        json("PATCH", payload),
                    );
                    if (userRef.current?.id === owner)
                        updatePreferencesCache(updated);
                },
                () => setSyncFailed(false),
                (error) => {
                    if (!isUnauthorized(error)) setSyncFailed(true);
                },
            ),
        [updatePreferencesCache],
    );

    const markConfirmed = useCallback((confirmed: boolean) => {
        authConfirmedRef.current = true;
        setAuthConfirmed(true);
        confirmDeferredRef.current.resolve(confirmed);
        confirmDeferredRef.current = {
            promise: Promise.resolve(confirmed),
            resolve: () => {},
            reject: () => {},
        };
    }, []);
    const clearAuthCache = useCallback(
        (nextOwner: string | null = null) => {
            sessionConfirmGate.resolve(false);
            void clearAllSnapshots();
            writeFirstFrameOwner(firstFrame, nextOwner);
        },
        [firstFrame],
    );
    const checkAuth = useCallback(async () => {
        const session = sessionRef.current!;
        const optimisticId = userRef.current?.id ?? null;
        try {
            let outcome:
                | { type: "success"; user: UserDto | null }
                | { type: "error"; error: unknown };
            try {
                const { user } = await api<{ user: UserDto | null }>(
                    "/api/auth/session",
                    { signal: AbortSignal.timeout(5000) },
                );
                outcome = { type: "success", user };
            } catch (error) {
                outcome = { type: "error", error };
            }
            if (sessionRef.current !== session) return;
            const next = handleAuthCheckResult(
                {
                    user: userRef.current,
                    connectionError: outcome.type === "error",
                },
                outcome,
            );
            if (!next.connectionError) {
                const nextId = next.user?.id ?? null;
                const matched =
                    next.user !== null &&
                    (optimisticId === null || optimisticId === nextId);
                if (next.user === null || (optimisticId && !matched)) {
                    clearAuthCache(nextId);
                    if (next.user) writeFirstFrameUser(firstFrame, next.user);
                    confirmDeferredRef.current.resolve(false);
                    markConfirmed(next.user !== null);
                } else {
                    sessionConfirmGate.resolve(true);
                    if (next.user) {
                        writeFirstFrameOwner(firstFrame, nextId);
                        writeFirstFrameUser(firstFrame, next.user);
                    }
                    markConfirmed(next.user !== null);
                }
            }
            updateUser(next.user);
            setAuthConnectionError(next.connectionError);
        } finally {
            setAuthReady(true);
        }
    }, [clearAuthCache, firstFrame, markConfirmed, updateUser]);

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
                sync.current === queue &&
                userRef.current?.id === owner &&
                !isUnauthorized(error)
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
        if (!prefetchRef.current) {
            prefetchRef.current = startAppearancePrefetch(
                readFirstFrameOwner(firstFrame),
                getLocal,
            );
        }
        void checkAuth();
    }, [checkAuth, firstFrame]);

    // A connection error leaves the owner unknown, so the next load keeps its guess.
    useEffect(() => {
        if (!authConfirmed || authConnectionError) return;
        writeFirstFrameOwner(firstFrame, user?.id ?? null);
        if (user) writeFirstFrameUser(firstFrame, user);
    }, [authConfirmed, authConnectionError, user, firstFrame]);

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
        if (sync.current.owner !== userId) {
            sync.current = emptySyncQueue(userId);
        }
        setSyncFailed(false);
        async function loadCloudAppearance(force = false) {
            if (!userId || !authConfirmedRef.current) return;
            const prefs = await loadPreferences({ force });
            if (
                !prefs ||
                !active() ||
                Object.keys(sync.current.pending).length > 0
            )
                return;
            setSyncFailed(false);
            const rawPatch = appearanceFromPreferences(prefs);
            const patch = deviceLocalOverrideRef.current
                ? omitDeviceLocalAppearance(rawPatch)
                : rawPatch;
            if (Object.keys(patch).length === 0) return;
            await store.applyCloud(patch, initialRevision);
        }
        const retryLoad = () => loadCloudAppearance(true);
        retryAppearanceLoad.current = retryLoad;
        void store
            .hydrate()
            .then(async (hydrated) => {
                if (
                    !hydrated ||
                    !active() ||
                    !userId ||
                    !authConfirmedRef.current
                ) {
                    return undefined;
                }
                if (Object.keys(sync.current.pending).length > 0) {
                    await sendPendingAppearance(sync.current, userId).catch(
                        () => {},
                    );
                    if (!active()) return undefined;
                }
                return loadCloudAppearance(false);
            })
            .catch((err) => {
                if (active() && !isUnauthorized(err)) setSyncFailed(true);
            });
        return () => {
            store.dispose();
            if (retryAppearanceLoad.current === retryLoad) {
                retryAppearanceLoad.current = () => Promise.resolve();
            }
        };
    }, [
        authReady,
        authConfirmed,
        user?.id,
        getOrCreateStore,
        loadPreferences,
        sendPendingAppearance,
    ]);

    useEffect(() => {
        const expired = () => {
            clearAuthCache();
            markConfirmed(false);
            updateUser(null, false, true);
            setSyncFailed(false);
            setAuthConnectionError(false);
        };
        const changed = () => {
            // Do not erase the new tab's shared account cache or adopt its user.
            sessionConfirmGate.resolve(false);
            markConfirmed(false);
            updateUser(null, true);
            setSyncFailed(false);
            setAuthConnectionError(false);
        };
        const storage = (event: StorageEvent) => {
            const session = sessionRef.current!;
            if (event.key === AUTH_CHANGE || event.key === null ||
                (session.userId && event.key === epochKey(session.userId) &&
                    (!event.newValue || event.newValue !== session.draftEpoch))) {
                changed();
            }
        };
        // A frozen tab can miss storage events. Keep its editor only if the
        // browser's auth generation is unchanged across the suspension.
        const generation = () => {
            try {
                return localStorage.getItem(AUTH_CHANGE);
            } catch {
                return undefined;
            }
        };
        let suspended: string | null | undefined;
        const suspend = () => { suspended = generation(); };
        const resume = (event: PageTransitionEvent) => {
            if (event.persisted && (suspended === undefined || suspended !== generation())) changed();
        };
        const stopChannel = listenForAccountChange(changed);
        window.addEventListener("storage", storage);
        window.addEventListener("pagehide", suspend);
        window.addEventListener("pageshow", resume);
        globalThis.addEventListener("searcher:auth-expired", expired);
        return () => {
            stopChannel?.();
            window.removeEventListener("storage", storage);
            window.removeEventListener("pagehide", suspend);
            window.removeEventListener("pageshow", resume);
            globalThis.removeEventListener("searcher:auth-expired", expired);
        };
    }, [clearAuthCache, markConfirmed, updateUser]);

    const [prefersDark, setPrefersDark] = useState(() =>
        typeof globalThis.matchMedia === "function"
            ? globalThis.matchMedia("(prefers-color-scheme: dark)").matches
            : false,
    );
    const themeRef = useRef<ThemeId>(appearance.theme);
    themeRef.current = appearance.theme;
    const resolvedTheme = useMemo(
        () => resolveTheme(appearance.theme, prefersDark),
        [appearance.theme, prefersDark],
    );
    const resolvedScheme = resolvedTheme.scheme;
    // Apply synchronously in commit phase so flushSync ViewTransition snapshots always
    // capture the exact target data-theme attribute without waiting for passive effects.
    // `theme-color` and `--chrome-edge-bg` are synced in `Layout` so wallpaper edge
    // colour is never clobbered by parent commit effects.
    useLayoutEffect(() => {
        applyResolvedTheme(document.documentElement, resolvedTheme);
        applyStyleAttributes(document.documentElement, {
            accent: appearance.accent,
            shape: "rounded",
            glassIntensity: appearance.glassIntensity,
            visualStyle: appearance.visualStyle,
        });
    }, [
        resolvedTheme,
        appearance.accent,
        appearance.glassIntensity,
        appearance.visualStyle,
    ]);
    useEffect(() => {
        if (
            appearance.visualStyle === "retro" &&
            !document.querySelector('link[data-retro-fonts="true"]')
        ) {
            void import("../styles/fonts-retro.css");
        }
    }, [appearance.visualStyle]);
    useEffect(() => {
        if (typeof globalThis.matchMedia !== "function") return;
        const media = globalThis.matchMedia("(prefers-color-scheme: dark)");
        const onChange = () => {
            if (themeRef.current === "system") {
                void runThemeIrisTransition(null, () =>
                    setPrefersDark(media.matches),
                );
            } else {
                setPrefersDark(media.matches);
            }
        };
        media.addEventListener("change", onChange);
        return () => media.removeEventListener("change", onChange);
    }, []);
    const accentSampleSource =
        resolvedScheme === "dark" && appearance.darkWallpaperMode === "custom"
            ? appearance.darkWallpaper
            : resolvedScheme === "dark" &&
                appearance.darkWallpaperMode === "canvas"
              ? ""
              : appearance.wallpaper;
    // Derived even under a manual accent so "跟随壁纸" previews the active wallpaper colour
    // and adaptive backdrop polarity / ambient palette resolve before paint from cached summary.
    const wallpaperAccent = useWallpaperAccent(accentSampleSource);
    const styledWallpaperAccent = useMemo(
        () =>
            wallpaperAccent
                ? resolveStyledWallpaperAccent(
                      wallpaperAccent,
                      appearance.visualStyle,
                  )
                : null,
        [wallpaperAccent, appearance.visualStyle],
    );
    const effectiveWallpaper = useMemo(
        () =>
            resolveEffectiveWallpaper({
                scheme: resolvedScheme,
                wallpaper: appearance.wallpaper,
                darkWallpaper: appearance.darkWallpaper,
                darkWallpaperMode: appearance.darkWallpaperMode,
            }),
        [
            resolvedScheme,
            appearance.wallpaper,
            appearance.darkWallpaper,
            appearance.darkWallpaperMode,
        ],
    );
    useEffect(() => {
        applyTabIcon(document, appearance.tabIcon);
    }, [appearance.tabIcon]);
    const currentOwnerId = user?.id ?? null;
    const isCurrentOwnerHydrated =
        authReady && hydratedOwner === currentOwnerId;
    useLayoutEffect(() => {
        if (!isCurrentOwnerHydrated) return;
        applyWallpaperAccent(document.documentElement, styledWallpaperAccent);
    }, [isCurrentOwnerHydrated, styledWallpaperAccent]);
    useEffect(() => {
        if (!isCurrentOwnerHydrated || authConnectionError) return;
        writeFirstFrameWallpaperAccent(
            firstFrame,
            currentOwnerId,
            compactWallpaperAccent(styledWallpaperAccent),
        );
    }, [
        isCurrentOwnerHydrated,
        styledWallpaperAccent,
        authConnectionError,
        firstFrame,
        currentOwnerId,
    ]);

    const setAppearance = useCallback(
        (
            next: Partial<Appearance>,
            options?: { sync?: boolean },
        ): Promise<void> => {
            const currentUser = userRef.current;
            const store = getOrCreateStore(currentUser?.id ?? null);
            const localDone = store.update(next);
            if (currentUser) {
                const rawUpdates = appearanceToPatch(next);
                const updates = deviceLocalOverrideRef.current
                    ? omitDeviceLocalPatch(rawUpdates)
                    : rawUpdates;
                if (Object.keys(updates).length === 0) return localDone;
                const owner = currentUser.id;
                const queue = sync.current;
                if (queue.owner !== owner) return localDone;
                const [target, other] =
                    options?.sync === false
                        ? [queue.reconciled, queue.pending]
                        : [queue.pending, queue.reconciled];
                Object.assign(target, updates);
                for (const key of Object.keys(updates)) delete other[key];
                if (options?.sync === false) {
                    if (Object.keys(queue.pending).length === 0) {
                        setSyncFailed(false);
                    }
                    return localDone;
                }
                if (!authConfirmedRef.current) return localDone;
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
        },
        [getOrCreateStore, sendPendingAppearance],
    );

    const setDeviceLocalAppearanceOverride = useCallback(
        async (enabled: boolean): Promise<void> => {
            const ownerId = userRef.current?.id ?? null;
            writeDeviceLocalOverride(firstFrame, ownerId, enabled);
            deviceLocalOverrideRef.current = enabled;
            setDeviceLocalOverrideState(enabled);

            const queue = sync.current;
            if (queue.owner === ownerId) {
                for (const key of DEVICE_LOCAL_PATCH_KEYS) {
                    delete queue.pending[key];
                    if (enabled) queue.reconciled[key] = true;
                    else delete queue.reconciled[key];
                }
            }

            if (enabled) {
                if (
                    queue.owner === ownerId &&
                    Object.keys(queue.pending).length === 0
                ) {
                    setSyncFailed(false);
                }
                return;
            }

            if (!ownerId || !authConfirmedRef.current) return;
            const store = getOrCreateStore(ownerId);
            const startRevision = store.revision();
            try {
                const prefs = await loadPreferences({ force: true });
                if (
                    !prefs ||
                    deviceLocalOverrideRef.current ||
                    userRef.current?.id !== ownerId ||
                    storeRef.current !== store ||
                    !store.isAlive()
                ) {
                    return;
                }
                setSyncFailed(false);
                const cloudPatch = appearanceFromPreferences(prefs);
                // Preserve any unsent functional changes (engine / searchTarget).
                if (queue.owner === ownerId) {
                    if ("defaultEngine" in queue.pending) {
                        delete cloudPatch.engine;
                    }
                    if ("searchTarget" in queue.pending) {
                        delete cloudPatch.target;
                    }
                }
                await store.applyCloud(cloudPatch, startRevision);
            } catch (err) {
                if (userRef.current?.id === ownerId && !isUnauthorized(err)) {
                    setSyncFailed(true);
                }
            }
        },
        [firstFrame, getOrCreateStore, loadPreferences],
    );

    const settleAppearanceSync = useCallback(
        () =>
            Promise.all([
                storeRef.current?.settle() ?? Promise.resolve(),
                sync.current.tail,
            ]).then(() => {}),
        [],
    );

    const login = useCallback(
        (
            nextUser: UserDto,
            options?: { initialPreferences?: RegistrationInitialPreferences },
        ) => {
            const previous = sessionRef.current!;
            setAuthConnectionError(false);
            markConfirmed(true);
            renewDraftSession(nextUser.id);
            notifyAccountChange();
            writeFirstFrameOwner(firstFrame, nextUser.id);
            writeFirstFrameUser(firstFrame, nextUser);
            updateUser(
                nextUser,
                true,
                false,
                options?.initialPreferences
                    ? appearanceFromInitialPreferences(
                          options.initialPreferences,
                      )
                    : undefined,
            );
            // Release only the writes queued for this optimistic account. A
            // concurrent logout also fences off a login with the same id.
            sessionConfirmGate.resolve(
                previous.userId === nextUser.id &&
                previous.draftEpoch === sessionRef.current!.draftEpoch,
            );
        },
        [firstFrame, markConfirmed, updateUser],
    );

    const updateProfile = useCallback(
        (next: UserDto) => {
            if (userRef.current?.id === next.id) updateUser(next);
        },
        [updateUser],
    );

    // Cleanup outlives the session that authorized it, including its logout dialog.
    const [failedCleanup, setFailedCleanup] = useState<DraftCleanup[]>([]);
    const [retryingCleanup, setRetryingCleanup] = useState(false);
    const cleanAfterLogout = useCallback(async (plan: DraftCleanup) => {
        try {
            await clearDocumentDrafts(plan);
            setFailedCleanup((plans) => plans.filter((item) => item !== plan));
        } catch {
            setFailedCleanup((plans) =>
                plans.includes(plan) ? plans : [...plans, plan]
            );
        }
    }, []);
    const authSession = sessionRef.current!;
    const logout = useCallback<AuthState["logout"]>(async (options) => {
        const session = authSession;
        if (!session.isCurrent()) return false;
        if (!session.userId) return true;
        // Password changes revoke the cookie and settle their own AI lease.
        // They are not consent to remove local documents or captures.
        if (options?.passwordChanged) {
            clearAuthCache();
            markConfirmed(false);
            updateUser(null);
            notifyAccountChange();
            return true;
        }
        if (!options?.force) {
            try {
                const hasDrafts = await hasUnsyncedDocumentDrafts(
                    session.userId,
                    session.isCurrent,
                );
                if (!session.isCurrent()) return false;
                if (hasDrafts || hasAccountDrafts(session.userId)) return false;
            } catch {
                if (!session.isCurrent()) return false;
                throw new Error(
                    "无法检查本地草稿，请重试",
                );
            }
        }
        let plan: DraftCleanup | undefined;
        if (options?.force) {
            try {
                plan = await prepareDraftCleanup(session.userId);
            } catch {
                if (!session.isCurrent()) return false;
                throw new ApiError(0, "无法核对本机草稿，尚未退出，请重试");
            }
        }
        if (!session.isCurrent()) return false;
        const cleanup = captureDraftCleanup(session.userId);
        try {
            await api("/api/auth/logout", {
                method: "POST",
                expectedUserId: session.userId,
            });
        } catch (error) {
            cleanup(false);
            throw error;
        }
        cleanup(true);
        if (!session.isCurrent()) {
            if (plan) await cleanAfterLogout(plan);
            return false;
        }
        clearAuthCache();
        markConfirmed(false);
        updateUser(null);
        notifyAccountChange();
        const signedOut = sessionRef.current!;
        if (plan) await cleanAfterLogout(plan);
        return signedOut.isCurrent();
    }, [authSession, cleanAfterLogout, clearAuthCache, markConfirmed, updateUser]);

    const appearanceValue = useMemo<AppearanceState>(
        () => ({
            appearance,
            resolvedTheme,
            resolvedScheme,
            effectiveWallpaper,
            wallpaperMastheadBands: wallpaperAccent?.mastheadBands ?? null,
            wallpaperLightness: wallpaperAccent?.darkTone.lightness ?? null,
            wallpaperTopBand: wallpaperAccent?.topBand ?? null,
            wallpaperTopEdgeColor: wallpaperAccent?.topEdgeColor ?? null,
            setAppearance,
            settleAppearanceSync,
            deviceLocalAppearanceOverride,
            setDeviceLocalAppearanceOverride,
        }),
        [
            appearance,
            resolvedTheme,
            resolvedScheme,
            effectiveWallpaper,
            wallpaperAccent,
            setAppearance,
            settleAppearanceSync,
            deviceLocalAppearanceOverride,
            setDeviceLocalAppearanceOverride,
        ],
    );
    const authValue = useMemo<AuthState>(
        () => ({
            user,
            authSession,
            aiHandoff: authConfirmed ? authSession.aiHandoff : null,
            searchContinuation,
            ready,
            authConfirmed,
            awaitSessionConfirmed,
            syncFailed,
            connectionError: authConnectionError,
            retryConnection,
            login,
            updateProfile,
            logout,
            loadPreferences,
            updatePreferencesCache,
            loadWebApps,
            updateWebAppsCache,
        }),
        [
            user,
            authSession,
            ready,
            authConfirmed,
            awaitSessionConfirmed,
            syncFailed,
            authConnectionError,
            retryConnection,
            login,
            updateProfile,
            logout,
            loadPreferences,
            updatePreferencesCache,
            loadWebApps,
            updateWebAppsCache,
        ],
    );
    const appStateValue = useMemo<State>(
        () => ({ ...authValue, ...appearanceValue }),
        [authValue, appearanceValue],
    );

    return (
        <Context.Provider value={appStateValue}>
            <AuthSessionContext.Provider value={authValue}>
                <AppearanceContext.Provider value={appearanceValue}>
                    <ConfirmedAccountProvider
                        owner={
                            authConfirmed && !authConnectionError
                                ? user?.id
                                : undefined
                        }
                    >
                        {children}
                    </ConfirmedAccountProvider>
                    {failedCleanup.length > 0 && (
                        <StatusBanner tone="error" presentation="floating">
                            已退出，但本机草稿和快记可能未清除。
                            {user ? "请退出后重试清除。" : (
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    disabled={retryingCleanup}
                                    onClick={async () => {
                                        setRetryingCleanup(true);
                                        await Promise.all(failedCleanup.map(cleanAfterLogout));
                                        setRetryingCleanup(false);
                                    }}
                                >
                                    {retryingCleanup ? "正在清除…" : "重试清除"}
                                </Button>
                            )}
                        </StatusBanner>
                    )}
                </AppearanceContext.Provider>
            </AuthSessionContext.Provider>
        </Context.Provider>
    );
}

export function errorMessage(error: unknown) {
    return error instanceof ApiError ? error.message : "网络异常，请重试";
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
