import { mkdir, rename, symlink, utimes, writeFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import {
    TEST_ORIGIN,
    type TestAppContext,
    withTempDir,
    withTestApp,
} from "./testing/helpers.ts";

const HTML_CONTENT =
    '<!doctype html><html><head><title>Searcher</title></head><body><div id="root"></div></body></html>';
const JS_CONTENT = "console.log('searcher asset');";

function withSpaApp<T>(
    fn: (ctx: TestAppContext & { tempDir: string }) => Promise<T>,
    options?: {
        prefix?: string;
        html?: string | null;
        origin?: string;
    },
): Promise<T> {
    return withTempDir(options?.prefix ?? "searcher_app_test_", async (dir) => {
        if (options?.html !== null) {
            await writeFile(`${dir}/index.html`, options?.html ?? HTML_CONTENT, "utf8");
            await mkdir(`${dir}/assets`, { recursive: true });
            await writeFile(`${dir}/assets/bundle.js`, JS_CONTENT, "utf8");
        }
        return await withTestApp(
            (ctx) => fn({ ...ctx, tempDir: dir }),
            { origin: options?.origin, appOptions: { frontendPath: dir } },
        );
    });
}

async function assertStatic404(app: TestAppContext["app"], path: string) {
    const getRes = await app.request(path);
    assertEquals(getRes.status, 404, path);
    assertEquals(await getRes.text(), "Not Found", path);
    assertStringIncludes(
        getRes.headers.get("content-type") ?? "",
        "text/plain",
    );
    assertEquals(getRes.headers.get("cache-control"), null);

    const headRes = await app.request(path, { method: "HEAD" });
    assertEquals(headRes.status, 404, path);
    assertEquals(await headRes.text(), "", path);
    assertEquals(headRes.headers.get("cache-control"), null);

    const postRes = await app.request(path, { method: "POST" });
    assertEquals(postRes.status, 404, path);
    assertEquals(await postRes.text(), "Not Found", path);
}

test("SPA route integration: unknown and React-routed regular pages return SPA shell", async () => {
    await withSpaApp(async ({ app }) => {
        for (
            const path of [
                "/unknown-regular-page",
                "/some/nested/unknown/route",
                "/settings/unknown-tab",
                "/admin/unknown-section",
                "/settings/appearance",
                "/admin/users",
            ]
        ) {
            const res = await app.request(path);
            assertEquals(res.status, 200, path);
            assertStringIncludes(
                res.headers.get("content-type") ?? "",
                "text/html",
            );
            assertEquals(res.headers.get("cache-control"), "no-cache");
            assertEquals(await res.text(), HTML_CONTENT);
        }
    });
});

test("SPA route integration: HEAD requests on critical pages return empty body with headers", async () => {
    await withSpaApp(async ({ app }) => {
        for (
            const page of [
                "/",
                "/settings/appearance",
                "/admin/users",
                "/ask",
                "/unknown-regular-page",
            ]
        ) {
            const res = await app.request(page, { method: "HEAD" });
            assertEquals(res.status, 200, page);
            assertStringIncludes(
                res.headers.get("content-type") ?? "",
                "text/html",
            );
            assertEquals(res.headers.get("cache-control"), "no-cache");
            assertEquals(await res.text(), "", page);
        }
    });
});

test("SPA route boundary: unknown /api or /api/* returns JSON 404", async () => {
    await withSpaApp(async ({ app, request }) => {
        for (
            const path of [
                "/api",
                "/api/",
                "/api/not-exists",
                "/api/not-exists/deep/nested",
                "/api/settings/not-found",
            ]
        ) {
            const res = await app.request(path);
            assertEquals(res.status, 404, path);
            assertStringIncludes(
                res.headers.get("content-type") ?? "",
                "application/json",
            );
            assertEquals(await res.json(), {
                status: false,
                code: 404,
                message: "请求的接口或资源不存在",
            });
        }

        const postRes = await request("/api/not-exists", {
            method: "POST",
            body: {},
        });
        assertEquals(postRes.status, 404);
        assertStringIncludes(
            postRes.headers.get("content-type") ?? "",
            "application/json",
        );
        const postData = await postRes.json();
        assertEquals(postData.status, false);
        assertEquals(postData.code, 404);
    });
});

test("SPA route boundary: /assets and /assets/* return static 404 not shell", async () => {
    await withSpaApp(async ({ app }) => {
        for (
            const path of [
                "/assets",
                "/assets/",
                "/assets/not-exists.js",
                "/assets/styles/missing.css",
                "/assets/missing-AbCd1234.js",
            ]
        ) {
            await assertStatic404(app, path);
        }
    });
});

test("SPA route boundary: non-GET/HEAD methods do not fall back to SPA shell", async () => {
    await withSpaApp(async ({ app }) => {
        for (
            const [method, path] of [
                ["POST", "/not-exists"],
                ["POST", "/settings"],
                ["PUT", "/admin/users"],
                ["DELETE", "/account"],
                ["PATCH", "/ask"],
            ] as const
        ) {
            const res = await app.request(path, { method });
            assertEquals(res.status, 404, `${method} ${path}`);
            assertStringIncludes(
                res.headers.get("content-type") ?? "",
                "application/json",
            );
            const data = await res.json();
            assertEquals(data.status, false);
            assertEquals(data.code, 404);
        }
    });
});

test("PWA files: manifest, service worker and icons are served before the SPA fallback", async () => {
    await withSpaApp(async ({ app, tempDir }) => {
        await mkdir(`${tempDir}/icons`);
        await mkdir(`${tempDir}/textures`);
        for (
            const { path, body, mime } of [
                {
                    path: "/manifest.webmanifest",
                    body: '{"name":"Searcher"}',
                    mime: "application/manifest+json",
                },
                {
                    path: "/sw.js",
                    body: "self.addEventListener('fetch', () => {});",
                    mime: "javascript",
                },
                {
                    path: "/icons/icon.svg",
                    body: "<svg/>",
                    mime: "image/svg+xml",
                },
                {
                    path: "/textures/xuan-paper-light.webp",
                    body: "RIFF",
                    mime: "image/webp",
                },
            ]
        ) {
            await writeFile(`${tempDir}${path}`, body, "utf8");
            const get = await app.request(path);
            assertEquals(get.status, 200, path);
            assertStringIncludes(get.headers.get("content-type") ?? "", mime);
            assertEquals(get.headers.get("cache-control"), "no-cache", path);
            assertEquals(await get.text(), body, path);

            const head = await app.request(path, { method: "HEAD" });
            assertEquals(head.status, 200, path);
            assertEquals(head.headers.get("cache-control"), "no-cache", path);
            assertEquals(await head.text(), "", path);
        }
    });
});

test("PWA files: missing manifest, service worker or icon return static 404 not shell", async () => {
    await withSpaApp(async ({ app }) => {
        for (
            const path of [
                "/manifest.webmanifest",
                "/sw.js",
                "/icons",
                "/icons/",
                "/icons/missing.png",
                "/textures",
                "/textures/",
                "/textures/missing.webp",
            ]
        ) {
            await assertStatic404(app, path);
        }
    });
});

test("Static cache: hashed build assets preserve content, MIME and GET/HEAD headers", async () => {
    await withSpaApp(async ({ app, tempDir }) => {
        for (
            const { name, body, mime } of [
                {
                    name: "index-AbCd1234.js",
                    body: "export default 1;",
                    mime: "javascript",
                },
                {
                    name: "style-XyZ9_765.css",
                    body: "body { color: red; }",
                    mime: "text/css",
                },
                {
                    name: "logo-AbCd12-4.svg",
                    body: "<svg></svg>",
                    mime: "image/svg+xml",
                },
                {
                    name: "anydoc_wasm_bg-AbCd1234.wasm",
                    body: "\0asm",
                    mime: "application/wasm",
                },
            ]
        ) {
            await writeFile(`${tempDir}/assets/${name}`, body, "utf8");
            const path = `/assets/${name}?version=ignored`;
            const get = await app.request(path);
            assertEquals(get.status, 200);
            assertStringIncludes(get.headers.get("content-type") ?? "", mime);
            assertEquals(await get.text(), body);
            assertEquals(
                get.headers.get("cache-control"),
                "public, max-age=31536000, immutable",
            );

            const head = await app.request(path, { method: "HEAD" });
            assertEquals(head.status, 200);
            assertEquals(
                head.headers.get("cache-control"),
                get.headers.get("cache-control"),
            );
            assertEquals(
                head.headers.get("content-type"),
                get.headers.get("content-type"),
            );
            assertEquals(await head.text(), "");
        }
    });
});

test("Static cache: unversioned and unsupported files require revalidation", async () => {
    await withSpaApp(async ({ app, tempDir }) => {
        const bundle = await app.request("/assets/bundle.js");
        assertEquals(bundle.status, 200);
        assertEquals(bundle.headers.get("cache-control"), "no-cache");
        assertStringIncludes(
            bundle.headers.get("content-type") ?? "",
            "javascript",
        );
        assertEquals(await bundle.text(), JS_CONTENT);
        const bundleHead = await app.request("/assets/bundle.js", {
            method: "HEAD",
        });
        assertEquals(bundleHead.status, 200);
        assertStringIncludes(
            bundleHead.headers.get("content-type") ?? "",
            "javascript",
        );
        assertEquals(await bundleHead.text(), "");

        await mkdir(`${tempDir}/assets/nested-AbCd1234.js`);
        for (
            const path of [
                "bundle.js?name=index-AbCd1234.js",
                "manual.css",
                "index-AbCd123.js",
                "index-AbCd1234.js.map",
                "index-AbCd1234.html",
                "index-AbCd1234!.js",
                "logo.svg",
                "nested-AbCd1234.js/bundle.js",
            ]
        ) {
            await writeFile(`${tempDir}/assets/${path.split("?")[0]}`, "unversioned", "utf8");
            const get = await app.request(`/assets/${path}`);
            assertEquals(get.status, 200, path);
            assertEquals(get.headers.get("cache-control"), "no-cache", path);
            assertEquals(await get.text(), "unversioned");

            const head = await app.request(`/assets/${path}`, {
                method: "HEAD",
            });
            assertEquals(head.status, 200, path);
            assertEquals(head.headers.get("cache-control"), "no-cache", path);
            assertEquals(await head.text(), "");
        }
    });
});

test("Static cache: protected API retains authentication and no-store", async () => {
    await withSpaApp(async ({ app }) => {
        const res = await app.request("/api/webapps");
        assertEquals(res.status, 401);
        assertEquals(res.headers.get("cache-control"), "no-store");
        assertStringIncludes(
            res.headers.get("content-type") ?? "",
            "application/json",
        );
        const data = await res.json();
        assertEquals(data.status, false);
        assertEquals(data.code, 401);
    });
});

test("Security headers: global headers, CSP inline script hash, and HSTS on HTTPS", async () => {
    const inlineScript = "console.log('first-frame');";
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(inlineScript),
    );
    const expectedHash = `'sha256-${
        btoa(String.fromCharCode(...new Uint8Array(digest)))
    }'`;
    const httpsOrigin = "https://search.example.com";

    await withSpaApp(
        async ({ app }) => {
            const httpRes = await app.request(`${TEST_ORIGIN}/`);
            assertEquals(httpRes.status, 200);
            for (
                const [header, expected] of [
                    ["x-content-type-options", "nosniff"],
                    ["x-frame-options", "SAMEORIGIN"],
                    ["referrer-policy", "strict-origin"],
                    [
                        "permissions-policy",
                        "camera=(), geolocation=(), microphone=()",
                    ],
                    ["cross-origin-opener-policy", "same-origin-allow-popups"],
                    ["cross-origin-resource-policy", "same-origin"],
                    ["strict-transport-security", null],
                ] as const
            ) {
                assertEquals(httpRes.headers.get(header), expected, header);
            }

            const csp = httpRes.headers.get("content-security-policy") ?? "";
            assertEquals(csp.includes("'unsafe-eval'"), false);
            for (
                const directive of [
                    `script-src 'self' 'wasm-unsafe-eval' ${expectedHash}`,
                    "object-src 'none'",
                    "base-uri 'none'",
                    "frame-ancestors 'self'",
                ]
            ) {
                assertStringIncludes(csp, directive);
            }

            const httpsRes = await app.request(
                `${httpsOrigin}/api/auth/register`,
            );
            assertEquals(httpsRes.status, 200);
            assertEquals(
                httpsRes.headers.get("strict-transport-security"),
                "max-age=31536000; includeSubDomains",
            );
            assertEquals(
                httpsRes.headers.get("x-content-type-options"),
                "nosniff",
            );
        },
        {
            prefix: "searcher_sec_test_",
            origin: `${TEST_ORIGIN},${httpsOrigin}`,
            html:
                `<!doctype html><html><head><script>${inlineScript}</script><script type="module" src="/assets/main.js"></script></head><body></body></html>`,
        },
    );
});

test("Security headers: missing index.html in dev mode does not crash API requests", async () => {
    await withSpaApp(
        async ({ app }) => {
            const res = await app.request(`${TEST_ORIGIN}/api/auth/register`);
            assertEquals(res.status, 200);
            const csp = res.headers.get("content-security-policy") ?? "";
            assertStringIncludes(csp, "script-src 'self' 'wasm-unsafe-eval'");
            assertStringIncludes(csp, "object-src 'none'");
        },
        { prefix: "searcher_missing_html_", html: null },
    );
});

test("Static precompression: /assets/* negotiates .br/.gz/raw with Vary and skips re-compression", async () => {
    await withSpaApp(async ({ app, tempDir }) => {
        const rawJs = "export const message = 'searcher';"
            .repeat(60);
        const brBytes = new Uint8Array([0x1b, 0x20, 0x00, 0x01, 0x02]);
        const gzBytes = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0x03, 0x04]);
        const cases = [
            {
                name: "app-AbCd1234.js",
                mime: "text/javascript; charset=utf-8",
                raw: new TextEncoder().encode(rawJs),
            },
            {
                name: "style-XyZ9_765.css",
                mime: "text/css; charset=utf-8",
                raw: new TextEncoder().encode("body{color:red}".repeat(100)),
            },
            {
                name: "parser-AbCd1234.wasm",
                mime: "application/wasm",
                raw: new Uint8Array(1200).fill(0x41),
            },
            {
                name: "mark-AbCd1234.svg",
                mime: "image/svg+xml",
                raw: new TextEncoder().encode("<svg></svg>".repeat(120)),
            },
        ];

        for (const item of cases) {
            const base = `${tempDir}/assets/${item.name}`;
            await writeFile(base, item.raw);
            await writeFile(`${base}.br`, brBytes);
            await writeFile(`${base}.gz`, gzBytes);
            const path = `/assets/${item.name}`;

            const brRes = await app.request(path, {
                headers: { "accept-encoding": "br, gzip" },
            });
            assertEquals(brRes.status, 200, path);
            assertEquals(brRes.headers.get("content-encoding"), "br", path);
            assertEquals(brRes.headers.get("vary"), "Accept-Encoding", path);
            assertEquals(brRes.headers.get("content-type"), item.mime, path);
            assertEquals(
                brRes.headers.get("content-length"),
                String(brBytes.byteLength),
                path,
            );
            assertEquals(
                brRes.headers.get("cache-control"),
                "public, max-age=31536000, immutable",
                path,
            );
            assertEquals(
                new Uint8Array(await brRes.arrayBuffer()),
                brBytes,
                path,
            );

            const gzRes = await app.request(path, {
                headers: { "accept-encoding": "gzip" },
            });
            assertEquals(gzRes.status, 200, path);
            assertEquals(gzRes.headers.get("content-encoding"), "gzip", path);
            assertEquals(gzRes.headers.get("vary"), "Accept-Encoding", path);
            assertEquals(
                gzRes.headers.get("content-length"),
                String(gzBytes.byteLength),
                path,
            );
            assertEquals(
                new Uint8Array(await gzRes.arrayBuffer()),
                gzBytes,
                path,
            );

            const gzPreferred = await app.request(path, {
                headers: { "accept-encoding": "gzip;q=1.0, br;q=0.5" },
            });
            assertEquals(gzPreferred.headers.get("content-encoding"), "gzip");
            await gzPreferred.arrayBuffer();

            const brZero = await app.request(path, {
                headers: { "accept-encoding": "br;q=0, gzip" },
            });
            assertEquals(brZero.headers.get("content-encoding"), "gzip");
            await brZero.arrayBuffer();

            const rawRes = await app.request(path);
            assertEquals(rawRes.status, 200, path);
            assertEquals(rawRes.headers.get("content-encoding"), null, path);
            assertEquals(rawRes.headers.get("vary"), "Accept-Encoding", path);
            assertEquals(
                rawRes.headers.get("content-length"),
                String(item.raw.byteLength),
                path,
            );
            assertEquals(
                new Uint8Array(await rawRes.arrayBuffer()),
                item.raw,
                path,
            );

            const deflateRes = await app.request(path, {
                headers: { "accept-encoding": "deflate" },
            });
            assertEquals(
                deflateRes.headers.get("content-encoding"),
                null,
                path,
            );
            assertEquals(
                deflateRes.headers.get("vary"),
                "Accept-Encoding",
                path,
            );
            assertEquals(
                new Uint8Array(await deflateRes.arrayBuffer()),
                item.raw,
                path,
            );

            const headBr = await app.request(path, {
                method: "HEAD",
                headers: { "accept-encoding": "br, gzip" },
            });
            assertEquals(headBr.status, 200, path);
            assertEquals(headBr.headers.get("content-encoding"), "br", path);
            assertEquals(headBr.headers.get("vary"), "Accept-Encoding", path);
            assertEquals(
                headBr.headers.get("content-length"),
                String(brBytes.byteLength),
                path,
            );
            assertEquals(await headBr.text(), "", path);

            const headGz = await app.request(path, {
                method: "HEAD",
                headers: { "accept-encoding": "gzip" },
            });
            assertEquals(headGz.status, 200, path);
            assertEquals(headGz.headers.get("content-encoding"), "gzip", path);
            assertEquals(
                headGz.headers.get("content-length"),
                String(gzBytes.byteLength),
                path,
            );
            assertEquals(await headGz.text(), "", path);

            const headRaw = await app.request(path, { method: "HEAD" });
            assertEquals(headRaw.status, 200, path);
            assertEquals(headRaw.headers.get("content-encoding"), null, path);
            assertEquals(headRaw.headers.get("vary"), "Accept-Encoding", path);
            assertEquals(
                headRaw.headers.get("content-length"),
                String(item.raw.byteLength),
                path,
            );
            assertEquals(await headRaw.text(), "", path);
        }

        // Only .br sidecar exists: gzip request falls back to raw without dynamic compression.
        const brOnlyPath = `${tempDir}/assets/br-only-AbCd1234.js`;
        const brOnlyRaw = new TextEncoder().encode(rawJs);
        await writeFile(brOnlyPath, brOnlyRaw);
        await writeFile(`${brOnlyPath}.br`, brBytes);
        const brOnlyFallback = await app.request(
            "/assets/br-only-AbCd1234.js",
            { headers: { "accept-encoding": "gzip" } },
        );
        assertEquals(brOnlyFallback.status, 200);
        assertEquals(brOnlyFallback.headers.get("content-encoding"), null);
        assertEquals(brOnlyFallback.headers.get("vary"), "Accept-Encoding");
        assertEquals(
            new Uint8Array(await brOnlyFallback.arrayBuffer()),
            brOnlyRaw,
        );
    });
});

test("Static security: path traversal and escaping symlinks return static 404", async () => {
    await withSpaApp(async ({ app, tempDir }) => {
        await mkdir(`${tempDir}/icons`, { recursive: true });
        await mkdir(`${tempDir}/textures`, { recursive: true });
        await writeFile(`${tempDir}/secret.txt`, "secret", "utf8");
        await symlink(
            `${tempDir}/secret.txt`,
            `${tempDir}/assets/escape-AbCd1234.js`,
        );
        await symlink(
            `${tempDir}/secret.txt`,
            `${tempDir}/icons/escape.svg`,
        );

        for (
            const path of [
                "/assets/%2e%2e%2findex.html",
                "/assets/..%2findex.html",
                "/assets/..%5cindex.html",
                "/assets/bundle.js%00.js",
                "/assets/%252e%252e/index.html",
                "/assets/%E0%A4%A.js",
                "/assets/sub/..%2f..%2findex.html",
                "/assets/escape-AbCd1234.js",
                "/icons/%2e%2e%2findex.html",
                "/icons/..%2findex.html",
                "/icons/escape.svg",
                "/textures/%2e%2e%2fsecret.txt",
                "/textures/..%2fsecret.txt",
            ]
        ) {
            await assertStatic404(app, path);
        }
    });
});

test("PWA files: ETag and 304 Not Modified negotiation for unversioned static files", async () => {
    await withSpaApp(async ({ app, tempDir }) => {
        await mkdir(`${tempDir}/icons`, { recursive: true });
        await mkdir(`${tempDir}/textures`, { recursive: true });
        const entries = [
            { path: "/manifest.webmanifest", body: '{"name":"Searcher"}' },
            {
                path: "/sw.js",
                body: "self.addEventListener('fetch', () => {});",
            },
            { path: "/icons/icon.svg", body: "<svg/>" },
            { path: "/textures/paper.webp", body: "RIFF-v1" },
        ];

        for (const entry of entries) {
            await writeFile(`${tempDir}${entry.path}`, entry.body, "utf8");

            const first = await app.request(entry.path);
            assertEquals(first.status, 200, entry.path);
            assertEquals(first.headers.get("cache-control"), "no-cache");
            const etag = first.headers.get("etag") ?? "";
            assertEquals(/^"[0-9a-f]{64}"$/.test(etag), true, entry.path);
            assertEquals(await first.text(), entry.body, entry.path);

            const head = await app.request(entry.path, { method: "HEAD" });
            assertEquals(head.status, 200, entry.path);
            assertEquals(head.headers.get("etag"), etag, entry.path);
            assertEquals(head.headers.get("cache-control"), "no-cache");
            assertEquals(await head.text(), "", entry.path);

            const notModified = await app.request(entry.path, {
                headers: { "if-none-match": etag },
            });
            assertEquals(notModified.status, 304, entry.path);
            assertEquals(notModified.headers.get("etag"), etag, entry.path);
            assertEquals(
                notModified.headers.get("cache-control"),
                "no-cache",
                entry.path,
            );
            assertEquals(await notModified.text(), "", entry.path);

            const weakNotModified = await app.request(entry.path, {
                headers: { "if-none-match": `W/${etag}` },
            });
            assertEquals(weakNotModified.status, 304, entry.path);
            assertEquals(await weakNotModified.text(), "", entry.path);

            const headNotModified = await app.request(entry.path, {
                method: "HEAD",
                headers: { "if-none-match": etag },
            });
            assertEquals(headNotModified.status, 304, entry.path);
            assertEquals(await headNotModified.text(), "", entry.path);

            const mismatch = await app.request(entry.path, {
                headers: { "if-none-match": '"0000"' },
            });
            assertEquals(mismatch.status, 200, entry.path);
            assertEquals(await mismatch.text(), entry.body, entry.path);
        }

        // Updating file content refreshes the cached ETag.
        const swFile = `${tempDir}/sw.js`;
        const prevRes = await app.request("/sw.js");
        const prevEtag = prevRes.headers.get("etag") ?? "";
        await prevRes.text();
        const updatedSw = "self.addEventListener('fetch', () => { return; });";
        await writeFile(swFile, updatedSw, "utf8");
        const timestamp = new Date("2026-01-01T00:00:00Z");
        await utimes(swFile, timestamp, timestamp);
        const refreshed = await app.request("/sw.js", {
            headers: { "if-none-match": prevEtag },
        });
        assertEquals(refreshed.status, 200);
        assertEquals(await refreshed.text(), updatedSw);
        const nextEtag = refreshed.headers.get("etag") ?? "";
        assertEquals(nextEtag !== prevEtag, true);

        // A deployment may preserve both byte length and modification time.
        const replacement = updatedSw.replace("fetch", "click");
        await writeFile(`${swFile}.new`, replacement);
        await utimes(`${swFile}.new`, timestamp, timestamp);
        await rename(`${swFile}.new`, swFile);
        const deployed = await app.request("/sw.js", {
            headers: { "if-none-match": nextEtag },
        });
        assertEquals(deployed.status, 200);
        assertEquals(await deployed.text(), replacement);
        assertEquals(deployed.headers.get("etag") !== nextEtag, true);
    });
});
