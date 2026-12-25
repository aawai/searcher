import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { eq } from "drizzle-orm";
import { preferences } from "../../db/schema.ts";
import { insertTestUser, withTestStore } from "../../testing/helpers.ts";
import { SearchService } from "./service.ts";

test("search suggestions: silent degradation on adapter network failure", async () => {
    await withTestStore(async (store) => {
        const service = new SearchService(store, {
            googleAdapter: {
                fetchSuggestions() {
                    throw new Error("Network timeout or unreachable");
                },
            },
            bingAdapter: {
                fetchSuggestions() {
                    throw new Error("DNS resolution failure");
                },
            },
        });

        assertEquals(await service.getSuggestions("deno", "google"), []);
        assertEquals(await service.getSuggestions("deno", "bing"), []);
    });
});

test("search history: recorded items after opt-in are suggested", async () => {
    await withTestStore(async (store) => {
        const userId = await insertTestUser(store, {
            id: "user_hist_test_a",
            username: "user_hist_a",
            displayName: "User A",
        });
        await store.run(async (db) => {
            await db.insert(preferences).values({
                userId,
                searchHistoryEnabled: false,
            }).run();
        });

        const service = new SearchService(store, {
            googleAdapter: { fetchSuggestions: () => Promise.resolve([]) },
        });

        await store.run(async (db) => {
            await db.update(preferences)
                .set({ searchHistoryEnabled: true })
                .where(eq(preferences.userId, userId))
                .run();
        });

        await service.recordHistory(userId, "typescript react", "google");
        const suggestions = await service.getSuggestions(
            "type",
            "google",
            userId,
        );
        assertEquals(
            suggestions.find((s) => s.source === "history")?.text,
            "typescript react",
        );
    });
});
