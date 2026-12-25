import { test } from "vitest";
import { assertEquals } from "@std/assert";
import ReactDOMServer from "react-dom/server";
import { withMounted } from "../../testing/react.ts";
import {
    Illustration,
    ILLUSTRATION_NAMES,
    isIllustrationName,
} from "./Illustration.tsx";
import { BotanicalIllustration } from "./botanical.tsx";
import { RetroPixelIllustration } from "./retro-pixel.tsx";

test("BotanicalIllustration: renders all 8 scenarios and legacy alias in botanical etching style without AppState", () => {
    for (const name of [...ILLUSTRATION_NAMES, "auth-or-error"] as const) {
        const html = ReactDOMServer.renderToString(
            <BotanicalIllustration
                name={name}
                size="sm"
                className="system-illustration"
            />,
        );
        assertEquals(html.includes('aria-hidden="true"'), true);
        assertEquals(html.includes(`data-illustration="${name}"`), true);
        assertEquals(
            html.includes('data-illustration-style="botanical"'),
            true,
        );
        assertEquals(html.includes('data-size="sm"'), true);
        assertEquals(html.includes("system-illustration"), true);
        assertEquals(html.includes("ill-overprint"), true);
        assertEquals(html.includes("ill-hatching"), true);
        assertEquals(html.includes("ill-calligraphy"), true);
    }
});

test("BotanicalIllustration: includes interactive hooks for not-found, no-results, and empty-documents", () => {
    const notFoundHtml = ReactDOMServer.renderToString(
        <BotanicalIllustration name="not-found" />,
    );
    assertEquals(notFoundHtml.includes("ill-compass-needle"), true);

    const noResultsHtml = ReactDOMServer.renderToString(
        <BotanicalIllustration name="no-results" />,
    );
    assertEquals(noResultsHtml.includes("ill-loupe-group"), true);
    assertEquals(noResultsHtml.includes("ill-critter-group"), true);

    const docsHtml = ReactDOMServer.renderToString(
        <BotanicalIllustration name="empty-documents" />,
    );
    assertEquals(docsHtml.includes("ill-literati-seal"), true);
});

test("Illustration: renders zero-CLS botanical placeholder while lazy chunk loads", () => {
    const html = ReactDOMServer.renderToString(
        <Illustration name="empty-documents" />,
    );
    assertEquals(html.includes('aria-hidden="true"'), true);
    assertEquals(html.includes('viewBox="24 10 132 100"'), true);
    assertEquals(html.includes('data-illustration="empty-documents"'), true);
    assertEquals(html.includes('data-illustration-style="botanical"'), true);
    assertEquals(html.includes('data-size="md"'), true);
    assertEquals(html.includes("system-illustration"), true);
});

test("Illustration: isIllustrationName validates 8 standard names and legacy alias", () => {
    for (const name of ILLUSTRATION_NAMES) {
        assertEquals(isIllustrationName(name), true);
    }
    assertEquals(isIllustrationName("auth-or-error"), true);
    assertEquals(isIllustrationName("unknown-scene"), false);
});

test("RetroPixelIllustration: renders all 8 scenarios and legacy alias with crispEdges pixel geometry", () => {
    for (const name of [...ILLUSTRATION_NAMES, "auth-or-error"] as const) {
        const html = ReactDOMServer.renderToString(
            <RetroPixelIllustration
                name={name}
                size="md"
                className="system-illustration"
            />,
        );
        assertEquals(html.includes('aria-hidden="true"'), true);
        assertEquals(html.includes(`data-illustration="${name}"`), true);
        assertEquals(
            html.includes('data-illustration-style="retro-pixel"'),
            true,
        );
        assertEquals(html.includes('shape-rendering="crispEdges"'), true);
        assertEquals(html.includes('data-size="md"'), true);
    }
});

test("RetroPixelIllustration: all 8 sprites strictly use V5 semantic tokens with zero hardcoded hex fills", () => {
    const allowedFills = new Set([
        "var(--px-ink)",
        "var(--px-paper)",
        "var(--px-mid)",
        "var(--px-shade)",
        "var(--px-signal)",
        "var(--px-shadow)",
    ]);
    for (const name of ILLUSTRATION_NAMES) {
        const html = ReactDOMServer.renderToString(
            <RetroPixelIllustration name={name} size="md" />,
        );
        assertEquals(/#[0-9a-fA-F]{3,8}/.test(html), false);
        const fills = [...html.matchAll(/fill="([^"]+)"/g)]
            .map((m) => m[1])
            .filter((f) => f !== "none");
        assertEquals(fills.length > 0, true);
        for (const fill of fills) {
            assertEquals(
                allowedFills.has(fill),
                true,
                `${name} uses non-V5 fill: ${fill}`,
            );
        }
    }
});

test("Illustration: switches between botanical and retro-pixel when data-visual-style toggles", async () => {
    await withMounted(async ({ document, host, render, actFlush }) => {
        const waitForStyle = async (
            expected: "botanical" | "retro-pixel",
            requireShapeRendering = false,
        ) => {
            for (let i = 0; i < 40; i++) {
                const svg = host.querySelector("svg.system-illustration");
                if (
                    svg &&
                    svg.getAttribute("data-illustration-style") === expected &&
                    (!requireShapeRendering ||
                        svg.getAttribute("shape-rendering") === "crispEdges")
                ) {
                    return svg;
                }
                await actFlush(() => {}, 10);
            }
            return host.querySelector("svg.system-illustration");
        };

        delete document.documentElement.dataset.visualStyle;
        await render(<Illustration name="empty-documents" />);
        const botanical = await waitForStyle("botanical");
        assertEquals(
            botanical?.getAttribute("data-illustration-style"),
            "botanical",
        );

        await actFlush(() => {
            document.documentElement.dataset.visualStyle = "retro";
        }, 10);
        const retro = await waitForStyle("retro-pixel", true);
        assertEquals(
            retro?.getAttribute("data-illustration-style"),
            "retro-pixel",
        );
        assertEquals(retro?.getAttribute("viewBox"), "0 0 40 30");
        assertEquals(retro?.getAttribute("shape-rendering"), "crispEdges");

        await actFlush(() => {
            delete document.documentElement.dataset.visualStyle;
        }, 10);
        const restored = await waitForStyle("botanical");
        assertEquals(
            restored?.getAttribute("data-illustration-style"),
            "botanical",
        );
    });
});
