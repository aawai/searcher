import type {
    AccentPreference,
    DarkWallpaperMode,
} from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import type {
    UiGlassIntensity,
    VisualStyle,
} from "../../app/appearance-first-frame.ts";

export type AppearancePresetId =
    | "xuan-ink"
    | "vivid-contrast"
    | "film-nocturne"
    | "retro-handheld";

export interface AppearancePresetFields {
    readonly accent: AccentPreference;
    readonly botanicalScene: BotanicalSpecies | null;
    readonly glassIntensity: UiGlassIntensity;
    readonly visualStyle: VisualStyle;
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
        subtitle: "节气 · 墨蓝 · 通透",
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
            glassIntensity: "clear",
            visualStyle: "standard",
        },
    },
    {
        id: "vivid-contrast",
        label: "鲜明撞色",
        subtitle: "硬边 · 双墨 · 复古印刷",
        swatches: {
            light: {
                canvas: "#F5F5F3",
                secondary: "#F59E0B",
                accent: "#BE123C",
            },
            dark: {
                canvas: "#0E0F13",
                secondary: "#F59E0B",
                accent: "#FB7185",
            },
        },
        fields: {
            accent: "rose",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "vivid",
        },
    },
    {
        id: "film-nocturne",
        label: "静谧暗房",
        subtitle: "银盐 · 琥珀 · 柔雾",
        swatches: {
            light: {
                canvas: "#EFECE6",
                secondary: "#E5E0D6",
                accent: "#A8521E",
            },
            dark: {
                canvas: "#12100F",
                secondary: "#26221E",
                accent: "#E5985A",
            },
        },
        fields: {
            accent: "orange",
            botanicalScene: "ginkgo",
            glassIntensity: "clear",
            visualStyle: "nocturne",
        },
    },
    {
        id: "retro-handheld",
        label: "复古掌机",
        subtitle: "像素 · 凹凸 · 零模糊",
        swatches: {
            light: {
                canvas: "#E7E5D5",
                secondary: "#DBD8C4",
                accent: "#0E665E",
            },
            dark: {
                canvas: "#11162B",
                secondary: "#1D2649",
                accent: "#47D6C3",
            },
        },
        fields: {
            accent: "teal",
            botanicalScene: null,
            glassIntensity: "clear",
            visualStyle: "retro",
        },
    },
];

export type AppearancePresetMatchable = {
    accent: AccentPreference;
    botanicalScene: BotanicalSpecies | null;
    glassIntensity: UiGlassIntensity;
    visualStyle: VisualStyle;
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
            appearance.glassIntensity === f.glassIntensity &&
            appearance.visualStyle === f.visualStyle
        ) {
            return preset.id;
        }
    }
    return null;
}

/**
 * Builds a non-destructive appearance patch that only touches accent,
 * botanical scene, glass intensity, and visual style. Never touches theme,
 * shape, darkWallpaperMode, or custom wallpapers.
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
        visualStyle: preset.fields.visualStyle,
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
