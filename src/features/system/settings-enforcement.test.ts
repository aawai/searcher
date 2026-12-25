import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import type { PreferencesDto } from "@shared/contracts.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import {
    expectEnvelope,
    jsonResponse,
    TEST_PASSWORD,
    withTestApp,
} from "../../testing/helpers.ts";

test("settings-enforcement: registration gating & custom default engine/theme/target", async () => {
    const settings = new SystemSettingsStore(":memory:");
    await withTestApp(async (ctx) => {
        const checkRegStatus = async (expected: boolean) => {
            const data = await ctx.ok<{ allowRegistration: boolean }>(
                "/api/auth/register",
            );
            assertEquals(data.allowRegistration, expected);
        };
        const checkPrefs = async (
            expected: {
                defaultEngine: string;
                theme: string;
                searchTarget: string;
            },
            token?: string,
        ) => {
            const data = await ctx.ok<PreferencesDto>(
                "/api/preferences",
                token ? { token } : undefined,
            );
            assertEquals(data.defaultEngine, expected.defaultEngine);
            assertEquals(data.theme, expected.theme);
            assertEquals(data.searchTarget, expected.searchTarget);
        };

        await checkRegStatus(true);
        await checkPrefs({
            defaultEngine: "bing",
            theme: "system",
            searchTarget: "same",
        });

        await settings.update({
            allowRegistration: false,
            defaultEngine: "duckduckgo",
            defaultTheme: "high-contrast-light",
            defaultSearchTarget: "new",
        });
        await checkRegStatus(false);

        const blocked = await expectEnvelope(
            await ctx.request("/api/auth/register", {
                method: "POST",
                body: {
                    username: "newuser1",
                    displayName: "New User 1",
                    password: TEST_PASSWORD,
                },
            }),
            403,
        );
        assertEquals(blocked.message, "开放注册已关闭");

        const updatedDefaults = {
            defaultEngine: "duckduckgo",
            theme: "high-contrast-light",
            searchTarget: "new",
        };
        await checkPrefs(updatedDefaults);

        await settings.update({ allowRegistration: true });
        const { token } = await ctx.registerUser("newuser1", {
            displayName: "New User 1",
        });
        await checkPrefs(updatedDefaults, token);

        // Without an explicit engine, duckduckgo uses the Bing fallback (stubbed fetch).
        const requestedUrls: string[] = [];
        const originalFetch = globalThis.fetch;
        globalThis.fetch = ((input: string | URL | Request) => {
            requestedUrls.push(String(input));
            return Promise.resolve(
                jsonResponse(["deno", ["deno land", "deno deploy"]]),
            );
        }) as typeof fetch;
        try {
            const suggestions = await ctx.ok<Array<{ text: string }>>(
                "/api/search/suggestions?q=deno",
            );
            assertEquals(requestedUrls.length, 1);
            assertStringIncludes(requestedUrls[0], "api.bing.com/osjson.aspx");
            assertEquals(suggestions.map((s) => s.text), [
                "deno land",
                "deno deploy",
            ]);
        } finally {
            globalThis.fetch = originalFetch;
        }
    }, { settings });
});
