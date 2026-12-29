import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { PreferencesDto } from "@shared/contracts.ts";
import { type TestAppContext, withTestApp } from "../../testing/helpers.ts";
import { AiService } from "../ai/service.ts";

const TEST_KEY = "test-encryption-key-32-bytes-ok!";

const patchPrefs = (
    ctx: TestAppContext,
    token: string,
    body: Record<string, unknown>,
) => ctx.ok<PreferencesDto>("/api/preferences", {
    method: "PATCH",
    token,
    body,
});

test("Preferences: persisted user generation defaults full lifecycle, precedence and validation", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("gen_defaults_user");

        const initial = await ctx.ok<PreferencesDto>("/api/preferences", {
            token,
        });
        assertEquals(initial.aiGenerationDefaults, { models: {} });

        const gpt4o = await patchPrefs(ctx, token, {
            aiGenerationDefaults: {
                models: {
                    "gpt-4o": {
                        temperature: 0.7,
                        topP: 0.9,
                        maxTokens: 2048,
                    },
                },
            },
        });
        assertEquals(gpt4o.aiGenerationDefaults?.models?.["gpt-4o"], {
            temperature: 0.7,
            topP: 0.9,
            maxTokens: 2048,
        });

        const withO1 = await patchPrefs(ctx, token, {
            aiGenerationDefaults: {
                models: {
                    "o1": { reasoningEffort: "high", maxTokens: 4096 },
                },
                default: { temperature: 0.5, topP: 0.8 },
            },
        });
        assertEquals(withO1.aiGenerationDefaults?.models?.["gpt-4o"], {
            temperature: 0.7,
            topP: 0.9,
            maxTokens: 2048,
        });
        assertEquals(withO1.aiGenerationDefaults?.models?.["o1"], {
            reasoningEffort: "high",
            maxTokens: 4096,
        });
        assertEquals(withO1.aiGenerationDefaults?.default, {
            temperature: 0.5,
            topP: 0.8,
        });

        const resetGpt4o = await patchPrefs(ctx, token, {
            aiGenerationDefaults: { models: { "gpt-4o": null } },
        });
        assertEquals(
            resetGpt4o.aiGenerationDefaults?.models?.["gpt-4o"],
            undefined,
        );
        assertEquals(resetGpt4o.aiGenerationDefaults?.models?.["o1"], {
            reasoningEffort: "high",
            maxTokens: 4096,
        });
        assertEquals(resetGpt4o.aiGenerationDefaults?.default, {
            temperature: 0.5,
            topP: 0.8,
        });

        const resetGlobal = await patchPrefs(ctx, token, {
            aiGenerationDefaults: { default: null },
        });
        assertEquals(resetGlobal.aiGenerationDefaults?.default, undefined);
        assertEquals(resetGlobal.aiGenerationDefaults?.models?.["o1"], {
            reasoningEffort: "high",
            maxTokens: 4096,
        });

        const invalidPayloads = [
            { models: { "gpt-4o": { temperature: 2.5 } } },
            { models: { "gpt-4o": { topP: -0.1 } } },
            { models: { "o1": { reasoningEffort: "super-extreme" } } },
            { models: { "o1": { maxTokens: 0 } } },
        ];
        for (const aiGenerationDefaults of invalidPayloads) {
            const res = await ctx.request("/api/preferences", {
                method: "PATCH",
                token,
                body: { aiGenerationDefaults },
            });
            assertEquals(res.status, 400, JSON.stringify(aiGenerationDefaults));
        }
    });
});

test("Preferences: user generation defaults applied in chatStream when request params omitted", async () => {
    await withTestApp(async (ctx) => {
        let captured: Record<string, unknown> = {};
        const mockFetch: typeof fetch = (input, init) => {
            const url = String(input);
            if (url.endsWith("/models")) {
                return Promise.resolve(Response.json({
                    data: [
                        { id: "gpt-4o", supports_vision: true },
                        {
                            id: "o1",
                            reasoning_efforts: ["low", "medium", "high"],
                        },
                    ],
                }));
            }
            if (url.endsWith("/chat/completions")) {
                captured = JSON.parse(
                    typeof init?.body === "string" ? init.body : "{}",
                );
                return Promise.resolve(
                    new Response(
                        "data: " + JSON.stringify({
                            id: "chatcmpl-test",
                            object: "chat.completion.chunk",
                            created: 123456,
                            model: "gpt-4o",
                            choices: [{
                                delta: { content: "Hello from mock LLM!" },
                                index: 0,
                            }],
                        }) + "\n\ndata: [DONE]\n\n",
                        { headers: { "content-type": "text/event-stream" } },
                    ),
                );
            }
            return Promise.resolve(new Response("Not found", { status: 404 }));
        };

        const aiService = new AiService({
            store: ctx.store,
            encryptionKey: TEST_KEY,
            fetchFn: mockFetch,
        });
        const { user, token } = await ctx.seedUser("stream_defaults_user");

        const provider = await aiService.createProvider(user.id, {
            name: "Test Provider",
            baseUrl: "https://api.openai.com/v1",
            apiKey: "sk-test-secret-key",
            scope: "user",
        }, false);
        const models = await aiService.listModels(user.id, provider.id, false);
        const gpt4o = models.find((m) => m.modelId === "gpt-4o")!;
        const o1 = models.find((m) => m.modelId === "o1")!;
        assertEquals(gpt4o.isReasoningStrict, false);
        assertEquals(o1.isReasoningStrict, true);
        assertEquals(o1.supportsReasoning, true);
        assertEquals(o1.reasoningEfforts, ["low", "medium", "high"]);

        await patchPrefs(ctx, token, {
            aiGenerationDefaults: {
                default: { temperature: 0.85, topP: 0.95 },
                models: {
                    "gpt-4o": { temperature: 0.42, maxTokens: 1800 },
                    "o1": { reasoningEffort: "high", maxTokens: 3500 },
                },
            },
        });

        const consumeStream = async (
            gen: AsyncGenerator<{ event: string; data: unknown }>,
        ) => await Array.fromAsync(gen);

        const events1 = await consumeStream(
            aiService.streamChat(user.id, {
                modelId: "gpt-4o",
                message: "Hello gpt-4o",
            }),
        );
        assertEquals(
            events1.some((e) =>
                e.event === "token" && e.data === "Hello from mock LLM!"
            ),
            true,
        );
        assertEquals(captured.temperature, 0.42);
        assertEquals(captured.top_p, 0.95);
        assertEquals(captured.max_tokens, 1800);
        assertEquals(captured.max_completion_tokens, undefined);

        await consumeStream(
            aiService.streamChat(user.id, {
                modelId: "gpt-4o",
                message: "Hello again",
                temperature: 0.1,
            }),
        );
        assertEquals(captured.temperature, 0.1);

        await consumeStream(
            aiService.streamChat(user.id, {
                modelId: "o1",
                message: "Hello o1",
            }),
        );
        assertEquals(captured.reasoning_effort, "high");
        assertEquals(captured.max_completion_tokens, 3500);
        assertEquals(captured.max_tokens, undefined);
        assertEquals(captured.temperature, undefined);
        assertEquals(captured.top_p, undefined);
    });
});

test("Preferences: iconGeneration defaults, partial merge, clear and validation", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("icon_prefs_user");
        await patchPrefs(ctx, token, {
            aiGenerationDefaults: {
                models: { "gpt-4o": { temperature: 0.6 } },
            },
        });

        const customStyle = {
            id: "neon-dark",
            name: "暗夜霓虹",
            prompt: "Dark slate background with crisp neon cyan edges",
        };
        const saved = await patchPrefs(ctx, token, {
            aiGenerationDefaults: {
                iconGeneration: {
                    defaultStyle: "dark_matte",
                    defaultCount: 2,
                    defaultProtocol: "gemini",
                    referenceTemplate:
                        "Custom ref {{siteName}} {{stylePrompt}}",
                    customStyles: [customStyle],
                },
            },
        });
        assertEquals(saved.aiGenerationDefaults?.models?.["gpt-4o"], {
            temperature: 0.6,
        });
        assertEquals(saved.aiGenerationDefaults?.iconGeneration, {
            defaultStyle: "dark_matte",
            defaultCount: 2,
            defaultProtocol: "gemini",
            referenceTemplate: "Custom ref {{siteName}} {{stylePrompt}}",
            customStyles: [customStyle],
        });

        const partial = await patchPrefs(ctx, token, {
            aiGenerationDefaults: {
                iconGeneration: { defaultCount: 1, referenceTemplate: null },
            },
        });
        assertEquals(partial.aiGenerationDefaults?.iconGeneration, {
            defaultStyle: "dark_matte",
            defaultCount: 1,
            defaultProtocol: "gemini",
            customStyles: [customStyle],
        });

        const invalidIconGen = [
            { defaultCount: 4 },
            { textTemplate: "x".repeat(4001) },
            {
                customStyles: Array.from({ length: 21 }, (_, i) => ({
                    id: `style-${i}`,
                    name: `Style ${i}`,
                    prompt: "Clean icon",
                })),
            },
        ];
        for (const iconGeneration of invalidIconGen) {
            const res = await ctx.request("/api/preferences", {
                method: "PATCH",
                token,
                body: { aiGenerationDefaults: { iconGeneration } },
            });
            assertEquals(res.status, 400, JSON.stringify(iconGeneration));
        }

        const cleared = await patchPrefs(ctx, token, {
            aiGenerationDefaults: { iconGeneration: null },
        });
        assertEquals(cleared.aiGenerationDefaults, {
            models: { "gpt-4o": { temperature: 0.6 } },
        });
    });
});

test("aiGenerationDefaults.tools persists, merges, validates, and clears without clobbering models", async () => {
    await withTestApp(async (ctx) => {
        const { token } = await ctx.seedUser("tools_prefs_user");

        await patchPrefs(ctx, token, {
            aiGenerationDefaults: {
                models: { "gpt-4o": { temperature: 0.5 } },
                tools: { documents: true, webSearch: true },
            },
        });

        const merged = await patchPrefs(ctx, token, {
            aiGenerationDefaults: {
                tools: { apps: true, webSearch: false },
            },
        });
        assertEquals(merged.aiGenerationDefaults?.models?.["gpt-4o"], {
            temperature: 0.5,
        });
        assertEquals(merged.aiGenerationDefaults?.tools, {
            documents: true,
            apps: true,
            webSearch: false,
        });

        const bad = await ctx.request("/api/preferences", {
            method: "PATCH",
            token,
            body: { aiGenerationDefaults: { tools: { webSearch: "yes" } } },
        });
        assertEquals(bad.status, 400);

        const cleared = await patchPrefs(ctx, token, {
            aiGenerationDefaults: { tools: null },
        });
        assertEquals(cleared.aiGenerationDefaults, {
            models: { "gpt-4o": { temperature: 0.5 } },
        });
    });
});
