import { readFile } from "node:fs/promises";
import { assert, assertEquals } from "@std/assert";
import { Window } from "happy-dom";
import { test } from "vitest";
import { declarationsFrom, tokensCss } from "../design-system/test-helpers.ts";
import {
    syncThemeColor,
    THEME_BACKGROUND_COLORS,
    VISUAL_STYLE_BACKGROUND_COLORS,
} from "./theme-color.ts";

const publicDir = new URL("../../public/", import.meta.url);
const manifest = JSON.parse(
    await readFile(new URL("manifest.webmanifest", publicDir), "utf8"),
);
const indexHtml = await readFile(
    new URL("../../index.html", import.meta.url),
    "utf8",
);

function background(selector: string): string {
    const value = declarationsFrom(tokensCss, selector).get("--background");
    assert(value, `${selector} --background`);
    return value.trim();
}

function pngSize(bytes: Uint8Array): string {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    return `${view.getUint32(16)}x${view.getUint32(20)}`;
}

test("manifest: launch colours match the light page background token", () => {
    const light = background(":root");
    assertEquals(manifest.theme_color, light);
    assertEquals(manifest.background_color, light);
});

test("manifest: the share target is a GET to /share, never a POST", () => {
    // A POST target would submit outside the API's Origin check.
    assertEquals(manifest.share_target, {
        action: "/share",
        method: "GET",
        enctype: "application/x-www-form-urlencoded",
        params: { title: "title", text: "text", url: "url" },
    });
});

test("index.html: first-paint theme-color matches each theme's background token inside noscript and icon precedes title", () => {
    const noscript = indexHtml.match(/<noscript>([\s\S]*?)<\/noscript>/i);
    assert(noscript, "Expected <noscript> fallback for static theme-color");
    const metas = [...noscript[1].matchAll(
        /<meta\s+name="theme-color"\s+content="([^"]+)"\s+media="\(prefers-color-scheme: (light|dark)\)"/g,
    )].map(([, color, scheme]) => [scheme, color]);
    assertEquals(Object.fromEntries(metas), {
        light: background(":root"),
        dark: background('[data-theme="dark"]'),
    });
    const iconIdx = indexHtml.indexOf('<link rel="icon"');
    const titleIdx = indexHtml.indexOf("<title>");
    assert(
        iconIdx !== -1 && titleIdx !== -1 && iconIdx < titleIdx,
        "Expected <link rel=\"icon\"> before <title> so early first-frame script finds it",
    );
});

test("manifest: installable with existing icons of the declared sizes", async () => {
    assertEquals(manifest.start_url, "/");
    assertEquals(manifest.display, "standalone");
    const declared = manifest.icons as {
        src: string;
        sizes: string;
        type: string;
        purpose: string;
    }[];
    for (const icon of declared) {
        const bytes = new Uint8Array(
            await readFile(new URL(`.${icon.src}`, publicDir)),
        );
        if (icon.type === "image/png") {
            assertEquals(pngSize(bytes), icon.sizes, icon.src);
        }
    }
    // Chromium needs any-purpose 192 and 512 PNG icons to offer installation.
    for (const size of ["192x192", "512x512"]) {
        assert(
            declared.some((icon) =>
                icon.sizes === size && icon.purpose === "any" &&
                icon.type === "image/png"
            ),
            size,
        );
    }
});

test("index.html: viewport enables viewport-fit=cover for edge-to-edge safe areas", () => {
    const match = indexHtml.match(
        /<meta\s+name="viewport"\s+content="([^"]+)"/i,
    );
    assert(match, "Expected <meta name=\"viewport\"> in index.html");
    const tokens = match[1].split(",").map((part) => part.trim().toLowerCase());
    assert(
        tokens.includes("viewport-fit=cover"),
        `Expected viewport-fit=cover in "${match[1]}"`,
    );
});

test("theme-color: lookup table matches tokens.css, collapses to single media-less meta, syncs edgeColor and skips getComputedStyle", () => {
    assertEquals(THEME_BACKGROUND_COLORS, {
        light: background(":root"),
        dark: background('[data-theme="dark"]'),
        "high-contrast-light": background('[data-contrast="more"]'),
        "high-contrast-dark": background(
            '[data-theme="dark"][data-contrast="more"]',
        ),
    });
    assertEquals(VISUAL_STYLE_BACKGROUND_COLORS.standard, {
        light: background(":root"),
        dark: background('[data-theme="dark"]'),
    });
    assertEquals(VISUAL_STYLE_BACKGROUND_COLORS.vivid, {
        light: background('[data-visual-style="vivid"]'),
        dark: background('[data-theme="dark"][data-visual-style="vivid"]'),
    });
    assertEquals(VISUAL_STYLE_BACKGROUND_COLORS.nocturne, {
        light: background('[data-visual-style="nocturne"]'),
        dark: background('[data-theme="dark"][data-visual-style="nocturne"]'),
    });
    assertEquals(VISUAL_STYLE_BACKGROUND_COLORS.retro, {
        light: background('[data-visual-style="retro"]'),
        dark: background('[data-theme="dark"][data-visual-style="retro"]'),
    });

    const prevDocument = globalThis.document;
    const prevGetComputedStyle = globalThis.getComputedStyle;
    const win = new Window();
    try {
        const doc = win.document as unknown as Document;
        doc.head.innerHTML =
            '<meta name="theme-color" content="#F4F4F6" media="(prefers-color-scheme: light)">' +
            '<meta name="theme-color" content="#0B0C10" media="(prefers-color-scheme: dark)">';
        globalThis.document = doc;
        let computedStyleCalls = 0;
        globalThis.getComputedStyle = (() => {
            computedStyleCalls++;
            throw new Error("syncThemeColor must not call getComputedStyle");
        }) as unknown as typeof globalThis.getComputedStyle;

        const root = doc.documentElement;
        const readMetas = () => [
            ...doc.querySelectorAll<HTMLMetaElement>(
                'meta[name="theme-color"]',
            ),
        ];

        // Collapses initial media-scoped pair to a single media-less meta.
        syncThemeColor(root, { scheme: "dark", highContrast: false });
        assertEquals(computedStyleCalls, 0);
        let metas = readMetas();
        assertEquals(metas.length, 1);
        assertEquals(metas[0].hasAttribute("media"), false);
        assertEquals(metas[0].content, "#0B0C10");
        assertEquals(root.style.getPropertyValue("--chrome-edge-bg"), "");

        // Same color is a no-op (keeps the existing node).
        const stableNode = metas[0];
        syncThemeColor(root, { scheme: "dark", highContrast: false });
        assertEquals(readMetas()[0], stableNode);

        // Changing color replaces the meta node so mobile browsers repaint.
        syncThemeColor(root, { scheme: "light", highContrast: true });
        assertEquals(computedStyleCalls, 0);
        metas = readMetas();
        assertEquals(metas.length, 1);
        assertEquals(metas[0] !== stableNode, true);
        assertEquals(metas[0].hasAttribute("media"), false);
        assertEquals(metas[0].content, "#FFFFFF");

        // Wallpaper edgeColor updates both meta and --chrome-edge-bg in normal themes.
        syncThemeColor(
            root,
            { scheme: "dark", highContrast: false },
            { edgeColor: "#3a5f8c" },
        );
        assertEquals(computedStyleCalls, 0);
        metas = readMetas();
        assertEquals(metas.length, 1);
        assertEquals(metas[0].content, "#3a5f8c");
        assertEquals(
            root.style.getPropertyValue("--chrome-edge-bg"),
            "#3a5f8c",
        );

        // Invalid edgeColor is ignored and clears --chrome-edge-bg.
        syncThemeColor(
            root,
            { scheme: "light", highContrast: false },
            { edgeColor: "rgb(0, 0, 0)" },
        );
        assertEquals(readMetas()[0].content, "#F4F4F6");
        assertEquals(root.style.getPropertyValue("--chrome-edge-bg"), "");

        // High-contrast themes ignore edgeColor and clear --chrome-edge-bg.
        syncThemeColor(
            root,
            { scheme: "dark", highContrast: true },
            { edgeColor: "#3a5f8c" },
        );
        assertEquals(readMetas()[0].content, "#000000");
        assertEquals(root.style.getPropertyValue("--chrome-edge-bg"), "");

        // Null edgeColor restores theme background and removes --chrome-edge-bg.
        syncThemeColor(
            root,
            { scheme: "light", highContrast: false },
            { edgeColor: "#112233" },
        );
        assertEquals(
            root.style.getPropertyValue("--chrome-edge-bg"),
            "#112233",
        );
        syncThemeColor(
            root,
            { scheme: "light", highContrast: false },
            { edgeColor: null },
        );
        assertEquals(readMetas()[0].content, "#F4F4F6");
        assertEquals(root.style.getPropertyValue("--chrome-edge-bg"), "");

        // Reads root dataset fallback without getComputedStyle when resolved is omitted
        root.dataset.theme = "dark";
        root.dataset.contrast = "more";
        syncThemeColor(root);
        assertEquals(computedStyleCalls, 0);
        assertEquals(readMetas().map((m) => m.content), ["#000000"]);

        // Four-quadrant visual styles map to exact page backgrounds with zero getComputedStyle calls
        delete root.dataset.contrast;
        for (
            const [style, expectedLight, expectedDark] of [
                ["vivid", "#F5F5F3", "#0E0F13"],
                ["nocturne", "#E8E2D7", "#110F0E"],
                ["retro", "#EDF5FF", "#131B38"],
            ] as const
        ) {
            root.dataset.visualStyle = style;
            syncThemeColor(root, { scheme: "light", highContrast: false });
            assertEquals(readMetas().map((m) => m.content), [expectedLight]);
            syncThemeColor(root, { scheme: "dark", highContrast: false });
            assertEquals(readMetas().map((m) => m.content), [expectedDark]);
            syncThemeColor(root, { scheme: "light", highContrast: true });
            assertEquals(readMetas().map((m) => m.content), ["#FFFFFF"]);
            syncThemeColor(root, { scheme: "dark", highContrast: true });
            assertEquals(readMetas().map((m) => m.content), ["#000000"]);
        }
        delete root.dataset.visualStyle;
        syncThemeColor(
            root,
            { scheme: "dark", highContrast: false },
            { visualStyle: "retro" },
        );
        assertEquals(readMetas().map((m) => m.content), ["#131B38"]);
        assertEquals(computedStyleCalls, 0);
    } finally {
        win.close();
        globalThis.document = prevDocument;
        globalThis.getComputedStyle = prevGetComputedStyle;
    }
});
