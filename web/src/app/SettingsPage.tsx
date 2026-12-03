import type { DarkWallpaperMode, GlassIntensity } from "@shared/contracts.ts";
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
    ChevronRight,
    Crop,
    MoreHorizontal,
    Trash2,
    Upload,
} from "lucide-react";
import { AccentSwatches } from "../components/searcher/AccentSwatches.tsx";
import { ThemeChoices } from "../components/searcher/ThemeChoices.tsx";
import { isHighContrastTheme } from "../design-system/theme.ts";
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
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../components/ui/alert-dialog.tsx";
import { Button } from "../components/ui/button.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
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
    formatLocalDateKey,
    resolveBotanicalSpecies,
    resolveSolarTerm,
} from "../components/wallpaper/solar-terms.ts";
import {
    BOTANICAL_SPECIES_LABELS,
    BOTANICAL_SPECIES_NOTES,
    buildDarkWallpaperSelectionPatch,
    buildWallpaperSelectionPatch,
    DARK_WALLPAPER_MODE_CHOICES,
    type WallpaperHistoryRecord,
} from "../components/wallpaper/wallpaper-choices.ts";
export type { WallpaperHistoryRecord };
import { api, ApiError } from "../lib/api.ts";
import { ShortcutsSettings } from "../features/shortcuts/ShortcutsSettings.tsx";
import { DataPortabilitySection } from "../features/portability/DataPortabilitySection.tsx";
import { AiSettings } from "./AiSettings.tsx";
import { NotFoundContent } from "./NotFoundPage.tsx";
import { routes, type SettingsTab, settingsTab } from "./routes.ts";
import { SettingsShell } from "./SettingsShell.tsx";
import "./settings.css";
import { type Appearance, useAppState } from "./state.tsx";
import { type PageHost, usePagePresenter } from "./page-host.tsx";

const GLASS_CHOICES = [
    ["off", "关闭"],
    ["soft", "雾面"],
    ["regular", "磨砂"],
    ["clear", "通透"],
] as const satisfies readonly (readonly [GlassIntensity, string])[];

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

function Choices<T extends string>(
    { title, description, value, values, control, select }: {
        title: string;
        description?: ReactNode;
        value: string;
        values: readonly (readonly [T, string])[];
        control: "select" | "segmented";
        select: (v: T) => void;
    },
) {
    let input: ReactNode;
    if (control === "select") {
        const items = values.map(([id, label]) => ({ value: id, label }));
        input = (
            <div className="settings-choice-select">
                <Select
                    items={items}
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
        );
    } else {
        input = (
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
    }
    return (
        <SettingsRow title={title} description={description}>
            {input}
        </SettingsRow>
    );
}

function toastErrorMessage(error: unknown, fallback: string): string {
    if (error instanceof ApiError) return error.message;
    if (error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)) {
        return error.message;
    }
    return fallback;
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
    ): Partial<Appearance> =>
        activeSlot === "dark"
            ? {
                darkWallpaper: nextUrl,
                ...(presentations
                    ? { wallpaperPresentations: presentations }
                    : {}),
            }
            : {
                wallpaper: nextUrl,
                ...(presentations
                    ? { wallpaperPresentations: presentations }
                    : {}),
            };
    const currentWallpaperSource = parseWallpaperSource(slotWallpaper);
    const hasImageWallpaper = Boolean(slotWallpaper);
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
    const cardHover = useDismissibleCardHover();
    const [toast, setToast] = useState<
        { message: string; tone: "success" | "error" } | null
    >(null);
    const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
        undefined,
    );
    const tab = tabProp ?? settingsTab(location.pathname);

    const showToast = (
        message: string,
        tone: "success" | "error" = "success",
    ) => {
        if (!mounted.current || !authSession.isCurrent()) return;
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

    useEffect(() => {
        return () => {
            clearTimeout(toastTimerRef.current);
        };
    }, []);

    useEffect(() => {
        if (parseWallpaperSource(slotWallpaper)?.type === "remote") {
            setWallpaperDraft(slotWallpaper);
        } else {
            setWallpaperDraft("");
        }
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
    const currentPresentation = useMemo<WallpaperPresentation>(() => {
        if (stageSource) {
            return wallpaperPresentation(
                stageSource,
                appearance.wallpaperPresentations,
            );
        }
        return DEFAULT_WALLPAPER_PRESENTATION;
    }, [
        stageSource,
        appearance.wallpaperPresentations,
    ]);

    useEffect(() => {
        setWallpaperHistory([]);
        if (!user) return;
        let cancelled = false;
        void api<WallpaperHistoryRecord[]>("/api/wallpaper").then((records) => {
            if (!cancelled) {
                setWallpaperHistory(records.slice(0, 5));
            }
        }).catch(() => {
            // Gracefully tolerate network failure
        });
        return () => {
            cancelled = true;
        };
    }, [authSession, user?.id]);

    async function handleWallpaperUpload(file: File) {
        if (file.size > 5 * 1024 * 1024) {
            showToast("壁纸文件不能超过 5 MB", "error");
            return;
        }
        setUploadingWallpaper(true);
        try {
            let url: string;
            let id: string;
            if (user) {
                await settleAppearanceSync();
                if (!mounted.current || !authSession.isCurrent()) return;
                const form = new FormData();
                form.append("image", file);
                const res = await api<{ url: string; id?: string }>(
                    "/api/wallpaper",
                    {
                        method: "POST",
                        body: form,
                    },
                );
                url = res.url;
                id = res.id ?? res.url.replace("/api/wallpaper/", "");
            } else {
                url = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () =>
                        typeof reader.result === "string"
                            ? resolve(reader.result)
                            : reject(new Error("读取本地壁纸文件失败"));
                    reader.onerror = () =>
                        reject(new Error("读取本地壁纸文件失败"));
                    reader.readAsDataURL(file);
                });
                id = "guest-" + Date.now();
            }
            if (!mounted.current || !authSession.isCurrent()) return;
            const newRecord: WallpaperHistoryRecord = {
                id,
                url,
                focalX: 0.5,
                focalY: 0.5,
            };
            const existingPres = wallpaperPresentation(
                url,
                appearance.wallpaperPresentations,
            );
            const nextPres: WallpaperPresentation = {
                ...existingPres,
                composition: { focalX: 0.5, focalY: 0.5 },
            };
            const nextRecords = touchWallpaperPresentation(
                { ...appearance.wallpaperPresentations },
                url,
                nextPres,
                protectedSlots,
            );
            await setAppearance(slotPatch(url, nextRecords));
            if (!mounted.current || !authSession.isCurrent()) return;
            setWallpaperHistory((current) =>
                [
                    newRecord,
                    ...current.filter((item) =>
                        item.id !== id && item.url !== url
                    ),
                ].slice(0, 5)
            );
            showToast(
                user ? "壁纸已上传并设为当前壁纸" : "已设为当前壁纸",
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
        if (!trimmed || trimmed === slotWallpaper || isApplyingDraft) {
            return;
        }
        const parsed = parseWallpaperSource(trimmed);
        if (!parsed || parsed.type !== "remote") {
            setDraftError("请输入有效的 HTTPS 图片链接");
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
        try {
            await setAppearance({ botanicalScene: nextScene });
            showToast(enabled ? "已启用内置插画" : "已停用内置插画", "success");
        } catch (error) {
            showToast(
                toastErrorMessage(error, "切换内置插画失败，请重试"),
                "error",
            );
        }
    }

    async function handleSelectBotanicalScene(species: BotanicalSpecies) {
        setLastBotanicalSpecies(species);
        if (species === appearance.botanicalScene) return;
        try {
            await setAppearance({ botanicalScene: species });
            showToast("已切换插画枝型", "success");
        } catch (error) {
            showToast(
                toastErrorMessage(error, "设置内置插画失败，请重试"),
                "error",
            );
        }
    }

    async function handleClearCurrentWallpaper() {
        try {
            await setAppearance(slotPatch(""));
            showToast("已停用当前壁纸", "success");
        } catch (error) {
            showToast(
                toastErrorMessage(error, "停用壁纸失败，请重试"),
                "error",
            );
        }
    }

    async function handleSetCurrentFromHistory(
        record: WallpaperHistoryRecord,
        targetSlot: "light" | "dark" = activeSlot,
    ) {
        try {
            await setAppearance(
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
            );
            showToast("已设为当前壁纸", "success");
        } catch (error) {
            showToast(
                toastErrorMessage(error, "切换壁纸失败，请重试"),
                "error",
            );
        }
    }

    async function handleSaveComposition(focal: WallpaperComposition) {
        if (!compositionTarget) return;
        const target = compositionTarget;
        try {
            const parsed = parseWallpaperSource(target.url);
            const isUploadedAsset = user && parsed?.type === "uploaded";
            const targetPres = wallpaperPresentation(
                target.url,
                appearance.wallpaperPresentations,
            );
            const nextPres: WallpaperPresentation = {
                ...targetPres,
                composition: focal,
            };
            const nextRecords = touchWallpaperPresentation(
                { ...appearance.wallpaperPresentations },
                target.url,
                nextPres,
                protectedSlots,
            );
            if (isUploadedAsset) {
                await settleAppearanceSync();
                if (!mounted.current || !authSession.isCurrent()) return;
                const uuid = parsed.value.replace("/api/wallpaper/", "");
                await api(`/api/wallpaper/${uuid}`, {
                    method: "PATCH",
                    body: JSON.stringify({
                        focalX: focal.focalX,
                        focalY: focal.focalY,
                    }),
                    headers: { "Content-Type": "application/json" },
                });
                if (!mounted.current || !authSession.isCurrent()) return;
                await setAppearance(
                    { wallpaperPresentations: nextRecords },
                    { sync: false },
                );
            } else {
                const isCurrent = appearance.wallpaper === target.url ||
                    appearance.darkWallpaper === target.url;
                await setAppearance(
                    { wallpaperPresentations: nextRecords },
                    { sync: isCurrent },
                );
            }
            if (!mounted.current || !authSession.isCurrent()) return;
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
            showToast("构图已保存", "success");
        } catch (error) {
            showToast(
                toastErrorMessage(error, "保存构图失败，请重试"),
                "error",
            );
            throw error; // Rethrow so composition dialog stays open
        }
    }

    async function handleSetCurrentWithFocal(focal: WallpaperComposition) {
        if (!compositionTarget) return;
        const target = compositionTarget;
        try {
            const parsed = parseWallpaperSource(target.url);
            const isUploadedAsset = user && parsed?.type === "uploaded";
            if (isUploadedAsset) {
                await settleAppearanceSync();
                if (!mounted.current || !authSession.isCurrent()) return;
                const uuid = parsed.value.replace("/api/wallpaper/", "");
                await api(`/api/wallpaper/${uuid}`, {
                    method: "PATCH",
                    body: JSON.stringify({
                        focalX: focal.focalX,
                        focalY: focal.focalY,
                    }),
                    headers: { "Content-Type": "application/json" },
                });
                if (!mounted.current || !authSession.isCurrent()) return;
            }
            const targetPres = wallpaperPresentation(
                target.url,
                appearance.wallpaperPresentations,
            );
            const nextPres: WallpaperPresentation = {
                ...targetPres,
                composition: focal,
            };
            const nextRecords = touchWallpaperPresentation(
                { ...appearance.wallpaperPresentations },
                target.url,
                nextPres,
                protectedSlots,
            );
            await setAppearance(slotPatch(target.url, nextRecords));
            if (!mounted.current || !authSession.isCurrent()) return;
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
            showToast("已设为当前壁纸并保存构图", "success");
        } catch (error) {
            showToast(
                toastErrorMessage(error, "设置壁纸失败，请重试"),
                "error",
            );
            throw error; // Rethrow so dialog stays open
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
            const parsed = parseWallpaperSource(target.url);
            if (user && parsed?.type === "uploaded") {
                await settleAppearanceSync();
                if (!mounted.current || !authSession.isCurrent()) return;
                const uuid = parsed.value.replace("/api/wallpaper/", "");
                await api(`/api/wallpaper/${uuid}`, { method: "DELETE" });
            }
            if (!mounted.current || !authSession.isCurrent()) return;
            const nextRecords = purgeWallpaperPresentation(
                { ...appearance.wallpaperPresentations },
                target.url,
            );
            if (isCurrent) {
                await setAppearance(
                    {
                        ...(isLightCurrent ? { wallpaper: "" } : {}),
                        ...(isDarkCurrent ? { darkWallpaper: "" } : {}),
                        wallpaperPresentations: nextRecords,
                    },
                    { sync: false },
                );
                showToast("壁纸已删除，已恢复默认背景");
            } else {
                await setAppearance(
                    { wallpaperPresentations: nextRecords },
                    { sync: false },
                );
                showToast("壁纸已删除");
            }
            if (!mounted.current || !authSession.isCurrent()) return;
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

    function set<K extends keyof Appearance>(key: K, value: Appearance[K]) {
        void setAppearance({ [key]: value }).catch((error: unknown) => {
            showToast(
                toastErrorMessage(error, "保存设置失败，请重试"),
                "error",
            );
        });
    }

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
        <>
            {tab === "search" && (
                <SettingsGroup>
                    <Choices
                        title="默认搜索引擎"
                        value={appearance.engine}
                        control="select"
                        values={SEARCH_ENGINES.map((e) =>
                            [e.id, e.label] as const
                        )}
                        select={(v) => set("engine", v as EngineId)}
                    />
                    <Choices
                        title="结果打开方式"
                        value={appearance.target}
                        control="segmented"
                        values={[
                            ["current", "当前标签页"],
                            ["new_tab", "新标签页"],
                        ] as const}
                        select={(v) => set("target", v)}
                    />
                </SettingsGroup>
            )}
            {tab === "appearance" && (
                <>
                    <SettingsGroup>
                        <SettingsRow
                            title="主题"
                            className="settings-row--vertical"
                        >
                            <ThemeChoices
                                value={appearance.theme}
                                onValueChange={(v) => set("theme", v)}
                            />
                        </SettingsRow>
                        <SettingsRow title="强调色">
                            <AccentSwatches
                                value={appearance.accent}
                                onValueChange={(v) => set("accent", v)}
                            />
                        </SettingsRow>
                        <Choices
                            title="标签图标"
                            description="只改变浏览器标签上的图标；已安装应用与主屏幕图标保持“刊头”"
                            control="segmented"
                            value={appearance.tabIcon}
                            values={[
                                ["editorial", "刊头 s."],
                                ["keycap", "键帽 /"],
                            ] as const}
                            select={(v) => set("tabIcon", v)}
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
                        <Choices
                            title="玻璃效果"
                            description={reducedTransparency
                                ? "系统已开启“减少透明度”，玻璃效果暂以实色显示"
                                : highContrast
                                ? "高对比主题下玻璃效果以实色显示，切换回其他主题即恢复"
                                : appearance.glassIntensity === "clear"
                                ? (
                                    <>
                                        通透会明显透出壁纸，首页文字可读性随壁纸变化
                                        <br />
                                        作用于首页搜索框、应用底板与任务栏；聚焦和浮层自动保持可读性
                                    </>
                                )
                                : "作用于首页搜索框、应用底板与任务栏；聚焦和浮层自动保持可读性"}
                            control="segmented"
                            value={appearance.glassIntensity}
                            values={GLASS_CHOICES}
                            select={(v) => set("glassIntensity", v)}
                        />
                    </SettingsGroup>
                    <SettingsGroup title="首页">
                        {user && (
                            <SettingsRow title="在首页显示应用">
                                <Switch
                                    checked={appearance.showHomeApps}
                                    onCheckedChange={(checked) =>
                                        set("showHomeApps", checked)}
                                    aria-label="在首页显示应用"
                                />
                            </SettingsRow>
                        )}
                        {user && appearance.showHomeApps && (
                            <SettingsRow title="显示应用底板">
                                <Switch
                                    checked={appearance.showHomeAppPlate}
                                    onCheckedChange={(checked) =>
                                        set(
                                            "showHomeAppPlate",
                                            checked,
                                        )}
                                    aria-label="显示应用底板"
                                />
                            </SettingsRow>
                        )}
                        {user && (
                            <SettingsRow
                                title="显示应用名称"
                                description="同时作用于首页与应用窗口"
                            >
                                <Switch
                                    checked={appearance.showAppLabels}
                                    onCheckedChange={(checked) =>
                                        set("showAppLabels", checked)}
                                    aria-label="显示应用名称"
                                />
                            </SettingsRow>
                        )}
                        <SettingsRow title="显示日期">
                            <Switch
                                checked={appearance.showHomeDate}
                                onCheckedChange={(checked) =>
                                    set("showHomeDate", checked)}
                                aria-label="显示日期"
                            />
                        </SettingsRow>
                        <SettingsRow title="显示时间">
                            <Switch
                                checked={appearance.showHomeTime}
                                onCheckedChange={(checked) =>
                                    set("showHomeTime", checked)}
                                aria-label="显示时间"
                            />
                        </SettingsRow>
                        {user && (
                            <SettingsRow
                                title="显示“继续”"
                                description="最近编辑的笔记、未完成的 AI 对话与首页待办"
                            >
                                <Switch
                                    checked={appearance.showHomeContinue}
                                    onCheckedChange={(checked) =>
                                        set("showHomeContinue", checked)}
                                    aria-label="显示“继续”"
                                />
                            </SettingsRow>
                        )}
                        <SettingsRow
                            title="窄屏默认收起今日概览"
                            description="手机和窄窗口上默认只显示一行日期，下滑展开"
                        >
                            <Switch
                                checked={appearance.homeMastheadCollapsed}
                                onCheckedChange={(checked) =>
                                    set("homeMastheadCollapsed", checked)}
                                aria-label="窄屏默认收起今日概览"
                            />
                        </SettingsRow>
                    </SettingsGroup>
                    <SettingsGroup
                        title="壁纸"
                        footer={user
                            ? "单张壁纸不超过 5 MB。"
                            : (
                                <span data-testid="wallpaper-guest-notice">
                                    设置仅保存在此设备；登录后新上传的壁纸会同步到云端。单张壁纸不超过
                                    5 MB。
                                </span>
                            )}
                    >
                        <SettingsRow
                            title="深色模式壁纸"
                            description={appearance.darkWallpaperMode ===
                                    "follow"
                                ? "直接使用浅色壁纸，文字颜色随壁纸明暗自适应"
                                : appearance.darkWallpaperMode === "ambient"
                                ? "将壁纸柔化为深色流光背景"
                                : appearance.darkWallpaperMode === "canvas"
                                ? "隐藏图片壁纸，仅显示深色纯底"
                                : "为浅色和深色模式分别设置壁纸与构图"}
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
                                        const file = e.target
                                            .files?.[0];
                                        if (file) {
                                            void handleWallpaperUpload(
                                                file,
                                            );
                                        }
                                        e.target.value = "";
                                    }}
                                />
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    onClick={() =>
                                        fileInputRef.current
                                            ?.click()}
                                    disabled={uploadingWallpaper}
                                    title={user
                                        ? "上传本地图片"
                                        : "选择本地图片"}
                                    aria-label={user
                                        ? "上传本地图片"
                                        : "选择本地图片"}
                                    data-testid="wallpaper-upload-btn"
                                >
                                    <Upload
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
                                    placeholder={currentSourceHidden
                                        ? "替换为图片链接"
                                        : "图片链接（HTTPS）"}
                                    value={wallpaperDraft}
                                    onChange={(e) => {
                                        setWallpaperDraft(
                                            e.target.value,
                                        );
                                        setDraftError(null);
                                    }}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter") {
                                            if (
                                                e.nativeEvent.isComposing ||
                                                e.keyCode === 229
                                            ) {
                                                return;
                                            }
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
                                        !wallpaperDraft
                                            .trim() ||
                                        wallpaperDraft
                                                .trim() ===
                                            slotWallpaper}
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
                        <SettingsRow
                            title="内置插画"
                            description="每日一枝植物墨线，可与壁纸叠加显示；高对比度模式下自动隐藏"
                        >
                            <Switch
                                checked={hasBotanicalScene}
                                onCheckedChange={(checked) =>
                                    void handleToggleBotanicalScene(
                                        checked,
                                    )}
                                aria-label="启用内置插画"
                                data-testid="wallpaper-scene-switch"
                            />
                        </SettingsRow>
                        {hasBotanicalScene && (() => {
                            const todayKey = formatLocalDateKey(new Date());
                            const todayTerm = resolveSolarTerm(todayKey).term;
                            const todaySpecies = resolveBotanicalSpecies(
                                "auto",
                                todayKey,
                            );
                            const note = appearance.botanicalScene === "auto"
                                ? `${BOTANICAL_SPECIES_NOTES.auto}（今日：${
                                    BOTANICAL_SPECIES_LABELS[todaySpecies]
                                } · ${todayTerm}）`
                                : appearance.botanicalScene
                                ? BOTANICAL_SPECIES_NOTES[
                                    appearance.botanicalScene
                                ]
                                : undefined;
                            return (
                                <SettingsRow
                                    title="插画枝型"
                                    description={note}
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
                            );
                        })()}
                        {(Boolean(stageSource) || hasBotanicalScene ||
                            (resolvedScheme === "dark" &&
                                appearance.darkWallpaperMode !== "follow")) &&
                            (
                                <>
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
                                                            const slotPres =
                                                                wallpaperPresentation(
                                                                    slotWallpaper,
                                                                    appearance
                                                                        .wallpaperPresentations,
                                                                );
                                                            const focal =
                                                                slotPres
                                                                    .composition;
                                                            setCompositionTarget(
                                                                {
                                                                    id: "current",
                                                                    url: slotWallpaper,
                                                                    ...focal,
                                                                },
                                                            );
                                                        }}
                                                        data-testid="wallpaper-current-adjust-focal-btn"
                                                    >
                                                        调整构图
                                                    </Button>
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        onClick={() =>
                                                            void handleClearCurrentWallpaper()}
                                                        aria-label="停用当前壁纸"
                                                        data-testid="wallpaper-clear-btn"
                                                    >
                                                        停用壁纸
                                                    </Button>
                                                </ActionGroup>
                                            )}
                                        </div>
                                    </SettingsRow>
                                </>
                            )}
                    </SettingsGroup>
                    {wallpaperHistory.length > 0 && (
                        <SettingsGroup
                            title="最近上传"
                            footer="最多保留 5 张。"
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
                                    {wallpaperHistory.map(
                                        (record, index) => {
                                            const isLight =
                                                appearance.wallpaper ===
                                                    record.url;
                                            const isDark =
                                                appearance.darkWallpaper ===
                                                    record.url;
                                            const isCurrent = isCustomDarkMode
                                                ? (isLight || isDark)
                                                : isLight;
                                            const badgeText = isCustomDarkMode
                                                ? (isLight && isDark
                                                    ? "浅色与深色"
                                                    : isLight
                                                    ? "浅色使用中"
                                                    : "深色使用中")
                                                : "当前壁纸";
                                            return (
                                                <div
                                                    key={record
                                                        .id}
                                                    className="wallpaper-card"
                                                    data-current={isCurrent
                                                        ? "true"
                                                        : undefined}
                                                    data-hover-dismissed={cardHover
                                                        .isDismissed(
                                                            record.id,
                                                        ) ||
                                                        undefined}
                                                    {...cardHover.handlers(
                                                        record.id,
                                                    )}
                                                    data-testid={`wallpaper-history-item-${record.id}`}
                                                >
                                                    <button
                                                        type="button"
                                                        className="wallpaper-card__main"
                                                        onClick={() =>
                                                            setCompositionTarget(
                                                                record,
                                                            )}
                                                        aria-label={`预览与调整构图：壁纸 ${
                                                            index +
                                                            1
                                                        }${
                                                            isCurrent
                                                                ? `（${badgeText}）`
                                                                : ""
                                                        }`}
                                                        data-testid={`wallpaper-card-preview-btn-${record.id}`}
                                                    >
                                                        <img
                                                            className="wallpaper-card__thumbnail"
                                                            src={record
                                                                .url}
                                                            alt={`壁纸 ${
                                                                index +
                                                                1
                                                            }`}
                                                            width={160}
                                                            height={160}
                                                            loading="lazy"
                                                        />
                                                    </button>
                                                    {isCurrent &&
                                                        (
                                                            <div
                                                                className="wallpaper-card__current-badge"
                                                                data-testid="wallpaper-current-badge"
                                                            >
                                                                <Check
                                                                    size="1em"
                                                                    className="icon-sm shrink-0"
                                                                />
                                                                <span>
                                                                    {badgeText}
                                                                </span>
                                                            </div>
                                                        )}
                                                    <div className="wallpaper-card__actions">
                                                        <DropdownMenu>
                                                            <DropdownMenuTrigger
                                                                className="wallpaper-card__menu-trigger"
                                                                aria-label={`壁纸操作菜单：壁纸 ${
                                                                    index +
                                                                    1
                                                                }`}
                                                                data-testid={`wallpaper-menu-trigger-${record.id}`}
                                                            >
                                                                <MoreHorizontal
                                                                    size="1em"
                                                                    className="icon-md"
                                                                />
                                                            </DropdownMenuTrigger>
                                                            <DropdownMenuContent>
                                                                {isCustomDarkMode
                                                                    ? (
                                                                        <>
                                                                            <DropdownMenuItem
                                                                                disabled={isLight}
                                                                                onClick={() =>
                                                                                    void handleSetCurrentFromHistory(
                                                                                        record,
                                                                                        "light",
                                                                                    )}
                                                                                data-testid={activeSlot ===
                                                                                        "light"
                                                                                    ? "wallpaper-menu-set-current"
                                                                                    : "wallpaper-menu-set-light"}
                                                                            >
                                                                                <Check
                                                                                    size="1em"
                                                                                    className="icon-sm"
                                                                                    aria-hidden="true"
                                                                                />
                                                                                <span>
                                                                                    {isLight
                                                                                        ? "浅色正在使用"
                                                                                        : "设为浅色壁纸"}
                                                                                </span>
                                                                            </DropdownMenuItem>
                                                                            <DropdownMenuItem
                                                                                disabled={isDark}
                                                                                onClick={() =>
                                                                                    void handleSetCurrentFromHistory(
                                                                                        record,
                                                                                        "dark",
                                                                                    )}
                                                                                data-testid={activeSlot ===
                                                                                        "dark"
                                                                                    ? "wallpaper-menu-set-current"
                                                                                    : "wallpaper-menu-set-dark"}
                                                                            >
                                                                                <Check
                                                                                    size="1em"
                                                                                    className="icon-sm"
                                                                                    aria-hidden="true"
                                                                                />
                                                                                <span>
                                                                                    {isDark
                                                                                        ? "深色正在使用"
                                                                                        : "设为深色壁纸"}
                                                                                </span>
                                                                            </DropdownMenuItem>
                                                                        </>
                                                                    )
                                                                    : isLight
                                                                    ? (
                                                                        <DropdownMenuItem
                                                                            disabled
                                                                            data-testid="wallpaper-menu-set-current"
                                                                        >
                                                                            <Check
                                                                                size="1em"
                                                                                className="icon-sm"
                                                                                aria-hidden="true"
                                                                            />
                                                                            <span>
                                                                                正在使用
                                                                            </span>
                                                                        </DropdownMenuItem>
                                                                    )
                                                                    : (
                                                                        <DropdownMenuItem
                                                                            onClick={() =>
                                                                                void handleSetCurrentFromHistory(
                                                                                    record,
                                                                                )}
                                                                            data-testid="wallpaper-menu-set-current"
                                                                        >
                                                                            <Check
                                                                                size="1em"
                                                                                className="icon-sm"
                                                                                aria-hidden="true"
                                                                            />
                                                                            <span>
                                                                                设为当前壁纸
                                                                            </span>
                                                                        </DropdownMenuItem>
                                                                    )}
                                                                <DropdownMenuItem
                                                                    onClick={() =>
                                                                        setCompositionTarget(
                                                                            record,
                                                                        )}
                                                                    data-testid="wallpaper-menu-adjust-focal"
                                                                >
                                                                    <Crop
                                                                        size="1em"
                                                                        className="icon-sm"
                                                                        aria-hidden="true"
                                                                    />
                                                                    <span>
                                                                        调整构图
                                                                    </span>
                                                                </DropdownMenuItem>
                                                                <DropdownMenuItem
                                                                    variant="destructive"
                                                                    onClick={() =>
                                                                        setDeleteTarget(
                                                                            record,
                                                                        )}
                                                                    data-testid="wallpaper-menu-delete"
                                                                >
                                                                    <Trash2
                                                                        size="1em"
                                                                        className="icon-sm"
                                                                        aria-hidden="true"
                                                                    />
                                                                    <span>
                                                                        删除
                                                                    </span>
                                                                </DropdownMenuItem>
                                                            </DropdownMenuContent>
                                                        </DropdownMenu>
                                                    </div>
                                                </div>
                                            );
                                        },
                                    )}
                                </div>
                            </div>
                        </SettingsGroup>
                    )}
                </>
            )}
            {tab === "ai" && (
                <>
                    {user && (
                        <SettingsGroup>
                            <SettingsRow title="AI 问答">
                                <Button
                                    variant="ghost"
                                    aria-label="打开 AI 问答"
                                    render={
                                        <Link
                                            to={routes.ask}
                                            viewTransition
                                        />
                                    }
                                >
                                    打开
                                    <ChevronRight
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </Button>
                            </SettingsRow>
                        </SettingsGroup>
                    )}
                    <AiSettings host={host} />
                </>
            )}
            {tab === "data" && (
                <>
                    <SettingsGroup
                        title="同步"
                        footer={user
                            ? "偏好设置、应用与笔记保存在账户中；任务栏位置等设备布局只保存在当前设备。"
                            : "访客外观仅保存在当前设备；登录后可使用账户中的应用、笔记和偏好设置。"}
                    >
                        <SettingsRow title="账户">
                            {user ? user.displayName : "本地访客模式"}
                        </SettingsRow>
                    </SettingsGroup>
                    {user && (
                        <>
                            <DataPortabilitySection
                                active={host.active}
                                onNotify={showToast}
                            />
                            <SettingsGroup
                                title="数据管理"
                                footer="已删除的应用和笔记保留在回收站，可恢复或彻底删除。"
                            >
                                <SettingsRow title="回收站">
                                    <Button
                                        variant="ghost"
                                        aria-label="打开回收站"
                                        render={
                                            <Link
                                                to={routes.trash}
                                                viewTransition
                                            />
                                        }
                                    >
                                        打开
                                        <ChevronRight
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                    </Button>
                                </SettingsRow>
                            </SettingsGroup>
                        </>
                    )}
                    {isAdmin && (
                        <SettingsGroup title="管理员工具">
                            <SettingsRow
                                title="管理后台"
                                description="系统设置、用户管理与数据备份还原"
                            >
                                <Button
                                    variant="ghost"
                                    aria-label="打开管理后台"
                                    render={
                                        <Link
                                            to={routes.admin()}
                                            viewTransition
                                        />
                                    }
                                >
                                    打开
                                    <ChevronRight
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </Button>
                            </SettingsRow>
                            <SettingsRow
                                title="备份与还原"
                                description="导出完整数据快照或导入系统配置"
                            >
                                <Button
                                    variant="ghost"
                                    aria-label="打开备份与还原"
                                    render={
                                        <Link
                                            to={routes.admin("backup")}
                                            viewTransition
                                        />
                                    }
                                >
                                    打开
                                    <ChevronRight
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </Button>
                            </SettingsRow>
                            <SettingsRow
                                title="设计实验室"
                                description="预览主题配色、材质与交互组件状态"
                            >
                                <Button
                                    variant="ghost"
                                    aria-label="打开设计实验室"
                                    render={
                                        <Link
                                            to={routes.designLab}
                                            viewTransition
                                        />
                                    }
                                >
                                    打开
                                    <ChevronRight
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </Button>
                            </SettingsRow>
                        </SettingsGroup>
                    )}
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
                onSaveComposition={handleSaveComposition}
                onSetAsCurrent={handleSetCurrentWithFocal}
            />
            <AlertDialog
                open={host.active && deleteTarget !== null}
                onOpenChange={(open) => {
                    if (!open && !isDeleting) setDeleteTarget(null);
                }}
            >
                <AlertDialogContent data-testid="wallpaper-delete-dialog">
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {deleteTarget &&
                                    (appearance.wallpaper ===
                                            deleteTarget.url ||
                                        appearance.darkWallpaper ===
                                            deleteTarget.url)
                                ? "删除当前壁纸？"
                                : "删除壁纸？"}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {deleteTarget &&
                                    (appearance.wallpaper ===
                                            deleteTarget.url ||
                                        appearance.darkWallpaper ===
                                            deleteTarget.url)
                                ? "该图片正在使用。删除后将恢复默认背景，图片也会从最近上传中永久删除。"
                                : "删除后将从最近上传中永久移除，无法恢复。"}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel
                            disabled={isDeleting}
                            data-testid="wallpaper-delete-cancel-btn"
                        >
                            取消
                        </AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            disabled={isDeleting}
                            data-agent-confirm="永久删除这张壁纸图片，无法恢复"
                            onClick={handleConfirmDelete}
                            data-testid="wallpaper-delete-confirm-btn"
                        >
                            删除
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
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
