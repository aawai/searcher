import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { oklchToSrgb } from "../../design-system/wallpaper-accent.ts";
import {
    ICON_FALLBACK_HUES,
    iconFallback,
    iconFallbackPattern,
} from "./iconFallback.ts";

function linearChannel(value: number): number {
    const s = value / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
    return 0.2126 * linearChannel(rgb[0]) +
        0.7152 * linearChannel(rgb[1]) +
        0.0722 * linearChannel(rgb[2]);
}

function contrastRatio(
    a: readonly [number, number, number],
    b: readonly [number, number, number],
): number {
    const la = relativeLuminance(a);
    const lb = relativeLuminance(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function parseLightDark(value: string): readonly [string, string] {
    const match = /^light-dark\((.+),\s*(oklch\([^)]+\))\)$/.exec(value);
    assert(match, `expected light-dark(oklch, oklch), got ${value}`);
    return [match[1], match[2]];
}

function parseOklch(value: string): readonly [number, number, number] {
    const match = /^oklch\(([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*[\d.]+)?\)$/
        .exec(value);
    assert(match, `expected oklch(...), got ${value}`);
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

test("iconFallback emits domain-stable CSS custom properties without inline color/background overrides", () => {
    const a = iconFallback("https://Example.com/one");
    assertEquals(a, iconFallback("https://example.com/two"));
    assertEquals("background" in a, false);
    assertEquals("color" in a, false);
    assertEquals("boxShadow" in a, false);

    const seen = new Set<string>();
    for (
        const url of [
            "https://github.com",
            "https://linear.app",
            "https://figma.com",
            "https://notion.so",
            "https://deno.com",
            "https://stripe.com",
            "https://developer.mozilla.org",
            "https://raycast.com",
        ]
    ) {
        seen.add(iconFallback(url)["--icon-fallback-bg"]);
    }
    assert(seen.size >= 6, `expected distinct hues, got ${seen.size}`);

    const [lightBgStr, darkBgStr] = parseLightDark(a["--icon-fallback-bg"]);
    const [lightFgStr, darkFgStr] = parseLightDark(a["--icon-fallback-fg"]);
    const lightBg = parseOklch(lightBgStr);
    const darkBg = parseOklch(darkBgStr);
    const lightFg = parseOklch(lightFgStr);
    const darkFg = parseOklch(darkFgStr);
    assertEquals(lightBg[2], darkBg[2]);
    assertEquals(lightFg[2], lightBg[2]);
    assertEquals(darkFg[2], darkBg[2]);
    assert(ICON_FALLBACK_HUES.includes(lightBg[2]));
});

test("all curated Morandi fallback hues maintain WCAG AA >= 4.5:1 in both themes", () => {
    for (const hue of ICON_FALLBACK_HUES) {
        const lightBg = oklchToSrgb(0.945, 0.030, hue);
        const lightFg = oklchToSrgb(0.36, 0.085, hue);
        const darkBg = oklchToSrgb(0.245, 0.032, hue);
        const darkFg = oklchToSrgb(0.86, 0.060, hue);
        const lightRatio = contrastRatio(lightBg, lightFg);
        const darkRatio = contrastRatio(darkBg, darkFg);
        assert(
            lightRatio >= 4.5,
            `hue ${hue} light contrast ${lightRatio.toFixed(2)} below 4.5`,
        );
        assert(
            darkRatio >= 4.5,
            `hue ${hue} dark contrast ${darkRatio.toFixed(2)} below 4.5`,
        );
    }
});

test("iconFallbackPattern is domain-stable and distributes across 0..3", () => {
    assertEquals(
        iconFallbackPattern("https://Example.com/a"),
        iconFallbackPattern("https://example.com/b"),
    );
    const seen = new Set<number>();
    for (
        const url of [
            "https://github.com",
            "https://linear.app",
            "https://figma.com",
            "https://notion.so",
            "https://deno.com",
            "https://stripe.com",
            "https://developer.mozilla.org",
            "https://raycast.com",
            "https://vercel.com",
            "https://cloudflare.com",
        ]
    ) {
        const p = iconFallbackPattern(url);
        assert(p === 0 || p === 1 || p === 2 || p === 3);
        seen.add(p);
    }
    assertEquals(seen.size, 4);
});
