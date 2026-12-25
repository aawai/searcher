import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { ADMIN_USER, TEST_KEY, withAiTestStore } from "../test-helpers.ts";
import { AiWebSearchService } from "./service.ts";

test("AiWebSearchService: priority DB enabled > DB disabled > env SEARXNG_URL, key retention, and test draft", async () => {
    const prevSearxng = process.env["SEARXNG_URL"];
    try {
        (delete process.env["SEARXNG_URL"]);
        await withAiTestStore(async (store) => {
            const service = new AiWebSearchService({
                store,
                now: () => 1_700_000_000_000,
                encryptionKey: TEST_KEY,
                fetchFn: (input) => {
                    const url = String(input);
                    if (url.includes("google.serper.dev")) {
                        return Promise.resolve(
                            new Response(
                                JSON.stringify({
                                    organic: [{
                                        title: "Serper Hit",
                                        link: "https://example.com/serper",
                                        snippet: "Ok",
                                    }],
                                }),
                                { status: 200 },
                            ),
                        );
                    }
                    return Promise.resolve(
                        new Response(
                            JSON.stringify({
                                results: [{
                                    title: "SearXNG Hit",
                                    url: "https://example.com/sx",
                                    content: "Ok",
                                }],
                            }),
                            { status: 200 },
                        ),
                    );
                },
            });

            // 1. None configured
            assertEquals((await service.getAdminConfig()).source, "none");
            assertEquals(
                (await service.getCapabilitiesSummary()).externalConfigured,
                false,
            );

            // 2. Env fallback when DB has no row
            (process.env["SEARXNG_URL"] = "http://searxng:8080");
            const envDto = await service.getAdminConfig();
            assertEquals(envDto.source, "env");
            assertEquals(envDto.providerType, "searxng");
            assertEquals(
                (await service.getCapabilitiesSummary()).externalConfigured,
                true,
            );

            // 3. Save DB config with Serper
            const saved = await service.saveAdminConfig(ADMIN_USER.id, {
                providerType: "serper",
                enabled: true,
                apiKey: "serper-live-key-123456",
                preferNative: false,
            });
            assertEquals(saved.source, "db");
            assertEquals(saved.providerType, "serper");
            assertEquals(saved.hasApiKey, true);
            assertEquals(saved.apiKeyMasked, "ser...3456");
            assertEquals(saved.preferNative, false);

            // 4. Update without sending apiKey retains encrypted key
            const toggledOff = await service.saveAdminConfig(ADMIN_USER.id, {
                providerType: "serper",
                enabled: false,
                preferNative: true,
            });
            assertEquals(toggledOff.enabled, false);
            assertEquals(toggledOff.hasApiKey, true);

            // DB disabled explicitly overrides env SEARXNG_URL
            assertEquals(
                (await service.getCapabilitiesSummary()).externalConfigured,
                false,
            );
            assertEquals(await service.resolveActiveExternalConfig(), null);

            // 5. Test draft reusing stored key when apiKey is omitted
            const testRes = await service.testExternalConfig({
                providerType: "serper",
            });
            assertEquals(testRes.ok, true);
            assertEquals(testRes.resultCount, 1);

            // 6. Delete DB row falls back to env SEARXNG_URL
            const afterDelete = await service.deleteAdminConfig(ADMIN_USER.id);
            assertEquals(afterDelete.source, "env");
            assertEquals(
                (await service.getCapabilitiesSummary()).externalConfigured,
                true,
            );
        });
    } finally {
        if (prevSearxng === undefined) (delete process.env["SEARXNG_URL"]);
        else (process.env["SEARXNG_URL"] = prevSearxng);
    }
});
