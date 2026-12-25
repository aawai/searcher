import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    isStaleShellCache,
    pageRunsBuild,
    serviceWorkerRoute,
    shellAssetPaths,
    shellCacheName,
} from "./sw-policy.ts";

const origin = "https://searcher.example";
const route = (path: string, mode = "cors", method = "GET") =>
    serviceWorkerRoute({ method, url: origin + path, mode }, origin);

test("service worker: routing policy for API, non-GET/cross-origin, assets, pages, and install files", () => {
    for (const path of ["/api", "/api/auth/me", "/api/documents?q=x"]) {
        assertEquals(route(path), "network", path);
        assertEquals(route(path, "navigate"), "network", path);
    }

    assertEquals(route("/assets/index-AbCd1234.js", "cors", "HEAD"), "network");
    assertEquals(route("/", "navigate", "POST"), "network");
    assertEquals(
        serviceWorkerRoute({
            method: "GET",
            url: "https://cdn.example/assets/index-AbCd1234.js",
            mode: "cors",
        }, origin),
        "network",
    );

    assertEquals(route("/assets/index-AbCd1234.js"), "asset");
    assertEquals(route("/assets/index-AbCd1234.css", "no-cors"), "asset");
    assertEquals(route("/"), "network");
    for (const path of ["/", "/settings/ai", "/share?url=x", "/missing"]) {
        assertEquals(route(path, "navigate"), "page", path);
    }
    for (
        const path of [
            "/sw.js",
            "/manifest.webmanifest",
            "/icons/icon-192.png",
            "/icons",
            "/textures/xuan-paper-light.webp",
            "/textures",
            "/assets",
        ]
    ) {
        assertEquals(route(path, "navigate"), "network", path);
    }
});

test("service worker: stale cache pruning, shell asset extraction, and build matching", () => {
    assertEquals(isStaleShellCache(shellCacheName("old"), "new"), true);
    assertEquals(isStaleShellCache(shellCacheName("new"), "new"), false);
    assertEquals(isStaleShellCache("someone-else", "new"), false);

    const html = `<!doctype html><html><head>
<link rel="manifest" href="/manifest.webmanifest" />
<script type="module" crossorigin src="/assets/index-AAAA1111.js"></script>
<link rel="modulepreload" crossorigin href="/assets/react-vendor-BBBB2222.js">
<link rel="modulepreload" crossorigin href="/assets/react-vendor-BBBB2222.js">
<link rel="stylesheet" crossorigin href="/assets/index-CCCC3333.css">
</head></html>`;
    assertEquals(shellAssetPaths(html), [
        "/assets/index-AAAA1111.js",
        "/assets/react-vendor-BBBB2222.js",
        "/assets/index-CCCC3333.css",
    ]);

    const build = ["/assets/index-A.js", "/assets/index-A.css"];
    assertEquals(
        pageRunsBuild([...build, "/assets/SettingsPage-B.js"], build),
        true,
    );
    assertEquals(
        pageRunsBuild(["/assets/index-A.js", "/assets/index-Z.css"], build),
        false,
    );
});
