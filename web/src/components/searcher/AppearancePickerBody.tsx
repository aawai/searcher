import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, ImageOff } from "lucide-react";
import type {
    AccentPreference,
    DarkWallpaperMode,
    GlassIntensity,
    SearchShape,
    ThemeId,
} from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import { wallpaperPresentation } from "@shared/wallpaper-presentation.ts";
import { routes } from "../../app/routes.ts";
import {
    type ColorScheme,
    isHighContrastTheme,
} from "../../design-system/theme.ts";
import { runThemeIrisTransition } from "../../design-system/theme-transition.ts";
import { api } from "../../lib/api.ts";
import {
    APPEARANCE_PRESETS,
    applyAppearancePresetPatch,
    type AppearancePresetMatchable,
    matchAppearancePreset,
} from "./appearance-presets.ts";
import {
    buildDarkWallpaperSelectionPatch,
    buildWallpaperHistoryItems,
    buildWallpaperSelectionPatch,
    type WallpaperHistoryRecord,
    type WallpaperPresentationMap,
} from "../wallpaper/wallpaper-choices.ts";
import { PopoverTitle } from "../ui/popover.tsx";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.tsx";

export interface AppearancePickerBodyProps {
    open: boolean;
    theme: ThemeId;
    resolvedScheme: ColorScheme;
    accent: AccentPreference;
    botanicalScene: BotanicalSpecies | null;
    glassIntensity: GlassIntensity;
    shape: SearchShape;
    wallpaper: string;
    darkWallpaperMode: DarkWallpaperMode;
    darkWallpaper: string;
    wallpaperPresentations: WallpaperPresentationMap;
    canLoadWallpaperHistory: boolean;
    historyOwnerKey: string | null;
    onThemeChange: (next: ThemeId) => void;
    onPatchAppearance: (patch: Partial<AppearancePresetMatchable>) => void;
    onWallpaperChange: (next: {
        wallpaper: string;
        wallpaperPresentations?: WallpaperPresentationMap;
    }) => void;
    onDarkWallpaperChange: (next: {
        darkWallpaper: string;
        wallpaperPresentations?: WallpaperPresentationMap;
    }) => void;
    onClose: () => void;
}

const MODE_CHOICES = [
    ["system", "系统"],
    ["light", "浅色"],
    ["dark", "深色"],
] as const;

export default function AppearancePickerBody({
    open,
    theme,
    resolvedScheme,
    accent,
    botanicalScene,
    glassIntensity,
    shape,
    wallpaper,
    darkWallpaperMode,
    darkWallpaper,
    wallpaperPresentations,
    canLoadWallpaperHistory,
    historyOwnerKey,
    onThemeChange,
    onPatchAppearance,
    onWallpaperChange,
    onDarkWallpaperChange,
    onClose,
}: AppearancePickerBodyProps) {
    const modeOriginRef = useRef<HTMLElement | null>(null);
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
    const isCustomDarkSlot = isDark && darkWallpaperMode === "custom";
    const activeSlotWallpaper = isCustomDarkSlot ? darkWallpaper : wallpaper;
    const quickWallpapers = buildWallpaperHistoryItems(
        activeSlotWallpaper,
        recentWallpapers,
    );
    const showWallpaperSection = quickWallpapers.length > 0 &&
        (!isDark || darkWallpaperMode !== "canvas");
    const activePresetId = matchAppearancePreset({
        theme,
        accent,
        botanicalScene,
        glassIntensity,
        shape,
        darkWallpaperMode,
    });

    return (
        <>
            <PopoverTitle className="sr-only">外观</PopoverTitle>
            <section className="appearance-picker-section">
                <p className="appearance-picker-heading" aria-hidden="true">
                    氛围预设
                </p>
                <div
                    className="appearance-picker-presets"
                    role="group"
                    aria-label="氛围预设"
                >
                    {APPEARANCE_PRESETS.map((preset) => {
                        const active = activePresetId === preset.id;
                        return (
                            <button
                                key={preset.id}
                                type="button"
                                className="appearance-picker-preset"
                                data-picker-preset={preset.id}
                                aria-pressed={active}
                                onClick={(event) => {
                                    const patch = applyAppearancePresetPatch(
                                        preset,
                                    );
                                    const commit = () =>
                                        onPatchAppearance(patch);
                                    if (
                                        patch.theme !== undefined &&
                                        patch.theme !== theme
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
                                    className="appearance-picker-preset__swatch"
                                    aria-hidden="true"
                                    style={{
                                        "--preset-canvas": preset.swatchCanvas,
                                        "--preset-accent": preset.swatchAccent,
                                        "--preset-secondary":
                                            preset.swatchSecondary,
                                    } as CSSProperties}
                                >
                                    <span className="appearance-picker-preset__dot" />
                                </span>
                                <span className="appearance-picker-preset__label">
                                    {preset.label}
                                </span>
                            </button>
                        );
                    })}
                </div>
            </section>
            <section className="appearance-picker-section">
                <p className="appearance-picker-heading" aria-hidden="true">
                    外观模式
                    {highContrast && <span>高对比</span>}
                </p>
                <RadioGroup
                    variant="segmented"
                    className="appearance-picker-mode"
                    value={highContrast ? "" : theme}
                    onValueChange={(next) => {
                        const id = next as ThemeId;
                        const origin = modeOriginRef.current ??
                            (document.activeElement instanceof HTMLElement
                                ? document.activeElement
                                : null);
                        modeOriginRef.current = null;
                        void runThemeIrisTransition(
                            origin,
                            () => onThemeChange(id),
                        );
                    }}
                    aria-label="外观模式"
                >
                    {MODE_CHOICES.map(([id, label]) => (
                        <RadioGroupItem
                            key={id}
                            value={id}
                            data-picker-theme={id}
                            onClick={(event) => {
                                modeOriginRef.current = event.currentTarget;
                            }}
                        >
                            {label}
                        </RadioGroupItem>
                    ))}
                </RadioGroup>
            </section>
            {showWallpaperSection && (
                <section className="appearance-picker-section">
                    <p
                        className="appearance-picker-heading"
                        aria-hidden="true"
                    >
                        最近壁纸
                    </p>
                    <RadioGroup
                        className="appearance-picker-wallpapers"
                        value={activeSlotWallpaper}
                        onValueChange={(next) => {
                            if (next === activeSlotWallpaper) return;
                            if (next === "") {
                                if (isCustomDarkSlot) {
                                    onDarkWallpaperChange({
                                        darkWallpaper: "",
                                    });
                                } else {
                                    onWallpaperChange({ wallpaper: "" });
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
                                                (focalX * 100).toFixed(1)
                                            }% ${
                                                (focalY * 100).toFixed(1)
                                            }%`,
                                        }}
                                    />
                                </RadioGroupItem>
                            );
                        })}
                    </RadioGroup>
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
