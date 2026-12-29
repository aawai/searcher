import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { openE2eHarness } from "./helpers/production-app.ts";

test("guests see no AI entry on home; a conversation link signs in and returns to it #196 #237", async () => {
    await using harness = await openE2eHarness({ domOnly: true });
    const credentials = await harness.app.seedAskFixtureUser({
        username: "guest_ai_entry",
        password: "Guest-AI-password-196!",
    });

    await harness.withPage(
        { viewport: { width: 1440, height: 900 } },
        async (page) => {
            await page.goto(`${harness.origin}/?source=guest-ai`);
            await page.locator("main.home").waitFor({ state: "visible" });
            const search = page.locator("#search-query");
            await search.waitFor({ state: "visible" });
            assertEquals(
                await page.getByRole("link", { name: "AI", exact: true })
                    .count(),
                0,
                "no top-bar AI link for guests",
            );
            await page.locator(".search-engine").click();
            await page.getByRole("menuitemradio").first().waitFor();
            assertEquals(
                await page.getByRole("menuitemradio", { name: "AI" })
                    .count(),
                0,
                "no AI target in the engine menu",
            );
            await page.keyboard.press("Escape");
            await search.fill("/ai guest submit contract");
            await search.press("Alt+Enter");
            assertEquals(
                await page.locator('[data-omnibox-group="ai"]').count(),
                0,
            );
            assertEquals(
                await page.locator(".inline-ai-card").count(),
                0,
            );
            assertEquals(new URL(page.url()).pathname, "/");

            // A conversation deep link still asks a guest to sign in, then returns to it.
            const conversation = `/ask/${credentials.conversationId}`;
            await page.goto(harness.origin + conversation);
            const login = page.locator('main a[href^="/login"]');
            await login.waitFor({ state: "visible" });
            assertEquals(
                await login.getAttribute("href"),
                `/login?next=${encodeURIComponent(conversation)}`,
            );
            await login.click();
            await page.locator("#auth-username").fill(credentials.username);
            await page.locator("#auth-password").fill(credentials.password);
            await page.locator('form button[type="submit"]').click();
            await page.waitForURL(harness.origin + conversation);
            await page.locator(".ask-assistant-body").first().waitFor({
                state: "visible",
            });
        },
    );
});
