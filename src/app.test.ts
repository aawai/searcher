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
            await Deno.writeTextFile(
                `${dir}/index.html`,
                options?.html ?? HTML_CONTENT,
            );
            await Deno.mkdir(`${dir}/assets`, { recursive: true });
            await Deno.writeTextFile(`${dir}/assets/bundle.js`, JS_CONTENT);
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

Deno.test("SPA route integration: unknown and React-routed regular pages return SPA shell", async () => {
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

Deno.test("SPA route integration: HEAD requests on critical pages return empty body with headers", async () => {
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

Deno.test("SPA route boundary: unknown /api or /api/* returns JSON 404", async () => {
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

Deno.test("SPA route boundary: /assets and /assets/* return static 404 not shell", async () => {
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

Deno.test("SPA route boundary: non-GET/HEAD methods do not fall back to SPA shell", async () => {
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

Deno.test("PWA files: manifest, service worker and icons are served before the SPA fallback", async () => {
    await withSpaApp(async ({ app, tempDir }) => {
        await Deno.mkdir(`${tempDir}/icons`);
        await Deno.mkdir(`${tempDir}/textures`);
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
            await Deno.writeTextFile(`${tempDir}${path}`, body);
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

Deno.test("PWA files: missing manifest, service worker or icon return static 404 not shell", async () => {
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

Deno.test("Static cache: hashed build assets preserve content, MIME and GET/HEAD headers", async () => {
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
            await Deno.writeTextFile(`${tempDir}/assets/${name}`, body);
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

Deno.test("Static cache: unversioned and unsupported files require revalidation", async () => {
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

        await Deno.mkdir(`${tempDir}/assets/nested-AbCd1234.js`);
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
            await Deno.writeTextFile(
                `${tempDir}/assets/${path.split("?")[0]}`,
                "unversioned",
            );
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

Deno.test("Static cache: protected API retains authentication and no-store", async () => {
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

Deno.test("Security headers: global headers, CSP inline script hash, and HSTS on HTTPS", async () => {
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

Deno.test("Security headers: missing index.html in dev mode does not crash API requests", async () => {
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
