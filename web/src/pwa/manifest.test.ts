import { assert, assertEquals } from "@std/assert";
import { Window } from "happy-dom";
import { syncThemeColor, THEME_BACKGROUND_COLORS } from "./theme-color.ts";

const publicDir = new URL("../../public/", import.meta.url);
const manifest = JSON.parse(
    await Deno.readTextFile(new URL("manifest.webmanifest", publicDir)),
);
const tokens = await Deno.readTextFile(
    new URL("../design-system/tokens.css", import.meta.url),
);
const indexHtml = await Deno.readTextFile(
    new URL("../../index.html", import.meta.url),
);

function background(selector: string): string {
    const start = tokens.indexOf(`${selector} {`);
    assert(start >= 0, selector);
    const block = tokens.slice(start, tokens.indexOf("}", start));
    const value = block.match(/--background:\s*([^;]+);/)?.[1];
    assert(value, `${selector} --background`);
    return value.trim();
}

function pngSize(bytes: Uint8Array): string {
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    return `${view.getUint32(16)}x${view.getUint32(20)}`;
}

Deno.test("manifest: launch colours match the light page background token", () => {
    const light = background(":root");
    assertEquals(manifest.theme_color, light);
    assertEquals(manifest.background_color, light);
});

Deno.test("manifest: the share target is a GET to /share, never a POST", () => {
    // A POST target would submit outside the API's Origin check.
    assertEquals(manifest.share_target, {
        action: "/share",
        method: "GET",
        enctype: "application/x-www-form-urlencoded",
        params: { title: "title", text: "text", url: "url" },
    });
});

Deno.test("index.html: first-paint theme-color matches each theme's background token", () => {
    const metas = [...indexHtml.matchAll(
        /<meta\s+name="theme-color"\s+content="([^"]+)"\s+media="\(prefers-color-scheme: (light|dark)\)"/g,
    )].map(([, color, scheme]) => [scheme, color]);
    assertEquals(Object.fromEntries(metas), {
        light: background(":root"),
        dark: background('[data-theme="dark"]'),
    });
});

Deno.test("manifest: installable with existing icons of the declared sizes", async () => {
    assertEquals(manifest.start_url, "/");
    assertEquals(manifest.display, "standalone");
    const declared = manifest.icons as {
        src: string;
        sizes: string;
        type: string;
        purpose: string;
    }[];
    for (const icon of declared) {
        const bytes = await Deno.readFile(new URL(`.${icon.src}`, publicDir));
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

Deno.test("theme-color: lookup table matches tokens.css and updates metas without getComputedStyle", () => {
    assertEquals(THEME_BACKGROUND_COLORS, {
        light: background(":root"),
        dark: background('[data-theme="dark"]'),
        "high-contrast-light": background('[data-contrast="more"]'),
        "high-contrast-dark": background(
            '[data-theme="dark"][data-contrast="more"]',
        ),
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
        syncThemeColor(root, { scheme: "dark", highContrast: false });
        assertEquals(computedStyleCalls, 0);
        const metas = [...doc.querySelectorAll<HTMLMetaElement>(
            'meta[name="theme-color"]',
        )];
        assertEquals(metas.map((m) => m.content), ["#0B0C10", "#0B0C10"]);

        syncThemeColor(root, { scheme: "light", highContrast: true });
        assertEquals(computedStyleCalls, 0);
        assertEquals(metas.map((m) => m.content), ["#FFFFFF", "#FFFFFF"]);

        // Reads root dataset fallback without getComputedStyle when resolved is omitted
        root.dataset.theme = "dark";
        root.dataset.contrast = "more";
        syncThemeColor(root);
        assertEquals(computedStyleCalls, 0);
        assertEquals(metas.map((m) => m.content), ["#000000", "#000000"]);
    } finally {
        win.close();
        globalThis.document = prevDocument;
        globalThis.getComputedStyle = prevGetComputedStyle;
    }
});
