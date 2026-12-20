import { assertEquals } from "@std/assert";
import {
    APPEARANCE_PRESETS,
    applyAppearancePresetPatch,
    matchAppearancePreset,
    resolveActiveCustomWallpaperSlot,
} from "./appearance-presets.ts";

Deno.test("appearance presets match exact field tuples and clear active state on manual tweaks", () => {
    const [xuan, porcelain, night] = APPEARANCE_PRESETS;
    assertEquals(xuan.id, "xuan-ink");
    assertEquals(porcelain.id, "cold-porcelain");
    assertEquals(night.id, "night-glow");

    assertEquals(
        matchAppearancePreset({
            theme: "light",
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "regular",
            shape: "rounded",
            darkWallpaperMode: "follow",
        }),
        "xuan-ink",
    );
    // darkWallpaperMode is ignored when matching presets that don't specify it
    assertEquals(
        matchAppearancePreset({
            theme: "light",
            accent: "mono",
            botanicalScene: null,
            glassIntensity: "soft",
            shape: "rounded",
            darkWallpaperMode: "canvas",
        }),
        "cold-porcelain",
    );
    assertEquals(
        matchAppearancePreset({
            theme: "dark",
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "regular",
            shape: "rounded",
            darkWallpaperMode: "ambient",
        }),
        "night-glow",
    );
    // Any manual deviation clears the active preset highlight
    assertEquals(
        matchAppearancePreset({
            theme: "light",
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "clear",
            shape: "rounded",
            darkWallpaperMode: "follow",
        }),
        null,
    );
    assertEquals(
        matchAppearancePreset({
            theme: "dark",
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "regular",
            shape: "rounded",
            darkWallpaperMode: "follow",
        }),
        null,
    );
});

Deno.test("applyAppearancePresetPatch never clears custom wallpaper or darkWallpaper slots", () => {
    for (const preset of APPEARANCE_PRESETS) {
        const patch = applyAppearancePresetPatch(preset) as Record<
            string,
            unknown
        >;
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
