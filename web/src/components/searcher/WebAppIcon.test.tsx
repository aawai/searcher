import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { withUi } from "../ui/test-helpers.ts";
import { WebAppGlyph } from "./WebAppIcon.tsx";

test("WebAppGlyph appends v3 query param and reflects presentation metadata", async () => {
    await withUi(async ({ host, render }) => {
        await render(
            <WebAppGlyph
                app={{
                    name: "GitHub",
                    url: "https://github.com",
                    iconAssetId: "asset-gh",
                    iconSource: "website",
                    iconPresentation: {
                        mode: "glyph",
                        isDarkMonochrome: true,
                    },
                }}
            />,
            10,
        );
        const glyph = host.querySelector<HTMLElement>(".webapp-glyph")!;
        const img = glyph.querySelector<HTMLImageElement>("img")!;
        assertEquals(img.getAttribute("src"), "/api/webapp-icons/asset-gh?v=3");
        assertEquals(img.classList.contains("object-contain"), true);
        assertEquals(glyph.getAttribute("data-icon-mode"), "glyph");
        assertEquals(glyph.getAttribute("data-dark-mono"), "true");
        assertEquals(glyph.getAttribute("data-fallback"), null);

        await render(
            <WebAppGlyph
                app={{
                    name: "Termix",
                    url: "https://termix.example",
                    iconUrl: "/api/webapp-icons/asset-tx",
                    iconAssetId: "asset-tx",
                    iconSource: "website",
                    iconPresentation: { mode: "fullbleed" },
                }}
            />,
            10,
        );
        const card = host.querySelector<HTMLElement>(".webapp-glyph")!;
        const cardImg = card.querySelector<HTMLImageElement>("img")!;
        assertEquals(
            cardImg.getAttribute("src"),
            "/api/webapp-icons/asset-tx?v=3",
        );
        assertEquals(cardImg.classList.contains("object-cover"), true);
        assertEquals(card.getAttribute("data-icon-mode"), "fullbleed");
        assertEquals(card.getAttribute("data-dark-mono"), null);
    });
});

test("WebAppGlyph falls back for lowRes fetched icons but preserves user-chosen sources", async () => {
    await withUi(async ({ host, render }) => {
        await render(
            <WebAppGlyph
                app={{
                    name: "Legacy",
                    url: "https://legacy.example",
                    iconAssetId: "asset-low",
                    iconSource: "website",
                    iconPresentation: { mode: "glyph", lowRes: true },
                }}
            />,
            10,
        );
        const fallbackGlyph = host.querySelector<HTMLElement>(".webapp-glyph")!;
        assertEquals(fallbackGlyph.getAttribute("data-fallback"), "true");
        assertEquals(fallbackGlyph.querySelector("img"), null);

        await render(
            <WebAppGlyph
                app={{
                    name: "Custom",
                    url: "https://custom.example",
                    iconAssetId: "asset-upload",
                    iconSource: "upload",
                    iconPresentation: { mode: "glyph", lowRes: true },
                }}
            />,
            10,
        );
        const uploadGlyph = host.querySelector<HTMLElement>(".webapp-glyph")!;
        assertEquals(uploadGlyph.getAttribute("data-fallback"), null);
        assertEquals(
            uploadGlyph.querySelector("img")?.getAttribute("src"),
            "/api/webapp-icons/asset-upload?v=3",
        );

        await render(
            <WebAppGlyph
                app={{
                    name: "Pixel",
                    url: "https://pixel.example",
                    iconAssetId: "asset-url",
                    iconSource: "url",
                    iconPresentation: { mode: "glyph", lowRes: true },
                }}
            />,
            10,
        );
        const urlGlyph = host.querySelector<HTMLElement>(".webapp-glyph")!;
        assertEquals(urlGlyph.getAttribute("data-fallback"), null);
        assertEquals(
            urlGlyph.querySelector("img")?.getAttribute("src"),
            "/api/webapp-icons/asset-url?v=3",
        );
    });
});

test("WebAppGlyph dock variant uses unified plate instead of bg-transparent", async () => {
    await withUi(async ({ host, render }) => {
        await render(
            <WebAppGlyph
                variant="dock"
                app={{
                    name: "Gemini",
                    url: "https://gemini.google.com",
                    iconAssetId: "asset-gem",
                    iconSource: "website",
                    iconPresentation: { mode: "glyph", dominantHue: 220 },
                }}
            />,
            10,
        );
        const dockGlyph = host.querySelector<HTMLElement>(".webapp-glyph")!;
        assertEquals(dockGlyph.classList.contains("bg-transparent"), false);
        assertEquals(dockGlyph.getAttribute("data-variant"), "dock");
        assertEquals(dockGlyph.getAttribute("data-icon-mode"), "glyph");
    });
});
