import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    resolvedThemeId,
    resolveTheme,
    toggleThemeScheme,
} from "./theme.ts";

test("theme: the top-bar toggle flips light and dark in one step and keeps the contrast level", () => {
    const pairs = [
        ["light", "dark"],
        ["dark", "light"],
        ["high-contrast-light", "high-contrast-dark"],
        ["high-contrast-dark", "high-contrast-light"],
    ] as const;
    for (const prefersDark of [false, true]) {
        for (const [from, to] of pairs) {
            assertEquals(toggleThemeScheme(from, prefersDark), to);
        }
    }
});

test("theme: from 跟随系统 the toggle picks the opposite of what the system shows", () => {
    assertEquals(toggleThemeScheme("system", false), "dark");
    assertEquals(toggleThemeScheme("system", true), "light");
});

test("theme: only 跟随系统 follows the system scheme; chosen themes ignore it", () => {
    const fixed = [
        ["light", "light", false],
        ["dark", "dark", false],
        ["high-contrast-light", "light", true],
        ["high-contrast-dark", "dark", true],
    ] as const;
    for (const prefersDark of [false, true]) {
        assertEquals(resolveTheme("system", prefersDark), {
            scheme: prefersDark ? "dark" : "light",
            highContrast: false,
        });
        for (const [theme, scheme, highContrast] of fixed) {
            assertEquals(resolveTheme(theme, prefersDark), {
                scheme,
                highContrast,
            });
        }
    }
});

test("theme: resolvedThemeId maps system to light/dark and keeps explicit themes", () => {
    assertEquals(resolvedThemeId("system", false), "light");
    assertEquals(resolvedThemeId("system", true), "dark");
    for (const prefersDark of [false, true]) {
        assertEquals(resolvedThemeId("light", prefersDark), "light");
        assertEquals(resolvedThemeId("dark", prefersDark), "dark");
        assertEquals(
            resolvedThemeId("high-contrast-light", prefersDark),
            "high-contrast-light",
        );
        assertEquals(
            resolvedThemeId("high-contrast-dark", prefersDark),
            "high-contrast-dark",
        );
    }
});
