import { useState } from "react";
import type { ThemeId } from "@shared/contracts.ts";
import { cn } from "../../lib/utils.ts";
import { useRetroStyle } from "../ui/retro-pixel-icons.tsx";

/**
 * Dual-tone solid celestial glyph for the top-bar theme toggle.
 * Combines `var(--accent)` focal fill with `currentColor` secondary accents
 * so it holds visual weight on wallpapers without a square chip frame.
 */
export function ThemeCelestialIcon(
    { theme, className }: { theme: ThemeId; className?: string },
) {
    const [glyphState, setGlyphState] = useState<{
        theme: ThemeId;
        seq: number;
    }>({ theme, seq: 0 });
    const isRetro = useRetroStyle();
    let seq = glyphState.seq;
    if (glyphState.theme !== theme) {
        seq = glyphState.seq + 1;
        setGlyphState({ theme, seq });
    }

    if (isRetro) {
        return (
            <svg
                viewBox="0 0 16 16"
                fill="none"
                shapeRendering="crispEdges"
                aria-hidden="true"
                className={cn("theme-celestial-icon", className)}
            >
                <g
                    key={seq}
                    className={seq > 0
                        ? "theme-celestial-glyph--enter"
                        : undefined}
                >
                    {theme === "light" && (
                        <>
                            <rect
                                x="5"
                                y="5"
                                width="6"
                                height="6"
                                fill="var(--accent)"
                            />
                            <path
                                d="M7 1h2v2H7zM7 13h2v2H7zM1 7h2v2H1zM13 7h2v2h-2zM3 3h2v2H3zM11 3h2v2h-2zM3 11h2v2H3zM11 11h2v2h-2z"
                                fill="currentColor"
                            />
                        </>
                    )}
                    {theme === "dark" && (
                        <>
                            <path
                                d="M6 2h4v1H8v1H7v2H6v4h1v2h2v1h2v1H6v-1H4v-1H3v-2H2V6h1V4h1V3h2z"
                                fill="var(--accent)"
                            />
                            <path
                                d="M12 3h1v1h1v1h-1v1h-1V5h-1V4h1zM13 8h1v1h-1z"
                                fill="currentColor"
                            />
                        </>
                    )}
                    {theme === "system" && (
                        <>
                            <path
                                d="M2 2h12v12H2zM4 4v8h8V4z"
                                fill="currentColor"
                                fillRule="evenodd"
                            />
                            <path d="M4 12V4h8z" fill="var(--accent)" />
                        </>
                    )}
                    {theme === "high-contrast-light" && (
                        <>
                            <path
                                d="M2 2h12v12H2zM4 4v8h8V4z"
                                fill="currentColor"
                                fillRule="evenodd"
                            />
                            <rect
                                x="6"
                                y="6"
                                width="4"
                                height="4"
                                fill="var(--accent)"
                            />
                        </>
                    )}
                    {theme === "high-contrast-dark" && (
                        <>
                            <path
                                d="M2 2h12v12H2zM4 4v8h8V4z"
                                fill="currentColor"
                                fillRule="evenodd"
                            />
                            <rect
                                x="5"
                                y="5"
                                width="3"
                                height="6"
                                fill="var(--accent)"
                            />
                            <rect
                                x="8"
                                y="9"
                                width="3"
                                height="2"
                                fill="var(--accent)"
                            />
                        </>
                    )}
                </g>
            </svg>
        );
    }

    return (
        <svg
            viewBox="0 0 20 20"
            fill="none"
            aria-hidden="true"
            className={cn("theme-celestial-icon", className)}
        >
            <g
                key={seq}
                className={seq > 0 ? "theme-celestial-glyph--enter" : undefined}
            >
                {theme === "light" && (
                    <>
                        <circle cx="10" cy="10" r="4.25" fill="var(--accent)" />
                        <g
                            stroke="currentColor"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                        >
                            <line x1="10" y1="2.2" x2="10" y2="3.7" />
                            <line x1="10" y1="16.3" x2="10" y2="17.8" />
                            <line x1="2.2" y1="10" x2="3.7" y2="10" />
                            <line x1="16.3" y1="10" x2="17.8" y2="10" />
                            <line x1="4.48" y1="4.48" x2="5.55" y2="5.55" />
                            <line x1="14.45" y1="14.45" x2="15.52" y2="15.52" />
                            <line x1="15.52" y1="4.48" x2="14.45" y2="5.55" />
                            <line x1="5.55" y1="14.45" x2="4.48" y2="15.52" />
                        </g>
                    </>
                )}
                {theme === "dark" && (
                    <>
                        <path
                            d="M11.6 3.1a6.9 6.9 0 1 0 5.3 11.32 5.65 5.65 0 0 1-5.3-11.32Z"
                            fill="var(--accent)"
                        />
                        <path
                            d="M14.7 3.6l.45 1.15 1.15.45-1.15.45-.45 1.15-.45-1.15-1.15-.45 1.15-.45.45-1.15Z"
                            fill="currentColor"
                        />
                        <circle
                            cx="16.5"
                            cy="8.7"
                            r="0.85"
                            fill="currentColor"
                        />
                    </>
                )}
                {theme === "system" && (
                    <>
                        <circle
                            cx="10"
                            cy="10"
                            r="7"
                            stroke="currentColor"
                            strokeWidth="1.6"
                        />
                        <path
                            d="M14.95 5.05A7 7 0 0 1 5.05 14.95Z"
                            fill="var(--accent)"
                        />
                        <circle
                            cx="7.4"
                            cy="7.4"
                            r="1.35"
                            fill="currentColor"
                        />
                    </>
                )}
                {theme === "high-contrast-light" && (
                    <>
                        <circle
                            cx="10"
                            cy="10"
                            r="6.8"
                            stroke="currentColor"
                            strokeWidth="2"
                        />
                        <circle cx="10" cy="10" r="3.4" fill="var(--accent)" />
                    </>
                )}
                {theme === "high-contrast-dark" && (
                    <>
                        <circle
                            cx="10"
                            cy="10"
                            r="6.8"
                            stroke="currentColor"
                            strokeWidth="2"
                        />
                        <path
                            d="M11 6.1a3.9 3.9 0 1 0 2.9 6.5 3.25 3.25 0 0 1-2.9-6.5Z"
                            fill="var(--accent)"
                        />
                    </>
                )}
            </g>
        </svg>
    );
}
