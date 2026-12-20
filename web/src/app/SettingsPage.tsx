import type {
    DarkWallpaperMode,
    GlassIntensity,
    TabIcon,
} from "@shared/contracts.ts";
import type { DockEdge } from "@shared/dock.ts";
import { type EngineId, SEARCH_ENGINES } from "@shared/engines.ts";
import {
    type BotanicalSpecies,
    parseWallpaperSource,
    type WallpaperComposition,
} from "@shared/wallpaper.ts";
import {
    DEFAULT_WALLPAPER_PRESENTATION,
    purgeWallpaperPresentation,
    touchWallpaperPresentation,
    type WallpaperPresentation,
    wallpaperPresentation,
} from "@shared/wallpaper-presentation.ts";
import {
    Check,
    ChevronDown,
    ChevronRight,
    Crop,
    MoreHorizontal,
    Trash2,
    Upload,
} from "lucide-react";
import { AccentSwatches } from "../components/searcher/AccentSwatches.tsx";
import {
    APPEARANCE_PRESETS,
    applyAppearancePresetPatch,
    matchAppearancePreset,
    resolveActiveCustomWallpaperSlot,
} from "../components/searcher/appearance-presets.ts";
import { ThemeChoices } from "../components/searcher/ThemeChoices.tsx";
import { isHighContrastTheme } from "../design-system/theme.ts";
import { runThemeIrisTransition } from "../design-system/theme-transition.ts";
import {
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import {
    ActionGroup,
    SettingsGroup,
    SettingsRow,
    StatusBanner,
} from "../components/searcher/semantic.tsx";
import { Badge } from "../components/ui/badge.tsx";
import { Button } from "../components/ui/button.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../components/ui/dropdown-menu.tsx";
import { useEscapeLayer } from "../components/ui/escape-layer-stack.tsx";
import { focusContainer } from "../components/ui/focus-recovery.ts";
import { Input } from "../components/ui/input.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../components/ui/select.tsx";
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group.tsx";
import { Switch } from "../components/ui/switch.tsx";
import { WallpaperCompositionDialog } from "../components/wallpaper/WallpaperCompositionDialog.tsx";
import { WallpaperSurface } from "../components/wallpaper/WallpaperSurface.tsx";
import { WallpaperStageContextPreview } from "../components/wallpaper/WallpaperStageContextPreview.tsx";
import { useWallpaperAccent } from "../components/wallpaper/wallpaper-accent-source.ts";
import { resolveBackdropPolarity } from "../design-system/wallpaper-accent.ts";
import { BotanicalSceneChoices } from "../components/searcher/BotanicalSceneChoices.tsx";
import {
    buildDarkWallpaperSelectionPatch,
    buildWallpaperSelectionPatch,
    DARK_WALLPAPER_MODE_CHOICES,
    type WallpaperHistoryRecord,
} from "../components/wallpaper/wallpaper-choices.ts";
export type { WallpaperHistoryRecord };
import { api, ApiError } from "../lib/api.ts";
import { ShortcutsSettings } from "../features/shortcuts/ShortcutsSettings.tsx";
import { DataPortabilitySection } from "../features/portability/DataPortabilitySection.tsx";
import { BookmarkletSection } from "../features/share/BookmarkletSection.tsx";
import {
    DOCK_EDGE_OPTIONS,
    DOCK_SYSTEM_ITEMS,
} from "../features/dock/DockOrderList.tsx";
import { useDock } from "../features/dock/DockProvider.tsx";
import { MEDIA_QUERIES } from "../design-system/breakpoints.ts";
import { AiSettings } from "./AiSettings.tsx";
import { NotFoundContent } from "./NotFoundPage.tsx";
import { routes, type SettingsTab, settingsTab } from "./routes.ts";
import { SettingsShell } from "./SettingsShell.tsx";
import { ConfirmAlertDialog } from "./shared-ui.tsx";
import "./settings.css";
import {
    describeHomeMasthead,
    HOME_MASTHEAD_PRESET_CHOICES,
    type HomeMastheadPreset,
    homeMastheadPresetPatch,
    resolveHomeMastheadMode,
} from "./home-masthead-presets.ts";
import { type Appearance, useAppState } from "./state.tsx";
import { type PageHost, usePagePresenter } from "./page-host.tsx";

const GLASS_CHOICES = [
    ["off", "关闭"],
    ["soft", "雾面"],
    ["regular", "磨砂"],
    ["clear", "通透"],
] as const satisfies readonly (readonly [GlassIntensity, string])[];

const DARK_WALLPAPER_MODE_DESCRIPTIONS: Readonly<
    Record<DarkWallpaperMode, string>
> = {
    follow: "与浅色相同",
    ambient: "柔和流光暗底",
    canvas: "纯色暗底",
    custom: "深浅色分别设置",
};

const REDUCED_TRANSPARENCY_QUERY = "(prefers-reduced-transparency: reduce)";

/** OS 的「减少透明度」偏好；它优先于用户选择的玻璃档位。 */
function useReducedTransparency(): boolean {
    return useSyncExternalStore(
        (onChange) => {
            const media = globalThis.matchMedia(REDUCED_TRANSPARENCY_QUERY);
            media.addEventListener("change", onChange);
            return () => media.removeEventListener("change", onChange);
        },
        () => globalThis.matchMedia(REDUCED_TRANSPARENCY_QUERY).matches,
        () => false,
    );
}

/**
 * A wallpaper card's hover-revealed menu button covers part of its thumbnail,
 * so Escape hides it until the pointer leaves the card (WCAG 1.4.13). Touch
 * shows the button all the time, so only a hovering pointer counts.
 */
function useDismissibleCardHover() {
    const [hovered, setHovered] = useState<string | null>(null);
    const [dismissed, setDismissed] = useState(false);
    useEscapeLayer(
        hovered !== null && !dismissed,
        () => setDismissed(true),
        "overlay",
    );
    return {
        isDismissed: (id: string) => dismissed && hovered === id,
        handlers: (id: string) => ({
            onPointerEnter: (event: ReactPointerEvent) => {
                if (event.pointerType === "touch") return;
                setHovered(id);
                setDismissed(false);
            },
            onPointerLeave: () => {
                setHovered((current) => current === id ? null : current);
                setDismissed(false);
            },
        }),
    };
}

function Choices<T extends string>({
    title,
    description,
    value,
    values,
    control,
    select,
}: {
    title: string;
    description?: ReactNode;
    value: string;
    values: readonly (readonly [T, string])[];
    control: "select" | "segmented";
    select: (v: T) => void;
}) {
    const input = control === "select"
        ? (
            <div className="settings-choice-select flex justify-end max-w-full">
                <Select
                    items={values.map(([id, label]) => ({ value: id, label }))}
                    value={value as T}
                    onValueChange={(next) => {
                        if (next !== null) select(next as T);
                    }}
                >
                    <SelectTrigger aria-label={title}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="end">
                        {values.map(([id, label]) => (
                            <SelectItem key={id} value={id}>
                                {label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
        )
        : (
            <RadioGroup
                variant="segmented"
                value={value}
                onValueChange={(next) => select(next as T)}
                aria-label={title}
            >
                {values.map(([id, label]) => (
                    <RadioGroupItem key={id} value={id}>
                        {label}
                    </RadioGroupItem>
                ))}
            </RadioGroup>
        );
    return (
        <SettingsRow title={title} description={description}>
            {input}
        </SettingsRow>
    );
}

function SwitchRow({
    title,
    description,
    checked,
    onCheckedChange,
    ariaLabel,
    testId,
}: {
    title: string;
    description?: ReactNode;
    checked: boolean;
    onCheckedChange: (checked: boolean) => void;
    ariaLabel?: string;
    testId?: string;
}) {
    return (
        <SettingsRow title={title} description={description}>
            <Switch
                checked={checked}
                onCheckedChange={onCheckedChange}
                aria-label={ariaLabel ?? title}
                data-testid={testId}
            />
        </SettingsRow>
    );
}

function NavSettingsRow({
    title,
    description,
    badge,
    to,
    Link,
}: {
    title: string;
    description?: string;
    badge?: string;
    to: string;
    Link: PageHost["Link"];
}) {
    return (
        <SettingsRow
            title={badge
                ? (
                    <span className="settings-row-title-inline inline-flex items-center gap-1.5">
                        <span>{title}</span>
                        <Badge variant="secondary">{badge}</Badge>
                    </span>
                )
                : title}
            description={description}
        >
            <Button
                variant="ghost"
                size="sm"
                aria-label={`打开${title}`}
                render={<Link to={to} viewTransition />}
            >
                打开
                <ChevronRight
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
            </Button>
        </SettingsRow>
    );
}

function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
            typeof reader.result === "string"
                ? resolve(reader.result)
                : reject(new Error("读取本地壁纸文件失败"));
        reader.onerror = () => reject(new Error("读取本地壁纸文件失败"));
        reader.readAsDataURL(file);
    });
}

function toastErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof ApiError) return error.message;
    if (error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)) {
        return error.message;
    }
    return fallback;
}

function WallpaperHistoryCard({
    record,
    index,
    isLight,
    isDark,
    isCustomDarkMode,
    activeSlot,
    hoverDismissed,
    hoverHandlers,
    onPreview,
    onSetCurrent,
    onDelete,
}: {
    record: WallpaperHistoryRecord;
    index: number;
    isLight: boolean;
    isDark: boolean;
    isCustomDarkMode: boolean;
    activeSlot: "light" | "dark";
    hoverDismissed: boolean;
    hoverHandlers: {
        onPointerEnter: (event: ReactPointerEvent) => void;
        onPointerLeave: () => void;
    };
    onPreview: () => void;
    onSetCurrent: (slot?: "light" | "dark") => void;
    onDelete: () => void;
}) {
    const isCurrent = isCustomDarkMode ? (isLight || isDark) : isLight;
    const badgeText = isCustomDarkMode
        ? (isLight && isDark ? "浅色 · 深色" : isLight ? "浅色" : "深色")
        : "当前壁纸";

    const slotMenuItems: {
        key: string;
        disabled?: boolean;
        onClick?: () => void;
        testId: string;
        label: string;
    }[] = isCustomDarkMode
        ? [
            {
                key: "light",
                disabled: isLight,
                onClick: () => onSetCurrent("light"),
                testId: activeSlot === "light"
                    ? "wallpaper-menu-set-current"
                    : "wallpaper-menu-set-light",
                label: isLight ? "浅色使用中" : "设为浅色",
            },
            {
                key: "dark",
                disabled: isDark,
                onClick: () => onSetCurrent("dark"),
                testId: activeSlot === "dark"
                    ? "wallpaper-menu-set-current"
                    : "wallpaper-menu-set-dark",
                label: isDark ? "深色使用中" : "设为深色",
            },
        ]
        : [{
            key: "current",
            disabled: isLight,
            onClick: isLight ? undefined : () => onSetCurrent(),
            testId: "wallpaper-menu-set-current",
            label: isLight ? "使用中" : "设为当前",
        }];

    return (
        <div
            className="wallpaper-card"
            data-current={isCurrent ? "true" : undefined}
            data-hover-dismissed={hoverDismissed || undefined}
            {...hoverHandlers}
            data-testid={`wallpaper-history-item-${record.id}`}
        >
            <button
                type="button"
                className="wallpaper-card__main"
                onClick={onPreview}
                aria-label={`预览与调整构图：壁纸 ${index + 1}${
                    isCurrent ? `（${badgeText}）` : ""
                }`}
                data-testid={`wallpaper-card-preview-btn-${record.id}`}
            >
                <img
                    className="wallpaper-card__thumbnail"
                    src={record.url}
                    alt={`壁纸 ${index + 1}`}
                    width={160}
                    height={160}
                    loading="lazy"
                />
            </button>
            {isCurrent && (
                <div
                    className="wallpaper-card__current-badge"
                    data-testid="wallpaper-current-badge"
                >
                    <Check size="1em" className="icon-sm shrink-0" />
                    <span>{badgeText}</span>
                </div>
            )}
            <div className="wallpaper-card__actions">
                <DropdownMenu>
                    <DropdownMenuTrigger
                        className="wallpaper-card__menu-trigger"
                        aria-label={`壁纸操作菜单：壁纸 ${index + 1}`}
                        data-testid={`wallpaper-menu-trigger-${record.id}`}
                    >
                        <MoreHorizontal size="1em" className="icon-md" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        {slotMenuItems.map((item) => (
                            <DropdownMenuItem
                                key={item.key}
                                disabled={item.disabled}
                                onClick={item.onClick}
                                data-testid={item.testId}
                            >
                                <Check
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>{item.label}</span>
                            </DropdownMenuItem>
                        ))}
                        <DropdownMenuItem
                            onClick={onPreview}
                            data-testid="wallpaper-menu-adjust-focal"
                        >
                            <Crop
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>调整构图</span>
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                            variant="destructive"
                            onClick={onDelete}
                            data-testid="wallpaper-menu-delete"
                        >
                            <Trash2
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>删除</span>
                        </DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </div>
    );
}

export interface SettingsPanelProps {
    host: PageHost;
    tab?: SettingsTab;
}

export function SettingsPage() {
    return <SettingsContent host={usePagePresenter()} />;
}

export function SettingsContent({ host }: { host: PageHost }) {
    const tab = settingsTab(host.location.pathname);
    if (!tab) {
        return (
            <NotFoundContent
                parent={{ label: "设置", to: routes.settings() }}
                location={host.location}
                Link={host.Link}
            />
        );
    }
    return (
        <SettingsShell current={tab} host={host}>
            <SettingsPanel host={host} tab={tab} />
        </SettingsShell>
    );
}

export function SettingsPanel({ host, tab: tabProp }: SettingsPanelProps) {
    const { location, Link } = host;
    const {
        appearance,
        resolvedScheme,
        effectiveWallpaper,
        setAppearance,
        user,
        authSession,
        settleAppearanceSync,
    } = useAppState();
    const isAdmin = user?.role === "admin";
    const dock = useDock();
    const [isMobileViewport, setIsMobileViewport] = useState(() =>
        typeof globalThis.matchMedia !== "undefined"
            ? globalThis.matchMedia(MEDIA_QUERIES.belowMedium).matches
            : false
    );
    useEffect(() => {
        if (typeof globalThis.matchMedia === "undefined") return;
        const media = globalThis.matchMedia(MEDIA_QUERIES.belowMedium);
        const change = () => setIsMobileViewport(media.matches);
        media.addEventListener("change", change);
        return () => media.removeEventListener("change", change);
    }, []);
    const [dockSystemEntriesOpen, setDockSystemEntriesOpen] = useState(false);
    const dockSectionRef = useRef<HTMLElement | null>(null);
    const focusDockSettings = (
        location.state as { focusDockSettings?: number } | null
    )?.focusDockSettings;
    const reducedTransparency = useReducedTransparency();
    const highContrast = isHighContrastTheme(appearance.theme);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const [wallpaperHistory, setWallpaperHistory] = useState<
        WallpaperHistoryRecord[]
    >([]);
    const [uploadingWallpaper, setUploadingWallpaper] = useState(false);
    const isCustomDarkMode = appearance.darkWallpaperMode === "custom";
    const [editingSlot, setEditingSlot] = useState<"light" | "dark">(
        resolvedScheme,
    );
    const activeSlot: "light" | "dark" = isCustomDarkMode
        ? editingSlot
        : "light";
    const slotWallpaper = activeSlot === "dark"
        ? appearance.darkWallpaper
        : appearance.wallpaper;
    const protectedSlots = [appearance.wallpaper, appearance.darkWallpaper];
    const slotPatch = (
        nextUrl: string,
        presentations?: Record<string, WallpaperPresentation>,
    ): Partial<Appearance> => ({
        [activeSlot === "dark" ? "darkWallpaper" : "wallpaper"]: nextUrl,
        ...(presentations ? { wallpaperPresentations: presentations } : {}),
    });
    const currentWallpaperSource = parseWallpaperSource(slotWallpaper);
    const hasImageWallpaper = Boolean(slotWallpaper);
    const activePresetWallpaperSlot = resolveActiveCustomWallpaperSlot({
        scheme: resolvedScheme,
        wallpaper: appearance.wallpaper,
        darkWallpaper: appearance.darkWallpaper,
        darkWallpaperMode: appearance.darkWallpaperMode,
    });
    const hasBotanicalScene = appearance.botanicalScene !== null;
    const [lastBotanicalSpecies, setLastBotanicalSpecies] = useState<
        BotanicalSpecies
    >(appearance.botanicalScene ?? "auto");
    useEffect(() => {
        if (appearance.botanicalScene) {
            setLastBotanicalSpecies(appearance.botanicalScene);
        }
    }, [appearance.botanicalScene]);
    const currentSourceHidden = currentWallpaperSource?.type === "uploaded" ||
        slotWallpaper.startsWith("data:");
    const [wallpaperDraft, setWallpaperDraft] = useState<string>(
        currentSourceHidden ? "" : slotWallpaper,
    );
    const [draftError, setDraftError] = useState<string | null>(null);
    const [isApplyingDraft, setIsApplyingDraft] = useState(false);
    const [compositionTarget, setCompositionTarget] = useState<
        WallpaperHistoryRecord | null
    >(null);
    const [deleteTarget, setDeleteTarget] = useState<
        WallpaperHistoryRecord | null
    >(null);
    const [isDeleting, setIsDeleting] = useState(false);
    const [mastheadDetailsOpen, setMastheadDetailsOpen] = useState(false);
    const [advancedAppearanceOpen, setAdvancedAppearanceOpen] = useState(false);
    const cardHover = useDismissibleCardHover();
    const [toast, setToast] = useState<
        { message: string; tone: "success" | "error" } | null
    >(null);
    const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
        undefined,
    );
    const tab = tabProp ?? settingsTab(location.pathname);

    const isStillActive = () => mounted.current && authSession.isCurrent();

    const showToast = (
        message: string,
        tone: "success" | "error" = "success",
    ) => {
        if (!isStillActive()) return;
        clearTimeout(toastTimerRef.current);
        setToast({ message, tone });
        toastTimerRef.current = setTimeout(() => {
            setToast(null);
            toastTimerRef.current = undefined;
        }, tone === "error" ? 4500 : 3000);
    };

    useEffect(() => {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = undefined;
        setToast(null);
    }, [tab]);

    useEffect(() => () => clearTimeout(toastTimerRef.current), []);

    useEffect(() => {
        setWallpaperDraft(
            parseWallpaperSource(slotWallpaper)?.type === "remote"
                ? slotWallpaper
                : "",
        );
        setDraftError(null);
    }, [slotWallpaper]);

    const stageSource = isCustomDarkMode
        ? slotWallpaper
        : resolvedScheme === "dark"
        ? effectiveWallpaper.source
        : appearance.wallpaper;
    const stageMode: "image" | "ambient" | "canvas" = isCustomDarkMode
        ? (slotWallpaper ? "image" : "canvas")
        : resolvedScheme === "dark"
        ? effectiveWallpaper.renderMode
        : (appearance.wallpaper ? "image" : "canvas");
    const stageAccent = useWallpaperAccent(
        stageMode === "image" ? stageSource : "",
    );
    const stagePolarity = stageMode === "image" && stageSource
        ? resolveBackdropPolarity({
            scheme: isCustomDarkMode ? activeSlot : resolvedScheme,
            lightness: stageAccent?.darkTone.lightness ?? null,
        })
        : undefined;
    const currentPresentation = useMemo<WallpaperPresentation>(
        () =>
            stageSource
                ? wallpaperPresentation(
                    stageSource,
                    appearance.wallpaperPresentations,
                )
                : DEFAULT_WALLPAPER_PRESENTATION,
        [stageSource, appearance.wallpaperPresentations],
    );

    useEffect(() => {
        setWallpaperHistory([]);
        if (!user) return;
        let cancelled = false;
        void api<WallpaperHistoryRecord[]>("/api/wallpaper")
            .then((records) => {
                if (!cancelled) setWallpaperHistory(records.slice(0, 5));
            })
            .catch(() => {
                // Gracefully tolerate network failure
            });
        return () => {
            cancelled = true;
        };
    }, [authSession, user?.id]);

    async function runAppearanceAction(
        patch: Partial<Appearance>,
        successMessage: string,
        errorFallback: string,
    ) {
        try {
            await setAppearance(patch);
            showToast(successMessage, "success");
        } catch (error) {
            showToast(toastErrorMessage(error, errorFallback), "error");
        }
    }

    async function syncUploadedWallpaperAsset(
        url: string,
        init: RequestInit,
    ): Promise<{ uploaded: boolean; active: boolean }> {
        const parsed = parseWallpaperSource(url);
        if (!user || parsed?.type !== "uploaded") {
            return { uploaded: false, active: true };
        }
        await settleAppearanceSync();
        if (!isStillActive()) return { uploaded: true, active: false };
        const uuid = parsed.value.replace("/api/wallpaper/", "");
        await api(`/api/wallpaper/${uuid}`, init);
        return { uploaded: true, active: isStillActive() };
    }

    async function handleWallpaperUpload(file: File) {
        if (file.size > 5 * 1024 * 1024) {
            showToast("壁纸不能超过 5 MB", "error");
            return;
        }
        setUploadingWallpaper(true);
        try {
            let url: string;
            let id: string;
            if (user) {
                await settleAppearanceSync();
                if (!isStillActive()) return;
                const form = new FormData();
                form.append("image", file);
                const res = await api<{ url: string; id?: string }>(
                    "/api/wallpaper",
                    { method: "POST", body: form },
                );
                url = res.url;
                id = res.id ?? res.url.replace("/api/wallpaper/", "");
            } else {
                url = await readFileAsDataUrl(file);
                id = "guest-" + Date.now();
            }
            if (!isStillActive()) return;
            const existingPres = wallpaperPresentation(
                url,
                appearance.wallpaperPresentations,
            );
            const nextRecords = touchWallpaperPresentation(
                { ...appearance.wallpaperPresentations },
                url,
                { ...existingPres, composition: { focalX: 0.5, focalY: 0.5 } },
                protectedSlots,
            );
            await setAppearance(slotPatch(url, nextRecords));
            if (!isStillActive()) return;
            setWallpaperHistory((current) =>
                [
                    { id, url, focalX: 0.5, focalY: 0.5 },
                    ...current.filter((item) =>
                        item.id !== id && item.url !== url
                    ),
                ].slice(0, 5)
            );
            showToast(
                user ? "已上传并应用壁纸" : "已应用壁纸",
                "success",
            );
        } catch (error) {
            showToast(toastErrorMessage(error, "上传壁纸失败"), "error");
        } finally {
            if (authSession.isCurrent()) setUploadingWallpaper(false);
        }
    }

    async function handleApplyDraft() {
        const trimmed = wallpaperDraft.trim();
        if (!trimmed || trimmed === slotWallpaper || isApplyingDraft) return;
        const parsed = parseWallpaperSource(trimmed);
        if (!parsed || parsed.type !== "remote") {
            setDraftError("请输入 HTTPS 图片链接");
            return;
        }
        setDraftError(null);
        setIsApplyingDraft(true);
        try {
            const nextRecords = touchWallpaperPresentation(
                { ...appearance.wallpaperPresentations },
                parsed.value,
                undefined,
                protectedSlots,
            );
            await setAppearance(slotPatch(parsed.value, nextRecords));
            showToast("壁纸已更新");
        } catch {
            if (authSession.isCurrent()) setDraftError("同步壁纸失败，请重试");
        } finally {
            if (authSession.isCurrent()) setIsApplyingDraft(false);
        }
    }

    async function handleToggleBotanicalScene(enabled: boolean) {
        const nextScene = enabled ? lastBotanicalSpecies : null;
        if (nextScene === appearance.botanicalScene) return;
        await runAppearanceAction(
            { botanicalScene: nextScene },
            enabled ? "已启用内置插画" : "已停用内置插画",
            "切换内置插画失败，请重试",
        );
    }

    async function handleSelectBotanicalScene(species: BotanicalSpecies) {
        setLastBotanicalSpecies(species);
        if (species === appearance.botanicalScene) return;
        await runAppearanceAction(
            { botanicalScene: species },
            "已切换插画枝型",
            "设置内置插画失败，请重试",
        );
    }

    function handleSetCurrentFromHistory(
        record: WallpaperHistoryRecord,
        targetSlot: "light" | "dark" = activeSlot,
    ) {
        return runAppearanceAction(
            targetSlot === "dark"
                ? buildDarkWallpaperSelectionPatch(
                    record,
                    appearance.wallpaperPresentations,
                    [appearance.wallpaper],
                )
                : buildWallpaperSelectionPatch(
                    record,
                    appearance.wallpaperPresentations,
                    [appearance.darkWallpaper],
                ),
            "已设为当前壁纸",
            "切换壁纸失败，请重试",
        );
    }

    async function persistComposition(
        focal: WallpaperComposition,
        setAsCurrent: boolean,
    ) {
        if (!compositionTarget) return;
        const target = compositionTarget;
        try {
            const targetPres = wallpaperPresentation(
                target.url,
                appearance.wallpaperPresentations,
            );
            const nextRecords = touchWallpaperPresentation(
                { ...appearance.wallpaperPresentations },
                target.url,
                { ...targetPres, composition: focal },
                protectedSlots,
            );
            const { uploaded, active } = await syncUploadedWallpaperAsset(
                target.url,
                {
                    method: "PATCH",
                    body: JSON.stringify({
                        focalX: focal.focalX,
                        focalY: focal.focalY,
                    }),
                    headers: { "Content-Type": "application/json" },
                },
            );
            if (!active) return;
            if (setAsCurrent) {
                await setAppearance(slotPatch(target.url, nextRecords));
            } else {
                const isCurrent = appearance.wallpaper === target.url ||
                    appearance.darkWallpaper === target.url;
                await setAppearance(
                    { wallpaperPresentations: nextRecords },
                    { sync: !uploaded && isCurrent },
                );
            }
            if (!isStillActive()) return;
            setWallpaperHistory((prev) =>
                prev.map((item) =>
                    item.id === target.id
                        ? {
                            ...item,
                            focalX: focal.focalX,
                            focalY: focal.focalY,
                        }
                        : item
                )
            );
            showToast(
                setAsCurrent ? "已应用壁纸并保存构图" : "构图已保存",
                "success",
            );
        } catch (error) {
            showToast(
                toastErrorMessage(
                    error,
                    setAsCurrent
                        ? "设置壁纸失败，请重试"
                        : "保存构图失败，请重试",
                ),
                "error",
            );
            throw error; // Rethrow so composition dialog stays open
        }
    }

    async function handleConfirmDelete() {
        if (!deleteTarget) return;
        const target = deleteTarget;
        setIsDeleting(true);
        try {
            const isLightCurrent = appearance.wallpaper === target.url;
            const isDarkCurrent = appearance.darkWallpaper === target.url;
            const isCurrent = isLightCurrent || isDarkCurrent;
            const { active } = await syncUploadedWallpaperAsset(target.url, {
                method: "DELETE",
            });
            if (!active) return;
            const nextRecords = purgeWallpaperPresentation(
                { ...appearance.wallpaperPresentations },
                target.url,
            );
            await setAppearance(
                {
                    ...(isLightCurrent ? { wallpaper: "" } : {}),
                    ...(isDarkCurrent ? { darkWallpaper: "" } : {}),
                    wallpaperPresentations: nextRecords,
                },
                { sync: false },
            );
            showToast(
                isCurrent ? "壁纸已删除，已恢复默认" : "壁纸已删除",
            );
            if (!isStillActive()) return;
            setWallpaperHistory((prev) =>
                prev.filter((item) => item.id !== target.id)
            );
            setDeleteTarget(null);
        } catch (error) {
            showToast(
                toastErrorMessage(error, "删除壁纸失败，请重试"),
                "error",
            );
        } finally {
            if (authSession.isCurrent()) setIsDeleting(false);
        }
    }

    function patchAppearance(patch: Partial<Appearance>) {
        void setAppearance(patch).catch((error: unknown) => {
            showToast(
                toastErrorMessage(error, "保存设置失败，请重试"),
                "error",
            );
        });
    }

    function set<K extends keyof Appearance>(key: K, value: Appearance[K]) {
        patchAppearance({ [key]: value });
    }

    useEffect(() => {
        if (tab !== "general" || !host.active || !user || !focusDockSettings) {
            return;
        }
        setDockSystemEntriesOpen(true);
        const frame = requestAnimationFrame(() => {
            const reducedMotion =
                typeof globalThis.matchMedia !== "undefined" &&
                globalThis.matchMedia("(prefers-reduced-motion: reduce)")
                    .matches;
            dockSectionRef.current?.scrollIntoView({
                behavior: reducedMotion ? "auto" : "smooth",
                block: "start",
            });
        });
        return () => cancelAnimationFrame(frame);
    }, [tab, host.active, user, focusDockSettings]);

    if (!tab) {
        return (
            <NotFoundContent
                parent={{ label: "设置", to: routes.settings() }}
                location={host.location}
                Link={host.Link}
            />
        );
    }

    const deleteTargetIsCurrent = Boolean(
        deleteTarget &&
            (appearance.wallpaper === deleteTarget.url ||
                appearance.darkWallpaper === deleteTarget.url),
    );
    const showCurrentBackdrop = Boolean(stageSource) || hasBotanicalScene ||
        (resolvedScheme === "dark" &&
            appearance.darkWallpaperMode !== "follow");
    const mastheadMode = resolveHomeMastheadMode(appearance, Boolean(user));
    const mastheadDescription = describeHomeMasthead(appearance, Boolean(user));

    return (
        <>
            {tab === "general" && (
                <>
                    <SettingsGroup title="搜索">
                        <Choices
                            title="搜索引擎"
                            value={appearance.engine}
                            control="select"
                            values={SEARCH_ENGINES.map((e) =>
                                [e.id, e.label] as const
                            )}
                            select={(v) => set("engine", v as EngineId)}
                        />
                        <Choices
                            title="打开方式"
                            value={appearance.target}
                            control="segmented"
                            values={[
                                ["current", "当前标签页"],
                                ["new_tab", "新标签页"],
                            ] as const}
                            select={(v) => set("target", v)}
                        />
                    </SettingsGroup>
                    <SettingsGroup title="首页显示">
                        {user && (
                            <SwitchRow
                                title="显示应用名称"
                                checked={appearance.showAppLabels}
                                onCheckedChange={(v) => set("showAppLabels", v)}
                            />
                        )}
                        <SettingsRow
                            title="首页刊头"
                            description={mastheadMode === "custom"
                                ? `自定义：${mastheadDescription}`
                                : mastheadDescription}
                        >
                            <RadioGroup
                                variant="segmented"
                                value={mastheadMode === "custom"
                                    ? ""
                                    : mastheadMode}
                                onValueChange={(next) =>
                                    patchAppearance(
                                        homeMastheadPresetPatch(
                                            next as HomeMastheadPreset,
                                            Boolean(user),
                                        ),
                                    )}
                                aria-label="首页刊头"
                                data-testid="home-masthead-preset-group"
                            >
                                {HOME_MASTHEAD_PRESET_CHOICES.map((
                                    [id, label],
                                ) => (
                                    <RadioGroupItem
                                        key={id}
                                        value={id}
                                        data-testid={`home-masthead-preset-${id}`}
                                    >
                                        {label}
                                    </RadioGroupItem>
                                ))}
                            </RadioGroup>
                        </SettingsRow>
                        <SettingsRow title="刊头细调">
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-expanded={mastheadDetailsOpen}
                                aria-controls="home-masthead-custom-options"
                                onClick={() =>
                                    setMastheadDetailsOpen((open) => !open)}
                                data-testid="home-masthead-details-toggle"
                            >
                                <span>
                                    {mastheadDetailsOpen ? "收起" : "细调"}
                                </span>
                                <ChevronDown
                                    size="1em"
                                    className="icon-sm settings-disclosure-chevron"
                                    data-expanded={mastheadDetailsOpen ||
                                        undefined}
                                    aria-hidden="true"
                                />
                            </Button>
                        </SettingsRow>
                        {mastheadDetailsOpen && (
                            <div
                                id="home-masthead-custom-options"
                                className="settings-disclosure-rows"
                            >
                                <SwitchRow
                                    title="显示日期"
                                    checked={appearance.showHomeDate}
                                    onCheckedChange={(v) =>
                                        set("showHomeDate", v)}
                                />
                                <SwitchRow
                                    title="显示时间"
                                    checked={appearance.showHomeTime}
                                    onCheckedChange={(v) =>
                                        set("showHomeTime", v)}
                                />
                                {user && (
                                    <SwitchRow
                                        title="继续上次内容"
                                        description="上次的笔记或 AI 对话"
                                        checked={appearance.showHomeContinue}
                                        onCheckedChange={(v) =>
                                            set("showHomeContinue", v)}
                                    />
                                )}
                                <SwitchRow
                                    title="小屏默认收起"
                                    checked={appearance.homeMastheadCollapsed}
                                    onCheckedChange={(v) =>
                                        set("homeMastheadCollapsed", v)}
                                />
                            </div>
                        )}
                    </SettingsGroup>
                    {user && (
                        <SettingsGroup
                            ref={dockSectionRef}
                            id="settings-dock"
                            data-dock-settings
                            title="任务栏"
                        >
                            {!isMobileViewport && (
                                <>
                                    <SettingsRow title="位置">
                                        <RadioGroup
                                            variant="segmented"
                                            value={dock.layout.edge}
                                            onValueChange={(value) =>
                                                dock.setLayout({
                                                    edge: value as DockEdge,
                                                })}
                                            aria-label="任务栏位置"
                                        >
                                            {DOCK_EDGE_OPTIONS.map((
                                                { edge, label },
                                            ) => (
                                                <RadioGroupItem
                                                    key={edge}
                                                    value={edge}
                                                    data-dock-edge={edge}
                                                >
                                                    {label}
                                                </RadioGroupItem>
                                            ))}
                                        </RadioGroup>
                                    </SettingsRow>
                                    <SettingsRow title="自动隐藏">
                                        <Switch
                                            checked={dock.layout.autoHide}
                                            onCheckedChange={(autoHide) =>
                                                dock.setLayout({
                                                    autoHide,
                                                })}
                                            aria-label="自动隐藏任务栏"
                                            data-dock-auto-hide-toggle
                                            data-testid="dock-auto-hide-toggle"
                                        />
                                    </SettingsRow>
                                </>
                            )}
                            <SwitchRow
                                title="收起为悬浮球"
                                checked={dock.layout.collapsed}
                                onCheckedChange={(collapsed) =>
                                    dock.setLayout({ collapsed })}
                                testId="dock-collapse-toggle"
                            />
                            <SettingsRow title="系统入口">
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    aria-expanded={dockSystemEntriesOpen}
                                    aria-controls="settings-dock-system-entries"
                                    onClick={() =>
                                        setDockSystemEntriesOpen((open) =>
                                            !open
                                        )}
                                    data-testid="dock-system-entries-toggle"
                                >
                                    <span>
                                        {dockSystemEntriesOpen
                                            ? "收起"
                                            : "展开"}
                                    </span>
                                    <ChevronDown
                                        size="1em"
                                        className="icon-sm settings-disclosure-chevron"
                                        data-expanded={dockSystemEntriesOpen ||
                                            undefined}
                                        aria-hidden="true"
                                    />
                                </Button>
                            </SettingsRow>
                            {dockSystemEntriesOpen && (
                                <div
                                    id="settings-dock-system-entries"
                                    className="settings-disclosure-rows"
                                >
                                    {dock.preferences.systemOrder.map(
                                        (id) => {
                                            const { label, icon: Icon } =
                                                DOCK_SYSTEM_ITEMS[id];
                                            return (
                                                <SettingsRow
                                                    key={id}
                                                    title={
                                                        <span className="settings-dock-system-label inline-flex items-center gap-3 [&_svg]:text-[var(--muted)]">
                                                            <Icon
                                                                size="1em"
                                                                className="icon-md"
                                                                aria-hidden="true"
                                                            />
                                                            {label}
                                                        </span>
                                                    }
                                                >
                                                    <Switch
                                                        checked={!dock
                                                            .preferences
                                                            .hiddenSystemIds
                                                            .includes(id)}
                                                        onCheckedChange={(
                                                            visible,
                                                        ) => void dock
                                                            .setSystemVisible(
                                                                id,
                                                                visible,
                                                            )}
                                                        aria-label={`显示 ${label}`}
                                                        data-dock-system-toggle={id}
                                                    />
                                                </SettingsRow>
                                            );
                                        },
                                    )}
                                </div>
                            )}
                        </SettingsGroup>
                    )}
                </>
            )}
            {tab === "appearance" && (
                <>
                    <SettingsGroup title="界面风格">
                        <SettingsRow
                            title="氛围预设"
                            className="settings-row--vertical"
                        >
                            <div
                                className="settings-preset-grid grid gap-2.5 w-full"
                                role="group"
                                aria-label="氛围预设"
                            >
                                {APPEARANCE_PRESETS.map((preset) => {
                                    const active =
                                        matchAppearancePreset(appearance) ===
                                            preset.id;
                                    return (
                                        <button
                                            key={preset.id}
                                            type="button"
                                            className="settings-preset-card flex items-center gap-2.5 min-w-0 px-3 py-2.5 rounded-[var(--radius)] text-left"
                                            data-appearance-preset={preset.id}
                                            aria-pressed={active}
                                            onClick={(event) => {
                                                const patch =
                                                    applyAppearancePresetPatch(
                                                        preset,
                                                    );
                                                const commit = () =>
                                                    void setAppearance(patch)
                                                        .catch((
                                                            error: unknown,
                                                        ) => showToast(
                                                            toastErrorMessage(
                                                                error,
                                                                "预设应用失败",
                                                            ),
                                                            "error",
                                                        ));
                                                if (
                                                    patch.theme !== undefined &&
                                                    patch.theme !==
                                                        appearance.theme
                                                ) {
                                                    void runThemeIrisTransition(
                                                        event.currentTarget,
                                                        commit,
                                                    );
                                                } else {
                                                    commit();
                                                }
                                            }}
                                        >
                                            <span
                                                className="settings-preset-swatch relative shrink-0 w-7 h-7 rounded-[var(--control-radius)]"
                                                aria-hidden="true"
                                                style={{
                                                    "--preset-canvas": preset
                                                        .swatchCanvas,
                                                    "--preset-accent": preset
                                                        .swatchAccent,
                                                    "--preset-secondary": preset
                                                        .swatchSecondary,
                                                } as React.CSSProperties}
                                            >
                                                <span className="settings-preset-swatch__dot absolute end-[5px] bottom-[5px] w-2 h-2 rounded-full" />
                                            </span>
                                            <span className="settings-preset-meta flex flex-col gap-px min-w-0">
                                                <span className="settings-preset-label font-semibold truncate">
                                                    {preset.label}
                                                </span>
                                                <span className="settings-preset-subtitle text-[var(--muted)] truncate">
                                                    {preset.subtitle}
                                                </span>
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                            {activePresetWallpaperSlot && (
                                <div className="settings-preset-wallpaper-note flex items-center gap-2 mt-2 text-[var(--muted)]">
                                    <span>当前保留自定义壁纸</span>
                                    <Button
                                        type="button"
                                        variant="link"
                                        size="sm"
                                        data-appearance-action="clear-wallpaper"
                                        onClick={() =>
                                            void runAppearanceAction(
                                                {
                                                    [activePresetWallpaperSlot]:
                                                        "",
                                                },
                                                "已切换为纯画布",
                                                "切换失败",
                                            )}
                                    >
                                        切回纯画布
                                    </Button>
                                </div>
                            )}
                        </SettingsRow>
                        <SettingsRow title="自定义外观">
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-expanded={advancedAppearanceOpen}
                                aria-controls="settings-appearance-advanced-options"
                                onClick={() =>
                                    setAdvancedAppearanceOpen((open) => !open)}
                                data-appearance-advanced-toggle=""
                            >
                                <span>
                                    {advancedAppearanceOpen ? "收起" : "展开"}
                                </span>
                                <ChevronDown
                                    size="1em"
                                    className="icon-sm settings-disclosure-chevron"
                                    data-expanded={advancedAppearanceOpen ||
                                        undefined}
                                    aria-hidden="true"
                                />
                            </Button>
                        </SettingsRow>
                        {advancedAppearanceOpen && (
                            <div
                                id="settings-appearance-advanced-options"
                                className="settings-disclosure-rows"
                            >
                                <SettingsRow
                                    title="主题"
                                    className="settings-row--vertical"
                                >
                                    <ThemeChoices
                                        value={appearance.theme}
                                        onValueChange={(v) => set("theme", v)}
                                        onSelectWithOrigin={(v, origin) =>
                                            void runThemeIrisTransition(
                                                origin,
                                                () => set("theme", v),
                                            )}
                                    />
                                </SettingsRow>
                                <SettingsRow title="强调色">
                                    <AccentSwatches
                                        value={appearance.accent}
                                        onValueChange={(v) => set("accent", v)}
                                    />
                                </SettingsRow>
                                <SettingsRow
                                    title="深色壁纸"
                                    description={DARK_WALLPAPER_MODE_DESCRIPTIONS[
                                        appearance.darkWallpaperMode
                                    ]}
                                >
                                    <RadioGroup
                                        variant="segmented"
                                        className="settings-dark-mode-group"
                                        value={appearance.darkWallpaperMode}
                                        onValueChange={(next) => {
                                            const mode =
                                                next as DarkWallpaperMode;
                                            if (mode === "custom") {
                                                setEditingSlot(resolvedScheme);
                                            }
                                            set("darkWallpaperMode", mode);
                                        }}
                                        aria-label="深色模式壁纸"
                                        data-testid="wallpaper-dark-mode-group"
                                    >
                                        {DARK_WALLPAPER_MODE_CHOICES.map((
                                            [id, fullLabel, shortLabel],
                                        ) => (
                                            <RadioGroupItem
                                                key={id}
                                                value={id}
                                                aria-label={fullLabel}
                                                data-testid={`wallpaper-dark-mode-${id}`}
                                            >
                                                {shortLabel}
                                            </RadioGroupItem>
                                        ))}
                                    </RadioGroup>
                                </SettingsRow>
                                {hasBotanicalScene && (
                                    <SettingsRow
                                        title="插画枝型"
                                        className="settings-row--vertical"
                                    >
                                        <BotanicalSceneChoices
                                            className="settings-botanical-group"
                                            value={appearance.botanicalScene}
                                            onValueChange={(next) =>
                                                void handleSelectBotanicalScene(
                                                    next,
                                                )}
                                            testId="wallpaper-scene-group"
                                            itemTestIdPrefix="wallpaper-scene"
                                        />
                                    </SettingsRow>
                                )}
                                <Choices
                                    title="玻璃效果"
                                    description={reducedTransparency
                                        ? "已随系统减弱透明，暂显示实色"
                                        : highContrast
                                        ? "高对比主题下以实色显示"
                                        : appearance.glassIntensity === "clear"
                                        ? "透出壁纸，文字可读性受壁纸影响"
                                        : undefined}
                                    control="segmented"
                                    value={appearance.glassIntensity}
                                    values={GLASS_CHOICES}
                                    select={(v) => set("glassIntensity", v)}
                                />
                                <Choices
                                    title="控件形状"
                                    control="segmented"
                                    value={appearance.shape}
                                    values={[
                                        ["rounded", "利落"],
                                        ["pill", "胶囊"],
                                    ] as const}
                                    select={(v) => set("shape", v)}
                                />
                                <SettingsRow title="标签图标">
                                    <RadioGroup
                                        className="settings-tab-icon-cards inline-grid gap-2 max-w-full"
                                        value={appearance.tabIcon}
                                        onValueChange={(next) =>
                                            set("tabIcon", next as TabIcon)}
                                        aria-label="标签图标"
                                    >
                                        <RadioGroupItem
                                            value="editorial"
                                            className="settings-tab-icon-card inline-flex items-center justify-center gap-2 px-3 py-1"
                                        >
                                            <img
                                                src="/icons/favicon-editorial.svg"
                                                alt=""
                                                width={16}
                                                height={16}
                                                className="settings-tab-icon-card__img block w-4 h-4 shrink-0"
                                            />
                                            <span>刊头 s.</span>
                                        </RadioGroupItem>
                                        <RadioGroupItem
                                            value="keycap"
                                            className="settings-tab-icon-card inline-flex items-center justify-center gap-2 px-3 py-1"
                                        >
                                            <img
                                                src="/icons/favicon-keycap.svg"
                                                alt=""
                                                width={16}
                                                height={16}
                                                className="settings-tab-icon-card__img block w-4 h-4 shrink-0"
                                            />
                                            <span>键帽 /</span>
                                        </RadioGroupItem>
                                    </RadioGroup>
                                </SettingsRow>
                            </div>
                        )}
                    </SettingsGroup>
                    <SettingsGroup
                        title="壁纸与插画"
                        footer={user
                            ? undefined
                            : (
                                <span data-testid="wallpaper-guest-notice">
                                    访客设置仅存本机，登录后可云端同步（单张上限
                                    5 MB）。
                                </span>
                            )}
                    >
                        {isCustomDarkMode && (
                            <SettingsRow title="正在编辑">
                                <RadioGroup
                                    variant="segmented"
                                    value={editingSlot}
                                    onValueChange={(next) =>
                                        setEditingSlot(
                                            next === "dark" ? "dark" : "light",
                                        )}
                                    aria-label="壁纸编辑目标"
                                    data-testid="wallpaper-slot-group"
                                >
                                    <RadioGroupItem
                                        value="light"
                                        data-testid="wallpaper-slot-light"
                                    >
                                        浅色壁纸
                                    </RadioGroupItem>
                                    <RadioGroupItem
                                        value="dark"
                                        data-testid="wallpaper-slot-dark"
                                    >
                                        深色壁纸
                                    </RadioGroupItem>
                                </RadioGroup>
                            </SettingsRow>
                        )}
                        <SettingsRow
                            title="壁纸来源"
                            className="settings-row--vertical"
                        >
                            <div className="wallpaper-source-editor">
                                <input
                                    type="file"
                                    ref={fileInputRef}
                                    className="hidden"
                                    accept="image/png,image/jpeg,image/webp,image/avif"
                                    data-testid="wallpaper-file-input"
                                    onChange={(e) => {
                                        const file = e.target.files?.[0];
                                        if (file) {
                                            void handleWallpaperUpload(file);
                                        }
                                        e.target.value = "";
                                    }}
                                />
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    onClick={() =>
                                        fileInputRef.current?.click()}
                                    disabled={uploadingWallpaper}
                                    title={user
                                        ? "上传本地图片"
                                        : "选择本地图片"}
                                    aria-label={user
                                        ? "上传本地图片"
                                        : "选择本地图片"}
                                    data-testid="wallpaper-upload-btn"
                                >
                                    <Upload size="1em" className="icon-md" />
                                </Button>
                                <Input
                                    id="wallpaper-input"
                                    data-testid="wallpaper-input"
                                    aria-label="壁纸来源"
                                    aria-invalid={!!draftError}
                                    aria-describedby={draftError
                                        ? "wallpaper-source-error"
                                        : undefined}
                                    placeholder="粘贴 HTTPS 图片链接"
                                    value={wallpaperDraft}
                                    onChange={(e) => {
                                        setWallpaperDraft(e.target.value);
                                        setDraftError(null);
                                    }}
                                    onKeyDown={(e) => {
                                        if (
                                            e.key === "Enter" &&
                                            !e.nativeEvent.isComposing &&
                                            e.keyCode !== 229
                                        ) {
                                            e.preventDefault();
                                            void handleApplyDraft();
                                        }
                                    }}
                                />
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={() => void handleApplyDraft()}
                                    disabled={isApplyingDraft ||
                                        !wallpaperDraft.trim() ||
                                        wallpaperDraft.trim() === slotWallpaper}
                                    data-testid="wallpaper-apply-btn"
                                >
                                    应用
                                </Button>
                                {draftError && (
                                    <p
                                        id="wallpaper-source-error"
                                        className="wallpaper-input-error"
                                        role="alert"
                                    >
                                        {draftError}
                                    </p>
                                )}
                            </div>
                        </SettingsRow>
                        <SwitchRow
                            title="内置插画"
                            description="每日植物墨线，可与壁纸叠加"
                            checked={hasBotanicalScene}
                            onCheckedChange={(checked) =>
                                void handleToggleBotanicalScene(checked)}
                            ariaLabel="启用内置插画"
                            testId="wallpaper-scene-switch"
                        />
                        {showCurrentBackdrop && (
                            <SettingsRow
                                title="当前背景"
                                className="settings-row--vertical"
                            >
                                <div className="wallpaper-current">
                                    <div
                                        className="wallpaper-stage"
                                        data-testid="wallpaper-stage"
                                        data-theme={isCustomDarkMode
                                            ? activeSlot
                                            : undefined}
                                        data-wallpaper-polarity={stagePolarity}
                                    >
                                        <WallpaperSurface
                                            source={stageSource}
                                            mode={stageMode}
                                            backdropPolarity={stagePolarity}
                                            botanicalScene={appearance
                                                .botanicalScene}
                                            presentation={currentPresentation}
                                            embedded
                                            testId="wallpaper-current-preview"
                                        />
                                        <WallpaperStageContextPreview />
                                    </div>
                                    {hasImageWallpaper && (
                                        <ActionGroup>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                onClick={() => {
                                                    const focal =
                                                        wallpaperPresentation(
                                                            slotWallpaper,
                                                            appearance
                                                                .wallpaperPresentations,
                                                        ).composition;
                                                    setCompositionTarget({
                                                        id: "current",
                                                        url: slotWallpaper,
                                                        ...focal,
                                                    });
                                                }}
                                                data-testid="wallpaper-current-adjust-focal-btn"
                                            >
                                                调整构图
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                onClick={() =>
                                                    void runAppearanceAction(
                                                        slotPatch(""),
                                                        "已停用当前壁纸",
                                                        "停用壁纸失败，请重试",
                                                    )}
                                                aria-label="停用当前壁纸"
                                                data-testid="wallpaper-clear-btn"
                                            >
                                                移除壁纸
                                            </Button>
                                        </ActionGroup>
                                    )}
                                </div>
                            </SettingsRow>
                        )}
                    </SettingsGroup>
                    {wallpaperHistory.length > 0 && (
                        <SettingsGroup
                            title="最近上传"
                            padded
                        >
                            <div
                                className="wallpaper-history"
                                data-testid="wallpaper-history"
                                role="group"
                                aria-label="最近上传的图片"
                                {...focusContainer}
                            >
                                <div className="wallpaper-history__grid">
                                    {wallpaperHistory.map((record, index) => (
                                        <WallpaperHistoryCard
                                            key={record.id}
                                            record={record}
                                            index={index}
                                            isLight={appearance.wallpaper ===
                                                record.url}
                                            isDark={appearance.darkWallpaper ===
                                                record.url}
                                            isCustomDarkMode={isCustomDarkMode}
                                            activeSlot={activeSlot}
                                            hoverDismissed={cardHover
                                                .isDismissed(record.id)}
                                            hoverHandlers={cardHover.handlers(
                                                record.id,
                                            )}
                                            onPreview={() =>
                                                setCompositionTarget(record)}
                                            onSetCurrent={(slot) =>
                                                void handleSetCurrentFromHistory(
                                                    record,
                                                    slot,
                                                )}
                                            onDelete={() =>
                                                setDeleteTarget(record)}
                                        />
                                    ))}
                                </div>
                            </div>
                        </SettingsGroup>
                    )}
                </>
            )}
            {tab === "ai" && <AiSettings host={host} />}
            {tab === "data" && (
                <>
                    <div
                        className="settings-sync-strip flex items-start gap-2.5 px-[var(--space-card-padding)] py-3 mb-5 rounded-[var(--radius)]"
                        data-settings-status={user ? "synced" : "guest"}
                        data-synced={Boolean(user) || undefined}
                    >
                        <span
                            className="settings-sync-strip__dot w-2 h-2 mt-1.5 rounded-[var(--radius-pill)] shrink-0"
                            aria-hidden="true"
                        />
                        <div className="settings-sync-strip__copy flex flex-col gap-[var(--space-half)] min-w-0">
                            <div className="settings-sync-strip__title font-medium text-[var(--foreground)]">
                                {user
                                    ? `已开启云端同步 · ${user.displayName}`
                                    : "本地访客模式"}
                            </div>
                            <div className="settings-sync-strip__desc text-[var(--muted)]">
                                {user
                                    ? "数据跨设备同步，任务栏位置仅存本机。"
                                    : "仅存本机，登录后可跨设备同步。"}
                            </div>
                        </div>
                    </div>
                    {user && (
                        <DataPortabilitySection
                            active={host.active}
                            onNotify={showToast}
                        >
                            <NavSettingsRow
                                title="回收站"
                                to={routes.trash}
                                Link={Link}
                            />
                            {isAdmin && (
                                <>
                                    <NavSettingsRow
                                        title="系统备份与还原"
                                        badge="管理员"
                                        to={routes.admin("backup")}
                                        Link={Link}
                                    />
                                    <NavSettingsRow
                                        title="设计实验室"
                                        badge="管理员"
                                        to={routes.designLab}
                                        Link={Link}
                                    />
                                </>
                            )}
                        </DataPortabilitySection>
                    )}
                    <BookmarkletSection />
                </>
            )}
            {tab === "shortcuts" && <ShortcutsSettings />}
            <WallpaperCompositionDialog
                open={host.active && compositionTarget !== null}
                onOpenChange={(open) => {
                    if (!open) setCompositionTarget(null);
                }}
                source={compositionTarget?.url ?? null}
                initialComposition={compositionTarget
                    ? {
                        focalX: compositionTarget.focalX ?? 0.5,
                        focalY: compositionTarget.focalY ?? 0.5,
                    }
                    : null}
                presentation={compositionTarget
                    ? wallpaperPresentation(
                        compositionTarget.url,
                        appearance.wallpaperPresentations,
                    )
                    : null}
                isCurrent={compositionTarget
                    ? slotWallpaper === compositionTarget.url
                    : false}
                onSaveComposition={(focal) => persistComposition(focal, false)}
                onSetAsCurrent={(focal) => persistComposition(focal, true)}
            />
            <ConfirmAlertDialog
                open={host.active && deleteTarget !== null}
                onOpenChange={(open) => {
                    if (!open) setDeleteTarget(null);
                }}
                contentTestId="wallpaper-delete-dialog"
                title={deleteTargetIsCurrent ? "删除当前壁纸？" : "删除壁纸？"}
                description={deleteTargetIsCurrent
                    ? "该壁纸正在使用，删除后将恢复默认背景且无法恢复。"
                    : "删除后无法恢复。"}
                cancelTestId="wallpaper-delete-cancel-btn"
                confirmLabel="删除"
                confirmTestId="wallpaper-delete-confirm-btn"
                agentConfirm="永久删除这张壁纸图片，无法恢复"
                busy={isDeleting}
                onConfirm={handleConfirmDelete}
            />
            <StatusBanner
                tone={toast?.tone ?? "success"}
                presentation="floating"
                className="settings-toast"
                open={host.active && toast !== null}
                data-testid="wallpaper-toast"
            >
                {toast?.message}
            </StatusBanner>
        </>
    );
}
