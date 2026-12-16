import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import type { ThemeId } from "@shared/contracts.ts";
import {
    resolvedThemeId,
    THEME_LABELS,
    toggleThemeScheme,
} from "../../design-system/theme.ts";
import { runThemeIrisTransition } from "../../design-system/theme-transition.ts";
import { accentLabel } from "./AccentSwatches.tsx";
import type { AppearancePickerBodyProps } from "./AppearancePickerBody.tsx";
import { ThemeCelestialIcon } from "./ThemeCelestialIcon.tsx";
import { Button } from "../ui/button.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip.tsx";

const LazyAppearancePickerBody = lazy(() =>
    import("./AppearancePickerBody.tsx")
);

const PREFERS_DARK_QUERY = "(prefers-color-scheme: dark)";
const CHIP_TONES = ["accent", "foreground", "accent-active", "muted"] as const;

/** The system light / dark preference, live; 跟随系统 resolves against it. */
function usePrefersDark(): boolean {
    return useSyncExternalStore(
        (onChange) => {
            const media = globalThis.matchMedia(PREFERS_DARK_QUERY);
            media.addEventListener("change", onChange);
            return () => media.removeEventListener("change", onChange);
        },
        () => globalThis.matchMedia(PREFERS_DARK_QUERY).matches,
        () => globalThis.matchMedia?.(PREFERS_DARK_QUERY)?.matches ?? false,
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
    const prefersDark = usePrefersDark();
    const next = toggleThemeScheme(value, prefersDark);
    const iconTheme = resolvedThemeId(value, prefersDark);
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
                <ThemeCelestialIcon theme={iconTheme} />
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
        </Tooltip>
    );
}

export type AppearancePickerProps = Omit<
    AppearancePickerBodyProps,
    "open" | "onClose"
>;

/**
 * Top-bar appearance entry: a palette chip (accent, its pressed shade,
 * foreground and muted ink) that opens the theme tiles, accent swatches,
 * botanical illustration toggle, and quick wallpaper switcher.
 */
export function AppearancePicker(props: AppearancePickerProps) {
    const [open, setOpen] = useState(false);
    const [hasOpened, setHasOpened] = useState(false);
    const label = `外观：${THEME_LABELS[props.theme]}，${
        accentLabel(props.accent)
    }`;

    return (
        <Popover
            open={open}
            onOpenChange={(nextOpen) => {
                setOpen(nextOpen);
                if (nextOpen) setHasOpened(true);
            }}
        >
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
                        data-theme={props.resolvedScheme}
                        data-accent={props.accent}
                        aria-hidden="true"
                    >
                        {CHIP_TONES.map((tone) => (
                            <span
                                key={tone}
                                className="appearance-picker-chip-dot"
                                data-tone={tone}
                            />
                        ))}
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
                            {...props}
                            open={open}
                            onClose={() => setOpen(false)}
                        />
                    </Suspense>
                )}
            </PopoverContent>
        </Popover>
    );
}
