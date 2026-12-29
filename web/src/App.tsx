import {
    lazy,
    type ReactNode,
    Suspense,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import {
    createBrowserRouter,
    Link,
    Navigate,
    Outlet,
    RouterProvider,
    useLocation,
    useNavigate,
} from "react-router-dom";
import {
    LogIn,
    LogOut,
    Settings,
    Shield,
    Sparkles,
    Trash2,
    UserRound,
} from "lucide-react";
import {
    type Appearance,
    AppState,
    AuthGate,
    LOGOUT_DRAFT_WARNING,
    errorMessage,
    useAppState,
} from "./app/state.tsx";
import { UserAvatar } from "./components/searcher/UserAvatar.tsx";
import { WallpaperSurface } from "./components/wallpaper/WallpaperSurface.tsx";
import { RetroHomeHud } from "./components/wallpaper/RetroHomeHud.tsx";
import { ChromeIcon } from "./components/ui/retro-pixel-icons.tsx";
import { resolveBackdropPolarity } from "./design-system/wallpaper-accent.ts";
import type { ResolvedTheme } from "./design-system/theme.ts";
import {
    DEFAULT_WALLPAPER_PRESENTATION,
    wallpaperPresentation,
} from "@shared/wallpaper-presentation.ts";
import {
    type AdminTab,
    adminTab,
    askConversationId,
    authPath,
    routes,
    type SettingsTab,
    settingsTab,
} from "./app/routes.ts";
import { DockProvider } from "./features/dock/DockProvider.tsx";
import { WorkspaceDock } from "./features/dock/WorkspaceDock.tsx";
import { CommandPaletteHost } from "./features/command-palette/CommandPaletteHost.tsx";
import {
    DesktopCoordinator,
    DesktopStage,
    preloadAskWindow,
} from "./features/windowing/DesktopCoordinator.tsx";
import {
    useWindowManager,
    type WindowId,
} from "./features/windowing/window-context.tsx";
import { rectFromElement } from "./features/windowing/window-motion.ts";
import { windowForLocation } from "./features/windowing/window-state.ts";
import {
    NavigationGuardProvider,
    useDestructiveAction,
} from "./app/navigation-guards.tsx";
import { hasUnsyncedDocumentDrafts } from "./features/documents/local-drafts.ts";
import { hasAccountDrafts } from "./app/session-drafts.ts";
import { clearDocumentAssetCache } from "./features/documents/document-attachments-api.ts";
import { clearCachedDocumentLockStatus } from "./features/documents/document-lock-api.ts";
import type { AppOutletContext } from "./app/outlet-context.ts";
import { useAiModelsState } from "./features/omnibox/useAiModels.ts";
import {
    RouteErrorBoundary,
    RouteLoadingFallback,
} from "./app/RouteErrorBoundary.tsx";
import { Button } from "./components/ui/button.tsx";
import { LoadingState, StatusBanner } from "./components/searcher/semantic.tsx";
import {
    AppearancePicker,
    ThemeToggle,
} from "./components/searcher/AppearancePicker.tsx";
import { Separator } from "./components/ui/separator.tsx";
import { useOnline } from "./app/online.ts";
import { useServiceWorkerUpdate } from "./pwa/service-worker.ts";
import { syncThemeColor } from "./pwa/theme-color.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "./components/ui/dropdown-menu.tsx";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "./components/ui/alert-dialog.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "./components/ui/tooltip.tsx";

const DesignLab = lazy(() =>
    import("./design-lab/DesignLab.tsx").then((m) => ({
        default: m.DesignLab,
    })),
);
const OmniboxLab = lazy(() =>
    import("./design-lab/OmniboxLab.tsx").then((m) => ({
        default: m.OmniboxLab,
    })),
);
const MotionLab = lazy(() => import("./design-lab/MotionLab.tsx"));
const AccentLab = lazy(() => import("./design-lab/AccentLab.tsx"));
const PaletteLab = lazy(() => import("./design-lab/PaletteLab.tsx"));
const WindowLab = lazy(() => import("./design-lab/WindowLab.tsx"));
const IllustrationLab = lazy(() => import("./design-lab/IllustrationLab.tsx"));
const AuthPage = lazy(() =>
    import("./app/AuthPage.tsx").then((m) => ({ default: m.AuthPage })),
);
const SettingsPage = lazy(() =>
    import("./app/SettingsPage.tsx").then((m) => ({ default: m.SettingsPage })),
);
const AskPage = lazy(() =>
    import("./app/AskPage.tsx").then((m) => ({ default: m.AskPage })),
);
const AccountPage = lazy(() =>
    import("./app/AccountPage.tsx").then((m) => ({ default: m.AccountPage })),
);
const AdminPage = lazy(() =>
    import("./app/AdminPage.tsx").then((m) => ({ default: m.AdminPage })),
);
const TrashPage = lazy(() =>
    import("./app/TrashPage.tsx").then((m) => ({ default: m.TrashPage })),
);
const SharePage = lazy(() =>
    import("./features/share/SharePage.tsx").then((m) => ({
        default: m.SharePage,
    })),
);
const NotFoundPage = lazy(() =>
    import("./app/NotFoundPage.tsx").then((m) => ({ default: m.NotFoundPage })),
);

function routeDocumentTitle(pathname: string): string | null {
    if (pathname === routes.login || pathname === routes.register) return null;
    if (pathname === routes.home) return "Searcher";
    const sTab = settingsTab(pathname);
    if (sTab) {
        const labels: Record<SettingsTab, string> = {
            general: "通用设置",
            appearance: "外观设置",
            ai: "AI",
            data: "数据",
            shortcuts: "快捷键",
        };
        return `${labels[sTab]} · Searcher`;
    }
    if (pathname.startsWith(`${routes.settings()}/`)) {
        return "页面不存在 · Searcher";
    }
    if (pathname === routes.account) return "账户 · Searcher";
    if (pathname === routes.ask || askConversationId(pathname) !== null) {
        return "AI · Searcher";
    }
    const aTab = adminTab(pathname);
    if (aTab) {
        const labels: Record<AdminTab, string> = {
            overview: "管理后台",
            users: "用户管理 · 管理后台",
            settings: "系统设置 · 管理后台",
            audit: "审计日志 · 管理后台",
            backup: "备份 · 管理后台",
        };
        return `${labels[aTab]} · Searcher`;
    }
    if (pathname.startsWith(`${routes.admin()}/`)) {
        return "页面不存在 · Searcher";
    }
    if (pathname === routes.trash) return "回收站 · Searcher";
    if (pathname === routes.share) return "保存分享 · Searcher";
    if (pathname.startsWith(routes.designLab)) return "Design Lab · Searcher";
    return "页面不存在 · Searcher";
}

/** The top bar's AI entry activates the single AI window instead of starting a new page. */
function AiTopbarLink({ pathname }: { pathname: string }) {
    const windowManager = useWindowManager();
    const active = windowManager
        ? windowManager.activeId === "ai"
        : pathname === routes.ask;
    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <Link
                        to={routes.ask}
                        data-topbar-action="ai"
                        className={
                            active
                                ? "topbar-link topbar-link--active"
                                : "topbar-link"
                        }
                        aria-label="AI"
                        onPointerEnter={preloadAskWindow}
                        onFocus={preloadAskWindow}
                        onClick={(event) => {
                            if (!windowManager) return;
                            event.preventDefault();
                            const box =
                                event.currentTarget.getBoundingClientRect();
                            windowManager.open("ai", {
                                originRect:
                                    box.width > 0 && box.height > 0
                                        ? {
                                              x: box.left,
                                              y: box.top,
                                              width: box.width,
                                              height: box.height,
                                          }
                                        : null,
                            });
                        }}
                    />
                }
            >
                <span className="topbar-icon-chip" aria-hidden="true">
                    <ChromeIcon
                        name="sparkles"
                        fallback={Sparkles}
                        size="1em"
                        className="icon-sm"
                    />
                </span>
            </TooltipTrigger>
            <TooltipContent>AI</TooltipContent>
        </Tooltip>
    );
}

/** The top bar's settings entry toggles the guest settings window when already open. */
function SettingsTopbarLink({ active }: { active: boolean }) {
    const windowManager = useWindowManager();
    const settingsOpen = windowManager?.activeId === "settings";
    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <Link
                        to={routes.settings()}
                        data-topbar-action="settings"
                        className={
                            active
                                ? "topbar-link topbar-link--active"
                                : "topbar-link"
                        }
                        aria-label="设置"
                        onClick={(event) => {
                            if (!windowManager) return;
                            if (settingsOpen) {
                                event.preventDefault();
                                windowManager.close("settings");
                                return;
                            }
                            const box =
                                event.currentTarget.getBoundingClientRect();
                            if (box.width > 0 && box.height > 0) {
                                windowManager.recordOrigin("settings", {
                                    x: box.left,
                                    y: box.top,
                                    width: box.width,
                                    height: box.height,
                                });
                            }
                        }}
                    />
                }
            >
                <span className="topbar-icon-chip" aria-hidden="true">
                    <ChromeIcon
                        name="settings"
                        fallback={Settings}
                        size="1em"
                        className="icon-sm"
                    />
                </span>
            </TooltipTrigger>
            <TooltipContent>设置</TooltipContent>
        </Tooltip>
    );
}

function TopbarUserMenu({
    user,
    resolvedScheme,
    desktopActive,
    logoutBusy,
    onRequestLogout,
}: {
    user: NonNullable<ReturnType<typeof useAppState>["user"]>;
    resolvedScheme: "light" | "dark";
    desktopActive: boolean;
    logoutBusy: boolean;
    onRequestLogout: () => Promise<void>;
}) {
    const navigate = useNavigate();
    const windowManager = useWindowManager();
    const triggerRef = useRef<HTMLButtonElement>(null);

    const recordMenuOrigin = (
        windowId: WindowId,
        itemEl: Element | null | undefined,
    ) => {
        if (!windowManager) return;
        const rect =
            rectFromElement(itemEl) ?? rectFromElement(triggerRef.current);
        if (rect) windowManager.recordOrigin(windowId, rect);
    };

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                ref={triggerRef}
                className="user-avatar-trigger"
                aria-label={`用户菜单：${user.displayName}`}
            >
                <span className="user-avatar-badge" data-theme={resolvedScheme}>
                    <UserAvatar user={user} />
                </span>
            </DropdownMenuTrigger>
            <DropdownMenuContent sideOffset={8}>
                <div className="user-menu-identity">
                    <span>{user.displayName}</span>
                    <span>@{user.username}</span>
                </div>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                    data-user-menu-item="settings"
                    onClick={(event) => {
                        recordMenuOrigin("settings", event.currentTarget);
                        navigate(routes.settings());
                    }}
                >
                    <ChromeIcon
                        name="settings"
                        fallback={Settings}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>设置</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                    data-user-menu-item="account"
                    onClick={(event) => {
                        recordMenuOrigin("settings", event.currentTarget);
                        navigate(
                            routes.account,
                            desktopActive
                                ? undefined
                                : { viewTransition: true },
                        );
                    }}
                >
                    <ChromeIcon
                        name="user"
                        fallback={UserRound}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>账户</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                    data-user-menu-item="trash"
                    onClick={(event) => {
                        recordMenuOrigin("trash", event.currentTarget);
                        navigate(routes.trash);
                    }}
                >
                    <ChromeIcon
                        name="trash"
                        fallback={Trash2}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>回收站</span>
                </DropdownMenuItem>
                {user.role === "admin" && (
                    <DropdownMenuItem
                        data-user-menu-item="admin"
                        onClick={() =>
                            navigate(routes.admin(), {
                                viewTransition: true,
                            })
                        }
                    >
                        <ChromeIcon
                            name="shield"
                            fallback={Shield}
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>管理后台</span>
                    </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                    data-user-menu-item="logout"
                    variant="destructive"
                    disabled={logoutBusy}
                    onClick={() => void onRequestLogout()}
                >
                    <ChromeIcon
                        name="logout"
                        fallback={LogOut}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>退出</span>
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function ThemeColorSync({
    resolvedTheme,
    wallpaperEdgeColor,
    visualStyle,
}: {
    resolvedTheme: ResolvedTheme;
    wallpaperEdgeColor: string | null;
    visualStyle: Appearance["visualStyle"];
}) {
    const fullScreenWindowId = useWindowManager()?.fullScreenWindowId ?? null;
    useLayoutEffect(() => {
        syncThemeColor(document.documentElement, resolvedTheme, {
            edgeColor: fullScreenWindowId ? null : wallpaperEdgeColor,
            visualStyle,
        });
    }, [resolvedTheme, fullScreenWindowId, wallpaperEdgeColor, visualStyle]);
    return null;
}

function Layout() {
    const location = useLocation();
    const isHomePage = location.pathname === routes.home;
    const isAuthPage =
        location.pathname === routes.login ||
        location.pathname === routes.register;
    // The account page shares the settings shell, so it keeps the icon active.
    const isSettingsPage =
        location.pathname === routes.settings() ||
        location.pathname.startsWith(`${routes.settings()}/`) ||
        location.pathname === routes.account;
    const {
        user,
        authSession,
        appearance,
        resolvedTheme,
        resolvedScheme,
        effectiveWallpaper,
        wallpaperMastheadBands,
        wallpaperLightness,
        wallpaperTopBand,
        wallpaperTopEdgeColor,
        setAppearance,
        logout,
        syncFailed,
        connectionError,
        retryConnection,
    } = useAppState();
    const authenticated = Boolean(user);
    const activeWindowId = windowForLocation(location, authenticated);
    const hasVisibleDesktop = isHomePage || activeWindowId !== null;
    const desktopOccluded = activeWindowId !== null;
    const showWallpaper = hasVisibleDesktop || isAuthPage;
    // Signed-in desktops reach AI and settings through the dock and the user
    // menu; the top bar keeps only theme and identity whichever window is open.
    const desktopTopbar = authenticated && hasVisibleDesktop;
    const online = useOnline();
    const serviceWorker = useServiceWorkerUpdate();
    // Coming back online re-checks the session the offline start could not.
    const wasOnline = useRef(online);
    useEffect(() => {
        if (online && !wasOnline.current && connectionError) {
            void retryConnection();
        }
        wasOnline.current = online;
    }, [online, connectionError, retryConnection]);
    // Reloads only on auth/account changes or explicit AI settings mutations.
    const { models: aiModels, loaded: aiModelsLoaded } = useAiModelsState(
        Boolean(user),
        user?.id ?? "",
    );
    const outletContext: AppOutletContext = { aiModels, aiModelsLoaded };
    const requestDestructiveAction = useDestructiveAction();
    const [error, setError] = useState("");
    const [logoutSession, setLogoutSession] = useState<
        typeof authSession | null
    >(null);
    const [logoutBusy, setLogoutBusy] = useState(false);
    useEffect(() => {
        clearDocumentAssetCache();
        clearCachedDocumentLockStatus();
        setLogoutSession(null);
        setLogoutBusy(false);
        setError("");
    }, [authSession]);

    useEffect(() => {
        const title = routeDocumentTitle(location.pathname);
        if (title !== null) {
            document.title = title;
        }
    }, [location.pathname]);

    async function requestLogout(force = false) {
        const session = authSession;
        if (logoutBusy || !session.isCurrent()) return;
        if (force && logoutSession !== session) return;
        setError("");
        setLogoutBusy(true);
        if (!force && session.userId) {
            try {
                const hasDrafts = await hasUnsyncedDocumentDrafts(
                    session.userId,
                    session.isCurrent,
                );
                if (!session.isCurrent()) return;
                if (hasDrafts || hasAccountDrafts(session.userId)) {
                    setLogoutSession(session);
                    setLogoutBusy(false);
                    return;
                }
            } catch {
                if (session.isCurrent()) {
                    setError("无法检查本地草稿，请重试");
                    setLogoutBusy(false);
                }
                return;
            }
        }
        setLogoutSession(null);
        setLogoutBusy(false);
        requestDestructiveAction(() => {
            if (!session.isCurrent()) return;
            setLogoutBusy(true);
            void logout({ force })
                .then((loggedOut) => {
                    if (!loggedOut && session.isCurrent())
                        setLogoutSession(session);
                })
                .catch((error) => {
                    if (session.isCurrent()) setError(errorMessage(error));
                })
                .finally(() => {
                    if (session.isCurrent()) setLogoutBusy(false);
                });
        });
    }
    const presentation = effectiveWallpaper.source
        ? wallpaperPresentation(
              effectiveWallpaper.source,
              appearance.wallpaperPresentations,
          )
        : DEFAULT_WALLPAPER_PRESENTATION;
    const retroPhotoDitherActive =
        appearance.visualStyle === "retro" &&
        !resolvedTheme.highContrast &&
        effectiveWallpaper.hasImageOverlay;
    const vividGalleryFrameActive =
        appearance.visualStyle === "vivid" &&
        !resolvedTheme.highContrast &&
        effectiveWallpaper.hasImageOverlay;
    const pebbleClayWallpaperActive =
        appearance.visualStyle === "pebble" &&
        !resolvedTheme.highContrast &&
        effectiveWallpaper.hasImageOverlay;
    const wallpaperPolarity = effectiveWallpaper.hasImageOverlay
        ? retroPhotoDitherActive
            ? resolvedScheme
            : resolveBackdropPolarity({
                  scheme: resolvedScheme,
                  lightness: wallpaperLightness,
              })
        : undefined;
    const topBarPolarity = effectiveWallpaper.hasImageOverlay
        ? retroPhotoDitherActive ||
          vividGalleryFrameActive ||
          pebbleClayWallpaperActive
            ? resolvedScheme
            : resolveBackdropPolarity({
                  scheme: resolvedScheme,
                  lightness: wallpaperTopBand?.lightness ?? wallpaperLightness,
              })
        : undefined;
    const activeChromeEdgeColor =
        hasVisibleDesktop &&
        effectiveWallpaper.hasImageOverlay &&
        !resolvedTheme.highContrast &&
        !retroPhotoDitherActive &&
        !vividGalleryFrameActive &&
        !pebbleClayWallpaperActive
            ? wallpaperTopEdgeColor
            : null;
    return (
        <DesktopCoordinator aiModels={aiModels} aiModelsLoaded={aiModelsLoaded}>
            <ThemeColorSync
                resolvedTheme={resolvedTheme}
                wallpaperEdgeColor={activeChromeEdgeColor}
                visualStyle={appearance.visualStyle}
            />
            <div
                className="app-shell"
                data-home={hasVisibleDesktop ? "true" : undefined}
                data-wallpaper-image={
                    hasVisibleDesktop && effectiveWallpaper.hasImageOverlay
                        ? "true"
                        : undefined
                }
                data-wallpaper-polarity={
                    hasVisibleDesktop ? wallpaperPolarity : undefined
                }
            >
                {showWallpaper && (
                    <WallpaperSurface
                        source={effectiveWallpaper.source}
                        mode={effectiveWallpaper.renderMode}
                        backdropPolarity={wallpaperPolarity}
                        backdropBands={
                            effectiveWallpaper.hasImageOverlay
                                ? wallpaperMastheadBands
                                : null
                        }
                        scheme={resolvedScheme}
                        dormant={desktopOccluded}
                        botanicalScene={appearance.botanicalScene}
                        presentation={presentation}
                        derived={!hasVisibleDesktop && isAuthPage}
                        disableScene={
                            isAuthPage && appearance.visualStyle === "retro"
                        }
                        testId={
                            hasVisibleDesktop
                                ? "home-wallpaper-surface"
                                : "auth-wallpaper-surface"
                        }
                    />
                )}
                {isHomePage &&
                    !desktopOccluded &&
                    appearance.visualStyle === "retro" &&
                    !resolvedTheme.highContrast && (
                        <RetroHomeHud scheme={resolvedScheme} online={online} />
                    )}
                <a href="#main-content" className="skip-link">
                    跳到主要内容
                </a>
                <header
                    className="topbar"
                    data-ink-polarity={
                        hasVisibleDesktop ? topBarPolarity : undefined
                    }
                >
                    <Link
                        className="wordmark-small"
                        to={routes.home}
                        viewTransition
                        data-topbar-action="home"
                        aria-label="Searcher 首页"
                    >
                        s<span className="wordmark-dot">.</span>
                    </Link>
                    <nav className="top-actions" aria-label="账户与设置">
                        {!desktopTopbar &&
                            !isAuthPage &&
                            aiModels.length > 0 && (
                                <AiTopbarLink pathname={location.pathname} />
                            )}
                        <ThemeToggle
                            value={appearance.theme}
                            onValueChange={(theme) =>
                                void setAppearance({ theme })
                            }
                        />
                        <AppearancePicker
                            theme={appearance.theme}
                            resolvedScheme={resolvedScheme}
                            visualStyle={appearance.visualStyle}
                            accent={appearance.accent}
                            botanicalScene={appearance.botanicalScene}
                            wallpaper={appearance.wallpaper}
                            darkWallpaperMode={appearance.darkWallpaperMode}
                            darkWallpaper={appearance.darkWallpaper}
                            wallpaperPresentations={
                                appearance.wallpaperPresentations
                            }
                            canLoadWallpaperHistory={Boolean(user)}
                            historyOwnerKey={user?.id ?? null}
                            onThemeChange={(theme) =>
                                void setAppearance({ theme })
                            }
                            onVisualStyleChange={(visualStyle) =>
                                void setAppearance({ visualStyle })
                            }
                            onAccentChange={(accent) =>
                                void setAppearance({ accent })
                            }
                            onBotanicalSceneChange={(botanicalScene) =>
                                void setAppearance({ botanicalScene })
                            }
                            onWallpaperChange={(patch) =>
                                void setAppearance(patch)
                            }
                            onDarkWallpaperModeChange={(darkWallpaperMode) =>
                                void setAppearance({ darkWallpaperMode })
                            }
                            onDarkWallpaperChange={(patch) =>
                                void setAppearance(patch)
                            }
                        />
                        {!desktopTopbar && (
                            <SettingsTopbarLink active={isSettingsPage} />
                        )}
                        {(user || !isAuthPage) && (
                            <Separator
                                orientation="vertical"
                                className="top-actions-separator"
                            />
                        )}
                        {user ? (
                            <TopbarUserMenu
                                user={user}
                                resolvedScheme={resolvedScheme}
                                desktopActive={hasVisibleDesktop}
                                logoutBusy={logoutBusy}
                                onRequestLogout={requestLogout}
                            />
                        ) : (
                            location.pathname !== routes.login &&
                            location.pathname !== routes.register && (
                                <Link
                                    to={authPath("login", location)}
                                    viewTransition
                                    className="user-link"
                                >
                                    <ChromeIcon
                                        name="login"
                                        fallback={LogIn}
                                        size="1em"
                                        className="icon-lg"
                                        aria-hidden="true"
                                    />
                                    <span>登录</span>
                                </Link>
                            )
                        )}
                    </nav>
                </header>
                {(!online || connectionError || syncFailed) && (
                    <aside
                        className="connection-banner"
                        data-banner-kind={
                            !online
                                ? "offline"
                                : connectionError
                                  ? "connection"
                                  : "sync"
                        }
                        role="status"
                        aria-live="polite"
                    >
                        <span>
                            {!online
                                ? "当前离线"
                                : connectionError
                                  ? "服务暂不可用"
                                  : "设置同步失败"}
                        </span>
                        {online && (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-banner-action="retry"
                                onClick={() => void retryConnection()}
                            >
                                重试
                            </Button>
                        )}
                    </aside>
                )}
                {serviceWorker.updateReady && (
                    <aside
                        className="connection-banner"
                        data-banner-kind="update"
                        role="status"
                        aria-live="polite"
                    >
                        <span>新版本已就绪</span>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            data-banner-action="refresh"
                            onClick={serviceWorker.reload}
                        >
                            刷新
                        </Button>
                    </aside>
                )}
                {error && <StatusBanner tone="error">{error}</StatusBanner>}
                <AlertDialog
                    open={logoutSession?.isCurrent() ?? false}
                    onOpenChange={(open) => {
                        if (!open && !logoutBusy) setLogoutSession(null);
                    }}
                >
                    <AlertDialogContent aria-label="退出登录确认">
                        <AlertDialogHeader>
                            <AlertDialogTitle>
                                清除本机草稿并退出？
                            </AlertDialogTitle>
                            <AlertDialogDescription>
                                {LOGOUT_DRAFT_WARNING}
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel
                                disabled={logoutBusy}
                                onClick={() => setLogoutSession(null)}
                            >
                                取消
                            </AlertDialogCancel>
                            <AlertDialogAction
                                type="button"
                                variant="destructive"
                                disabled={logoutBusy}
                                data-agent-confirm="退出当前账号登录"
                                onClick={() => void requestLogout(true)}
                            >
                                清除并退出
                            </AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
                <DesktopStage />
                <RouteErrorBoundary locationKey={location.pathname}>
                    <Suspense fallback={<RouteLoadingFallback />}>
                        <Outlet context={outletContext} />
                    </Suspense>
                </RouteErrorBoundary>
                <WorkspaceDock aiAvailable={aiModels.length > 0} />
                <CommandPaletteHost aiModels={aiModels} />
            </div>
        </DesktopCoordinator>
    );
}

function HomeRoute() {
    return null;
}

function AskRoute() {
    const { user } = useAppState();
    return user ? null : <AskPage />;
}

function SettingsRoute() {
    const { pathname } = useLocation();
    return settingsTab(pathname) !== null ? null : <SettingsPage />;
}

function AccountRoute() {
    const { user } = useAppState();
    return user ? null : <AccountPage />;
}

export function AdminAuthGate({ children }: { children: ReactNode }) {
    return (
        <AuthGate
            fallback={
                <LoadingState className="page" announce>
                    加载中…
                </LoadingState>
            }
        >
            {children}
        </AuthGate>
    );
}

function TrashRoute() {
    const { user } = useAppState();
    return user ? null : <TrashPage />;
}
export function App() {
    const [router] = useState(() =>
        createBrowserRouter([
            {
                path: routes.home,
                element: (
                    <AppState>
                        <TooltipProvider>
                            <DockProvider>
                                <NavigationGuardProvider>
                                    <Layout />
                                </NavigationGuardProvider>
                            </DockProvider>
                        </TooltipProvider>
                    </AppState>
                ),
                // Page links need the data router's navigation options, including
                // viewTransition; descendant <Routes> would discard them.
                children: [
                    { index: true, element: <HomeRoute /> },
                    { path: routes.designLab, element: <DesignLab /> },
                    { path: "/design-lab/motion", element: <MotionLab /> },
                    { path: "/design-lab/windows", element: <WindowLab /> },
                    { path: "/design-lab/accent", element: <AccentLab /> },
                    { path: "/design-lab/palette", element: <PaletteLab /> },
                    {
                        path: "/design-lab/illustrations",
                        element: <IllustrationLab />,
                    },
                    { path: routes.login, element: <AuthPage kind="login" /> },
                    {
                        path: routes.register,
                        element: <AuthPage kind="register" />,
                    },
                    {
                        path: `${routes.settings()}/*`,
                        element: <SettingsRoute />,
                    },
                    // Signed-in users see /ask and /ask/:id as the AI window; the
                    // route only renders the guest sign-in prompt.
                    { path: `${routes.ask}/:id?`, element: <AskRoute /> },
                    { path: routes.account, element: <AccountRoute /> },
                    {
                        path: `${routes.admin()}/overview`,
                        element: <Navigate to={routes.admin()} replace />,
                    },
                    {
                        path: `${routes.admin()}/*`,
                        element: (
                            <AdminAuthGate>
                                <AdminPage />
                            </AdminAuthGate>
                        ),
                    },
                    { path: routes.trash, element: <TrashRoute /> },
                    { path: routes.share, element: <SharePage /> },
                    {
                        path: "/design-lab/omnibox",
                        element: <OmniboxLab />,
                    },
                    { path: "*", element: <NotFoundPage /> },
                ],
            },
        ]),
    );
    return <RouterProvider router={router} />;
}
