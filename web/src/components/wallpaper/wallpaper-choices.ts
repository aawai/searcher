import type { DarkWallpaperMode } from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import {
    touchWallpaperPresentation,
    type WallpaperPresentation,
    wallpaperPresentation,
} from "@shared/wallpaper-presentation.ts";
import type { ColorScheme } from "../../design-system/theme.ts";

export type WallpaperPresentationMap = Record<string, WallpaperPresentation>;

export const DARK_WALLPAPER_MODE_CHOICES: ReadonlyArray<
    readonly [DarkWallpaperMode, string, string]
> = [
    ["follow", "跟随浅色", "跟随"],
    ["ambient", "氛围流光", "流光"],
    ["canvas", "深黑画布", "深黑"],
    ["custom", "独立壁纸", "独立"],
];

export interface EffectiveWallpaper {
    readonly source: string;
    readonly renderMode: "image" | "ambient" | "canvas";
    readonly hasImageOverlay: boolean;
}

function imageWallpaper(source: string): EffectiveWallpaper {
    return {
        source,
        renderMode: source ? "image" : "canvas",
        hasImageOverlay: Boolean(source),
    };
}

export function resolveEffectiveWallpaper(input: {
    scheme: ColorScheme;
    wallpaper: string;
    darkWallpaper: string;
    darkWallpaperMode: DarkWallpaperMode;
}): EffectiveWallpaper {
    if (input.scheme === "light") return imageWallpaper(input.wallpaper);
    switch (input.darkWallpaperMode) {
        case "canvas":
            return { source: "", renderMode: "canvas", hasImageOverlay: false };
        case "custom":
            return imageWallpaper(input.darkWallpaper);
        case "ambient":
            return {
                source: input.wallpaper,
                renderMode: input.wallpaper ? "ambient" : "canvas",
                hasImageOverlay: false,
            };
        case "follow":
        default:
            return imageWallpaper(input.wallpaper);
    }
}

export const BOTANICAL_SCENE_CHOICES: ReadonlyArray<
    readonly [BotanicalSpecies, string]
> = [
    ["auto", "每日"],
    ["ginkgo", "银杏"],
    ["maple", "红枫"],
    ["eucalyptus", "尤加利"],
    ["plum", "寒梅"],
    ["fern", "蕨类"],
];

export const BOTANICAL_SPECIES_LABELS: Readonly<
    Record<BotanicalSpecies, string>
> = Object.fromEntries(BOTANICAL_SCENE_CHOICES) as Record<
    BotanicalSpecies,
    string
>;

export const BOTANICAL_SPECIES_SHORT_NOTES: Readonly<
    Record<BotanicalSpecies, string>
> = {
    auto: "随节气每日轮换",
    ginkgo: "金扇没骨 · 草虫",
    maple: "秋霜墨枫 · 宿雀",
    eucalyptus: "霜青疏枝 · 晨露",
    plum: "铁干疏影 · 覆雪",
    fern: "幽谷墨蕨 · 晨露",
};

export const BOTANICAL_SPECIES_NOTES: Readonly<
    Record<BotanicalSpecies, string>
> = {
    auto: "依二十四节气择枝轮换，每日一景",
    ginkgo: "金扇没骨，水渍凝边，偶栖七星草虫。",
    maple: "墨枝丹枫，淡彩疏影，偶有寒雀驻足。",
    eucalyptus: "霜青对叶，疏枝清气，昼凝晨露夜起萤。",
    plum: "铁干鹤膝，五态疏影，冬日覆雪栖雀。",
    fern: "幽谷墨蕨，疏羽轻垂，昼凝晨露夜起萤。",
};

export interface WallpaperHistoryRecord {
    id: string;
    url: string;
    focalX?: number;
    focalY?: number;
}

const MAX_QUICK_WALLPAPERS = 5;

/**
 * Builds up to 5 wallpaper items for quick switching.
 * If a non-empty current wallpaper (e.g., remote HTTPS or guest local image)
 * is not in history, place it first and cap the total at 5 items.
 */
export function buildWallpaperHistoryItems(
    currentWallpaper: string,
    history: readonly WallpaperHistoryRecord[],
): WallpaperHistoryRecord[] {
    if (!currentWallpaper) {
        return history.slice(0, MAX_QUICK_WALLPAPERS);
    }
    if (history.some((item) => item.url === currentWallpaper)) {
        return history.slice(0, MAX_QUICK_WALLPAPERS);
    }
    return [
        { id: "current", url: currentWallpaper },
        ...history.slice(0, MAX_QUICK_WALLPAPERS - 1),
    ];
}

function updateSelectionPresentations(
    record: WallpaperHistoryRecord,
    presentations: WallpaperPresentationMap,
    protectedSources?: readonly (string | null | undefined)[],
): WallpaperPresentationMap {
    const existingPres = wallpaperPresentation(record.url, presentations);
    const nextPres: WallpaperPresentation = {
        ...existingPres,
        composition: {
            focalX: record.focalX ?? existingPres.composition.focalX ?? 0.5,
            focalY: record.focalY ?? existingPres.composition.focalY ?? 0.5,
        },
    };
    return touchWallpaperPresentation(
        { ...presentations },
        record.url,
        nextPres,
        protectedSources,
    );
}

/**
 * Computes the appearance patch for selecting a wallpaper from history,
 * preserving its stored or record-level focal composition.
 */
export function buildWallpaperSelectionPatch(
    record: WallpaperHistoryRecord,
    presentations: WallpaperPresentationMap,
    protectedSources?: readonly (string | null | undefined)[],
): {
    wallpaper: string;
    wallpaperPresentations: WallpaperPresentationMap;
} {
    return {
        wallpaper: record.url,
        wallpaperPresentations: updateSelectionPresentations(
            record,
            presentations,
            protectedSources,
        ),
    };
}

export function buildDarkWallpaperSelectionPatch(
    record: WallpaperHistoryRecord,
    presentations: WallpaperPresentationMap,
    protectedSources?: readonly (string | null | undefined)[],
): {
    darkWallpaper: string;
    wallpaperPresentations: WallpaperPresentationMap;
} {
    return {
        darkWallpaper: record.url,
        wallpaperPresentations: updateSelectionPresentations(
            record,
            presentations,
            protectedSources,
        ),
    };
}
