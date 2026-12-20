import type {
    AccentPreference,
    DarkWallpaperMode,
    GlassIntensity,
    SearchShape,
    ThemeId,
} from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";

export type AppearancePresetId = "xuan-ink" | "cold-porcelain" | "night-glow";

export interface AppearancePresetFields {
    readonly theme: ThemeId;
    readonly accent: AccentPreference;
    readonly botanicalScene: BotanicalSpecies | null;
    readonly glassIntensity: GlassIntensity;
    readonly shape: SearchShape;
    readonly darkWallpaperMode?: DarkWallpaperMode;
}

export interface AppearancePreset {
    readonly id: AppearancePresetId;
    readonly label: string;
    readonly subtitle: string;
    readonly swatchCanvas: string;
    readonly swatchAccent: string;
    readonly swatchSecondary: string;
    readonly fields: AppearancePresetFields;
}

/**
 * Curated atmosphere presets for Settings > Appearance.
 * Applying a preset NEVER clears `wallpaper` or `darkWallpaper` slots.
 */
export const APPEARANCE_PRESETS: readonly AppearancePreset[] = [
    {
        id: "xuan-ink",
        label: "宣纸水墨",
        subtitle: "浅色 · 节气 · 墨蓝",
        swatchCanvas: "#F4F4F6",
        swatchAccent: "#294C7A",
        swatchSecondary: "#E6E9EE",
        fields: {
            theme: "light",
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "regular",
            shape: "rounded",
        },
    },
    {
        id: "cold-porcelain",
        label: "极简冷瓷",
        subtitle: "浅色 · 素底 · 雾面",
        swatchCanvas: "#FFFFFF",
        swatchAccent: "#27272A",
        swatchSecondary: "#ECECEF",
        fields: {
            theme: "light",
            accent: "mono",
            botanicalScene: null,
            glassIntensity: "soft",
            shape: "rounded",
        },
    },
    {
        id: "night-glow",
        label: "暗夜流光",
        subtitle: "深色 · 节气 · 流光",
        swatchCanvas: "#0B0C10",
        swatchAccent: "#7DA8DC",
        swatchSecondary: "#16171D",
        fields: {
            theme: "dark",
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "regular",
            shape: "rounded",
            darkWallpaperMode: "ambient",
        },
    },
];

export type AppearancePresetMatchable = {
    theme: ThemeId;
    accent: AccentPreference;
    botanicalScene: BotanicalSpecies | null;
    glassIntensity: GlassIntensity;
    shape: SearchShape;
    darkWallpaperMode: DarkWallpaperMode;
};

/** Returns the active curated preset id when all declared fields match exactly. */
export function matchAppearancePreset(
    appearance: AppearancePresetMatchable,
): AppearancePresetId | null {
    for (const preset of APPEARANCE_PRESETS) {
        const f = preset.fields;
        if (
            appearance.theme === f.theme &&
            appearance.accent === f.accent &&
            appearance.botanicalScene === f.botanicalScene &&
            appearance.glassIntensity === f.glassIntensity &&
            appearance.shape === f.shape &&
            (f.darkWallpaperMode === undefined ||
                appearance.darkWallpaperMode === f.darkWallpaperMode)
        ) {
            return preset.id;
        }
    }
    return null;
}

/** Builds a non-destructive appearance patch that never touches custom wallpapers. */
export function applyAppearancePresetPatch(
    preset: AppearancePreset,
): Partial<AppearancePresetMatchable> {
    const patch: Partial<AppearancePresetMatchable> = {
        theme: preset.fields.theme,
        accent: preset.fields.accent,
        botanicalScene: preset.fields.botanicalScene,
        glassIntensity: preset.fields.glassIntensity,
        shape: preset.fields.shape,
    };
    if (preset.fields.darkWallpaperMode !== undefined) {
        patch.darkWallpaperMode = preset.fields.darkWallpaperMode;
    }
    return patch;
}

/**
 * Resolves the custom image wallpaper slot currently rendered on screen, so
 * the preset-row "切回纯画布" action never hides active wallpaper or clears
 * the wrong slot when switching themes or `darkWallpaperMode`.
 */
export function resolveActiveCustomWallpaperSlot(input: {
    scheme: "light" | "dark";
    wallpaper: string;
    darkWallpaper: string;
    darkWallpaperMode: DarkWallpaperMode;
}): "wallpaper" | "darkWallpaper" | null {
    if (input.scheme === "light") {
        return input.wallpaper ? "wallpaper" : null;
    }
    switch (input.darkWallpaperMode) {
        case "canvas":
            return null;
        case "custom":
            return input.darkWallpaper ? "darkWallpaper" : null;
        case "follow":
        case "ambient":
        default:
            return input.wallpaper ? "wallpaper" : null;
    }
}
