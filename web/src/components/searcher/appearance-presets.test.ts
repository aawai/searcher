import { assertEquals } from "@std/assert";
import {
    APPEARANCE_PRESETS,
    applyAppearancePresetPatch,
    matchAppearancePreset,
    resolveActiveCustomWallpaperSlot,
} from "./appearance-presets.ts";

Deno.test("appearance presets are orthogonal to theme/shape/darkWallpaperMode and mutually exclusive", () => {
    const [xuan, vivid, nocturne, retro] = APPEARANCE_PRESETS;
    assertEquals(APPEARANCE_PRESETS.length, 4);
    assertEquals(xuan.id, "xuan-ink");
    assertEquals(xuan.label, "水墨节气");
    assertEquals(vivid.id, "vivid-contrast");
    assertEquals(vivid.label, "鲜明撞色");
    assertEquals(nocturne.id, "film-nocturne");
    assertEquals(nocturne.label, "静谧暗房");
    assertEquals(retro.id, "retro-handheld");
    assertEquals(retro.label, "复古掌机");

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
            botanicalScene: "ginkgo",
            glassIntensity: "clear",
            visualStyle: "nocturne",
        }),
        "film-nocturne",
    );
    // Any non-null botanical species still matches film-nocturne
    assertEquals(
        matchAppearancePreset({
            accent: "orange",
            botanicalScene: "plum",
            glassIntensity: "clear",
            visualStyle: "nocturne",
        }),
        "film-nocturne",
    );
    assertEquals(
        matchAppearancePreset({
            accent: "teal",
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

Deno.test("appearance presets expose scheme-aware quadrant swatches", () => {
    const [xuan, vivid, nocturne, retro] = APPEARANCE_PRESETS;
    assertEquals(xuan.swatches.light.accent, "#25589B");
    assertEquals(xuan.swatches.dark.accent, "#78B1F2");
    assertEquals(vivid.swatches.light.accent, "#BE123C");
    assertEquals(vivid.swatches.light.secondary, "#F59E0B");
    assertEquals(vivid.swatches.dark.accent, "#FB7185");
    assertEquals(vivid.swatches.dark.secondary, "#F59E0B");
    assertEquals(vivid.subtitle, "硬边 · 双墨 · 复古印刷");
    assertEquals(nocturne.swatches.light.canvas, "#EFECE6");
    assertEquals(nocturne.swatches.light.accent, "#A8521E");
    assertEquals(nocturne.swatches.dark.canvas, "#12100F");
    assertEquals(nocturne.swatches.dark.accent, "#E5985A");
    assertEquals(retro.swatches.light.canvas, "#E7E5D5");
    assertEquals(retro.swatches.light.accent, "#0E665E");
    assertEquals(retro.swatches.dark.canvas, "#11162B");
    assertEquals(retro.swatches.dark.accent, "#47D6C3");
});

Deno.test("applyAppearancePresetPatch preserves botanical species for flora presets and never touches theme/shape/wallpapers", () => {
    const [xuan, vivid, nocturne, retro] = APPEARANCE_PRESETS;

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
        applyAppearancePresetPatch(nocturne, { botanicalScene: null }),
        {
            accent: "orange",
            botanicalScene: "ginkgo",
            glassIntensity: "clear",
            visualStyle: "nocturne",
        },
    );
    assertEquals(
        applyAppearancePresetPatch(nocturne, { botanicalScene: "plum" }),
        {
            accent: "orange",
            botanicalScene: "plum",
            glassIntensity: "clear",
            visualStyle: "nocturne",
        },
    );
    assertEquals(
        applyAppearancePresetPatch(retro, { botanicalScene: "ginkgo" }),
        {
            accent: "teal",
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

Deno.test("resolveActiveCustomWallpaperSlot tracks rendered slot across themes and dark modes", () => {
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
