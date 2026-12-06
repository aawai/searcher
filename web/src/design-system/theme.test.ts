import { assertEquals } from "@std/assert";
import { resolveTheme, toggleThemeScheme } from "./theme.ts";

Deno.test("theme: the top-bar toggle flips light and dark in one step and keeps the contrast level", () => {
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

Deno.test("theme: from 跟随系统 the toggle picks the opposite of what the system shows", () => {
    assertEquals(toggleThemeScheme("system", false), "dark");
    assertEquals(toggleThemeScheme("system", true), "light");
});

Deno.test("theme: only 跟随系统 follows the system scheme; chosen themes ignore it", () => {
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
