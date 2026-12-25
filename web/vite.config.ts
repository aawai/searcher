import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { createRequire } from "node:module";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Buffer } from "node:buffer";
import {
    brotliCompressSync,
    constants as zlibConstants,
    gzipSync,
} from "node:zlib";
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

const INTER_LATIN_UNICODE_RANGE =
    "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+2000-206F, U+2074, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD";

const INTER_LATIN_WGHT_BLOCK =
    /@font-face\s*\{[^}]*inter-latin-wght-normal\.woff2[^}]*\}/;

const SPACE_GROTESK_LATIN_WGHT_BLOCK =
    /@font-face\s*\{[^}]*space-grotesk-latin-wght-normal\.woff2[^}]*\}/;

const NEWSREADER_LATIN_WGHT_BLOCK =
    /@font-face\s*\{[^}]*newsreader-latin-wght-normal\.woff2[^}]*\}/;

const SILKSCREEN_LATIN_400_BLOCK =
    /@font-face\s*\{[^}]*silkscreen-latin-400-normal\.woff2[^}]*\}/;

const SILKSCREEN_LATIN_700_BLOCK =
    /@font-face\s*\{[^}]*silkscreen-latin-700-normal\.woff2[^}]*\}/;

/**
 * Fontsource lists every slice as WOFF2 plus a WOFF fallback. Every browser
 * the app supports loads WOFF2, so the fallbacks would only add unused files
 * to dist; dropping them before url() resolution keeps them out of the build.
 * For Inter Variable, retain only the single Latin wght-normal slice with
 * normalized format('woff2'), unicode-range, and size-adjust so it pairs
 * seamlessly with system CJK fonts without baseline shift, CLS, or extra assets.
 */
function woff2OnlyFontsPlugin(): Plugin {
    return {
        name: "woff2-only-fonts",
        enforce: "pre",
        transform(code, id) {
            if (!/@fontsource(?:-variable)?\/[^/]+\/[^/?]+\.css(?:\?|$)/.test(id)) {
                return;
            }
            let next = code.replace(LEGACY_WOFF_SOURCE, "");
            if (/@fontsource-variable\/inter\/wght\.css(?:\?|$)/.test(id)) {
                const match = next.match(INTER_LATIN_WGHT_BLOCK);
                if (!match) {
                    throw new Error(
                        "Expected inter-latin-wght-normal @font-face block in @fontsource-variable/inter/wght.css",
                    );
                }
                next = match[0]
                    .replace(/format\(['"]woff2-variations['"]\)/g, "format('woff2')")
                    .replace(/unicode-range:[^;]+;/, "")
                    .replace(
                        /\}/,
                        `  size-adjust: 97%;\n  unicode-range: ${INTER_LATIN_UNICODE_RANGE};\n}`,
                    );
            } else if (
                /@fontsource-variable\/space-grotesk\/wght\.css(?:\?|$)/.test(id)
            ) {
                const match = next.match(SPACE_GROTESK_LATIN_WGHT_BLOCK);
                if (!match) {
                    throw new Error(
                        "Expected space-grotesk-latin-wght-normal @font-face block in @fontsource-variable/space-grotesk/wght.css",
                    );
                }
                next = match[0]
                    .replace(/format\(['"]woff2-variations['"]\)/g, "format('woff2')")
                    .replace(/unicode-range:[^;]+;/, "")
                    .replace(
                        /\}/,
                        `  unicode-range: ${INTER_LATIN_UNICODE_RANGE};\n}`,
                    );
            } else if (
                /@fontsource-variable\/newsreader\/wght\.css(?:\?|$)/.test(id)
            ) {
                const match = next.match(NEWSREADER_LATIN_WGHT_BLOCK);
                if (!match) {
                    throw new Error(
                        "Expected newsreader-latin-wght-normal @font-face block in @fontsource-variable/newsreader/wght.css",
                    );
                }
                next = match[0]
                    .replace(/format\(['"]woff2-variations['"]\)/g, "format('woff2')")
                    .replace(/unicode-range:[^;]+;/, "")
                    .replace(
                        /\}/,
                        `  size-adjust: 103%;\n  unicode-range: ${INTER_LATIN_UNICODE_RANGE};\n}`,
                    );
            } else if (/@fontsource\/silkscreen\/400\.css(?:\?|$)/.test(id)) {
                const match = next.match(SILKSCREEN_LATIN_400_BLOCK);
                if (!match) {
                    throw new Error(
                        "Expected silkscreen-latin-400-normal @font-face block in @fontsource/silkscreen/400.css",
                    );
                }
                next = match[0]
                    .replace(/unicode-range:[^;]+;/, "")
                    .replace(
                        /\}/,
                        `  size-adjust: 86%;\n  unicode-range: ${INTER_LATIN_UNICODE_RANGE};\n}`,
                    );
            } else if (/@fontsource\/silkscreen\/700\.css(?:\?|$)/.test(id)) {
                const match = next.match(SILKSCREEN_LATIN_700_BLOCK);
                if (!match) {
                    throw new Error(
                        "Expected silkscreen-latin-700-normal @font-face block in @fontsource/silkscreen/700.css",
                    );
                }
                next = match[0]
                    .replace(/unicode-range:[^;]+;/, "")
                    .replace(
                        /\}/,
                        `  size-adjust: 86%;\n  unicode-range: ${INTER_LATIN_UNICODE_RANGE};\n}`,
                    );
            }
            return { code: next, map: null };
        },
    };
}

const PRECOMPRESS_EXTENSIONS = new Set([".js", ".css", ".wasm", ".svg"]);
const GZIP_PRECOMPRESS_EXTENSIONS = new Set([".js", ".css", ".svg"]);
const PRECOMPRESS_MIN_BYTES = 1024;

function walkAssetFiles(dir: string): string[] {
    let entries;
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    } catch {
        return [];
    }
    const files: string[] = [];
    for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...walkAssetFiles(fullPath));
        } else if (entry.isFile()) {
            files.push(fullPath);
        }
    }
    return files;
}

/**
 * Emits `.br` sidecar files (and `.gz` for `.js`/`.css`/`.svg`, skipping
 * large `.wasm.gz` duplicates) strictly during `writeBundle` so Vite's
 * `manifest.json`, `bundle-report.json`, and `sw.js` generated in
 * `generateBundle` remain untouched.
 */
function precompressAssetsPlugin(): Plugin {
    const defaultDistDir = fileURLToPath(new URL("./dist", import.meta.url));
    return {
        name: "precompress-assets",
        apply: "build",
        writeBundle(options) {
            const outDir = options.dir ? resolve(options.dir) : defaultDistDir;
            const assetsDir = join(outDir, "assets");
            for (const filePath of walkAssetFiles(assetsDir)) {
                if (filePath.endsWith(".br") || filePath.endsWith(".gz")) {
                    continue;
                }
                const ext = extname(filePath).toLowerCase();
                if (!PRECOMPRESS_EXTENSIONS.has(ext)) {
                    continue;
                }
                if (statSync(filePath).size < PRECOMPRESS_MIN_BYTES) {
                    continue;
                }
                const raw = readFileSync(filePath);
                const br = brotliCompressSync(raw, {
                    params: {
                        [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
                    },
                });
                if (br.byteLength < raw.byteLength) {
                    writeFileSync(`${filePath}.br`, br);
                }
                if (GZIP_PRECOMPRESS_EXTENSIONS.has(ext)) {
                    const gz = gzipSync(raw, { level: 9 });
                    if (gz.byteLength < raw.byteLength) {
                        writeFileSync(`${filePath}.gz`, gz);
                    }
                }
            }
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
        react(),
        tailwindcss(),
        bundleReportPlugin(),
        woff2OnlyFontsPlugin(),
        firstFramePlugin(),
        serviceWorkerPlugin(),
        precompressAssetsPlugin(),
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
                                const lastNm = id.lastIndexOf("/node_modules/");
                                if (lastNm === -1) return null;
                                const rest = id.slice(
                                    lastNm + "/node_modules/".length,
                                );
                                let pkg: string;
                                if (rest.startsWith(".deno/")) {
                                    const denoRest = rest.slice(".deno/".length);
                                    const slashIdx = denoRest.indexOf("/");
                                    pkg = slashIdx === -1
                                        ? denoRest
                                        : denoRest.slice(0, slashIdx);
                                    if (
                                        pkg.startsWith("@") &&
                                        pkg.includes("+")
                                    ) {
                                        pkg = pkg.replace("+", "/");
                                    }
                                    const atIdx = pkg.indexOf("@", 1);
                                    if (atIdx !== -1) {
                                        pkg = pkg.slice(0, atIdx);
                                    }
                                } else {
                                    const parts = rest.split("/");
                                    pkg = parts[0].startsWith("@") &&
                                            parts.length >= 2
                                        ? `${parts[0]}/${parts[1]}`
                                        : parts[0];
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
