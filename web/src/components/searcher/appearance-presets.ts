import type {
    AccentPreference,
    DarkWallpaperMode,
    GlassIntensity,
} from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";

export type AppearancePresetId = "xuan-ink" | "cold-porcelain" | "pure-solid";

export interface AppearancePresetFields {
    readonly accent: AccentPreference;
    readonly botanicalScene: BotanicalSpecies | null;
    readonly glassIntensity: GlassIntensity;
}

export interface AppearancePresetSwatch {
    readonly canvas: string;
    readonly secondary: string;
    readonly accent: string;
}

export interface AppearancePreset {
    readonly id: AppearancePresetId;
    readonly label: string;
    readonly subtitle: string;
    readonly swatches: Readonly<
        Record<"light" | "dark", AppearancePresetSwatch>
    >;
    readonly fields: AppearancePresetFields;
}

/**
 * Curated atmosphere presets for Settings > Appearance.
 * Presets are orthogonal to `theme`, `shape`, and `darkWallpaperMode`, and
 * applying a preset NEVER clears `wallpaper` or `darkWallpaper` slots.
 */
export const APPEARANCE_PRESETS: readonly AppearancePreset[] = [
    {
        id: "xuan-ink",
        label: "水墨节气",
        subtitle: "节气 · 墨蓝 · 磨砂",
        swatches: {
            light: {
                canvas: "#F4F4F6",
                secondary: "#E6E9EE",
                accent: "#25589B",
            },
            dark: {
                canvas: "#0B0C10",
                secondary: "#16171D",
                accent: "#78B1F2",
            },
        },
        fields: {
            accent: "wallpaper",
            botanicalScene: "auto",
            glassIntensity: "regular",
        },
    },
    {
        id: "cold-porcelain",
        label: "极简冷瓷",
        subtitle: "素底 · 无彩 · 雾面",
        swatches: {
            light: {
                canvas: "#FFFFFF",
                secondary: "#ECECEF",
                accent: "#27272A",
            },
            dark: {
                canvas: "#101116",
                secondary: "#22232B",
                accent: "#E4E4E7",
            },
        },
        fields: {
            accent: "mono",
            botanicalScene: null,
            glassIntensity: "soft",
        },
    },
    {
        id: "pure-solid",
        label: "纯粹实色",
        subtitle: "素底 · 零模糊 · 锐利",
        swatches: {
            light: {
                canvas: "#FFFFFF",
                secondary: "#FFFFFF",
                accent: "#25589B",
            },
            dark: {
                canvas: "#16171D",
                secondary: "#16171D",
                accent: "#78B1F2",
            },
        },
        fields: {
            accent: "wallpaper",
            botanicalScene: null,
            glassIntensity: "off",
        },
    },
];

export type AppearancePresetMatchable = {
    accent: AccentPreference;
    botanicalScene: BotanicalSpecies | null;
    glassIntensity: GlassIntensity;
};

/**
 * Returns the active curated preset id when orthogonal fields match.
 * `xuan-ink` matches any enabled botanical species so picking a specific
 * species keeps the ink-and-flora preset active.
 */
export function matchAppearancePreset(
    appearance: AppearancePresetMatchable,
): AppearancePresetId | null {
    for (const preset of APPEARANCE_PRESETS) {
        const f = preset.fields;
        const botanicalMatches = f.botanicalScene === null
            ? appearance.botanicalScene === null
            : appearance.botanicalScene !== null;
        if (
            appearance.accent === f.accent &&
            botanicalMatches &&
            appearance.glassIntensity === f.glassIntensity
        ) {
            return preset.id;
        }
    }
    return null;
}

/**
 * Builds a non-destructive appearance patch that only touches accent,
 * botanical scene, and glass intensity. Never touches theme, shape,
 * darkWallpaperMode, or custom wallpapers.
 */
export function applyAppearancePresetPatch(
    preset: AppearancePreset,
    current?: Pick<AppearancePresetMatchable, "botanicalScene">,
): AppearancePresetFields {
    const botanicalScene = preset.fields.botanicalScene !== null &&
            current?.botanicalScene
        ? current.botanicalScene
        : preset.fields.botanicalScene;
    return {
        accent: preset.fields.accent,
        botanicalScene,
        glassIntensity: preset.fields.glassIntensity,
    };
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
