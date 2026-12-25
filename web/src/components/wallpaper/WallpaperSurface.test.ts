import { test } from "vitest";
import { assertEquals, assertMatch, assertNotMatch } from "@std/assert";
import { type ComponentProps, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
    formatWallpaperCss,
    WallpaperSurface,
} from "./WallpaperSurface.tsx";

const UPLOADED = "/api/wallpaper/12345678-1234-1234-1234-123456789abc";

function assertSurface(
    props: ComponentProps<typeof WallpaperSurface>,
    matches: readonly RegExp[],
    notMatches: readonly RegExp[] = [],
): void {
    const html = renderToStaticMarkup(createElement(WallpaperSurface, props));
    for (const re of matches) assertMatch(html, re);
    for (const re of notMatches) assertNotMatch(html, re);
}

test("WallpaperSurface: formatWallpaperCss escapes URLs and rejects unsupported sources", () => {
    const valid: readonly string[] = [
        UPLOADED,
        "https://images.unsplash.com/photo-test",
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
    ];
    for (const url of valid) {
        assertEquals(formatWallpaperCss(url), `url("${url}")`);
    }

    const noneInputs: ReadonlyArray<string | null> = [
        "",
        null,
        "   ",
        "scene:botanical:auto",
        "scene:botanical:ginkgo",
        "http://insecure.example.com/bg.jpg",
        "https://user:pass@example.com/bg.jpg",
        "blob:https://example.com/uuid",
        "data:text/html;base64,PHNjcmlwdD4=",
        "linear-gradient(red, url('evil.js'))",
    ];
    for (const input of noneInputs) {
        assertEquals(formatWallpaperCss(input), "none");
    }
});

test("WallpaperSurface: substrate classifies image and rejected sources", () => {
    assertSurface(
        { source: UPLOADED },
        [/data-substrate="image"/],
        [/wallpaper-surface__mask/, /--wallpaper-mask/],
    );
    assertSurface(
        { source: "http://unsafe.example/image.jpg" },
        [/data-substrate="canvas"/],
        [/wallpaper-surface__image/],
    );
    assertSurface(
        { source: "linear-gradient(135deg, #555, #aaa)", embedded: true },
        [/data-substrate="canvas"/],
        [/wallpaper-surface__image/],
    );
    assertSurface(
        { botanicalScene: "ginkgo" },
        [
            /data-substrate="canvas"/,
            /data-wallpaper-scene="ginkgo"/,
            /data-scene-side="right"/,
        ],
        [/wallpaper-surface__image/],
    );
    assertSurface({ source: UPLOADED, botanicalScene: "plum" }, [
        /data-substrate="image"/,
        /data-wallpaper-scene="plum"/,
        /wallpaper-surface__image/,
    ]);
    assertSurface({ botanicalScene: "ginkgo", disableScene: true }, [], [
        /data-wallpaper-scene/,
    ]);
    assertSurface({
        source: UPLOADED,
        botanicalScene: "plum",
        presentation: { composition: { focalX: 0.22, focalY: 0.5 } },
    }, [/data-scene-side="left"/]);
    assertSurface({ source: UPLOADED, derived: true }, [
        /wallpaper-surface__mask/,
    ]);
    assertSurface({ source: UPLOADED, mode: "ambient" }, [
        /data-substrate="image"/,
        /data-wallpaper-mode="ambient"/,
        /wallpaper-surface__image/,
    ]);
    assertSurface(
        {
            source: UPLOADED,
            mode: "canvas",
            backdropPolarity: "light",
            botanicalScene: "plum",
        },
        [
            /data-wallpaper-mode="canvas"/,
            /data-substrate="canvas"/,
            /data-wallpaper-scene="plum"/,
        ],
        [/wallpaper-surface__image/, /data-native-dark/],
    );
    assertSurface(
        {
            source: UPLOADED,
            mode: "image",
            backdropPolarity: "light",
            scheme: "dark",
            dormant: true,
            backdropBands: {
                left: { lightness: 0.78, spread: 0.10 },
                right: { lightness: 0.24, spread: 0.25 },
            },
        },
        [/data-substrate="image"/],
        [/data-native-dark/],
    );
});

test("WallpaperSurface: emits data-backdrop-polarity only when rendering image mode", () => {
    assertSurface(
        { source: UPLOADED, mode: "image", backdropPolarity: "light" },
        [/data-backdrop-polarity="light"/],
        [/data-vivid-halftoned/],
    );
    assertSurface(
        { source: UPLOADED, mode: "image", backdropPolarity: "dark" },
        [/data-backdrop-polarity="dark"/],
        [/data-vivid-halftoned/],
    );
    assertSurface(
        { source: UPLOADED, mode: "canvas", backdropPolarity: "light" },
        [/data-wallpaper-mode="canvas"/],
        [/data-backdrop-polarity=/, /data-vivid-halftoned/],
    );
    assertSurface(
        { source: null, mode: "image", backdropPolarity: "dark" },
        [/data-substrate="canvas"/],
        [/data-backdrop-polarity=/, /data-vivid-halftoned/, /data-pebble-painted/],
    );
    assertSurface(
        { source: UPLOADED, mode: "image", backdropPolarity: "light" },
        [/data-backdrop-polarity="light"/],
        [/data-pebble-painted/],
    );
});
