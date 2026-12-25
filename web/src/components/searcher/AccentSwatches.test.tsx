import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { AccentPreference } from "@shared/contracts.ts";
import { withUi } from "../ui/test-helpers.ts";
import {
    accentLabel,
    AccentSwatches,
    accentSwatchTitle,
} from "./AccentSwatches.tsx";

test("AccentSwatches renders 7 swatches in a single row and emits selection changes", async () => {
    await withUi(async ({ host, render, actFlush }) => {
        const picked: AccentPreference[] = [];
        await render(
            <AccentSwatches
                value="wallpaper"
                hasWallpaper={false}
                onValueChange={(next) => picked.push(next)}
            />,
            10,
        );
        const radios = host.querySelectorAll<HTMLElement>('[role="radio"]');
        assertEquals(radios.length, 7);
        assertEquals(radios[0].getAttribute("aria-checked"), "true");
        assertEquals(radios[0].getAttribute("aria-label"), "跟随壁纸");
        assertEquals(
            radios[0].getAttribute("title"),
            "跟随壁纸（无壁纸时使用墨蓝）",
        );

        await render(
            <AccentSwatches
                value="wallpaper"
                hasWallpaper
                onValueChange={(next) => picked.push(next)}
            />,
            10,
        );
        const radiosWithWallpaper = host.querySelectorAll<HTMLElement>(
            '[role="radio"]',
        );
        assertEquals(
            radiosWithWallpaper[0].getAttribute("title"),
            "跟随壁纸",
        );
        assertEquals(
            radiosWithWallpaper[0].getAttribute("aria-label"),
            "跟随壁纸",
        );

        await actFlush(() => {
            radiosWithWallpaper[5].click();
        }, 10);
        assertEquals(picked, ["orange"]);
    });
});

test("accentLabel keeps short label while accentSwatchTitle clarifies ink-blue fallback", () => {
    assertEquals(accentLabel("wallpaper"), "跟随壁纸");
    assertEquals(accentSwatchTitle("wallpaper"), "跟随壁纸");
    assertEquals(accentSwatchTitle("wallpaper", true), "跟随壁纸");
    assertEquals(
        accentSwatchTitle("wallpaper", false),
        "跟随壁纸（无壁纸时使用墨蓝）",
    );
    assertEquals(accentSwatchTitle("blue", false), "经典蓝");
    assertEquals(accentLabel("teal"), "松石青");
    assertEquals(accentLabel("violet"), "鸢尾紫");
    assertEquals(accentLabel("rose"), "绯红玫瑰");
    assertEquals(accentLabel("violet", "vivid"), "电光紫");
    assertEquals(accentLabel("rose", "vivid"), "绯红玫瑰");
    assertEquals(accentLabel("rose", "retro"), "信号红");
    assertEquals(accentLabel("violet", "retro"), "鸢尾紫");
});

test("AccentSwatches applies style-specific label overrides for vivid and retro", async () => {
    await withUi(async ({ host, render }) => {
        await render(
            <AccentSwatches
                value="rose"
                visualStyle="retro"
                onValueChange={() => {}}
            />,
            10,
        );
        const radios = host.querySelectorAll<HTMLElement>('[role="radio"]');
        const roseRadio = [...radios].find((el) =>
            el.querySelector('[data-accent="rose"]') !== null
        );
        assertEquals(roseRadio?.getAttribute("aria-label"), "信号红");
        assertEquals(roseRadio?.getAttribute("title"), "信号红");
    });
});
