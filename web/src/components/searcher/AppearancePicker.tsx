import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import {
    type AccentPreference,
    ACCENTS,
    type DarkWallpaperMode,
    type ThemeId,
} from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import {
    type ColorScheme,
    THEME_LABELS,
    toggleThemeScheme,
} from "../../design-system/theme.ts";
import { runThemeIrisTransition } from "../../design-system/theme-transition.ts";
import { ThemeCelestialIcon } from "./ThemeCelestialIcon.tsx";
import type { WallpaperPresentationMap } from "../wallpaper/wallpaper-choices.ts";
import { Button } from "../ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx";

const LazyAppearancePickerBody = lazy(() =>
    import("./AppearancePickerBody.tsx")
);

const PREFERS_DARK_QUERY = "(prefers-color-scheme: dark)";

function formatAccentLabel(id: AccentPreference): string {
    if (id === "wallpaper") return "跟随壁纸";
    return ACCENTS.find((accent) => accent.id === id)?.label ?? id;
}

/** The system light / dark preference, live; 跟随系统 resolves against it. */
function usePrefersDark(): boolean {
    return useSyncExternalStore(
        (onChange) => {
            const media = globalThis.matchMedia(PREFERS_DARK_QUERY);
            media.addEventListener("change", onChange);
            return () => media.removeEventListener("change", onChange);
        },
        () => globalThis.matchMedia(PREFERS_DARK_QUERY).matches,
    );
}

/**
 * Top-bar theme button: one click flips light and dark and keeps the contrast
 * level (`toggleThemeScheme`). The glyph shows the current theme; every
 * theme is two clicks away in the appearance popover beside it.
 */
export function ThemeToggle(
    { value, onValueChange }: {
        value: ThemeId;
        onValueChange: (next: ThemeId) => void;
    },
) {
    const next = toggleThemeScheme(value, usePrefersDark());
    const label = `切换到${THEME_LABELS[next]}`;
    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="appearance-toggle"
                        onClick={(event) => {
                            const origin = event.currentTarget;
                            void runThemeIrisTransition(
                                origin,
                                () => onValueChange(next),
                            );
                        }}
                        aria-label={label}
                    />
                }
            >
                <ThemeCelestialIcon theme={value} />
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}

/**
 * Top-bar appearance entry: a palette chip (accent, its pressed shade,
 * foreground and muted ink) that opens the theme tiles, accent swatches,
 * botanical illustration toggle, and quick wallpaper switcher.
 */
export function AppearancePicker(
    {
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
    }: {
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
    },
) {
    const [open, setOpen] = useState(false);
    const [hasOpened, setHasOpened] = useState(false);
    const handleOpenChange = (nextOpen: boolean) => {
        setOpen(nextOpen);
        if (nextOpen) setHasOpened(true);
    };
    const label = `外观：${THEME_LABELS[theme]}，${formatAccentLabel(accent)}`;

    return (
        <Popover open={open} onOpenChange={handleOpenChange}>
            <Tooltip>
                <TooltipTrigger
                    render={
                        <PopoverTrigger
                            render={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="appearance-picker-trigger"
                                    aria-label={label}
                                />
                            }
                        />
                    }
                >
                    <span
                        className="appearance-picker-chip"
                        data-theme={resolvedScheme}
                        data-accent={accent}
                        aria-hidden="true"
                    >
                        <span
                            className="appearance-picker-chip-dot"
                            data-tone="accent"
                        />
                        <span
                            className="appearance-picker-chip-dot"
                            data-tone="foreground"
                        />
                        <span
                            className="appearance-picker-chip-dot"
                            data-tone="accent-active"
                        />
                        <span
                            className="appearance-picker-chip-dot"
                            data-tone="muted"
                        />
                    </span>
                </TooltipTrigger>
                <TooltipContent>{label}</TooltipContent>
            </Tooltip>
            <PopoverContent
                className="appearance-picker"
                side="bottom"
                align="end"
                collisionPadding={16}
            >
                {(open || hasOpened) && (
                    <Suspense fallback={null}>
                        <LazyAppearancePickerBody
                            open={open}
                            theme={theme}
                            resolvedScheme={resolvedScheme}
                            accent={accent}
                            botanicalScene={botanicalScene}
                            wallpaper={wallpaper}
                            darkWallpaperMode={darkWallpaperMode}
                            darkWallpaper={darkWallpaper}
                            wallpaperPresentations={wallpaperPresentations}
                            canLoadWallpaperHistory={canLoadWallpaperHistory}
                            historyOwnerKey={historyOwnerKey}
                            onThemeChange={onThemeChange}
                            onAccentChange={onAccentChange}
                            onBotanicalSceneChange={onBotanicalSceneChange}
                            onWallpaperChange={onWallpaperChange}
                            onDarkWallpaperModeChange={onDarkWallpaperModeChange}
                            onDarkWallpaperChange={onDarkWallpaperChange}
                            onClose={() => setOpen(false)}
                        />
                    </Suspense>
                )}
            </PopoverContent>
        </Popover>
    );
}
