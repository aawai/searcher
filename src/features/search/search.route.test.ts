import { assertEquals } from "@std/assert";
import { expectEnvelope, withTestApp } from "../../testing/helpers.ts";
import type { SearchHistoryItem, SuggestionItem } from "./types.ts";

Deno.test("search routes: webpage suggestions follow canonical interface language without cross-language reuse", async () => {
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
            const cases: Array<[string, string, string]> = [
                ["", "zh-CN", "hello 中文联想"],
                ["&language=en-us", "en-US", "hello English suggestion"],
                ["&language=zh-cn", "zh-CN", "hello 中文联想"],
            ];
            for (const engine of ["google", "bing"] as const) {
                for (const [suffix, language, text] of cases) {
                    const data = await ctx.ok<SuggestionItem[]>(
                        `/api/search/suggestions?q=hello&engine=${engine}${suffix}`,
                    );
                    assertEquals(data, [{ text, source: "engine", engine }]);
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

Deno.test("search routes: history endpoints require auth and follow opt-in", async () => {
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

Deno.test("search routes: deleting another user's history item returns 404 and keeps it", async () => {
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
