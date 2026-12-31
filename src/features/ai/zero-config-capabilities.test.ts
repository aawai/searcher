import { resolveReasoningTransportFromMetadata } from "./model-capabilities.ts";
import { describe, expect, test, vi } from "vitest";
import { ReferencePrices, referencePrices } from "./reference-prices.ts";
import { classifyCatalogModel, pickRecommendedDefaultModel } from "./provider-catalog-rules.ts";
import { nativeRequest } from "./native-request.ts";
import { ParamCompatCache, detectRejectedOptionalParam, defaultParamCompatCache } from "./param-compat-cache.ts";
import { buildProviderGenerationParams } from "@shared/ai/reasoning.ts";
import { matchModelsForRequirements } from "@shared/ai/capability.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import { collectChatStream, sseResponse, withAiService, TEST_USER } from "./test-helpers.ts";

describe("V02 三层能力证据判定与原生推理编码", () => {
    test("精确公共目录档位保存重开后可派发，布尔和冲突不产生档位", async () => {
        const catalog = new ReferencePrices();
        const dev = { type: "chat", reasoning: true, reasoning_options: [{ type: "effort", values: ["low", "high"] }] };
        const lite = { litellm_provider: "openai", mode: "chat", supports_reasoning: true };
        await catalog.refresh(":memory:", async url => Response.json(String(url).includes("models.dev")
            ? { openai: { models: { exact: dev, conflict: dev } } }
            : { exact: { ...lite, reasoning_effort_levels: ["medium", "high"] }, flag: lite,
                conflict: { ...lite, reasoning_effort_levels: ["medium"] }, single: { ...lite, reasoning_effort_levels: ["low"] } }));
        const lookup = vi.spyOn(referencePrices, "capabilities").mockImplementation(catalog.capabilities.bind(catalog));
        const bodies: Record<string, unknown>[] = [];
        try {
            await withAiService({ withProvider: false, mock: {
                models: ["exact", "flag", "conflict", "single"],
                onChat: ({ body }) => {
                    bodies.push(body);
                    return sseResponse(['data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', "data: [DONE]\n\n"]);
                },
            } }, async ({ service }) => {
                const user = TEST_USER.id;
                const provider = await service.providers.createProvider(user, {
                    name: "Catalog", baseUrl: "https://relay.example.com/v1", apiKey: "sk-test", scope: "user",
                });
                lookup.mockRestore();
                const models = await service.providers.listModels(user, provider.id);
                const model = (id: string) => models.find(m => m.modelId === id)!;
                expect(model("exact")).toMatchObject({ supportsReasoning: true, reasoningEfforts: ["high"],
                    reasoningCapabilitySource: "modelsDev", defaultReasoningEffort: null });
                expect(model("single")).toMatchObject({ reasoningCapabilitySource: "liteLLM", reasoningEfforts: ["low"] });
                expect(model("flag")).toMatchObject({ reasoningEfforts: [], defaultReasoningEffort: null });
                expect(model("conflict")).toMatchObject({ supportsReasoning: false, reasoningEfforts: [] });
                await collectChatStream(service.streamChat(user, {
                    message: "指定档位", providerId: provider.id, modelId: model("exact").id, reasoningEffort: "high",
                }));
                expect(bodies).toMatchObject([{ model: "exact", reasoning_effort: "high" }]);
            });
        } finally {
            lookup.mockRestore();
        }
    });

    test("兼容网关匹配知名模型自动启用基础能力（不猜价），但不盲开原生联网或专用图片路由", () => {
        const gateway = "https://relay.example.com/v1/models";
        const gpt4o = classifyCatalogModel("openai/gpt-4o", {}, gateway, "openai-compatible");
        expect(gpt4o.supportsVision).toBe(true);
        expect(gpt4o.supportsTools).toBe(true);
        expect(gpt4o.supportsNativeWebSearch).toBeUndefined();
        expect(gpt4o.supportsImageGeneration).toBeUndefined();
        expect(gpt4o.catalogPrice).toBeUndefined();

        const claude = classifyCatalogModel("claude-sonnet-4-20250514", {}, gateway, "openai-compatible");
        expect(claude.supportsVision).toBe(true);
        expect(claude.supportsTools).toBe(true);
        expect(claude.reasoningCapability.status).toBe("supported");
        expect(claude.reasoningCapability.levels).toContain("high");
        expect(claude.supportsNativeWebSearch).toBeUndefined();

        const deepseek = classifyCatalogModel("deepseek-reasoner", {}, gateway, "openai-compatible");
        expect(deepseek.supportsVision).toBe(false);
        expect(deepseek.supportsTools).toBe(true);
        expect(deepseek.reasoningCapability.status).toBe("supported");

        // 显式目录否定与更小上下文必须赢过内置预设
        const restricted = classifyCatalogModel(
            "gpt-4o",
            { supports_vision: false, context_length: 8192 },
            gateway,
            "openai-compatible",
        );
        expect(restricted.supportsVision).toBe(false);
        expect(restricted.contextWindow).toBe(8192);
    });

    test("官方端点自动启用原生联网，非官方网关不盲开", () => {
        const officialOpenAi = classifyCatalogModel(
            "gpt-4o",
            {},
            "https://api.openai.com/v1/models",
            "openai-compatible",
        );
        expect(officialOpenAi.supportsNativeWebSearch).toBe(true);

        const officialGemini = classifyCatalogModel(
            "gemini-2.5-pro",
            {},
            "https://generativelanguage.googleapis.com/v1beta/models",
            "gemini",
        );
        expect(officialGemini.supportsNativeWebSearch).toBe(true);
        expect(officialGemini.reasoningCapability.status).toBe("supported");
    });

    test("Anthropic thinking 与 Gemini thinkingConfig 原生协议编码正确", () => {
        const anthropicParams = buildProviderGenerationParams(
            { reasoningEffort: "high", temperature: 0.7 },
            { status: "supported", levels: ["none", "low", "medium", "high"], source: "preset" },
            { type: "anthropic_thinking" },
        );
        const anthropicReq = nativeRequest(
            "anthropic",
            "https://api.anthropic.com/v1",
            "sk-test",
            {
                model: "claude-sonnet-4-20250514",
                messages: [{ role: "user", content: "hi" }],
                ...anthropicParams,
            },
            false,
        );
        const anthropicBody = anthropicReq.body as Record<string, unknown>;
        expect(anthropicBody.thinking).toEqual({ type: "enabled", budget_tokens: 16384 });
        expect(anthropicBody.max_tokens).toBeGreaterThanOrEqual(16384 + 2048);
        expect(anthropicBody.temperature).toBeUndefined();

        const geminiParams = buildProviderGenerationParams(
            { reasoningEffort: "medium" },
            { status: "supported", levels: ["none", "low", "medium", "high"], source: "preset" },
            { type: "gemini_thinking" },
        );
        const geminiReq = nativeRequest(
            "gemini",
            "https://generativelanguage.googleapis.com/v1beta",
            "gm-test",
            {
                model: "gemini-2.5-pro",
                messages: [{ role: "user", content: "hi" }],
                ...geminiParams,
            },
            false,
        );
        const geminiBody = geminiReq.body as { generationConfig: Record<string, unknown> };
        expect(geminiBody.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 8192 });
    });
});

describe("V03 未知模型、空目录、幂等建档与乱序推荐默认", () => {
    test("目录乱序不影响推荐主力稳定默认模型", () => {
        const endpoint = "https://api.openai.com/v1/models";
        const a = classifyCatalogModel("gpt-4o-mini", {}, endpoint, "openai-compatible");
        const b = classifyCatalogModel("gpt-5.4", {}, endpoint, "openai-compatible");
        const c = classifyCatalogModel("corp-preview-exp", {}, endpoint, "openai-compatible");
        expect(pickRecommendedDefaultModel([a, c, b])?.id).toBe("gpt-5.4");
        expect(pickRecommendedDefaultModel([c, a, b])?.id).toBe("gpt-5.4");
        expect(pickRecommendedDefaultModel([b, a, c])?.id).toBe("gpt-5.4");
    });

    test("空目录拒绝创建空壳；requestKey 幂等防双击；未知私有模型可纯文本尝试", async () => {
        await withAiService({ withProvider: false, mock: { models: [] } }, async ({ service }) => {
            await expect(
                service.providers.createProvider(TEST_USER.id, {
                    name: "Empty",
                    baseUrl: "https://empty.example.com/v1",
                    apiKey: "sk-empty",
                    scope: "user",
                    requestKey: "rk-empty",
                }),
            ).rejects.toMatchObject({ statusCode: 400 });
        });

        await withAiService({ withProvider: false, mock: { models: ["corp-llm-private"] } }, async ({ service }) => {
            const payload = {
                name: "Private",
                baseUrl: "https://priv.example.com/v1",
                apiKey: "sk-priv",
                scope: "user" as const,
                requestKey: "rk-same-1",
            };
            const first = await service.providers.createProvider(TEST_USER.id, payload);
            const second = await service.providers.createProvider(TEST_USER.id, payload);
            expect(second.id).toBe(first.id);
            const target = await service.providers.resolveTargetModel(TEST_USER.id);
            expect(target.model.modelId).toBe("corp-llm-private");
            expect(target.dto.supportsVision).toBe(false);
            expect(target.dto.supportsTools).toBe(false);
            expect(target.dto.capabilityStates?.chat.status).toBe("unverified");
        });
    });
});

describe("V04 图片生成/编辑无默认自动匹配与能力匹配助手", () => {
    test("无 ai_purpose_defaults 时独立自动匹配图片生成与编辑模型", async () => {
        await withAiService(
            {
                mock: {
                    models: [
                        { id: "gen-only", supports_text: false, supports_image_generation: true, supports_image_editing: false, endpoints: ["/images/generations"] },
                        { id: "edit-only", supports_text: false, supports_image_generation: false, supports_image_editing: true, endpoints: ["/images/edits"] },
                    ],
                },
            },
            async ({ service }) => {
                await service.providers.createProvider(TEST_USER.id, {
                    name: "Images",
                    baseUrl: "https://img.example.com/v1",
                    apiKey: "sk-img",
                    scope: "user",
                });
                const gen = await service.providers.resolvePurposeModel(TEST_USER.id, "imageGeneration");
                const edit = await service.providers.resolvePurposeModel(TEST_USER.id, "imageEditing");
                expect(gen.model.modelId).toBe("gen-only");
                expect(edit.model.modelId).toBe("edit-only");
            },
        );
    });

    test("matchModelsForRequirements 同服务商优先匹配，避免暗跨服务商", () => {
        const make = (id: string, providerId: string, modelId: string, vision: boolean, isDefault = false): AiModelDto =>
            ({
                id,
                providerId,
                modelId,
                displayName: modelId,
                enabled: true,
                visibleToUsers: true,
                providerEnabled: true,
                isDefault,
                supportsText: true,
                supportsStreaming: true,
                fields: { chat: { value: true, source: "provider" } },
                supportsVision: vision,
                supportsTools: false,
                supportsReasoning: false,
            }) as AiModelDto;
        const textOnly = make("m1", "p1", "text-a", false, true);
        const sameProviderVision = make("m2", "p1", "vision-a", true);
        const otherProviderVision = make("m3", "p2", "vision-b", true, true);
        const res = matchModelsForRequirements({
            models: [textOnly, sameProviderVision, otherProviderVision],
            currentModel: textOnly,
            required: ["vision"],
        });
        expect(res.compatible).toBe(false);
        expect(res.missing).toEqual(["vision"]);
        expect(res.sameProviderCandidate?.id).toBe("m2");
        expect(res.anyCandidate?.id).toBe("m2");
    });
});

describe("V09 运行时可选参数单次容错与隔离缓存", () => {
    test("ParamCompatCache 按 provider/credential/protocol/model/param 严格隔离", () => {
        const cache = new ParamCompatCache(16, 1000);
        const base = {
            providerId: "p1",
            credentialHash: "k1",
            protocol: "openai-compatible",
            modelId: "gpt-4o",
            param: "reasoning_effort",
        };
        cache.markUnsupported(base, 100);
        expect(cache.isUnsupported(base, 500)).toBe(true);
        expect(cache.isUnsupported({ ...base, credentialHash: "k2" }, 500)).toBe(false);
        expect(cache.isUnsupported({ ...base, modelId: "gpt-4.1" }, 500)).toBe(false);
        expect(cache.isUnsupported(base, 1200)).toBe(false);
    });

    test("detectRejectedOptionalParam 仅命中明确 400/422 的自动可选参数", () => {
        const auto = new Set(["reasoning_effort", "temperature"]);
        expect(detectRejectedOptionalParam(400, "Unsupported parameter: reasoning_effort", auto)).toBe("reasoning_effort");
        expect(detectRejectedOptionalParam(422, "extra_forbidden: temperature", auto)).toBe("temperature");
        expect(detectRejectedOptionalParam(400, "Bad request", auto)).toBeNull();
        expect(detectRejectedOptionalParam(400, "Invalid messages, temperature is supported", auto)).toBeNull();
        expect(detectRejectedOptionalParam(400, "Unknown field: messages, temperature", auto)).toBeNull();
        expect(detectRejectedOptionalParam(400, '{"error":{"param":"messages","message":"Unsupported parameter: temperature"}}', auto)).toBeNull();
        expect(detectRejectedOptionalParam(400, "Unsupported parameter: 'reasoning.effort'", auto)).toBe("reasoning_effort");
        expect(detectRejectedOptionalParam(429, "Unsupported parameter: reasoning_effort", auto)).toBeNull();
        expect(detectRejectedOptionalParam(400, "Unsupported parameter: reasoning_effort", new Set())).toBeNull();
    });

    test.each(["string", "object"])("编排器遇到自动可选参数 400 (%s) 时仅剥离重试一次并写入隔离缓存", async (format) => {
        defaultParamCompatCache.clear();
        const bodies: Record<string, unknown>[] = [];
        await withAiService(
            {
                withProvider: false,
                mock: {
                    models: ["gpt-5.5"],
                    onChat: ({ body }) => {
                        bodies.push(body);
                        if (bodies.length === 1) {
                            const message = "Unsupported parameter: reasoning_effort";
                            return new Response(JSON.stringify({ error: format === "string" ? message : { message } }), {
                                status: 400,
                                headers: { "Content-Type": "application/json" },
                            });
                        }
                        return new Response(
                            'data: {"id":"c1","choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\n' +
                            'data: {"id":"c1","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
                            "data: [DONE]\n\n",
                            { status: 200, headers: { "Content-Type": "text/event-stream" } },
                        );
                    },
                },
            },
            async ({ service }) => {
                await service.providers.createProvider(TEST_USER.id, {
                    name: "Relay",
                    baseUrl: "https://relay.example.com/v1",
                    apiKey: "sk-relay",
                    scope: "user",
                });
                const events = [];
                for await (const evt of service.streamChat(TEST_USER.id, {
                    message: "你好",
                })) {
                    events.push(evt);
                }
                expect(bodies.length).toBe(2);
                expect(bodies[0].reasoning_effort).toBe("medium");
                expect(bodies[1].reasoning_effort).toBeUndefined();
                expect(events.some((e) => e.event === "token" && e.data === "ok")).toBe(true);
            },
        );
    });

    test("另一请求自动降级 Anthropic thinking 后仍可提交原预览", async () => {
        const user = TEST_USER.id;
        const bodies: Record<string, unknown>[] = [];
        await withAiService({
            withProvider: false,
            fetchFn: async (_, init) => {
                bodies.push(JSON.parse(String(init?.body)));
                if (bodies.length === 1)
                    return Response.json({ error: "Unsupported parameter: thinking" }, { status: 400 });
                return sseResponse([
                    'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
                    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
                    'data: {"type":"message_stop"}\n\n',
                ]);
            },
        }, async ({ service }) => {
            const provider = await service.providers.createProvider(user, {
                name: "Relay", protocol: "anthropic", baseUrl: "https://relay.example.com/v1",
                apiKey: "sk-test-relay", requestKey: "add-relay", manualModels: [{ id: "chosen", chat: true }],
            });
            const [model] = await service.providers.listModels(user, provider.id);
            await service.providers.updateModel(user, model.id, {
                reasoningOverride: { enabled: true, levels: ["medium"], defaultLevel: "medium" },
            });
            const request = { message: "预览" };
            const preview = await service.chat.preview(user, request);
            const first = await collectChatStream(service.streamChat(user, { message: "先发送" }));
            expect(first.tokens).toBe("ok");
            const second = await collectChatStream(service.streamChat(user, { ...request, previewId: preview.previewId }));
            expect(second.tokens).toBe("ok");
            expect(bodies.map(body => body.thinking)).toEqual([
                { type: "enabled", budget_tokens: 8192 }, undefined, undefined,
            ]);
        });
    });

    test("原生 Anthropic 与 Gemini 协议允许手动推理档位覆盖", async () => {
        await withAiService(
            {
                withProvider: false,
                mock: { models: ["claude-sonnet-4-20250514"] },
            },
            async ({ service }) => {
                const provider = await service.providers.createProvider(TEST_USER.id, {
                    name: "Anthropic",
                    baseUrl: "https://api.anthropic.com",
                    apiKey: "sk-ant-test",
                    protocol: "anthropic",
                    scope: "user",
                });
                const [model] = await service.providers.listModels(TEST_USER.id, provider.id);
                const updated = await service.providers.updateModel(TEST_USER.id, model.id, {
                    reasoningOverride: {
                        enabled: true,
                        levels: ["low", "high"],
                        defaultLevel: "low",
                    },
                });
                expect(updated.supportsReasoning).toBe(true);
                expect(updated.reasoningEfforts).toEqual(["low", "high"]);
                expect(updated.defaultReasoningEffort).toBe("low");
            },
        );
    });

    test("P0-04: 已知模型未实测时不标记为 verified，未知手动私有模型标记 tentative 并支持最小文本对话", async () => {
        await withAiService(
            {
                withProvider: false,
                mock: {
                    models: ["gpt-4o"],
                    chatText: "minimal-ok",
                },
            },
            async ({ service }) => {
                const known = await service.providers.createProvider(TEST_USER.id, {
                    name: "Official",
                    baseUrl: "https://api.openai.com/v1",
                    apiKey: "sk-known",
                    scope: "user",
                });
                const [knownModel] = await service.providers.listModels(TEST_USER.id, known.id);
                expect(knownModel.capabilityConfidence).toBe("tentative");
                expect(knownModel.capabilityStates?.chat).toMatchObject({ effective: true, status: "unverified" });
            },
        );
        await withAiService(
            {
                withProvider: false,
                mock: {
                    onRequest: (url) =>
                        url.endsWith("/models")
                            ? new Response("Not Found", { status: 404 })
                            : null,
                    chatText: "minimal-ok",
                },
            },
            async ({ service }) => {
                const custom = await service.providers.createProvider(TEST_USER.id, {
                    name: "PrivateCustom",
                    baseUrl: "https://custom-private.example.com/v1",
                    apiKey: "sk-custom",
                    scope: "user",
                    requestKey: "manual-rk-v03",
                    manualModels: [{ id: "my-private-llm-v1", chat: true }],
                });
                const [privateModel] = await service.providers.listModels(TEST_USER.id, custom.id);
                expect(privateModel.capabilityConfidence).toBe("tentative");
                let text = "";
                for await (const evt of service.streamChat(TEST_USER.id, {
                    providerId: custom.id,
                    modelId: "my-private-llm-v1",
                    message: "ping",
                })) {
                    if (evt.event === "token") text += String(evt.data);
                }
                expect(text).toContain("minimal-ok");
            },
        );
    });

    test("V09 负面边界：显式推理档位、二次 400 拒绝与流式已输出后绝不静默降级或盲目重发", async () => {
        defaultParamCompatCache.clear();
        const explicitBodies: Record<string, unknown>[] = [];
        await withAiService(
            {
                withProvider: false,
                mock: {
                    models: ["gpt-5.5"],
                    onChat: ({ body }) => {
                        explicitBodies.push(body);
                        return new Response(JSON.stringify({ error: { message: "Unsupported parameter: reasoning_effort" } }), {
                            status: 400,
                            headers: { "Content-Type": "application/json" },
                        });
                    },
                },
            },
            async ({ service }) => {
                await service.providers.createProvider(TEST_USER.id, {
                    name: "RelayExplicit",
                    baseUrl: "https://relay-explicit.example.com/v1",
                    apiKey: "sk-relay",
                    scope: "user",
                });
                const events = [];
                for await (const evt of service.streamChat(TEST_USER.id, {
                    message: "明确指定档位",
                    reasoningEffort: "high",
                })) {
                    events.push(evt);
                }
                expect(explicitBodies.length).toBe(1);
                expect(events.some((e) => e.event === "error")).toBe(true);
            },
        );

        defaultParamCompatCache.clear();
        const doubleRejectBodies: Record<string, unknown>[] = [];
        await withAiService(
            {
                withProvider: false,
                mock: {
                    models: ["gpt-5.5"],
                    onChat: ({ body }) => {
                        doubleRejectBodies.push(body);
                        return new Response(JSON.stringify({ error: { message: "Unsupported parameter: reasoning_effort" } }), {
                            status: 400,
                            headers: { "Content-Type": "application/json" },
                        });
                    },
                },
            },
            async ({ service }) => {
                await service.providers.createProvider(TEST_USER.id, {
                    name: "RelayDouble",
                    baseUrl: "https://relay-double.example.com/v1",
                    apiKey: "sk-relay",
                    scope: "user",
                });
                const events = [];
                for await (const evt of service.streamChat(TEST_USER.id, {
                    message: "自动档位连续两次被拒",
                })) {
                    events.push(evt);
                }
                // Initial attempt + 1 stripped retry = 2 max, never loops.
                expect(doubleRejectBodies.length).toBe(2);
                expect(events.some((e) => e.event === "error")).toBe(true);
            },
        );
    });

    test("P1/P2 regression: ollama rejects manual reasoning override (400); boolean transport param joins autoOptionalParams", async () => {
        await withAiService(
            {
                withProvider: false,
                mock: {
                    models: ["llama3.2"],
                },
            },
            async ({ service }) => {
                const ollama = await service.providers.createProvider(TEST_USER.id, {
                    name: "LocalOllama",
                    baseUrl: "http://127.0.0.1:11434",
                    protocol: "ollama",
                    authMode: "none",
                    scope: "user",
                    requestKey: "ollama-reg",
                    manualModels: [{ id: "llama3.2", chat: true }],
                });
                const [model] = await service.providers.listModels(TEST_USER.id, ollama.id);
                await expect(
                    service.providers.updateModel(TEST_USER.id, model.id, {
                        reasoningOverride: { enabled: true, levels: ["low", "high"], defaultLevel: "low" },
                    }),
                ).rejects.toMatchObject({ statusCode: 400 });
            },
        );

        defaultParamCompatCache.clear();
        const bodies: Record<string, unknown>[] = [];
        await withAiService(
            {
                withProvider: false,
                mock: {
                    models: ["custom-thinker"],
                    onChat: ({ body }) => {
                        bodies.push(body);
                        if ("enable_thinking" in body) {
                            return new Response(
                                JSON.stringify({ error: { message: "Unknown parameter: enable_thinking" } }),
                                { status: 400, headers: { "Content-Type": "application/json" } },
                            );
                        }
                        return new Response(
                            `data: {"id":"b1","choices":[{"delta":{"content":"ok"},"finish_reason":null}]}\n\n` +
                            `data: {"id":"b1","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n` +
                            "data: [DONE]\n\n",
                            { status: 200, headers: { "Content-Type": "text/event-stream" } },
                        );
                    },
                },
            },
            async ({ service, store }) => {
                const prov = await service.providers.createProvider(TEST_USER.id, {
                    name: "BoolRelay",
                    baseUrl: "https://bool-relay.example.com/v1",
                    apiKey: "sk-bool",
                    scope: "user",
                    requestKey: "bool-reg",
                    manualModels: [{ id: "custom-thinker", chat: true }],
                });
                const [m] = await service.providers.listModels(TEST_USER.id, prov.id);
                await store.nativeTransaction((db) =>
                    db.prepare("UPDATE ai_models SET metadata_json=json_patch(metadata_json, ?) WHERE id=?").run(
                        JSON.stringify({
                            capabilities: {
                                overrides: {
                                    transport: { type: "boolean", parameter: "enable_thinking" },
                                    reasoning: {
                                        enabled: true,
                                        levels: ["none", "low", "high"],
                                        defaultLevel: "low",
                                        transport: { type: "boolean", parameter: "enable_thinking" },
                                    },
                                },
                            },
                        }),
                        m.id,
                    ),
                );
                let out = "";
                for await (const evt of service.streamChat(TEST_USER.id, {
                    providerId: prov.id,
                    modelId: "custom-thinker",
                    message: "hi",
                })) {
                    if (evt.event === "token") out += String(evt.data);
                }
                expect(out).toBe("ok");
                expect(bodies.length).toBe(2);
                expect("enable_thinking" in bodies[0]).toBe(true);
                expect("enable_thinking" in bodies[1]).toBe(false);
            },
        );
    });

    test("GPT review regressions: P1-04/P1-05/P1-12/P1-13/P1-14 & P2-08/P2-09/P2-10", async () => {
        const { resolveKnownModelProfile } = await import("./chat-presets.ts");
        const { classifyCatalogModel, pickRecommendedDefaultModel } = await import("./provider-catalog-rules.ts");
        const { mapReasoningTransport } = await import("../../shared/ai/reasoning.ts");
        const { nativeRequest } = await import("./native-request.ts");
        const { resolveEffectiveOutputLimit } = await import("./chat-plan.ts");

        // P2-09: tight suffixes reject unknown private text-only variants
        expect(resolveKnownModelProfile("claude-sonnet-4-20250514")?.vision).toBe(true);
        expect(resolveKnownModelProfile("claude-sonnet-4-textonly")).toBeUndefined();
        expect(resolveKnownModelProfile("deepseek-chat-custom")).toBeUndefined();

        // P2-10: Gemini none explicitly sends thinkingBudget: 0
        expect(mapReasoningTransport("none", { type: "gemini_thinking" })).toEqual({
            thinkingConfig: { thinkingBudget: 0 },
        });

        // P1-13a: rawMetadata stays unpolluted so gateway contextWindow=8192 wins over preset 200000
        const firstPass = classifyCatalogModel("claude-sonnet-4-20250514", { id: "claude-sonnet-4-20250514" }, "https://relay.example/v1/models");
        expect(firstPass.contextWindow).toBe(200000);
        expect(firstPass.rawMetadata?.contextWindow).toBeUndefined();
        const enriched = classifyCatalogModel(
            "claude-sonnet-4-20250514",
            { ...firstPass.rawMetadata, context_window: 8192 },
            "https://relay.example/v1/models",
        );
        expect(enriched.contextWindow).toBe(8192);

        // A boolean reasoning declaration alone does not advertise effort levels.
        const openRouter = classifyCatalogModel(
            "anthropic/claude-sonnet-4-20250514",
            { id: "anthropic/claude-sonnet-4-20250514", supported_parameters: ["reasoning"] },
            "https://openrouter.ai/api/v1/models",
        );
        expect(openRouter.reasoningCapability.status).toBe("supported");
        expect(openRouter.reasoningCapability.levels).toEqual([]);

        // P2-08: deprecated flag excluded & stable model strictly preferred over preview
        const dep = classifyCatalogModel("gpt-5.4", { id: "gpt-5.4", deprecated: true }, "https://api.openai.com/v1/models");
        expect(dep.deprecated).toBe(true);
        const preview = classifyCatalogModel("gpt-5.4-preview", { id: "gpt-5.4-preview" }, "https://api.openai.com/v1/models");
        const stable = classifyCatalogModel("gpt-4o-mini", { id: "gpt-4o-mini" }, "https://api.openai.com/v1/models");
        expect(pickRecommendedDefaultModel([dep, preview, stable])?.id).toBe("gpt-4o-mini");

        // P1-12: cross-clause rejection or must-remain hint returns null
        const opts = new Set(["temperature"]);
        expect(detectRejectedOptionalParam(400, "Invalid messages; temperature must remain unchanged", opts)).toBeNull();
        expect(detectRejectedOptionalParam(400, "Unsupported parameter: temperature", opts)).toBe("temperature");

        // P1-05: Anthropic thinking budget conflict throws 400 instead of silently inflating explicit limit
        expect(() =>
            resolveEffectiveOutputLimit({
                protocol: "anthropic",
                requestedMaxTokens: 2048,
                defaultReserved: 2048,
                thinkingBudget: 16384,
            }),
        ).toThrow();
        expect(() =>
            nativeRequest(
                "anthropic",
                "https://api.anthropic.com/v1",
                "sk-ant",
                {
                    model: "claude-sonnet-4-20250514",
                    max_tokens: 2048,
                    thinking: { type: "enabled", budget_tokens: 16384 },
                    messages: [{ role: "user", content: "hi" }],
                },
                false,
            ),
        ).toThrow();

        // P1-14: Anthropic thinking & redacted_thinking blocks replayed before tool_use
        const replayed = nativeRequest(
            "anthropic",
            "https://api.anthropic.com/v1",
            "sk-ant",
            {
                model: "claude-sonnet-4-20250514",
                messages: [
                    { role: "user", content: "search" },
                    {
                        role: "assistant",
                        content: "",
                        anthropicContentBlocks: [
                            { type: "thinking", thinking: "plan", signature: "sig-123" },
                            { type: "tool_use", id: "tc1", name: "web_search", input: { query: "hi" } },
                        ],
                        tool_calls: [
                            { id: "tc1", type: "function", function: { name: "web_search", arguments: '{"query":"hi"}' } },
                        ],
                    },
                    { role: "tool", tool_call_id: "tc1", content: '{"ok":true}' },
                ],
            },
            false,
        );
        const assistantContent = (replayed.body as { messages: Array<{ role: string; content: Array<{ type: string; signature?: string }> }> }).messages[1].content;
        expect(assistantContent[0]).toEqual({ type: "thinking", thinking: "plan", signature: "sig-123" });
        expect(assistantContent[1].type).toBe("tool_use");

        // Protocol changes must not leave a stale native transport behind.
        await withAiService(
            {
                withProvider: false,
                mock: { models: ["claude-sonnet-4-20250514"] },
            },
            async ({ service, store }) => {
                const prov = await service.providers.createProvider(TEST_USER.id, {
                    name: "AnthropicCheck",
                    baseUrl: "https://api.anthropic.com/v1",
                    protocol: "anthropic",
                    apiKey: "sk-ant-test",
                    scope: "user",
                    requestKey: "ant-check",
                    manualModels: [{ id: "my-ant-private", chat: true }],
                });
                const [m] = await service.providers.listModels(TEST_USER.id, prov.id);
                expect(m.capabilityConfidence).toBe("tentative");
                await service.providers.updateModel(TEST_USER.id, m.id, {
                    reasoningOverride: { enabled: true, levels: ["low", "high"], defaultLevel: "low" },
                });
                const rawMeta = await store.nativeTransaction((db) =>
                    db.prepare("SELECT metadata_json FROM ai_models WHERE id=?").get(m.id)?.metadata_json,
                );
                const parsed = JSON.parse(String(rawMeta));
                expect(parsed.capabilities?.overrides?.reasoning?.transport).toBeUndefined();
                expect(parsed.capabilities?.overrides?.transport).toBeUndefined();
                expect(resolveReasoningTransportFromMetadata(parsed, prov.protocol)).toEqual({ type: "anthropic_thinking" });
                const updated = await service.providers.updateProvider(TEST_USER.id, prov.id, {
                    baseUrl: "https://generativelanguage.googleapis.com/v1beta", protocol: "gemini", apiKey: "sk-test-gemini",
                });
                parsed.capabilities.overrides.transport = { type: "anthropic_thinking" };
                expect(resolveReasoningTransportFromMetadata(parsed, updated.protocol)).toEqual({ type: "gemini_thinking" });
            },
        );
    });
});
