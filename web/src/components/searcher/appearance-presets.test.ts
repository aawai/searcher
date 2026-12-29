import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    cascadeVisualTheme,
    resolveToken,
} from "../../design-system/test-helpers.ts";
import {
    APPEARANCE_PRESETS,
    applyAppearancePresetPatch,
    matchAppearancePreset,
    resolveActiveCustomWallpaperSlot,
} from "./appearance-presets.ts";

test("appearance presets are orthogonal to theme/shape/darkWallpaperMode and mutually exclusive", () => {
    const [xuan, vivid, pebble, retro] = APPEARANCE_PRESETS;
    assertEquals(APPEARANCE_PRESETS.length, 4);
    assertEquals(xuan.id, "xuan-ink");
    assertEquals(xuan.label, "水墨节气");
    assertEquals(vivid.id, "vivid-contrast");
    assertEquals(vivid.label, "鲜明撞色");
    assertEquals(pebble.id, "soft-pebble");
    assertEquals(pebble.label, "柔光鹅卵石");
    assertEquals(retro.id, "retro-handheld");
    assertEquals(retro.label, "点阵像素");

    // Default state (theme: "system") matches xuan-ink
    assertEquals(
        matchAppearancePreset({
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "clear",
            visualStyle: "standard",
        }),
        "xuan-ink",
    );
    // Any non-null botanical species still matches xuan-ink
    assertEquals(
        matchAppearancePreset({
            accent: "wallpaper",
            botanicalScene: "plum",
            glassIntensity: "clear",
            visualStyle: "standard",
        }),
        "xuan-ink",
    );
    assertEquals(
        matchAppearancePreset({
            accent: "rose",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "vivid",
        }),
        "vivid-contrast",
    );
    assertEquals(
        matchAppearancePreset({
            accent: "orange",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "pebble",
        }),
        "soft-pebble",
    );
    // Adding a botanical scene deviates from pure soft-clay preset
    assertEquals(
        matchAppearancePreset({
            accent: "orange",
            botanicalScene: "plum",
            glassIntensity: "clear",
            visualStyle: "pebble",
        }),
        null,
    );
    assertEquals(
        matchAppearancePreset({
            accent: "rose",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "retro",
        }),
        "retro-handheld",
    );

    // Every preset matches its own fields and no other
    for (const preset of APPEARANCE_PRESETS) {
        assertEquals(matchAppearancePreset(preset.fields), preset.id);
    }

    // Manual deviation clears the active preset highlight
    assertEquals(
        matchAppearancePreset({
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "off",
            visualStyle: "standard",
        }),
        null,
    );
    assertEquals(
        matchAppearancePreset({
            accent: "blue",
            botanicalScene: "auto",
            glassIntensity: "clear",
            visualStyle: "standard",
        }),
        null,
    );
    assertEquals(
        matchAppearancePreset({
            accent: "mono",
            botanicalScene: "auto",
            glassIntensity: "clear",
            visualStyle: "vivid",
        }),
        null,
    );
    assertEquals(
        matchAppearancePreset({
            accent: "mono",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "standard",
        }),
        null,
    );
});

test("appearance presets expose scheme-aware quadrant swatches", () => {
    const [xuan, vivid, pebble, retro] = APPEARANCE_PRESETS;
    assertEquals(xuan.swatches.light.accent, "#25589B");
    assertEquals(xuan.swatches.dark.accent, "#78B1F2");
    assertEquals(vivid.swatches.light.accent, "#B5175D");
    assertEquals(vivid.swatches.light.secondary, "#F59E0B");
    assertEquals(vivid.swatches.dark.accent, "#F772AA");
    assertEquals(vivid.swatches.dark.secondary, "#F59E0B");
    assertEquals(vivid.subtitle, "硬边 · 双墨 · 复古印刷");
    assertEquals(pebble.subtitle, "琢石 · 温润 · 器物");
    for (const scheme of ["light", "dark"] as const) {
        const tokens = cascadeVisualTheme("pebble", scheme, pebble.fields.accent);
        assertEquals(pebble.swatches[scheme], {
            canvas: resolveToken(tokens, "--background"),
            secondary: resolveToken(tokens, "--surface-solid"),
            accent: resolveToken(tokens, "--pebble-key-bg"),
        });
    }
    assertEquals(retro.subtitle, "点阵 · 黑白 · 信号红");
    assertEquals(retro.swatches.light.canvas, "#F1F2F4");
    assertEquals(retro.swatches.light.secondary, "#FFFFFF");
    assertEquals(retro.swatches.light.accent, "#C8161E");
    assertEquals(retro.swatches.dark.canvas, "#07080A");
    assertEquals(retro.swatches.dark.secondary, "#111318");
    assertEquals(retro.swatches.dark.accent, "#FF4D58");
});

test("applyAppearancePresetPatch preserves botanical species for flora presets and never touches theme/shape/wallpapers", () => {
    const [xuan, vivid, pebble, retro] = APPEARANCE_PRESETS;

    assertEquals(
        applyAppearancePresetPatch(xuan, { botanicalScene: "plum" }),
        {
            accent: "wallpaper",
            botanicalScene: "plum",
            glassIntensity: "clear",
            visualStyle: "standard",
        },
    );
    assertEquals(
        applyAppearancePresetPatch(xuan, { botanicalScene: null }),
        {
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "clear",
            visualStyle: "standard",
        },
    );
    assertEquals(
        applyAppearancePresetPatch(vivid, { botanicalScene: "plum" }),
        {
            accent: "rose",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "vivid",
        },
    );
    assertEquals(
        applyAppearancePresetPatch(pebble, { botanicalScene: null }),
        {
            accent: "orange",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "pebble",
        },
    );
    assertEquals(
        applyAppearancePresetPatch(pebble, { botanicalScene: "plum" }),
        {
            accent: "orange",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "pebble",
        },
    );
    assertEquals(
        applyAppearancePresetPatch(retro, { botanicalScene: "ginkgo" }),
        {
            accent: "rose",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "retro",
        },
    );

    for (const preset of APPEARANCE_PRESETS) {
        const patch = applyAppearancePresetPatch(preset) as unknown as Record<
            string,
            unknown
        >;
        assertEquals("theme" in patch, false);
        assertEquals("shape" in patch, false);
        assertEquals("darkWallpaperMode" in patch, false);
        assertEquals("wallpaper" in patch, false);
        assertEquals("darkWallpaper" in patch, false);
        assertEquals("wallpaperPresentations" in patch, false);
    }
});

test("resolveActiveCustomWallpaperSlot tracks rendered slot across themes and dark modes", () => {
    assertEquals(
        resolveActiveCustomWallpaperSlot({
            scheme: "light",
            wallpaper: "/api/wallpaper/light",
            darkWallpaper: "/api/wallpaper/dark",
            darkWallpaperMode: "custom",
        }),
        "wallpaper",
    );
    assertEquals(
        resolveActiveCustomWallpaperSlot({
            scheme: "light",
            wallpaper: "",
            darkWallpaper: "/api/wallpaper/dark",
            darkWallpaperMode: "custom",
        }),
        null,
    );
    assertEquals(
        resolveActiveCustomWallpaperSlot({
            scheme: "dark",
            wallpaper: "/api/wallpaper/light",
            darkWallpaper: "",
            darkWallpaperMode: "custom",
        }),
        null,
    );
    assertEquals(
        resolveActiveCustomWallpaperSlot({
            scheme: "dark",
            wallpaper: "/api/wallpaper/light",
            darkWallpaper: "/api/wallpaper/dark",
            darkWallpaperMode: "custom",
        }),
        "darkWallpaper",
    );
    assertEquals(
        resolveActiveCustomWallpaperSlot({
            scheme: "dark",
            wallpaper: "/api/wallpaper/light",
            darkWallpaper: "",
            darkWallpaperMode: "canvas",
        }),
        null,
    );
    assertEquals(
        resolveActiveCustomWallpaperSlot({
            scheme: "dark",
            wallpaper: "/api/wallpaper/light",
            darkWallpaper: "",
            darkWallpaperMode: "follow",
        }),
        "wallpaper",
    );
    assertEquals(
        resolveActiveCustomWallpaperSlot({
            scheme: "dark",
            wallpaper: "/api/wallpaper/light",
            darkWallpaper: "",
            darkWallpaperMode: "ambient",
        }),
        "wallpaper",
    );
});
