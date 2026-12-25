import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { DEFAULT_WALLPAPER_PRESENTATION } from "@shared/wallpaper-presentation.ts";
import {
    buildDarkWallpaperSelectionPatch,
    buildWallpaperHistoryItems,
    buildWallpaperSelectionPatch,
    DARK_WALLPAPER_MODE_CHOICES,
    resolveEffectiveWallpaper,
    type WallpaperHistoryRecord,
} from "./wallpaper-choices.ts";

const makeHistory = (count: number): WallpaperHistoryRecord[] =>
    Array.from({ length: count }, (_, i) => ({
        id: String(i + 1),
        url: `/api/wallpaper/${i + 1}`,
    }));

test("buildWallpaperHistoryItems: handles empty, <=5, >5, and unrecorded current wallpaper", () => {
    assertEquals(buildWallpaperHistoryItems("", []), []);

    const three = makeHistory(3);
    assertEquals(buildWallpaperHistoryItems("", three), three);
    assertEquals(buildWallpaperHistoryItems("/api/wallpaper/2", three), three);

    const six = makeHistory(6);
    assertEquals(buildWallpaperHistoryItems("", six).length, 5);
    assertEquals(
        buildWallpaperHistoryItems("https://example.com/bg.jpg", six),
        [
            { id: "current", url: "https://example.com/bg.jpg" },
            ...six.slice(0, 4),
        ],
    );
    assertEquals(
        buildWallpaperHistoryItems("data:image/png;base64,abc", []),
        [{ id: "current", url: "data:image/png;base64,abc" }],
    );
});

test("buildWallpaperSelectionPatch: merges focal composition with fallback", () => {
    const u1 = "/api/wallpaper/00000000-0000-4000-8000-000000000001";
    const u2 = "/api/wallpaper/00000000-0000-4000-8000-000000000002";
    const u3 = "https://example.com/bg-3.jpg";
    const existing = {
        [u2]: {
            ...DEFAULT_WALLPAPER_PRESENTATION,
            composition: { focalX: 0.4, focalY: 0.6 },
        },
    };

    for (
        const [record, pres, expected] of [
            [
                { id: "1", url: u1, focalX: 0.25, focalY: 0.75 },
                {},
                { focalX: 0.25, focalY: 0.75 },
            ],
            [{ id: "2", url: u2 }, existing, { focalX: 0.4, focalY: 0.6 }],
            [{ id: "3", url: u3 }, {}, { focalX: 0.5, focalY: 0.5 }],
        ] as const
    ) {
        const patch = buildWallpaperSelectionPatch(record, pres);
        assertEquals(patch.wallpaper, record.url);
        assertEquals(
            patch.wallpaperPresentations[record.url]?.composition,
            expected,
        );
    }
});

test("DARK_WALLPAPER_MODE_CHOICES: exposes 4 orthogonal modes led by follow (跟随)", () => {
    assertEquals(DARK_WALLPAPER_MODE_CHOICES, [
        ["follow", "跟随浅色", "跟随"],
        ["ambient", "氛围流光", "流光"],
        ["canvas", "深黑画布", "深黑"],
        ["custom", "独立壁纸", "独立"],
    ]);
});

test("resolveEffectiveWallpaper: resolves light/dark slots across all 4 darkWallpaperMode options", () => {
    const L = "https://example.com/light.jpg";
    const D = "https://example.com/dark.jpg";
    type Input = Parameters<typeof resolveEffectiveWallpaper>[0];
    type Out = ReturnType<typeof resolveEffectiveWallpaper>;

    const cases: ReadonlyArray<
        readonly [
            Input["scheme"],
            string,
            string,
            Input["darkWallpaperMode"],
            Out,
        ]
    > = [
        // Light scheme ignores darkWallpaperMode and uses light wallpaper
        ["light", L, D, "canvas", {
            source: L,
            renderMode: "image",
            hasImageOverlay: true,
        }],
        // Dark follow
        ["dark", L, D, "follow", {
            source: L,
            renderMode: "image",
            hasImageOverlay: true,
        }],
        ["dark", "", D, "follow", {
            source: "",
            renderMode: "canvas",
            hasImageOverlay: false,
        }],
        // Dark ambient (no image overlay stroke on foreground typography)
        ["dark", L, D, "ambient", {
            source: L,
            renderMode: "ambient",
            hasImageOverlay: false,
        }],
        // Dark canvas hides wallpaper completely
        ["dark", L, D, "canvas", {
            source: "",
            renderMode: "canvas",
            hasImageOverlay: false,
        }],
        // Dark custom uses dedicated dark wallpaper (does not fall back to light image)
        ["dark", L, D, "custom", {
            source: D,
            renderMode: "image",
            hasImageOverlay: true,
        }],
        ["dark", L, "", "custom", {
            source: "",
            renderMode: "canvas",
            hasImageOverlay: false,
        }],
    ];

    for (const [scheme, wallpaper, darkWallpaper, mode, expected] of cases) {
        assertEquals(
            resolveEffectiveWallpaper({
                scheme,
                wallpaper,
                darkWallpaper,
                darkWallpaperMode: mode,
            }),
            expected,
        );
    }
});

test("buildDarkWallpaperSelectionPatch: sets darkWallpaper while protecting active light data URL", () => {
    const lightData = "data:image/png;base64,bGlnaHQ=";
    const darkUrl = "/api/wallpaper/00000000-0000-4000-8000-000000000009";
    const patch = buildDarkWallpaperSelectionPatch(
        { id: "dark-1", url: darkUrl, focalX: 0.6, focalY: 0.4 },
        {
            [lightData]: {
                ...DEFAULT_WALLPAPER_PRESENTATION,
                composition: { focalX: 0.3, focalY: 0.7 },
            },
        },
        [lightData, darkUrl],
    );
    assertEquals(patch.darkWallpaper, darkUrl);
    assertEquals(
        patch.wallpaperPresentations[lightData]?.composition,
        { focalX: 0.3, focalY: 0.7 },
    );
    assertEquals(
        patch.wallpaperPresentations[darkUrl]?.composition,
        { focalX: 0.6, focalY: 0.4 },
    );
});
