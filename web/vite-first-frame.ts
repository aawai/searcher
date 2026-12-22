import type { Plugin } from "vite";
import { rolldown } from "rolldown";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(
    new URL("./src/app/first-frame-boot.ts", import.meta.url),
);
const shared = fileURLToPath(new URL("../src/shared", import.meta.url));

/**
 * Inlines `first-frame-boot.ts` as a classic script before `<title>` and
 * Vite-injected stylesheets, so WebView browsers (e.g. Via) never block on CSS
 * or capture a stale static `theme-color` before the stored theme is applied.
 */
export function firstFramePlugin(): Plugin {
    return {
        name: "searcher-first-frame",
        transformIndexHtml: {
            order: "pre",
            async handler(html) {
                const bundle = await rolldown({
                    input: entry,
                    resolve: { alias: { "@shared": shared } },
                    transform: { target: "es2022" },
                    // The shared modules only declare constants; keep what the
                    // boot path reads.
                    treeshake: { moduleSideEffects: false },
                });
                const result = await bundle.generate({
                    format: "iife",
                    minify: true,
                });
                await bundle.close();
                const chunk = result.output.find((item) =>
                    item.type === "chunk"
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
                    () => `<script>${chunk.code.trim()}</script>\n        <title>`,
                );
            },
        },
    };
}
