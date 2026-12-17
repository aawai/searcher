import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import deno from "@deno/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Buffer } from "node:buffer";
import { firstFramePlugin } from "./vite-first-frame.ts";
import { serviceWorkerPlugin } from "./vite-service-worker.ts";

const requireFromConfig = createRequire(import.meta.url);

function bundleReportPlugin(): Plugin {
    const rootPath = fileURLToPath(new URL("..", import.meta.url)).replace(
        /\/$/,
        "",
    );
    return {
        name: "bundle-report",
        generateBundle(_options, bundle) {
            const report: Record<string, {
                file: string;
                name?: string;
                isEntry?: boolean;
                isDynamicEntry?: boolean;
                imports?: string[];
                dynamicImports?: string[];
                renderedLength: number;
                modules: Array<{
                    id: string;
                    renderedLength: number;
                }>;
            }> = {};

            for (const [_fileName, chunk] of Object.entries(bundle)) {
                if (chunk.type === "chunk") {
                    report[chunk.fileName] = {
                        file: chunk.fileName,
                        name: chunk.name,
                        isEntry: chunk.isEntry,
                        isDynamicEntry: chunk.isDynamicEntry,
                        imports: chunk.imports,
                        dynamicImports: chunk.dynamicImports,
                        renderedLength: chunk.code
                            ? Buffer.byteLength(chunk.code)
                            : 0,
                        modules: Object.entries(chunk.modules).map((
                            [id, mod],
                        ) => ({
                            id: id
                                .replaceAll(`file://${rootPath}/`, "")
                                .replaceAll(`file://${rootPath}`, "")
                                .replaceAll(`${rootPath}/`, "")
                                .replaceAll(rootPath, ""),
                            renderedLength: mod.renderedLength,
                        })),
                    };
                }
            }
            this.emitFile({
                type: "asset",
                fileName: "bundle-report.json",
                source: JSON.stringify(report, null, 2),
            });
        },
    };
}

/** A Fontsource `src` fallback entry for the legacy WOFF format. */
const LEGACY_WOFF_SOURCE = /,\s*url\([^)]+\.woff\)\s*format\(['"]woff['"]\)/g;

/**
 * Fontsource lists every slice as WOFF2 plus a WOFF fallback. Every browser
 * the app supports loads WOFF2, so the fallbacks would only add unused files
 * to dist; dropping them before url() resolution keeps them out of the build.
 */
function woff2OnlyFontsPlugin(): Plugin {
    return {
        name: "woff2-only-fonts",
        enforce: "pre",
        transform(code, id) {
            if (!/@fontsource\/[^/]+\/[^/?]+\.css(?:\?|$)/.test(id)) return;
            return { code: code.replace(LEGACY_WOFF_SOURCE, ""), map: null };
        },
    };
}

export default defineConfig({
    root: fileURLToPath(new URL(".", import.meta.url)),
    resolve: {
        alias: {
            "@shared": fileURLToPath(new URL("../src/shared", import.meta.url)),
            "@": fileURLToPath(new URL("./src", import.meta.url)),
            "assistant-cloud/ai-sdk": requireFromConfig.resolve(
                "assistant-cloud/ai-sdk",
            ),
            "assistant-cloud": requireFromConfig.resolve("assistant-cloud"),
        },
    },
    optimizeDeps: {
        exclude: ["@firecrawl/anydoc-wasm"],
    },
    plugins: [
        deno(),
        react(),
        tailwindcss(),
        bundleReportPlugin(),
        woff2OnlyFontsPlugin(),
        firstFramePlugin(),
        serviceWorkerPlugin(),
    ],
    build: {
        outDir: "dist",
        emptyOutDir: true,
        manifest: "manifest.json",
        target: ["chrome114", "edge114", "firefox125", "safari17"],
        rolldownOptions: {
            output: {
                strictExecutionOrder: true,
                codeSplitting: {
                    includeDependenciesRecursively: false,
                    groups: [
                        {
                            debugName: "core-and-lazy-vendors",
                            priority: 30,
                            name(id) {
                                if (!id.includes("/node_modules/")) return null;
                                const m = id.match(
                                    /\/node_modules\/(?:\.deno\/)?([^\/]+)/,
                                );
                                if (!m) return null;
                                let pkg = m[1];
                                if (pkg.startsWith("@") && pkg.includes("+")) {
                                    pkg = pkg.replace("+", "/");
                                }
                                const atIdx = pkg.indexOf("@", 1);
                                if (atIdx !== -1) {
                                    pkg = pkg.slice(0, atIdx);
                                }

                                if (
                                    pkg === "react" ||
                                    pkg === "react-dom" ||
                                    pkg === "react-router" ||
                                    pkg === "react-router-dom"
                                ) {
                                    return "react-vendor";
                                }
                                if (
                                    pkg.startsWith("@assistant-ui/") ||
                                    pkg === "assistant-stream" ||
                                    pkg === "assistant-cloud"
                                ) {
                                    return "assistant-vendor";
                                }
                                if (
                                    pkg === "highlight.js"
                                ) {
                                    return "syntax-highlight-vendor";
                                }
                                if (
                                    pkg.startsWith("@milkdown/") ||
                                    pkg.startsWith("prosemirror-") ||
                                    pkg === "remark-stringify" ||
                                    pkg === "orderedmap" ||
                                    pkg === "w3c-keyname" ||
                                    pkg === "rope-sequence"
                                ) {
                                    return "editor-vendor";
                                }
                                if (
                                    pkg === "react-markdown" ||
                                    pkg === "remark-rehype" ||
                                    pkg === "remark-breaks" ||
                                    pkg.startsWith("rehype-") ||
                                    pkg.startsWith("hast-") ||
                                    pkg === "mdast-util-to-hast" ||
                                    pkg === "property-information" ||
                                    pkg === "html-url-attributes" ||
                                    pkg === "comma-separated-tokens" ||
                                    pkg === "space-separated-tokens"
                                ) {
                                    return "markdown-renderer-vendor";
                                }
                                if (
                                    pkg.startsWith("remark-") ||
                                    pkg.startsWith("micromark") ||
                                    pkg.startsWith("mdast-") ||
                                    pkg.startsWith("unist-") ||
                                    pkg.startsWith("vfile") ||
                                    pkg === "devlop" ||
                                    pkg === "trim-lines" ||
                                    pkg === "trough" ||
                                    pkg === "unified" ||
                                    pkg === "bail" ||
                                    pkg === "is-plain-obj" ||
                                    pkg === "extend" ||
                                    pkg === "ccount" ||
                                    pkg === "escape-string-regexp" ||
                                    pkg === "markdown-table" ||
                                    pkg === "longest-streak" ||
                                    pkg === "zwitch" ||
                                    pkg === "decode-named-character-reference" ||
                                    pkg === "character-entities"
                                ) {
                                    return "markdown-vendor";
                                }
                                return null;
                            },
                        },
                        {
                            name: "ui-vendor",
                            priority: 20,
                            // Exclude CSS (e.g. @fontsource) so initial stylesheets stay a single CSS file.
                            test: /\/node_modules\/(?!.*\.css(?:$|\?))/,
                            tags: ["$initial"],
                        },
                        {
                            name: "app-shell",
                            priority: 10,
                            tags: ["$initial"],
                        },
                    ],
                },
            },
        },
    },
    server: {
        host: "127.0.0.1",
        port: 5173,
        strictPort: true,
        fs: {
            allow: [fileURLToPath(new URL("..", import.meta.url))],
        },
        proxy: {
            "/api": { target: "http://127.0.0.1:34567", changeOrigin: false },
        },
    },
});
