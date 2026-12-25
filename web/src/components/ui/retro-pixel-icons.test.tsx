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
import { ChromeIcon, RETRO_PIXEL_PATHS } from "./retro-pixel-icons.tsx";
import { RETRO_PIXEL_EXT_PATHS } from "./retro-pixel-icons-ext.tsx";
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

test("all core and extended retro pixel icon paths use integer M/H/V/h/v/z commands within 0..16 grid", () => {
    const dictionaries = [
        ["core", RETRO_PIXEL_PATHS],
        ["ext", RETRO_PIXEL_EXT_PATHS],
    ] as const;
    for (const [label, dict] of dictionaries) {
        for (const [name, d] of Object.entries(dict)) {
            const tokens = d.match(/[A-Za-z]|-?\d+(?:\.\d+)?/g) ?? [];
            let x = 0;
            let y = 0;
            let sx = 0;
            let sy = 0;
            let cmd = "";
            let i = 0;
            while (i < tokens.length) {
                const tok = tokens[i];
                if (/^[A-Za-z]$/.test(tok)) {
                    cmd = tok;
                    i++;
                    if (cmd === "z" || cmd === "Z") {
                        x = sx;
                        y = sy;
                        continue;
                    }
                    assertEquals(
                        "MHVhv".includes(cmd),
                        true,
                        `${label}/${name}: disallowed SVG command ${cmd}`,
                    );
                } else {
                    assertEquals(
                        tok.includes("."),
                        false,
                        `${label}/${name}: non-integer coord ${tok}`,
                    );
                    const v = Number(tok);
                    if (cmd === "M") {
                        const tokY = tokens[i + 1];
                        assertEquals(
                            tokY !== undefined && !tokY.includes("."),
                            true,
                            `${label}/${name}: invalid M y-coord ${tokY}`,
                        );
                        x = v;
                        y = Number(tokY);
                        sx = x;
                        sy = y;
                        i += 2;
                    } else if (cmd === "H") {
                        x = v;
                        i++;
                    } else if (cmd === "V") {
                        y = v;
                        i++;
                    } else if (cmd === "h") {
                        x += v;
                        i++;
                    } else if (cmd === "v") {
                        y += v;
                        i++;
                    } else {
                        throw new Error(
                            `${label}/${name}: unexpected number ${tok} for cmd ${cmd}`,
                        );
                    }
                    assertEquals(
                        x >= 0 && x <= 16 && y >= 0 && y <= 16,
                        true,
                        `${label}/${name}: point (${x},${y}) outside 0..16 in ${d}`,
                    );
                }
            }
        }
    }
});

test("ChromeIcon forwards data-* attributes to both Lucide fallback and retro pixel SVG", async () => {
    await withUi(async ({ document, host, render, actFlush }) => {
        delete document.documentElement.dataset.visualStyle;
        await render(
            <ChromeIcon
                name="star"
                fallback={Star}
                size="1em"
                data-favorite=""
                data-expanded="true"
            />,
        );
        const lucideSvg = host.querySelector("svg.lucide");
        assertExists(lucideSvg);
        assertEquals(lucideSvg.getAttribute("data-favorite"), "");
        assertEquals(lucideSvg.getAttribute("data-expanded"), "true");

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
        assertEquals(retroSvg.getAttribute("data-favorite"), "");
        assertEquals(retroSvg.getAttribute("data-expanded"), "true");
    });
});

test("ChromeIcon preserves Lucide default fill=none unless fill is explicitly provided", async () => {
    await withUi(async ({ document, host, render }) => {
        delete document.documentElement.dataset.visualStyle;

        await render(
            <ChromeIcon name="search" fallback={Search} size="1em" />,
        );
        const searchSvg = host.querySelector("svg.lucide");
        assertExists(searchSvg);
        assertEquals(searchSvg.getAttribute("fill"), "none");

        await render(
            <ChromeIcon
                name="star"
                fallback={Star}
                size="1em"
                fill={undefined}
            />,
        );
        const undefinedFillSvg = host.querySelector("svg.lucide");
        assertExists(undefinedFillSvg);
        assertEquals(undefinedFillSvg.getAttribute("fill"), "none");

        await render(
            <ChromeIcon
                name="star"
                fallback={Star}
                size="1em"
                fill="currentColor"
            />,
        );
        const currentColorSvg = host.querySelector("svg.lucide");
        assertExists(currentColorSvg);
        assertEquals(currentColorSvg.getAttribute("fill"), "currentColor");
    });
});
