import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    DEFAULT_WALLPAPER_PRESENTATION,
    MAX_REMOTE_PRESENTATIONS,
    migrateLegacyWallpaperPresentation,
    normalizeWallpaperPresentation,
    normalizeWallpaperPresentations,
    purgeWallpaperPresentation,
    touchWallpaperPresentation,
    type WallpaperPresentation,
    wallpaperPresentation,
} from "./wallpaper-presentation.ts";

test("wallpaper-presentation: normalizeWallpaperPresentation handles valid and fallback inputs", () => {
    const valid: WallpaperPresentation = {
        composition: { focalX: 0.2, focalY: 0.8 },
    };
    assertEquals(normalizeWallpaperPresentation(valid), valid);

    for (const empty of [null, undefined, {}]) {
        assertEquals(
            normalizeWallpaperPresentation(empty),
            DEFAULT_WALLPAPER_PRESENTATION,
        );
    }

    assertEquals(
        normalizeWallpaperPresentation({
            composition: { focalX: -5, focalY: 10 },
        }),
        { composition: { focalX: 0, focalY: 1 } },
    );

    assertEquals(
        normalizeWallpaperPresentation({
            ...valid,
            readability: "clear",
            retiredKey: "legacy",
        }),
        valid,
    );
});

test("wallpaper-presentation: migrateLegacyWallpaperPresentation keeps composition and drops mask/readability", () => {
    assertEquals(
        migrateLegacyWallpaperPresentation({ wallpaperMask: 0.42 }),
        DEFAULT_WALLPAPER_PRESENTATION,
    );
    assertEquals(
        migrateLegacyWallpaperPresentation({
            wallpaperMask: 0.36,
            composition: { focalX: 0.25, focalY: 0.75 },
        }),
        { composition: { focalX: 0.25, focalY: 0.75 } },
    );
});

test("wallpaper-presentation: migration idempotence", () => {
    const migrated = migrateLegacyWallpaperPresentation({
        composition: { focalX: 0.4, focalY: 0.6 },
    });
    const normalized = normalizeWallpaperPresentation(migrated);
    assertEquals(normalized, migrated);
    assertEquals(normalizeWallpaperPresentation(normalized), normalized);
});

test("wallpaper-presentation: wallpaperPresentation lookup and defaults", () => {
    const records: Record<string, WallpaperPresentation> = {
        "https://images.example.com/photo.jpg": {
            composition: { focalX: 0.1, focalY: 0.9 },
        },
    };
    assertEquals(
        wallpaperPresentation("https://images.example.com/photo.jpg", records),
        records["https://images.example.com/photo.jpg"],
    );
    for (
        const fallbackSource of [
            null,
            undefined,
            "",
            "https://example.com/unrecorded.jpg",
            "__base__",
            "http://insecure.com/a.jpg",
            "data:text/html;base64,abc",
        ]
    ) {
        assertEquals(
            wallpaperPresentation(fallbackSource, records),
            DEFAULT_WALLPAPER_PRESENTATION,
        );
    }
});

test("wallpaper-presentation: normalizeWallpaperPresentations migration and retention", () => {
    const newRecords = {
        "https://images.example.com/a.jpg": {
            composition: { focalX: 0.3, focalY: 0.7 },
        },
    };
    assertEquals(
        normalizeWallpaperPresentations(newRecords, {
            currentSource: "https://images.example.com/a.jpg",
        })["https://images.example.com/a.jpg"].composition,
        { focalX: 0.3, focalY: 0.7 },
    );

    const legacyCompositions = {
        "https://images.example.com/legacy.jpg": { focalX: 0.1, focalY: 0.2 },
    };
    assertEquals(
        normalizeWallpaperPresentations({}, {
            currentSource: "https://images.example.com/legacy.jpg",
            legacyCompositions,
        }),
        {},
    );
    assertEquals(
        normalizeWallpaperPresentations(null, {
            currentSource: "https://images.example.com/legacy.jpg",
            legacyCompositions,
        })["https://images.example.com/legacy.jpg"].composition,
        { focalX: 0.1, focalY: 0.2 },
    );

    // Data URLs: only valid data image URL matching currentSource is preserved
    const filteredData = normalizeWallpaperPresentations(
        {
            "data:image/png;base64,AAA": { ...DEFAULT_WALLPAPER_PRESENTATION },
            "data:image/png;base64,BBB": { ...DEFAULT_WALLPAPER_PRESENTATION },
            "data:text/html;base64,CCC": { ...DEFAULT_WALLPAPER_PRESENTATION },
            "__base__": { ...DEFAULT_WALLPAPER_PRESENTATION },
            "http://insecure.example.com/test.jpg": {
                ...DEFAULT_WALLPAPER_PRESENTATION,
            },
        },
        { currentSource: "data:image/png;base64,AAA" },
    );
    assertEquals(Object.keys(filteredData), ["data:image/png;base64,AAA"]);

    // Retention: max 24 remote entries; current never evicted; uploaded excluded from quota
    const recordsToPrune: Record<string, WallpaperPresentation> = {};
    for (let i = 0; i < 30; i++) {
        recordsToPrune[`https://images.example.com/photo-${i}.jpg`] = {
            ...DEFAULT_WALLPAPER_PRESENTATION,
        };
    }
    const uploadedIds = [
        "/api/wallpaper/11111111-1111-1111-1111-111111111111",
        "/api/wallpaper/22222222-2222-2222-2222-222222222222",
    ];
    for (const id of uploadedIds) {
        recordsToPrune[id] = { ...DEFAULT_WALLPAPER_PRESENTATION };
    }

    const pruned = normalizeWallpaperPresentations(recordsToPrune, {
        currentSource: "https://images.example.com/photo-0.jpg",
    });
    for (
        const key of [...uploadedIds, "https://images.example.com/photo-0.jpg"]
    ) {
        assertEquals(Boolean(pruned[key]), true);
    }
    assertEquals(
        Object.keys(pruned).filter((k) => k.startsWith("https://")).length,
        MAX_REMOTE_PRESENTATIONS,
    );
});

test("wallpaper-presentation: touchWallpaperPresentation and purgeWallpaperPresentation", () => {
    const records: Record<string, WallpaperPresentation> = {
        "https://example.com/a.jpg": { ...DEFAULT_WALLPAPER_PRESENTATION },
        "https://example.com/b.jpg": { ...DEFAULT_WALLPAPER_PRESENTATION },
    };

    touchWallpaperPresentation(records, "https://example.com/a.jpg");
    assertEquals(Object.keys(records), [
        "https://example.com/b.jpg",
        "https://example.com/a.jpg",
    ]);

    for (
        const invalid of [
            "__base__",
            "http://insecure.com/evil.jpg",
            "data:text/html;base64,x",
        ]
    ) {
        touchWallpaperPresentation(records, invalid);
    }
    assertEquals(Object.keys(records), [
        "https://example.com/b.jpg",
        "https://example.com/a.jpg",
    ]);

    purgeWallpaperPresentation(records, "https://example.com/b.jpg");
    assertEquals(records["https://example.com/b.jpg"], undefined);
    assertEquals(Boolean(records["https://example.com/a.jpg"]), true);
});
