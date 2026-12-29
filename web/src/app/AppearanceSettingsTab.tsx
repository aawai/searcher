import {
    type DarkWallpaperMode,
    isOpaqueVisualStyle,
    normalizeVisualStyle,
    type TabIcon,
    type ThemeId,
    WALLPAPER_MAX_BYTES,
} from "@shared/contracts.ts";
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
    Crop,
    MoreHorizontal,
    Trash2,
    Upload,
} from "lucide-react";
import { ChromeIcon } from "../components/ui/retro-pixel-icons.tsx";
import {
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import { AccentSwatches } from "../components/searcher/AccentSwatches.tsx";
import {
    APPEARANCE_PRESETS,
    applyAppearancePresetPatch,
    matchAppearancePreset,
    resolveActiveCustomWallpaperSlot,
} from "../components/searcher/appearance-presets.ts";
import {
    BotanicalSceneChoices,
    BotanicalSpeciesGlyph,
} from "../components/searcher/BotanicalSceneChoices.tsx";
import {
    ActionGroup,
    SettingsGroup,
    SettingsRow,
} from "../components/searcher/semantic.tsx";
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
import { RadioGroup, RadioGroupItem } from "../components/ui/radio-group.tsx";
import { Switch } from "../components/ui/switch.tsx";
import {
    formatLocalDateKey,
    resolveBotanicalSpecies,
} from "../components/wallpaper/solar-terms.ts";
import { WallpaperCompositionDialog } from "../components/wallpaper/WallpaperCompositionDialog.tsx";
import { WallpaperStageContextPreview } from "../components/wallpaper/WallpaperStageContextPreview.tsx";
import { WallpaperSurface } from "../components/wallpaper/WallpaperSurface.tsx";
import { useWallpaperAccent } from "../components/wallpaper/wallpaper-accent-source.ts";
import {
    buildDarkWallpaperSelectionPatch,
    buildWallpaperSelectionPatch,
    DARK_WALLPAPER_MODE_CHOICES,
    type WallpaperHistoryRecord,
} from "../components/wallpaper/wallpaper-choices.ts";
import { isHighContrastTheme } from "../design-system/theme.ts";
import { runThemeIrisTransition } from "../design-system/theme-transition.ts";
import { resolveBackdropPolarity } from "../design-system/wallpaper-accent.ts";
import { useCalmClock } from "../features/home-calm/useHomeCalm.ts";
import { api, ApiError } from "../lib/api.ts";
import { ConfirmAlertDialog } from "./shared-ui.tsx";
import { type Appearance, useAppState } from "./state.tsx";

const COLOR_SCHEME_CHOICES = [
    ["system", "系统"],
    ["light", "浅色"],
    ["dark", "深色"],
] as const;

const VISUAL_STYLE_CHOICES = [
    ["standard", "标准"],
    ["vivid", "鲜明撞色"],
    ["pebble", "柔光鹅卵石"],
    ["retro", "点阵像素"],
] as const;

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
                    <ChromeIcon
                        name="check"
                        fallback={Check}
                        size="1em"
                        className="icon-sm shrink-0"
                    />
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
                        <ChromeIcon
                            name="more-horizontal"
                            fallback={MoreHorizontal}
                            size="1em"
                            className="icon-md"
                        />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent>
                        {slotMenuItems.map((item) => (
                            <DropdownMenuItem
                                key={item.key}
                                disabled={item.disabled}
                                onClick={item.onClick}
                                data-testid={item.testId}
                            >
                                <ChromeIcon
                                    name="check"
                                    fallback={Check}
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
                            <ChromeIcon
                                name="trash"
                                fallback={Trash2}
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

export interface AppearanceSettingsTabProps {
    onNotify: (message: string, tone?: "success" | "error") => void;
}

/**
 * Isolated Appearance settings tab so wallpaper history fetches (`GET /api/wallpaper`),
 * wallpaper accent sampling, and embedded `<WallpaperSurface />` only mount while
 * the Appearance tab is active.
 */
export function AppearanceSettingsTab({
    onNotify,
}: AppearanceSettingsTabProps) {
    const {
        appearance,
        resolvedScheme,
        effectiveWallpaper,
        setAppearance,
        user,
        authSession,
        settleAppearanceSync,
        deviceLocalAppearanceOverride,
        setDeviceLocalAppearanceOverride,
    } = useAppState();
    const reducedTransparency = useReducedTransparency();
    const dateKey = formatLocalDateKey(useCalmClock("day"));
    const highContrast = isHighContrastTheme(appearance.theme);
    const glassDisabled = reducedTransparency || highContrast ||
        isOpaqueVisualStyle(appearance.visualStyle);
    const returnToSystemRef = useRef(false);
    useEffect(() => {
        if (!highContrast) {
            returnToSystemRef.current = false;
        }
    }, [highContrast]);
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
    const [advancedAppearanceOpen, setAdvancedAppearanceOpen] = useState(false);
    const cardHover = useDismissibleCardHover();

    const isStillActive = () => mounted.current && authSession.isCurrent();

    const showToast = (
        message: string,
        tone: "success" | "error" = "success",
    ) => {
        if (!isStillActive()) return;
        onNotify(message, tone);
    };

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
        if (
            deviceLocalAppearanceOverride &&
            (init.method ?? "GET").toUpperCase() === "PATCH"
        ) {
            return { uploaded: false, active: true };
        }
        await settleAppearanceSync();
        if (!isStillActive()) return { uploaded: true, active: false };
        const uuid = parsed.value.replace("/api/wallpaper/", "");
        await api(`/api/wallpaper/${uuid}`, init);
        return { uploaded: true, active: isStillActive() };
    }

    async function handleWallpaperUpload(file: File) {
        if (file.size > WALLPAPER_MAX_BYTES) {
            showToast("壁纸不能超过 5 MB", "error");
            return;
        }
        setUploadingWallpaper(true);
        try {
            let url: string;
            let id: string;
            if (user && !deviceLocalAppearanceOverride) {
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
                id = (user ? "local-" : "guest-") + Date.now();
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
                user && !deviceLocalAppearanceOverride
                    ? "已上传并应用壁纸"
                    : "已应用壁纸",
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

    const deleteTargetIsCurrent = Boolean(
        deleteTarget &&
            (appearance.wallpaper === deleteTarget.url ||
                appearance.darkWallpaper === deleteTarget.url),
    );
    const showCurrentBackdrop = Boolean(stageSource) || hasBotanicalScene ||
        (resolvedScheme === "dark" &&
            appearance.darkWallpaperMode !== "follow");

    return (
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
                                matchAppearancePreset(appearance) === preset.id;
                            const swatch = preset.swatches[resolvedScheme];
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    className="settings-preset-card flex items-center gap-2.5 min-w-0 px-3 py-2.5 rounded-[var(--radius)] text-left"
                                    data-appearance-preset={preset.id}
                                    aria-pressed={active}
                                    onClick={() => {
                                        const patch =
                                            applyAppearancePresetPatch(
                                                preset,
                                                appearance,
                                            );
                                        void setAppearance(patch).catch(
                                            (error: unknown) =>
                                                showToast(
                                                    toastErrorMessage(
                                                        error,
                                                        "预设应用失败",
                                                    ),
                                                    "error",
                                                ),
                                        );
                                    }}
                                >
                                    <span
                                        className="settings-preset-swatch relative shrink-0"
                                        aria-hidden="true"
                                        style={{
                                            "--preset-canvas": swatch.canvas,
                                            "--preset-accent": swatch.accent,
                                            "--preset-secondary":
                                                swatch.secondary,
                                        } as React.CSSProperties}
                                    >
                                        {preset.fields.botanicalScene && (
                                            <BotanicalSpeciesGlyph
                                                species={resolveBotanicalSpecies(
                                                    appearance.botanicalScene ??
                                                        preset.fields.botanicalScene,
                                                    dateKey,
                                                )}
                                            />
                                        )}
                                        <span className="settings-preset-swatch__search" />
                                    </span>
                                    <span className="settings-preset-meta flex flex-col gap-0.5 min-w-0">
                                        <span className="settings-preset-label font-semibold">
                                            {preset.label}
                                        </span>
                                        <span className="settings-preset-subtitle text-[var(--muted)]">
                                            {preset.subtitle}
                                        </span>
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                    {activePresetWallpaperSlot && (
                        <div className="settings-preset-wallpaper-note flex items-center gap-2 mt-2 text-[var(--muted)]">
                            <span>
                                当前显示自定义壁纸，预设仅调整色彩与材质
                            </span>
                            <Button
                                type="button"
                                variant="link"
                                size="sm"
                                data-appearance-action="clear-wallpaper"
                                onClick={() =>
                                    void runAppearanceAction(
                                        {
                                            [activePresetWallpaperSlot]: "",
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
                <SettingsRow title="明暗模式">
                    <RadioGroup
                        variant="segmented"
                        aria-label="明暗模式"
                        value={appearance.theme === "system"
                            ? "system"
                            : resolvedScheme}
                        onValueChange={(next) => {
                            returnToSystemRef.current = false;
                            const nextTheme: ThemeId = next === "system"
                                ? "system"
                                : next === "dark"
                                ? (highContrast ? "high-contrast-dark" : "dark")
                                : (highContrast
                                    ? "high-contrast-light"
                                    : "light");
                            if (nextTheme === appearance.theme) return;
                            const origin = document.activeElement instanceof
                                    HTMLElement
                                ? document.activeElement
                                : null;
                            void runThemeIrisTransition(
                                origin,
                                () => set("theme", nextTheme),
                            );
                        }}
                    >
                        {COLOR_SCHEME_CHOICES.map(([id, label]) => (
                            <RadioGroupItem
                                key={id}
                                value={id}
                                data-theme-option={id}
                            >
                                {label}
                            </RadioGroupItem>
                        ))}
                    </RadioGroup>
                </SettingsRow>
                <SettingsRow title="视觉风格" className="settings-style-row">
                    <RadioGroup
                        variant="segmented"
                        aria-label="视觉风格"
                        value={appearance.visualStyle}
                        onValueChange={(next) => {
                            const nextStyle = normalizeVisualStyle(next);
                            if (nextStyle !== appearance.visualStyle) {
                                set("visualStyle", nextStyle);
                            }
                        }}
                    >
                        {VISUAL_STYLE_CHOICES.map(([id, label]) => (
                            <RadioGroupItem
                                key={id}
                                value={id}
                                data-visual-style-option={id}
                            >
                                {label}
                            </RadioGroupItem>
                        ))}
                    </RadioGroup>
                </SettingsRow>
                <SettingsRow
                    title="高对比度"
                    description="在当前视觉风格上叠加高对比色阶与强边框"
                >
                    <Switch
                        checked={highContrast}
                        data-high-contrast-toggle=""
                        aria-label="高对比度"
                        onCheckedChange={(checked) => {
                            const origin = document.activeElement instanceof
                                    HTMLElement
                                ? document.activeElement
                                : null;
                            if (checked) {
                                returnToSystemRef.current =
                                    appearance.theme === "system";
                                const nextTheme: ThemeId =
                                    resolvedScheme === "dark"
                                        ? "high-contrast-dark"
                                        : "high-contrast-light";
                                void runThemeIrisTransition(
                                    origin,
                                    () => set("theme", nextTheme),
                                );
                            } else {
                                const shouldReturnToSystem =
                                    returnToSystemRef.current;
                                returnToSystemRef.current = false;
                                const nextTheme: ThemeId = shouldReturnToSystem
                                    ? "system"
                                    : resolvedScheme;
                                void runThemeIrisTransition(
                                    origin,
                                    () => set("theme", nextTheme),
                                );
                            }
                        }}
                    />
                </SettingsRow>
                <SettingsRow title="强调色">
                    <AccentSwatches
                        value={appearance.accent}
                        hasWallpaper={activePresetWallpaperSlot !== null}
                        visualStyle={appearance.visualStyle}
                        onValueChange={(v) => set("accent", v)}
                    />
                </SettingsRow>
                {user && (
                    <SwitchRow
                        title="仅本设备生效"
                        description={deviceLocalAppearanceOverride
                            ? "本设备独立生效中（新上传壁纸仅存本机）；关闭将拉取并恢复云端配置"
                            : "当前与云端同步；开启后外观、壁纸选用、刊头与任务栏布局仅保存在本机"}
                        checked={deviceLocalAppearanceOverride}
                        testId="device-local-appearance-override"
                        onCheckedChange={(checked) => {
                            void setDeviceLocalAppearanceOverride(checked);
                        }}
                    />
                )}
                <SettingsRow title="细节微调">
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
                        <ChromeIcon
                            name="chevron-down"
                            fallback={ChevronDown}
                            size="1em"
                            className="icon-sm settings-disclosure-chevron"
                            data-expanded={advancedAppearanceOpen || undefined}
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
                            title="通透玻璃"
                            description={reducedTransparency
                                ? "已随系统减弱透明，暂显示实色"
                                : highContrast
                                ? "高对比主题下以实色显示"
                                : appearance.visualStyle === "vivid"
                                ? "鲜明撞色下以实色印刷质感显示"
                                : appearance.visualStyle === "pebble"
                                ? "柔光鹅卵石下以实色软陶立体材质显示"
                                : appearance.visualStyle === "retro"
                                ? "点阵像素下以实色面板显示"
                                : appearance.glassIntensity !== "off"
                                ? "透出壁纸，文字可读性受壁纸影响"
                                : undefined}
                        >
                            <Switch
                                checked={!glassDisabled &&
                                    appearance.glassIntensity !== "off"}
                                disabled={glassDisabled}
                                onCheckedChange={(checked) =>
                                    set(
                                        "glassIntensity",
                                        checked ? "clear" : "off",
                                    )}
                                aria-label="通透玻璃"
                                data-glass-toggle=""
                            />
                        </SettingsRow>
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
                            访客设置仅存本机，登录后可云端同步（单张上限 5
                            MB）。
                        </span>
                    )}
            >
                {(Boolean(
                    appearance.wallpaper || appearance.darkWallpaper,
                ) || isCustomDarkMode) && (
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
                                const mode = next as DarkWallpaperMode;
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
                )}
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
                            onClick={() => fileInputRef.current?.click()}
                            disabled={uploadingWallpaper}
                            title={user ? "上传本地图片" : "选择本地图片"}
                            aria-label={user ? "上传本地图片" : "选择本地图片"}
                            data-testid="wallpaper-upload-btn"
                        >
                            <ChromeIcon
                                name="upload"
                                fallback={Upload}
                                size="1em"
                                className="icon-md"
                            />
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
                {hasBotanicalScene && (
                    <SettingsRow
                        title="插画枝型"
                        className="settings-row--vertical"
                    >
                        <BotanicalSceneChoices
                            className="settings-botanical-group"
                            value={appearance.botanicalScene}
                            onValueChange={(next) =>
                                void handleSelectBotanicalScene(next)}
                            testId="wallpaper-scene-group"
                            itemTestIdPrefix="wallpaper-scene"
                        />
                    </SettingsRow>
                )}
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
                                    botanicalScene={appearance.botanicalScene}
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
                                            const focal = wallpaperPresentation(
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
                                    onDelete={() => setDeleteTarget(record)}
                                />
                            ))}
                        </div>
                    </div>
                </SettingsGroup>
            )}
            <WallpaperCompositionDialog
                open={compositionTarget !== null}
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
                open={deleteTarget !== null}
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
        </>
    );
}
