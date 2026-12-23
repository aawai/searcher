import { assertEquals } from "@std/assert";
import {
    APPEARANCE_PRESETS,
    applyAppearancePresetPatch,
    matchAppearancePreset,
    resolveActiveCustomWallpaperSlot,
} from "./appearance-presets.ts";

Deno.test("appearance presets are orthogonal to theme/shape/darkWallpaperMode and mutually exclusive", () => {
    const [xuan, vivid, porcelain, solid] = APPEARANCE_PRESETS;
    assertEquals(xuan.id, "xuan-ink");
    assertEquals(xuan.label, "水墨节气");
    assertEquals(vivid.id, "vivid-contrast");
    assertEquals(vivid.label, "鲜明撞色");
    assertEquals(porcelain.id, "cold-porcelain");
    assertEquals(porcelain.label, "极简冷瓷");
    assertEquals(solid.id, "pure-solid");
    assertEquals(solid.label, "纯粹实色");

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
            accent: "mono",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "standard",
        }),
        "cold-porcelain",
    );
    assertEquals(
        matchAppearancePreset({
            accent: "wallpaper",
            botanicalScene: null,
            glassIntensity: "off",
            visualStyle: "standard",
        }),
        "pure-solid",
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
});

Deno.test("appearance presets expose scheme-aware ink-blue swatches", () => {
    const [xuan, vivid, porcelain, solid] = APPEARANCE_PRESETS;
    assertEquals(xuan.swatches.light.accent, "#25589B");
    assertEquals(xuan.swatches.dark.accent, "#78B1F2");
    assertEquals(vivid.swatches.light.accent, "#BE123C");
    assertEquals(vivid.swatches.light.secondary, "#F59E0B");
    assertEquals(vivid.swatches.dark.accent, "#FB7185");
    assertEquals(vivid.swatches.dark.secondary, "#F59E0B");
    assertEquals(vivid.subtitle, "硬边 · 双墨 · 复古印刷");
    assertEquals(porcelain.swatches.light.accent, "#27272A");
    assertEquals(porcelain.swatches.dark.accent, "#E4E4E7");
    assertEquals(solid.swatches.light.accent, "#25589B");
    assertEquals(solid.swatches.dark.accent, "#78B1F2");
});

Deno.test("applyAppearancePresetPatch preserves botanical species for xuan-ink and never touches theme/shape/wallpapers", () => {
    const [xuan, vivid, porcelain, solid] = APPEARANCE_PRESETS;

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
        applyAppearancePresetPatch(porcelain, { botanicalScene: "plum" }),
        {
            accent: "mono",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "standard",
        },
    );
    assertEquals(
        applyAppearancePresetPatch(solid, { botanicalScene: "ginkgo" }),
        {
            accent: "wallpaper",
            botanicalScene: null,
            glassIntensity: "off",
            visualStyle: "standard",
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
