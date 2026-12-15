import type { ThemeId } from "@shared/contracts.ts";
import { cn } from "../../lib/utils.ts";

/**
 * Monochrome 1.5px linear celestial glyph for the top-bar theme toggle,
 * matching the appearance picker's stroke grammar and visual weight.
 */
export function ThemeCelestialIcon(
    { theme, className }: { theme: ThemeId; className?: string },
) {
    return (
        <svg
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className={cn("theme-celestial-icon", className)}
        >
            {theme === "light" && (
                <>
                    <circle cx="10" cy="10" r="3.5" />
                    <line x1="10" y1="2.25" x2="10" y2="3.75" />
                    <line x1="10" y1="16.25" x2="10" y2="17.75" />
                    <line x1="2.25" y1="10" x2="3.75" y2="10" />
                    <line x1="16.25" y1="10" x2="17.75" y2="10" />
                    <line x1="4.52" y1="4.52" x2="5.58" y2="5.58" />
                    <line x1="14.42" y1="14.42" x2="15.48" y2="15.48" />
                    <line x1="15.48" y1="4.52" x2="14.42" y2="5.58" />
                    <line x1="5.58" y1="14.42" x2="4.52" y2="15.48" />
                </>
            )}
            {theme === "dark" && (
                <path d="M15.65 12.15A6.2 6.2 0 0 1 7.85 4.35a6.2 6.2 0 1 0 7.8 7.8Z" />
            )}
            {theme === "system" && (
                <>
                    <circle cx="10" cy="10" r="6.75" />
                    <line x1="10" y1="3.25" x2="10" y2="16.75" />
                    <line x1="10" y1="7" x2="15.8" y2="7" />
                    <line x1="10" y1="10" x2="16.65" y2="10" />
                    <line x1="10" y1="13" x2="15.8" y2="13" />
                </>
            )}
            {theme === "high-contrast-light" && (
                <>
                    <circle cx="10" cy="10" r="6.75" />
                    <circle cx="10" cy="10" r="3" />
                </>
            )}
            {theme === "high-contrast-dark" && (
                <>
                    <circle cx="10" cy="10" r="6.75" />
                    <path d="M11.1 6.5a3.5 3.5 0 1 0 2.4 5.9 2.85 2.85 0 0 1-2.4-5.9Z" />
                </>
            )}
        </svg>
    );
}
