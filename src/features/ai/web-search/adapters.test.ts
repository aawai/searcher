import { test } from "vitest";
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import {
    buildSearxngSearchUrl,
    executeExternalWebSearch,
    validateSearxngBaseUrl,
} from "./adapters.ts";

test("WebSearch Adapters: buildSearxngSearchUrl preserves subpath prefix", () => {
    assertEquals(
        buildSearxngSearchUrl("https://host.example/searxng/", "deno runtime"),
        "https://host.example/searxng/search?q=deno+runtime&format=json",
    );
    assertEquals(
        buildSearxngSearchUrl("http://searxng:8080", "hello"),
        "http://searxng:8080/search?q=hello&format=json",
    );
    assertEquals(
        buildSearxngSearchUrl("https://host.example/searxng/search", "test"),
        "https://host.example/searxng/search?q=test&format=json",
    );
});

test("WebSearch Adapters: validateSearxngBaseUrl accepts LAN/Docker and rejects credentials/query", () => {
    assertEquals(
        validateSearxngBaseUrl("http://searxng:8080/"),
        "http://searxng:8080",
    );
    assertEquals(
        validateSearxngBaseUrl("https://search.example.com/subpath/"),
        "https://search.example.com/subpath",
    );
    let failed = false;
    try {
        validateSearxngBaseUrl("https://user:pass@search.example.com");
    } catch {
        failed = true;
    }
    assertEquals(failed, true);
});

test("WebSearch Adapters: SearXNG sends Bearer token, surfaces 403 JSON hint, and caps at 8 results", async () => {
    let seenUrl = "";
    let seenAuth: string | null = null;
    const okFetch: typeof fetch = (input, init) => {
        seenUrl = String(input);
        seenAuth = new Headers(init?.headers).get("Authorization");
        const results = Array.from({ length: 12 }, (_, i) => ({
            title: `Result ${i}`,
            url: `https://example.com/${i}`,
            content: `Snippet ${i}`,
        }));
        return Promise.resolve(
            new Response(JSON.stringify({ results }), { status: 200 }),
        );
    };

    const res = await executeExternalWebSearch(
        {
            source: "db",
            providerType: "searxng",
            baseUrl: "https://proxy.example/searxng",
            apiKey: "sx-token-123",
            preferNative: true,
        },
        "deno",
        { fetchFn: okFetch },
    );
    assertEquals(
        seenUrl,
        "https://proxy.example/searxng/search?q=deno&format=json",
    );
    assertEquals(seenAuth, "Bearer sx-token-123");
    assertEquals(res.results.length, 8);
    assertEquals(res.sources.length, 8);

    const forbiddenFetch: typeof fetch = () =>
        Promise.resolve(new Response("Forbidden", { status: 403 }));
    const err = await assertRejects(() =>
        executeExternalWebSearch(
            {
                source: "db",
                providerType: "searxng",
                baseUrl: "http://searxng:8080",
                preferNative: true,
            },
            "deno",
            { fetchFn: forbiddenFetch },
        )
    );
    assertStringIncludes((err as Error).message, "json");
});

test("WebSearch Adapters: Brave, Serper, and Google CSE normalize results and redact secrets", async () => {
    // Brave
    let braveToken: string | null = null;
    const braveRes = await executeExternalWebSearch(
        {
            source: "db",
            providerType: "brave",
            apiKey: "brave-secret-key",
            preferNative: true,
        },
        "rust",
        {
            fetchFn: (_input, init) => {
                braveToken = new Headers(init?.headers).get(
                    "X-Subscription-Token",
                );
                return Promise.resolve(
                    new Response(
                        JSON.stringify({
                            web: {
                                results: [{
                                    title: "Rust Lang",
                                    url: "https://www.rust-lang.org",
                                    description: "Systems language",
                                }],
                            },
                        }),
                        { status: 200 },
                    ),
                );
            },
        },
    );
    assertEquals(braveToken, "brave-secret-key");
    assertEquals(braveRes.results[0].url, "https://www.rust-lang.org");

    // Serper
    let serperKey: string | null = null;
    let serperBody = "";
    const serperRes = await executeExternalWebSearch(
        {
            source: "db",
            providerType: "serper",
            apiKey: "serper-secret-key",
            preferNative: true,
        },
        "deno",
        {
            fetchFn: (_input, init) => {
                serperKey = new Headers(init?.headers).get("X-API-KEY");
                serperBody = String(init?.body ?? "");
                return Promise.resolve(
                    new Response(
                        JSON.stringify({
                            organic: [{
                                title: "Deno",
                                link: "https://deno.com",
                                snippet: "JS/TS runtime",
                            }],
                        }),
                        { status: 200 },
                    ),
                );
            },
        },
    );
    assertEquals(serperKey, "serper-secret-key");
    assertStringIncludes(serperBody, '"q":"deno"');
    assertEquals(serperRes.results[0].url, "https://deno.com");

    // Google CSE success + error redaction
    let cseUrl = "";
    const cseRes = await executeExternalWebSearch(
        {
            source: "db",
            providerType: "google_cse",
            apiKey: "AIzaSySecretKey999",
            googleCseCx: "cx-12345",
            preferNative: true,
        },
        "typescript",
        {
            fetchFn: (input) => {
                cseUrl = String(input);
                return Promise.resolve(
                    new Response(
                        JSON.stringify({
                            items: [{
                                title: "TypeScript",
                                link: "https://www.typescriptlang.org",
                                snippet: "Typed JS",
                            }],
                        }),
                        { status: 200 },
                    ),
                );
            },
        },
    );
    assertStringIncludes(cseUrl, "cx=cx-12345");
    assertEquals(cseRes.results[0].url, "https://www.typescriptlang.org");

    const cseErr = await assertRejects(() =>
        executeExternalWebSearch(
            {
                source: "db",
                providerType: "google_cse",
                apiKey: "AIzaSySecretKey999",
                googleCseCx: "cx-12345",
                preferNative: true,
            },
            "typescript",
            {
                fetchFn: () =>
                    Promise.resolve(
                        new Response(
                            "Invalid key=AIzaSySecretKey999 on request",
                            { status: 500 },
                        ),
                    ),
            },
        )
    );
    assertEquals(
        (cseErr as Error).message.includes("AIzaSySecretKey999"),
        false,
    );
});
