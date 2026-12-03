import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, ImageOff } from "lucide-react";
import {
    type AccentPreference,
    type DarkWallpaperMode,
    normalizeDarkWallpaperMode,
    type ThemeId,
} from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import { wallpaperPresentation } from "@shared/wallpaper-presentation.ts";
import { routes } from "../../app/routes.ts";
import type { ColorScheme } from "../../design-system/theme.ts";
import { runThemeIrisTransition } from "../../design-system/theme-transition.ts";
import { api } from "../../lib/api.ts";
import { accentLabel, AccentSwatches } from "./AccentSwatches.tsx";
import { BotanicalSceneChoices } from "./BotanicalSceneChoices.tsx";
import { ThemeChoices } from "./ThemeChoices.tsx";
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
import { Switch } from "../ui/switch.tsx";

export interface AppearancePickerBodyProps {
    open: boolean;
    theme: ThemeId;
    resolvedScheme: ColorScheme;
    accent: AccentPreference;
    botanicalScene: BotanicalSpecies | null;
    wallpaper: string;
    darkWallpaperMode: DarkWallpaperMode;
    darkWallpaper: string;
    wallpaperPresentations: WallpaperPresentationMap;
    canLoadWallpaperHistory: boolean;
    historyOwnerKey: string | null;
    onThemeChange: (next: ThemeId) => void;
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

export default function AppearancePickerBody({
    open,
    theme,
    resolvedScheme,
    accent,
    botanicalScene,
    wallpaper,
    darkWallpaperMode,
    darkWallpaper,
    wallpaperPresentations,
    canLoadWallpaperHistory,
    historyOwnerKey,
    onThemeChange,
    onAccentChange,
    onBotanicalSceneChange,
    onWallpaperChange,
    onDarkWallpaperModeChange,
    onDarkWallpaperChange,
    onClose,
}: AppearancePickerBodyProps) {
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
        if (!open) setHoveredSpecies(null);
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

    const isDark = resolvedScheme === "dark";
    const isCustomDarkSlot = isDark && darkWallpaperMode === "custom";
    const activeSlotWallpaper = isCustomDarkSlot ? darkWallpaper : wallpaper;
    const quickWallpapers = buildWallpaperHistoryItems(
        activeSlotWallpaper,
        recentWallpapers,
    );
    const showWallpaperSection = quickWallpapers.length > 0 ||
        (isDark && darkWallpaperMode !== "follow");
    const wallpaperStatusLabel = isDark
        ? darkWallpaperMode === "canvas"
            ? "深黑画布"
            : darkWallpaperMode === "ambient"
            ? (wallpaper ? "氛围流光" : "未设置")
            : darkWallpaperMode === "custom"
            ? (darkWallpaper ? "独立壁纸" : "未设置")
            : (wallpaper ? "跟随浅色" : "未设置")
        : (wallpaper ? "已启用" : "未设置");
    const todayDateKey = formatLocalDateKey(new Date());
    const solarTerm = resolveSolarTerm(todayDateKey).term;
    const todayAutoSpecies = resolveBotanicalSpecies("auto", todayDateKey);
    const botanicalStatusLabel = hoveredSpecies
        ? (hoveredSpecies === "auto"
            ? `今日${BOTANICAL_SPECIES_LABELS[todayAutoSpecies]} · ${solarTerm}`
            : `${BOTANICAL_SPECIES_LABELS[hoveredSpecies]} · ${
                BOTANICAL_SPECIES_SHORT_NOTES[hoveredSpecies]
            }`)
        : botanicalScene === null
        ? "已关闭"
        : botanicalScene === "auto"
        ? `今日${BOTANICAL_SPECIES_LABELS[todayAutoSpecies]} · ${solarTerm}`
        : `${BOTANICAL_SPECIES_LABELS[botanicalScene]} · ${solarTerm}`;

    return (
        <>
            <PopoverTitle className="sr-only">外观</PopoverTitle>
            <section className="appearance-picker-section">
                <p className="appearance-picker-heading" aria-hidden="true">
                    主题
                </p>
                <ThemeChoices
                    value={theme}
                    onValueChange={onThemeChange}
                    onSelectWithOrigin={(next, origin) => {
                        void runThemeIrisTransition(
                            origin,
                            () => onThemeChange(next),
                        );
                    }}
                />
            </section>
            <section className="appearance-picker-section">
                <p className="appearance-picker-heading" aria-hidden="true">
                    强调色
                    <span>{accentLabel(accent)}</span>
                </p>
                <AccentSwatches
                    value={accent}
                    onValueChange={onAccentChange}
                />
            </section>
            <section className="appearance-picker-section">
                <div className="appearance-picker-heading appearance-picker-heading--control">
                    <span aria-hidden="true">内置插画</span>
                    <span className="appearance-picker-heading-actions">
                        <span
                            className="appearance-picker-heading-meta"
                            aria-hidden="true"
                        >
                            {botanicalStatusLabel}
                        </span>
                        <Switch
                            size="sm"
                            checked={botanicalScene !== null}
                            onCheckedChange={(checked) => {
                                onBotanicalSceneChange(
                                    checked ? lastBotanicalSpecies : null,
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
                        <span>{wallpaperStatusLabel}</span>
                    </p>
                    {isDark && (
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
                    {quickWallpapers.length > 0 &&
                        (!isDark || darkWallpaperMode !== "canvas") && (
                        <RadioGroup
                            className="appearance-picker-wallpapers"
                            value={activeSlotWallpaper}
                            onValueChange={(next) => {
                                if (isCustomDarkSlot) {
                                    if (next === "") {
                                        if (darkWallpaper !== "") {
                                            onDarkWallpaperChange({
                                                darkWallpaper: "",
                                            });
                                        }
                                        return;
                                    }
                                    const record = quickWallpapers.find(
                                        (item) => item.url === next,
                                    );
                                    if (
                                        !record ||
                                        record.url === darkWallpaper
                                    ) return;
                                    onDarkWallpaperChange(
                                        buildDarkWallpaperSelectionPatch(
                                            record,
                                            wallpaperPresentations,
                                            [wallpaper],
                                        ),
                                    );
                                    return;
                                }
                                if (next === "") {
                                    if (wallpaper !== "") {
                                        onWallpaperChange({
                                            wallpaper: "",
                                        });
                                    }
                                    return;
                                }
                                const record = quickWallpapers.find(
                                    (item) => item.url === next,
                                );
                                if (!record || record.url === wallpaper) {
                                    return;
                                }
                                onWallpaperChange(
                                    buildWallpaperSelectionPatch(
                                        record,
                                        wallpaperPresentations,
                                        [darkWallpaper],
                                    ),
                                );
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
                                <ImageOff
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
                                                    (focalX * 100).toFixed(
                                                        1,
                                                    )
                                                }% ${
                                                    (focalY * 100).toFixed(
                                                        1,
                                                    )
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
                    <ChevronRight
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                </Link>
            </section>
        </>
    );
}
