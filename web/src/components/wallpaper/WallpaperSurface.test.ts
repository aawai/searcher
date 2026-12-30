import { test, vi } from "vitest";
import { withFakeTimers } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { assertEquals, assertMatch, assertNotMatch } from "@std/assert";
import { act, type ComponentProps, createElement, StrictMode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
    formatWallpaperCss,
    WallpaperSurface,
} from "./WallpaperSurface.tsx";

const UPLOADED = "/api/wallpaper/12345678-1234-1234-1234-123456789abc";

test("壁纸快速切换：迟到的解码不覆盖新图，过渡期只保留上一张已显示图片", () =>
    withMounted(({ root, mustQuery }) => withFakeTimers(async (clock) => {
        const first = "https://example.com/first.jpg";
        const slow = "https://example.com/slow.jpg";
        const last = "https://example.com/last.jpg";
        const pending = Promise.withResolvers<void>();
        vi.stubGlobal("Image", class {
            src = "";
            complete = true;
            naturalWidth = 1;
            decode() {
                return this.src === slow ? pending.promise : Promise.resolve();
            }
        });
        const show = (source: string) => act(async () => {
            root.render(createElement(StrictMode, null, createElement(WallpaperSurface, { source })));
        });
        const layers = () => {
            const style = mustQuery(".wallpaper-surface").style;
            return [style.getPropertyValue("--wallpaper-image"), style.getPropertyValue("--wallpaper-previous-image")];
        };
        try {
            await show(first);
            await show(slow);
            assertEquals(layers(), [formatWallpaperCss(first), "none"]);
            await show(last);
            await act(async () => pending.resolve());
            assertEquals(layers(), [formatWallpaperCss(last), formatWallpaperCss(first)]);
            await act(() => clock.tick(200));
            await show(first);
            await act(() => clock.tick(120));
            assertEquals(layers(), [formatWallpaperCss(first), formatWallpaperCss(last)]);
            await act(() => clock.tick(200));
            assertEquals(layers(), [formatWallpaperCss(first), "none"]);
        } finally {
            vi.unstubAllGlobals();
        }
    })));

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
        [/data-backdrop-polarity=/, /data-vivid-halftoned/],
    );
    assertSurface(
        { source: UPLOADED, mode: "image", backdropPolarity: "light" },
        [/data-backdrop-polarity="light"/],
        [/data-vivid-halftoned/],
    );
});
