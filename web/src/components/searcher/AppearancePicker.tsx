import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import type { ThemeId } from "@shared/contracts.ts";
import { THEME_LABELS, toggleThemeScheme } from "../../design-system/theme.ts";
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

export type AppearancePickerProps = Omit<
    AppearancePickerBodyProps,
    "open" | "onClose"
>;

/**
 * Top-bar appearance entry: a monochrome 1.5px linear palette icon that opens
 * the theme tiles, accent swatches, botanical illustration toggle, and quick
 * wallpaper switcher.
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
                    <svg
                        viewBox="0 0 20 20"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                        className="appearance-picker-icon"
                    >
                        <path d="M10 3.25a6.75 6.75 0 1 0 0 13.5h.85a1.55 1.55 0 0 0 1.45-2.08 1.4 1.4 0 0 1 1.32-1.92h1.23A1.9 1.9 0 0 0 16.75 10.85 6.75 6.75 0 0 0 10 3.25Z" />
                        <circle
                            cx="6.8"
                            cy="9.2"
                            r="0.75"
                            fill="currentColor"
                            stroke="none"
                        />
                        <circle
                            cx="9.6"
                            cy="6.8"
                            r="0.75"
                            fill="currentColor"
                            stroke="none"
                        />
                        <circle
                            cx="12.9"
                            cy="8.2"
                            r="0.75"
                            fill="currentColor"
                            stroke="none"
                        />
                    </svg>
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
