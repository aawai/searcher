import type { Plugin } from "vite";
import { rolldown } from "rolldown";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(
    new URL("./src/app/first-frame-boot.ts", import.meta.url),
);
const shared = fileURLToPath(new URL("../src/shared", import.meta.url));

const CORE_FONT_PATTERNS = {
    inter: /^assets\/inter-core-[^/]+\.woff2$/,
    spaceGrotesk: /^assets\/space-grotesk-core-[^/]+\.woff2$/,
    nunito: /^assets\/nunito-core-[^/]+\.woff2$/,
    pixel: /^assets\/searcher-pixel-core-[^/]+\.woff2$/,
    noto400: /^assets\/noto-serif-sc-400-core-[^/]+\.woff2$/,
    noto600: /^assets\/noto-serif-sc-600-core-[^/]+\.woff2$/,
    noto600CjkUi: /^assets\/noto-serif-sc-600-cjk-ui-[^/]+\.woff2$/,
} as const;

const RETRO_FONTS_CSS_PATTERN = /^assets\/fonts-retro-[^/]+\.css$/;

function collectCoreFontPreloads(
    bundle: Record<string, unknown> | undefined,
):
    | (Record<keyof typeof CORE_FONT_PATTERNS, string> & {
          retroFontsCss: string;
      })
    | undefined {
    if (!bundle) return undefined;
    const keys = Object.keys(bundle);
    const out = {} as Record<keyof typeof CORE_FONT_PATTERNS, string>;
    for (const [name, pattern] of Object.entries(CORE_FONT_PATTERNS)) {
        const match = keys.find((k) => pattern.test(k));
        if (!match) {
            throw new Error(
                `Missing core font asset for '${name}' matching ${pattern}`,
            );
        }
        out[name as keyof typeof CORE_FONT_PATTERNS] = `/${match}`;
    }
    const retroCssMatch = keys.find((k) => RETRO_FONTS_CSS_PATTERN.test(k));
    if (!retroCssMatch) {
        throw new Error(
            `Missing retro fonts stylesheet matching ${RETRO_FONTS_CSS_PATTERN}`,
        );
    }
    return { ...out, retroFontsCss: `/${retroCssMatch}` };
}

/**
 * Inlines `first-frame-boot.ts` as a classic script before `<title>` and
 * Vite-injected stylesheets, so WebView browsers (e.g. Via) never block on CSS
 * or capture a stale static `theme-color` before the stored theme is applied.
 * During builds, it also injects exact hashed core font URLs so only the active
 * visual style's core fonts are preloaded before stylesheet parsing finishes.
 */
export function firstFramePlugin(): Plugin {
    return {
        name: "searcher-first-frame",
        transformIndexHtml: {
            order: "post",
            async handler(html, ctx) {
                const preloads = collectCoreFontPreloads(
                    ctx.bundle as Record<string, unknown> | undefined,
                );
                const bundle = await rolldown({
                    input: entry,
                    resolve: { alias: { "@shared": shared } },
                    transform: {
                        target: "es2022",
                        define: {
                            __CORE_FONT_PRELOADS__: preloads
                                ? JSON.stringify(preloads)
                                : "undefined",
                        },
                    },
                    // The shared modules only declare constants; keep what the
                    // boot path reads.
                    treeshake: { moduleSideEffects: false },
                });
                const result = await bundle.generate({
                    format: "iife",
                    minify: true,
                });
                await bundle.close();
                const chunk = result.output.find(
                    (item) => item.type === "chunk",
                );
                if (!chunk) throw new Error("First-frame script is missing");
                if (/<\/script/i.test(chunk.code)) {
                    throw new Error("First-frame script cannot be inlined");
                }
                if (!html.includes("<title>")) {
                    throw new Error("Expected <title> in index.html");
                }
                return html.replace(
                    "<title>",
                    () =>
                        `<script>${chunk.code.trim()}</script>\n        <title>`,
                );
            },
        },
    };
}
