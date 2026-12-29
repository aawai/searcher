import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, Contrast, ImageOff, Monitor, Moon, Sun } from "lucide-react";
import {
    type AccentPreference,
    type DarkWallpaperMode,
    normalizeDarkWallpaperMode,
    normalizeVisualStyle,
    type ThemeId,
} from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import { wallpaperPresentation } from "@shared/wallpaper-presentation.ts";
import type { VisualStyle } from "../../app/appearance-first-frame.ts";
import { routes } from "../../app/routes.ts";
import {
    type ColorScheme,
    isHighContrastTheme,
} from "../../design-system/theme.ts";
import { runThemeIrisTransition } from "../../design-system/theme-transition.ts";
import { useCalmClock } from "../../features/home-calm/useHomeCalm.ts";
import { api } from "../../lib/api.ts";
import { accentLabel, AccentSwatches } from "./AccentSwatches.tsx";
import { resolveActiveCustomWallpaperSlot } from "./appearance-presets.ts";
import { BotanicalSceneChoices } from "./BotanicalSceneChoices.tsx";
import {
    BOTANICAL_SPECIES_LABELS,
    BOTANICAL_SPECIES_SHORT_NOTES,
    buildDarkWallpaperSelectionPatch,
    buildWallpaperHistoryItems,
    buildWallpaperSelectionPatch,
    DARK_WALLPAPER_MODE_CHOICES,
    type WallpaperHistoryRecord,
    type WallpaperPresentationMap,
} from "../wallpaper/wallpaper-choices.ts";
import {
    formatLocalDateKey,
    resolveBotanicalSpecies,
    resolveSolarTerm,
} from "../wallpaper/solar-terms.ts";
import { PopoverTitle } from "../ui/popover.tsx";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.tsx";
import { ChromeIcon } from "../ui/retro-pixel-icons.tsx";
import { Switch } from "../ui/switch.tsx";
import { useSmoothPanelHeight } from "../ui/use-smooth-height.ts";

export interface AppearancePickerBodyProps {
    open: boolean;
    theme: ThemeId;
    resolvedScheme: ColorScheme;
    visualStyle: VisualStyle;
    accent: AccentPreference;
    botanicalScene: BotanicalSpecies | null;
    wallpaper: string;
    darkWallpaperMode: DarkWallpaperMode;
    darkWallpaper: string;
    wallpaperPresentations: WallpaperPresentationMap;
    canLoadWallpaperHistory: boolean;
    historyOwnerKey: string | null;
    maxHeightSourceRef?: RefObject<HTMLElement | null>;
    onThemeChange: (next: ThemeId) => void;
    onVisualStyleChange: (next: VisualStyle) => void;
    onAccentChange: (next: AccentPreference) => void;
    onBotanicalSceneChange: (next: BotanicalSpecies | null) => void;
    onWallpaperChange: (next: {
        wallpaper: string;
        wallpaperPresentations?: WallpaperPresentationMap;
    }) => void;
    onDarkWallpaperModeChange: (next: DarkWallpaperMode) => void;
    onDarkWallpaperChange: (next: {
        darkWallpaper: string;
        wallpaperPresentations?: WallpaperPresentationMap;
    }) => void;
    onClose: () => void;
}

const MODE_CHOICES = [
    ["system", "系统", "monitor", Monitor],
    ["light", "浅色", "sun", Sun],
    ["dark", "深色", "moon", Moon],
] as const;

const VISUAL_STYLE_CHOICES = [
    ["standard", "标准", "标准"],
    ["vivid", "撞色", "鲜明撞色"],
    ["pebble", "柔石", "柔光鹅卵石"],
    ["retro", "像素", "点阵像素"],
] as const;

export default function AppearancePickerBody({
    open,
    theme,
    resolvedScheme,
    visualStyle,
    accent,
    botanicalScene,
    wallpaper,
    darkWallpaperMode,
    darkWallpaper,
    wallpaperPresentations,
    canLoadWallpaperHistory,
    historyOwnerKey,
    maxHeightSourceRef,
    onThemeChange,
    onVisualStyleChange,
    onAccentChange,
    onBotanicalSceneChange,
    onWallpaperChange,
    onDarkWallpaperModeChange,
    onDarkWallpaperChange,
    onClose,
}: AppearancePickerBodyProps) {
    const modeOriginRef = useRef<HTMLElement | null>(null);
    const returnToSystemRef = useRef(false);
    const bodyOuterRef = useRef<HTMLDivElement | null>(null);
    const bodyInnerRef = useRef<HTMLDivElement | null>(null);
    useSmoothPanelHeight(bodyOuterRef, bodyInnerRef, {
        enabled: open,
        maxHeightSourceRef,
    });

    const [hoveredSpecies, setHoveredSpecies] = useState<
        BotanicalSpecies | null
    >(null);
    const [lastBotanicalSpecies, setLastBotanicalSpecies] = useState<
        BotanicalSpecies
    >(botanicalScene ?? "auto");
    useEffect(() => {
        if (botanicalScene) {
            setLastBotanicalSpecies(botanicalScene);
        }
    }, [botanicalScene]);
    useEffect(() => {
        if (!open) {
            setHoveredSpecies(null);
            returnToSystemRef.current = false;
        }
    }, [open]);

    const [recentWallpapers, setRecentWallpapers] = useState<
        WallpaperHistoryRecord[]
    >([]);
    useEffect(() => {
        setRecentWallpapers([]);
    }, [historyOwnerKey]);

    useEffect(() => {
        if (!open || !canLoadWallpaperHistory) return;
        let cancelled = false;
        void api<WallpaperHistoryRecord[]>("/api/wallpaper").then((records) => {
            if (!cancelled) {
                setRecentWallpapers(records.slice(0, 5));
            }
        }).catch(() => {
            // Gracefully tolerate network failure
        });
        return () => {
            cancelled = true;
        };
    }, [open, canLoadWallpaperHistory, historyOwnerKey]);

    const highContrast = isHighContrastTheme(theme);
    const isDark = resolvedScheme === "dark";
    const activeModeValue = theme === "system" ? "system" : resolvedScheme;
    const isCustomDarkSlot = isDark && darkWallpaperMode === "custom";
    const activeSlotWallpaper = isCustomDarkSlot ? darkWallpaper : wallpaper;
    const quickWallpapers = buildWallpaperHistoryItems(
        activeSlotWallpaper,
        recentWallpapers,
    );
    const hasActiveWallpaper = resolveActiveCustomWallpaperSlot({
        scheme: resolvedScheme,
        wallpaper,
        darkWallpaper,
        darkWallpaperMode,
    }) !== null;
    const hasActiveImageSlot = Boolean(wallpaper || darkWallpaper);
    const showDarkModeControls = isDark &&
        (hasActiveImageSlot || darkWallpaperMode === "custom");
    const showThumbnails = quickWallpapers.length > 0 &&
        (!isDark || darkWallpaperMode !== "canvas");
    const showWallpaperSection = showDarkModeControls || showThumbnails;

    const dateKey = formatLocalDateKey(useCalmClock("day"));
    const { solarTerm, todayAutoSpecies } = useMemo(() => ({
        solarTerm: resolveSolarTerm(dateKey).term,
        todayAutoSpecies: resolveBotanicalSpecies("auto", dateKey),
    }), [dateKey]);
    const botanicalStatusLabel = hoveredSpecies
        ? (hoveredSpecies === "auto"
            ? `今日${BOTANICAL_SPECIES_LABELS[todayAutoSpecies]} · ${solarTerm}`
            : `${BOTANICAL_SPECIES_LABELS[hoveredSpecies]} · ${
                BOTANICAL_SPECIES_SHORT_NOTES[hoveredSpecies]
            }`)
        : botanicalScene === null
        ? null
        : botanicalScene === "auto"
        ? `今日${BOTANICAL_SPECIES_LABELS[todayAutoSpecies]} · ${solarTerm}`
        : `${BOTANICAL_SPECIES_LABELS[botanicalScene]} · ${solarTerm}`;

    return (
        <>
            <PopoverTitle className="sr-only">外观</PopoverTitle>
            <div ref={bodyOuterRef} className="appearance-picker-body">
                <div
                    ref={bodyInnerRef}
                    className="appearance-picker-body-inner"
                >
                    <section className="appearance-picker-section">
                        <p
                            className="appearance-picker-heading"
                            aria-hidden="true"
                        >
                            外观模式
                        </p>
                        <div className="appearance-picker-mode-row">
                            <RadioGroup
                                variant="segmented"
                                className="appearance-picker-mode"
                                value={activeModeValue}
                                onValueChange={(next) => {
                                    returnToSystemRef.current = false;
                                    const nextTheme: ThemeId = next === "system"
                                        ? "system"
                                        : next === "dark"
                                        ? (highContrast
                                            ? "high-contrast-dark"
                                            : "dark")
                                        : (highContrast
                                            ? "high-contrast-light"
                                            : "light");
                                    const origin = modeOriginRef.current ??
                                        (document.activeElement instanceof
                                                HTMLElement
                                            ? document.activeElement
                                            : null);
                                    modeOriginRef.current = null;
                                    if (nextTheme === theme) return;
                                    void runThemeIrisTransition(
                                        origin,
                                        () => onThemeChange(nextTheme),
                                    );
                                }}
                                aria-label="外观模式"
                            >
                                {MODE_CHOICES.map(
                                    ([id, label, pixelName, Icon]) => (
                                        <RadioGroupItem
                                            key={id}
                                            value={id}
                                            data-picker-theme={id}
                                            onClick={(event) => {
                                                modeOriginRef.current =
                                                    event.currentTarget;
                                            }}
                                        >
                                            <ChromeIcon
                                                name={pixelName}
                                                fallback={Icon}
                                                size="1em"
                                                strokeWidth={1.75}
                                                className="appearance-picker-mode__icon"
                                                aria-hidden="true"
                                            />
                                            <span>{label}</span>
                                        </RadioGroupItem>
                                    ),
                                )}
                            </RadioGroup>
                            <span
                                className="appearance-picker-mode-divider"
                                aria-hidden="true"
                            />
                            <button
                                type="button"
                                className="appearance-picker-contrast-btn"
                                data-picker-high-contrast=""
                                aria-label="高对比度"
                                aria-pressed={highContrast}
                                title="高对比度"
                                onClick={(event) => {
                                    const origin = event.currentTarget;
                                    if (highContrast) {
                                        const shouldReturnToSystem =
                                            returnToSystemRef.current;
                                        returnToSystemRef.current = false;
                                        const nextTheme: ThemeId =
                                            shouldReturnToSystem
                                                ? "system"
                                                : resolvedScheme;
                                        void runThemeIrisTransition(
                                            origin,
                                            () => onThemeChange(nextTheme),
                                        );
                                    } else {
                                        returnToSystemRef.current =
                                            theme === "system";
                                        const nextTheme: ThemeId =
                                            resolvedScheme === "dark"
                                                ? "high-contrast-dark"
                                                : "high-contrast-light";
                                        void runThemeIrisTransition(
                                            origin,
                                            () => onThemeChange(nextTheme),
                                        );
                                    }
                                }}
                            >
                                <ChromeIcon
                                    name="contrast"
                                    fallback={Contrast}
                                    size="1em"
                                    strokeWidth={1.75}
                                    aria-hidden="true"
                                />
                            </button>
                        </div>
                    </section>
                    <section className="appearance-picker-section">
                        <p
                            className="appearance-picker-heading"
                            aria-hidden="true"
                        >
                            视觉风格
                        </p>
                        <RadioGroup
                            variant="segmented"
                            className="appearance-picker-mode appearance-picker-style"
                            value={visualStyle}
                            onValueChange={(next) => {
                                const targetStyle = normalizeVisualStyle(next);
                                if (targetStyle !== visualStyle) {
                                    onVisualStyleChange(targetStyle);
                                }
                            }}
                            aria-label="视觉风格"
                        >
                            {VISUAL_STYLE_CHOICES.map(
                                ([id, shortLabel, fullLabel]) => (
                                    <RadioGroupItem
                                        key={id}
                                        value={id}
                                        data-picker-style={id}
                                        aria-label={fullLabel}
                                        title={fullLabel}
                                    >
                                        <span>{shortLabel}</span>
                                    </RadioGroupItem>
                                ),
                            )}
                        </RadioGroup>
                    </section>
                    <section className="appearance-picker-section">
                        <p
                            className="appearance-picker-heading"
                            aria-hidden="true"
                        >
                            强调色
                            <span>{accentLabel(accent, visualStyle)}</span>
                        </p>
                        <AccentSwatches
                            value={accent}
                            hasWallpaper={hasActiveWallpaper}
                            visualStyle={visualStyle}
                            onValueChange={onAccentChange}
                        />
                    </section>
                    <section className="appearance-picker-section">
                        <div className="appearance-picker-heading appearance-picker-heading--control">
                            <span aria-hidden="true">内置插画</span>
                            <span className="appearance-picker-heading-actions">
                                {botanicalStatusLabel && (
                                    <span
                                        className="appearance-picker-heading-meta"
                                        aria-hidden="true"
                                    >
                                        {botanicalStatusLabel}
                                    </span>
                                )}
                                <Switch
                                    size="sm"
                                    checked={botanicalScene !== null}
                                    onCheckedChange={(checked) => {
                                        onBotanicalSceneChange(
                                            checked
                                                ? lastBotanicalSpecies
                                                : null,
                                        );
                                    }}
                                    aria-label="启用内置插画"
                                    data-testid="appearance-picker-scene-switch"
                                />
                            </span>
                        </div>
                        {botanicalScene !== null && (
                            <BotanicalSceneChoices
                                value={botanicalScene}
                                onValueChange={(species) => {
                                    setLastBotanicalSpecies(species);
                                    if (species !== botanicalScene) {
                                        onBotanicalSceneChange(species);
                                    }
                                }}
                                onPreviewSpecies={setHoveredSpecies}
                                showCaptions={false}
                                className="appearance-picker-botanical"
                                itemTestIdPrefix="appearance-picker-scene"
                            />
                        )}
                    </section>
                    {showWallpaperSection && (
                        <section className="appearance-picker-section">
                            <p
                                className="appearance-picker-heading"
                                aria-hidden="true"
                            >
                                壁纸
                            </p>
                            {showDarkModeControls && (
                                <RadioGroup
                                    variant="segmented"
                                    className="appearance-picker-dark-mode"
                                    value={darkWallpaperMode}
                                    onValueChange={(next) => {
                                        onDarkWallpaperModeChange(
                                            normalizeDarkWallpaperMode(next),
                                        );
                                    }}
                                    aria-label="深色模式壁纸"
                                >
                                    {DARK_WALLPAPER_MODE_CHOICES.map((
                                        [id, fullLabel, shortLabel],
                                    ) => (
                                        <RadioGroupItem
                                            key={id}
                                            value={id}
                                            aria-label={fullLabel}
                                            data-testid={`appearance-picker-dark-mode-${id}`}
                                        >
                                            {shortLabel}
                                        </RadioGroupItem>
                                    ))}
                                </RadioGroup>
                            )}
                            {showThumbnails && (
                                <RadioGroup
                                    className="appearance-picker-wallpapers"
                                    value={activeSlotWallpaper}
                                    onValueChange={(next) => {
                                        if (next === activeSlotWallpaper) {
                                            return;
                                        }
                                        if (next === "") {
                                            if (isCustomDarkSlot) {
                                                onDarkWallpaperChange({
                                                    darkWallpaper: "",
                                                });
                                            } else {
                                                onWallpaperChange({
                                                    wallpaper: "",
                                                });
                                            }
                                            return;
                                        }
                                        const record = quickWallpapers.find(
                                            (item) => item.url === next,
                                        );
                                        if (!record) return;
                                        if (isCustomDarkSlot) {
                                            onDarkWallpaperChange(
                                                buildDarkWallpaperSelectionPatch(
                                                    record,
                                                    wallpaperPresentations,
                                                    [wallpaper],
                                                ),
                                            );
                                        } else {
                                            onWallpaperChange(
                                                buildWallpaperSelectionPatch(
                                                    record,
                                                    wallpaperPresentations,
                                                    [darkWallpaper],
                                                ),
                                            );
                                        }
                                    }}
                                    aria-label="快捷壁纸"
                                >
                                    <RadioGroupItem
                                        value=""
                                        className="appearance-picker-wallpaper-item appearance-picker-wallpaper-item--none"
                                        aria-label="不使用壁纸"
                                        title="不使用壁纸"
                                        data-testid="appearance-picker-wallpaper-none"
                                    >
                                        <ChromeIcon
                                            name="image"
                                            fallback={ImageOff}
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                    </RadioGroupItem>
                                    {quickWallpapers.map((record, index) => {
                                        const pres = wallpaperPresentation(
                                            record.url,
                                            wallpaperPresentations,
                                        );
                                        const focalX = record.focalX ??
                                            pres.composition.focalX ?? 0.5;
                                        const focalY = record.focalY ??
                                            pres.composition.focalY ?? 0.5;
                                        const itemLabel = `壁纸 ${index + 1}`;
                                        return (
                                            <RadioGroupItem
                                                key={record.id}
                                                value={record.url}
                                                className="appearance-picker-wallpaper-item"
                                                aria-label={itemLabel}
                                                title={itemLabel}
                                                data-testid={`appearance-picker-wallpaper-${record.id}`}
                                            >
                                                <img
                                                    className="appearance-picker-wallpaper-thumb"
                                                    src={record.url}
                                                    alt=""
                                                    loading="lazy"
                                                    style={{
                                                        objectPosition: `${
                                                            (focalX * 100)
                                                                .toFixed(1)
                                                        }% ${
                                                            (focalY * 100)
                                                                .toFixed(1)
                                                        }%`,
                                                    }}
                                                />
                                            </RadioGroupItem>
                                        );
                                    })}
                                </RadioGroup>
                            )}
                        </section>
                    )}
                    <section className="appearance-picker-section">
                        <Link
                            className="appearance-picker-more"
                            to={routes.settings("appearance")}
                            viewTransition
                            onClick={onClose}
                        >
                            更多外观设置
                            <ChromeIcon
                                name="chevron-right"
                                fallback={ChevronRight}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Link>
                    </section>
                </div>
            </div>
        </>
    );
}
