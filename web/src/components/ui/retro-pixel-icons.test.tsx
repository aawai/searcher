import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import {
    Check,
    ChevronDown,
    Copy,
    Folder,
    PanelLeftOpen,
    Pencil,
    Plus,
    Search,
    Send,
    Star,
    Terminal,
} from "lucide-react";
import { ThemeCelestialIcon } from "../searcher/ThemeCelestialIcon.tsx";
import { ChromeIcon } from "./retro-pixel-icons.tsx";
import { withUi } from "./test-helpers.ts";

test("ChromeIcon switches between Lucide fallback and crispEdges pixel SVG across independent documents", async () => {
    for (let session = 0; session < 2; session++) {
        await withUi(async ({ document, host, render, actFlush }) => {
            delete document.documentElement.dataset.visualStyle;
            await render(
                <ChromeIcon name="search" fallback={Search} size="1em" />,
            );

            const initialSvg = host.querySelector("svg");
            assertExists(initialSvg);
            assertEquals(
                initialSvg.classList.contains("retro-pixel-icon"),
                false,
            );
            assertEquals(
                initialSvg.classList.contains("lucide"),
                true,
            );

            await actFlush(() => {
                document.documentElement.dataset.visualStyle = "retro";
            }, 5);

            const retroSvg = host.querySelector("svg");
            assertExists(retroSvg);
            assertEquals(
                retroSvg.classList.contains("retro-pixel-icon"),
                true,
            );
            assertEquals(retroSvg.getAttribute("viewBox"), "0 0 16 16");
            assertEquals(
                retroSvg.getAttribute("shape-rendering"),
                "crispEdges",
            );

            await actFlush(() => {
                document.documentElement.dataset.visualStyle = "vivid";
            }, 5);

            const restoredSvg = host.querySelector("svg");
            assertExists(restoredSvg);
            assertEquals(
                restoredSvg.classList.contains("retro-pixel-icon"),
                false,
            );
            assertEquals(
                restoredSvg.classList.contains("lucide"),
                true,
            );
        });
    }
});

test("ThemeCelestialIcon renders 16x16 pixel glyph in retro and 20x20 vector glyph in standard", async () => {
    await withUi(async ({ document, host, render, actFlush }) => {
        delete document.documentElement.dataset.visualStyle;
        await render(<ThemeCelestialIcon theme="light" />);
        const standardSvg = host.querySelector("svg.theme-celestial-icon");
        assertExists(standardSvg);
        assertEquals(standardSvg.getAttribute("viewBox"), "0 0 20 20");
        assertEquals(standardSvg.getAttribute("shape-rendering"), null);

        await actFlush(() => {
            document.documentElement.dataset.visualStyle = "retro";
        }, 5);
        const retroSvg = host.querySelector("svg.theme-celestial-icon");
        assertExists(retroSvg);
        assertEquals(retroSvg.getAttribute("viewBox"), "0 0 16 16");
        assertEquals(retroSvg.getAttribute("shape-rendering"), "crispEdges");
    });
});

test("ChromeIcon supports plus, check, send, and folder pixel glyphs in retro mode", async () => {
    await withUi(async ({ document, host, render }) => {
        document.documentElement.dataset.visualStyle = "retro";
        for (
            const [name, fallback] of [
                ["plus", Plus],
                ["check", Check],
                ["send", Send],
                ["folder", Folder],
            ] as const
        ) {
            await render(
                <ChromeIcon name={name} fallback={fallback} size="1em" />,
            );
            const svg = host.querySelector("svg.retro-pixel-icon");
            assertExists(svg);
            assertEquals(svg.getAttribute("viewBox"), "0 0 16 16");
            assertEquals(svg.getAttribute("shape-rendering"), "crispEdges");
            if (name === "panel-left-open") {
                const d = svg.querySelector("path")?.getAttribute("d") ?? "";
                assertEquals(d.includes("M9 6h2v1h1v2h-1v1H9V9h1V7H9z"), true);
            }
            if (name === "pencil") {
                const d = svg.querySelector("path")?.getAttribute("d") ?? "";
                assertEquals(d.endsWith("H6v1H2v-4h1V9h1V8h1V7h1V6h1V5h1V4h1V3h1zM9 6h2v1h-1v1H9v1H8v1H7v1H5v-1h1V9h1V8h1V7h1z"), true);
            }
        }
    });
});

test("ChromeIcon lazily loads extended pixel glyphs in retro mode while keeping Lucide fallback outside retro", async () => {
    await withUi(async ({ document, host, render, actFlush }) => {
        delete document.documentElement.dataset.visualStyle;
        await render(
            <ChromeIcon name="copy" fallback={Copy} size="1em" />,
        );
        const initialSvg = host.querySelector("svg");
        assertExists(initialSvg);
        assertEquals(initialSvg.classList.contains("lucide"), true);

        await actFlush(() => {
            document.documentElement.dataset.visualStyle = "retro";
        }, 5);

        for (
            const [name, fallback] of [
                ["copy", Copy],
                ["chevron-down", ChevronDown],
                ["terminal", Terminal],
                ["panel-left-open", PanelLeftOpen],
                ["pencil", Pencil],
            ] as const
        ) {
            await render(
                <ChromeIcon name={name} fallback={fallback} size="1em" />,
            );
            let svg: SVGElement | null = null;
            for (let i = 0; i < 40; i++) {
                svg = host.querySelector("svg.retro-pixel-icon");
                if (svg) break;
                await actFlush(() => {}, 10);
            }
            assertExists(svg);
            assertEquals(svg.getAttribute("viewBox"), "0 0 16 16");
            assertEquals(svg.getAttribute("shape-rendering"), "crispEdges");
            if (name === "panel-left-open") {
                const d = svg.querySelector("path")?.getAttribute("d") ?? "";
                assertEquals(d.includes("M9 6h2v1h1v2h-1v1H9V9h1V7H9z"), true);
            }
            if (name === "pencil") {
                const d = svg.querySelector("path")?.getAttribute("d") ?? "";
                assertEquals(d.endsWith("H6v1H2v-4h1V9h1V8h1V7h1V6h1V5h1V4h1V3h1zM9 6h2v1h-1v1H9v1H8v1H7v1H5v-1h1V9h1V8h1V7h1z"), true);
            }
        }
    });
});

test("ChromeIcon forwards fill to Lucide fallback outside retro while keeping currentColor in retro", async () => {
    await withUi(async ({ document, host, render, actFlush }) => {
        delete document.documentElement.dataset.visualStyle;
        await render(
            <ChromeIcon
                name="star"
                fallback={Star}
                size="1em"
                fill="currentColor"
            />,
        );
        const lucideSvg = host.querySelector("svg.lucide");
        assertExists(lucideSvg);
        assertEquals(lucideSvg.getAttribute("fill"), "currentColor");

        await actFlush(() => {
            document.documentElement.dataset.visualStyle = "retro";
        }, 5);
        let retroSvg: SVGElement | null = null;
        for (let i = 0; i < 40; i++) {
            retroSvg = host.querySelector("svg.retro-pixel-icon");
            if (retroSvg) break;
            await actFlush(() => {}, 10);
        }
        assertExists(retroSvg);
        assertEquals(retroSvg.getAttribute("fill"), "currentColor");
    });
});

test("RetroHomeHudView reflects dock edge, online status, and day/night labels without corner brackets", async () => {
    await withUi(async ({ host, render }) => {
        const { RetroHomeHudView } = await import(
            "../wallpaper/RetroHomeHud.tsx"
        );
        await render(
            <RetroHomeHudView scheme="light" online dockEdge="right" />,
        );
        const hudDay = host.querySelector<HTMLElement>(".retro-home-hud");
        assertExists(hudDay);
        assertEquals(
            hudDay.querySelectorAll(".retro-home-hud__corner").length,
            0,
        );
        assertEquals(hudDay.getAttribute("data-dock-edge"), "right");
        assertEquals(hudDay.getAttribute("aria-hidden"), "true");
        assertEquals(
            hudDay.querySelector(".retro-home-hud__led")?.getAttribute(
                "data-online",
            ),
            "true",
        );
        assertEquals(
            hudDay.querySelector(".retro-home-hud__plaque--start")?.textContent,
            "ONLINE",
        );
        assertEquals(
            hudDay.querySelector(".retro-home-hud__plaque--end")?.textContent,
            "DOT-MATRIX // DAY",
        );

        await render(
            <RetroHomeHudView
                scheme="dark"
                online={false}
                dockEdge="left"
            />,
        );
        const hudNight = host.querySelector<HTMLElement>(".retro-home-hud");
        assertExists(hudNight);
        assertEquals(hudNight.getAttribute("data-dock-edge"), "left");
        assertEquals(
            hudNight.querySelector(".retro-home-hud__led")?.getAttribute(
                "data-online",
            ),
            "false",
        );
        assertEquals(
            hudNight.querySelector(".retro-home-hud__plaque--start")
                ?.textContent,
            "OFFLINE",
        );
        assertEquals(
            hudNight.querySelector(".retro-home-hud__plaque--end")?.textContent,
            "DOT-MATRIX // NIGHT",
        );
    });
});
