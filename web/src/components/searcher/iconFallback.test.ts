import { assert, assertEquals } from "@std/assert";
import {
    cascadeTheme,
    hex,
    resolveToken,
} from "../../design-system/test-helpers.ts";
import { iconFallback } from "./iconFallback.ts";

function linearChannel(value: number): number {
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(r: number, g: number, b: number): number {
    return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) +
        0.0722 * linearChannel(b);
}

function parseLightDark(value: string): readonly [string, string] {
    const match = /^light-dark\(([^,]+),\s*(.+)\)$/.exec(value);
    assert(match, `expected light-dark(...), got ${value}`);
    return [match[1], match[2]];
}

function parseHslBounds(value: string): {
    hue: number;
    saturation: number;
    minChannel: number;
    maxChannel: number;
} {
    const match = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(value);
    assert(match, `expected hsl(...), got ${value}`);
    const hue = Number(match[1]);
    const saturation = Number(match[2]);
    const sat = saturation / 100;
    const lightness = Number(match[3]) / 100;
    const halfChroma = ((1 - Math.abs(2 * lightness - 1)) * sat) / 2;
    return {
        hue,
        saturation,
        minChannel: lightness - halfChroma,
        maxChannel: lightness + halfChroma,
    };
}

Deno.test("fallback surface is low-chroma, domain-stable, token-backed, and keeps AA contrast in both themes", () => {
    const a = iconFallback("https://Example.com/one");
    assertEquals(a, iconFallback("https://example.com/two"));
    assert(a.background !== iconFallback("https://other.example").background);
    assertEquals(a.color, "var(--foreground)");
    assertEquals(a.fontWeight, 600);
    assert(a.boxShadow.includes("inset 0 0 0 1px var(--border)"));

    const [lightBg, darkBg] = parseLightDark(a.background);
    const lightCanvas = parseHslBounds(lightBg);
    const darkCanvas = parseHslBounds(darkBg);
    assertEquals(darkCanvas.hue, lightCanvas.hue);
    assert(
        lightCanvas.saturation <= 14,
        `expected low-chroma light bg, got ${lightCanvas.saturation}%`,
    );
    assert(
        darkCanvas.saturation <= 14,
        `expected low-chroma dark bg, got ${darkCanvas.saturation}%`,
    );

    const lightFg = hex(
        resolveToken(
            cascadeTheme({
                label: "light",
                scheme: "light",
                highContrast: false,
            }),
            "--foreground",
        ),
    );
    const darkFg = hex(
        resolveToken(
            cascadeTheme({
                label: "dark",
                scheme: "dark",
                highContrast: false,
            }),
            "--foreground",
        ),
    );

    const lightCanvasLuminance = linearChannel(lightCanvas.minChannel);
    const lightInkLuminance = relativeLuminance(
        lightFg[0] / 255,
        lightFg[1] / 255,
        lightFg[2] / 255,
    );
    const lightRatio = (lightCanvasLuminance + 0.05) /
        (lightInkLuminance + 0.05);
    assert(lightRatio >= 4.5, `light contrast ${lightRatio} below WCAG AA`);

    const darkCanvasLuminance = linearChannel(darkCanvas.maxChannel);
    const darkInkLuminance = relativeLuminance(
        darkFg[0] / 255,
        darkFg[1] / 255,
        darkFg[2] / 255,
    );
    const darkRatio = (darkInkLuminance + 0.05) / (darkCanvasLuminance + 0.05);
    assert(darkRatio >= 4.5, `dark contrast ${darkRatio} below WCAG AA`);
});
