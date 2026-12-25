import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { expectEnvelope, withTestApp } from "../../testing/helpers.ts";
import { BingSuggestionAdapter, SuggestionCache } from "./adapters.ts";
import type { SearchHistoryItem, SuggestionItem } from "./types.ts";

test("search routes: webpage suggestions follow canonical interface language without cross-language reuse", async () => {
    await withTestApp(async (ctx) => {
        const originalFetch = globalThis.fetch;
        const requests: { url: URL; language: string | null }[] = [];
        globalThis.fetch = (input, init) => {
            const url = new URL(
                input instanceof Request ? input.url : String(input),
            );
            const language = new Headers(init?.headers).get("Accept-Language");
            requests.push({ url, language });
            const market = url.searchParams.get(
                url.hostname === "api.bing.com" ? "mkt" : "hl",
            );
            let text = "hello 日本語";
            if (market === language && market === "zh-CN") {
                text = "hello 中文联想";
            } else if (market === language && market === "en-US") {
                text = "hello English suggestion";
            }
            return Promise.resolve(Response.json(["hello", [text]]));
        };
        try {
            const cases: Array<[string, string, string, boolean]> = [
                ["", "zh-CN", "hello 中文联想", true],
                ["&language=en-us", "en-US", "hello English suggestion", true],
                ["&language=zh-cn", "zh-CN", "hello 中文联想", false],
            ];
            for (const engine of ["google", "bing"] as const) {
                for (
                    const [suffix, language, text, expectsFetch] of cases
                ) {
                    const before = requests.length;
                    const data = await ctx.ok<SuggestionItem[]>(
                        `/api/search/suggestions?q=hello&engine=${engine}${suffix}`,
                    );
                    assertEquals(data, [{ text, source: "engine", engine }]);
                    assertEquals(
                        requests.length,
                        expectsFetch ? before + 1 : before,
                    );
                    if (expectsFetch) {
                        const req = requests.at(-1)!;
                        assertEquals(req.language, language);
                        assertEquals(
                            req.url.searchParams.get(
                                engine === "google" ? "hl" : "mkt",
                            ),
                            language,
                        );
                        assertEquals(
                            req.url.searchParams.get(
                                engine === "google" ? "q" : "query",
                            ),
                            "hello",
                        );
                    }
                }
            }

            const count = requests.length;
            const invalidLanguages = [
                "",
                "en_US",
                "en-US,en",
                "en\r\nX-Test: injected",
                "x".repeat(65),
            ];
            for (const language of invalidLanguages) {
                const res = await ctx.request(
                    `/api/search/suggestions?q=hello&language=${
                        encodeURIComponent(language)
                    }`,
                );
                assertEquals(res.status, 400, `Invalid language: ${language}`);
                await res.arrayBuffer();
            }
            assertEquals(requests.length, count);
        } finally {
            globalThis.fetch = originalFetch;
        }
    });
});

test("search routes: history endpoints require auth and follow opt-in", async () => {
    await withTestApp(async (ctx) => {
        assertEquals((await ctx.request("/api/search/history")).status, 401);

        const { token } = await ctx.registerUser("search_tester");

        // 1. Disabled by default -> returns null
        const disabled = await expectEnvelope<SearchHistoryItem | null>(
            await ctx.request("/api/search/history", {
                method: "POST",
                token,
                body: { query: "my search query", engineId: "google" },
            }),
            200,
        );
        assertEquals(disabled.data, null);

        // 2. Opt-in via preferences
        await ctx.ok("/api/preferences", {
            method: "PATCH",
            token,
            body: { searchHistoryEnabled: true },
        });

        // 3. Record, list, and delete
        const created = await ctx.ok<SearchHistoryItem>("/api/search/history", {
            method: "POST",
            token,
            body: { query: "my search query", engineId: "google" },
        });
        assertEquals(created.query, "my search query");

        assertEquals(
            (await ctx.ok<SearchHistoryItem[]>("/api/search/history", {
                token,
            })).length,
            1,
        );
        assertEquals(
            (await ctx.request(`/api/search/history/${created.id}`, {
                method: "DELETE",
                token,
            })).status,
            200,
        );
        assertEquals(
            (await ctx.ok<SearchHistoryItem[]>("/api/search/history", {
                token,
            })).length,
            0,
        );
    });
});

test("search routes: deleting another user's history item returns 404 and keeps it", async () => {
    await withTestApp(async (ctx) => {
        const alice = await ctx.registerUser("history_alice");
        const bob = await ctx.registerUser("history_bob");

        await ctx.ok("/api/preferences", {
            method: "PATCH",
            token: alice.token,
            body: { searchHistoryEnabled: true },
        });
        const item = await ctx.ok<SearchHistoryItem>("/api/search/history", {
            method: "POST",
            token: alice.token,
            body: { query: "private", engineId: "google" },
        });

        assertEquals(
            (await ctx.request(`/api/search/history/${item.id}`, {
                method: "DELETE",
                token: bob.token,
            })).status,
            404,
        );
        const aliceItems = await ctx.ok<SearchHistoryItem[]>(
            "/api/search/history",
            { token: alice.token },
        );
        assertEquals(aliceItems.map((i) => i.id), [item.id]);
    });
});

test("search routes: public suggestions resolve optional session user for history suggestions", async () => {
    await withTestApp(async (ctx) => {
        const originalFetch = globalThis.fetch;
        globalThis.fetch = () =>
            Promise.resolve(Response.json(["py", ["python"]]));
        try {
            const alice = await ctx.registerUser("suggest_alice");
            const bob = await ctx.registerUser("suggest_bob");

            await ctx.ok("/api/preferences", {
                method: "PATCH",
                token: alice.token,
                body: { searchHistoryEnabled: true },
            });
            await ctx.ok("/api/search/history", {
                method: "POST",
                token: alice.token,
                body: { query: "pydantic guide", engineId: "bing" },
            });

            const aliceSuggestions = await ctx.ok<SuggestionItem[]>(
                "/api/search/suggestions?q=py&engine=bing",
                { token: alice.token },
            );
            assertEquals(aliceSuggestions[0], {
                text: "pydantic guide",
                source: "history",
                engine: "bing",
            });
            assertEquals(aliceSuggestions[1], {
                text: "python",
                source: "engine",
                engine: "bing",
            });

            // Unauthenticated or other user never sees Alice's history.
            for (const opts of [undefined, { token: bob.token }]) {
                const suggestions = await ctx.ok<SuggestionItem[]>(
                    "/api/search/suggestions?q=py&engine=bing",
                    opts,
                );
                assertEquals(suggestions, [{
                    text: "python",
                    source: "engine",
                    engine: "bing",
                }]);
            }
        } finally {
            globalThis.fetch = originalFetch;
        }
    });
});

test("search adapters: LRU eviction, TTL expiry, and caller abort signal propagation", async () => {
    let now = 1000;
    const cache = new SuggestionCache({
        ttlMs: 60_000,
        maxEntries: 2,
        now: () => now,
    });
    cache.set("a", ["1"]);
    cache.set("b", ["2"]);
    // Touch "a" so "b" becomes oldest.
    assertEquals(cache.get("a"), ["1"]);
    cache.set("c", ["3"]);
    assertEquals(cache.get("b"), undefined);
    assertEquals(cache.get("a"), ["1"]);
    assertEquals(cache.get("c"), ["3"]);

    // Expire after TTL.
    now += 60_000;
    assertEquals(cache.get("a"), undefined);

    const originalFetch = globalThis.fetch;
    let sawSignalAborted = false;
    globalThis.fetch = (_input, init) =>
        new Promise((_resolve, reject) => {
            const sig = init?.signal;
            if (!sig) return reject(new Error("missing signal"));
            if (sig.aborted) {
                sawSignalAborted = true;
                return reject(sig.reason);
            }
            sig.addEventListener("abort", () => {
                sawSignalAborted = true;
                reject(sig.reason);
            }, { once: true });
        });
    try {
        const adapter = new BingSuggestionAdapter({ timeoutMs: 5000 });
        const ac = new AbortController();
        const pending = adapter.fetchSuggestions("abort-test", ac.signal);
        ac.abort();
        assertEquals(await pending, []);
        assertEquals(sawSignalAborted, true);
    } finally {
        globalThis.fetch = originalFetch;
    }
});
