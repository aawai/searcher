import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    normalizeBotanicalSpecies,
    normalizeWallpaperCompositions,
    parseBotanicalSceneSource,
    parseWallpaperSource,
} from "./wallpaper.ts";

test("wallpaper shared: parseWallpaperSource validates uploaded and remote sources", () => {
    const validUuid = "c8810d0b-1bda-4445-9059-67e6617b7388";
    const expectedUploaded = {
        type: "uploaded",
        value: `/api/wallpaper/${validUuid}`,
    };
    assertEquals(
        parseWallpaperSource(`/api/wallpaper/${validUuid}`),
        expectedUploaded,
    );
    assertEquals(
        parseWallpaperSource(`/api/wallpaper/${validUuid.toUpperCase()}`),
        expectedUploaded,
    );

    const validHttps = "https://images.unsplash.com/photo-12345?w=1920";
    assertEquals(parseWallpaperSource(validHttps), {
        type: "remote",
        value: validHttps,
    });

    for (
        const invalid of [
            "/api/wallpaper/not-a-uuid",
            "/api/wallpaper/",
            "/api/wallpaper/123",
            "http://example.com/image.jpg",
            "https://user:pass@example.com/image.jpg",
            "https://",
            "not-a-url",
            "linear-gradient(red, blue)",
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
            "scene:botanical:ginkgo",
            "",
            "   ",
        ]
    ) {
        assertEquals(parseWallpaperSource(invalid), null, invalid);
    }

    for (
        const [input, expected] of [
            ["auto", "auto"],
            [" GINKGO ", "ginkgo"],
            ["orchid", "fern"],
            [" BAMBOO ", "eucalyptus"],
            ["maple", "maple"],
            ["unknown", null],
        ] as const
    ) {
        assertEquals(normalizeBotanicalSpecies(input), expected, input);
    }

    for (
        const [input, expected] of [
            ["scene:botanical:auto", "auto"],
            ["SCENE:BOTANICAL:GINKGO", "ginkgo"],
            ["scene:botanical:orchid", "fern"],
            ["scene:botanical:bamboo", "eucalyptus"],
            ["scene:botanical:maple", "maple"],
            ["scene:botanical:unknown", null],
            ["scene:other:auto", null],
        ] as const
    ) {
        assertEquals(parseBotanicalSceneSource(input), expected, input);
    }
});

test("wallpaper shared: normalizeWallpaperCompositions parses and clamps focal points", () => {
    for (const empty of [null, undefined, "invalid", []]) {
        assertEquals(normalizeWallpaperCompositions(empty), {});
    }

    const normalized = normalizeWallpaperCompositions({
        "/api/wallpaper/1": { focalX: 0.2, focalY: 0.8 },
        "https://example.com/a.jpg": { focalX: -0.5, focalY: 1.5 },
        "invalid-item": null,
        "missing-props": {},
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==": {
            focalX: 0.1,
            focalY: 0.9,
        },
    });
    assertEquals(normalized, {
        "/api/wallpaper/1": { focalX: 0.2, focalY: 0.8 },
        "https://example.com/a.jpg": { focalX: 0, focalY: 1 },
        "missing-props": { focalX: 0.5, focalY: 0.5 },
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==": {
            focalX: 0.1,
            focalY: 0.9,
        },
    });
});
