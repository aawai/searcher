import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import type { AiGenerationDefaultsDto } from "@shared/contracts.ts";
import { incompatibleToolsForModel } from "@shared/ai/capability.ts";
import type { ReasoningCapability } from "./model-capabilities.ts";
import {
    buildProviderGenerationParams,
    type GenerationConfig,
    mapReasoningTransport,
    normalizeReasoningEffortOnModelSwitch,
    type ReasoningEffort,
    type ReasoningTransport,
    ReasoningValidationError,
    resolveEffectiveGenerationConfig,
    resolveEffectiveReasoningEffort,
    resolveModelSwitchGenerationConfig,
    validateReasoningEffort,
} from "./reasoning.ts";
import type { AiModelDto } from "./types.ts";

const UNSUPPORTED_CAP: ReasoningCapability = {
    status: "unsupported",
    levels: [],
    source: "preset",
};
const UNKNOWN_CAP: ReasoningCapability = {
    status: "unknown",
    levels: [],
    source: "unknown",
};
const SUPPORTED_CAP: ReasoningCapability = {
    status: "supported",
    levels: ["low", "medium", "high"],
    defaultLevel: "medium",
    source: "provider",
};

function makeModelDto(overrides: Partial<AiModelDto>): AiModelDto {
    return {
        id: "m-1",
        providerId: "p-1",
        modelId: "gpt-4o",
        displayName: "GPT-4o",
        enabled: true,
        visibleToUsers: true,
        isDefault: false,
        supportsText: true,
        supportsVision: true,
        supportsTools: true,
        supportsStreaming: true,
        supportsReasoning: false,
        reasoningEfforts: [],
        defaultReasoningEffort: null,
        reasoningCapabilitySource: "preset",
        isReasoningStrict: false,
        updatedAt: 1,
        ...overrides,
    };
}

test("Reasoning: validateReasoningEffort permits undefined/valid levels and rejects unsupported ones", () => {
    for (const cap of [UNSUPPORTED_CAP, UNKNOWN_CAP, SUPPORTED_CAP]) {
        validateReasoningEffort(undefined, cap);
    }

    const err = assertThrows(
        () => validateReasoningEffort("medium", UNSUPPORTED_CAP, "gpt-4o"),
        ReasoningValidationError,
    ) as ReasoningValidationError;
    assertEquals(err.statusCode, 400);

    for (const invalid of ["xhigh", "auto", "none"] as const) {
        assertThrows(
            () => validateReasoningEffort(invalid, SUPPORTED_CAP, "o1-mini"),
            ReasoningValidationError,
        );
    }
    for (const valid of ["low", "medium", "high"] as const) {
        validateReasoningEffort(valid, SUPPORTED_CAP, "o1-mini");
    }
});

test("Reasoning: resolveEffectiveReasoningEffort and model-switch normalization", () => {
    const capNoDefault: ReasoningCapability = {
        status: "supported",
        levels: ["low", "high"],
        source: "provider",
    };
    const resolveCases: Array<[
        ReasoningEffort | undefined,
        ReasoningEffort | undefined,
        ReasoningCapability,
        ReasoningEffort | undefined,
    ]> = [
        ["high", "low", SUPPORTED_CAP, "high"],
        [undefined, "low", SUPPORTED_CAP, "low"],
        [undefined, undefined, SUPPORTED_CAP, "medium"],
        [undefined, undefined, capNoDefault, undefined],
    ];
    for (
        const [explicitEffort, userDefaultEffort, capability, expected]
            of resolveCases
    ) {
        assertEquals(
            resolveEffectiveReasoningEffort({
                explicitEffort,
                userDefaultEffort,
                capability,
            }),
            expected,
        );
    }

    const switchCases: Array<[
        ReasoningEffort,
        ReasoningCapability,
        ReasoningEffort | undefined,
        ReasoningEffort | undefined,
    ]> = [
        ["high", SUPPORTED_CAP, undefined, "high"],
        ["xhigh", SUPPORTED_CAP, "low", "low"],
        ["xhigh", SUPPORTED_CAP, "max" as ReasoningEffort, "medium"],
        ["high", UNSUPPORTED_CAP, undefined, undefined],
    ];
    for (const [effort, cap, userDefault, expected] of switchCases) {
        assertEquals(
            normalizeReasoningEffortOnModelSwitch(effort, cap, userDefault),
            expected,
        );
    }
});

test("Reasoning: mapReasoningTransport maps exactly and rejects unmappable values", () => {
    const extendedCap: ReasoningCapability = {
        status: "supported",
        levels: ["minimal", "low", "medium", "high", "xhigh", "max"],
        source: "provider",
    };
    const custom: ReasoningTransport = {
        type: "custom",
        parameter: "thinking_budget",
        valueMap: { low: 1024, medium: 4096, high: 8192 },
    };

    const mappedCases: Array<[
        ReasoningEffort,
        ReasoningTransport,
        ReasoningCapability,
        Record<string, unknown>,
    ]> = [
        ["medium", { type: "openai_reasoning_effort" }, extendedCap, {
            reasoning_effort: "medium",
        }],
        ["minimal", { type: "openai_reasoning_effort" }, extendedCap, {
            reasoning_effort: "minimal",
        }],
        ["xhigh", { type: "openai_reasoning_effort" }, extendedCap, {
            reasoning_effort: "xhigh",
        }],
        [
            "high",
            { type: "boolean", parameter: "enable_thinking" },
            extendedCap,
            { enable_thinking: true },
        ],
        [
            "none",
            { type: "boolean", parameter: "enable_thinking" },
            {
                status: "supported",
                levels: ["none", "high"],
                source: "provider",
            },
            { enable_thinking: false },
        ],
        ["medium", custom, SUPPORTED_CAP, { thinking_budget: 4096 }],
    ];
    for (const [level, transport, cap, expected] of mappedCases) {
        assertEquals(mapReasoningTransport(level, transport, cap), expected);
    }

    assertThrows(
        () =>
            mapReasoningTransport(
                "auto",
                { type: "boolean", parameter: "thinking" },
                extendedCap,
            ),
        ReasoningValidationError,
    );
    assertThrows(
        () =>
            mapReasoningTransport("xhigh", custom, {
                status: "supported",
                levels: ["xhigh"],
                source: "provider",
            }),
        ReasoningValidationError,
    );
});

test("Reasoning: buildProviderGenerationParams validates and rejects incompatible sampling", () => {
    const config: GenerationConfig = {
        reasoningEffort: "high",
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 2000,
    };
    const openaiTransport: ReasoningTransport = {
        type: "openai_reasoning_effort",
    };

    assertEquals(
        buildProviderGenerationParams(config, SUPPORTED_CAP, openaiTransport),
        {
            reasoning_effort: "high",
            max_tokens: 2000,
            temperature: 0.7,
            top_p: 0.9,
        },
    );
    assertThrows(
        () =>
            buildProviderGenerationParams(
                config,
                SUPPORTED_CAP,
                openaiTransport,
                { isReasoningStrict: true },
            ),
        ReasoningValidationError,
    );
    assertEquals(
        buildProviderGenerationParams(
            { reasoningEffort: "high", maxTokens: 1000 },
            SUPPORTED_CAP,
            openaiTransport,
            { isReasoningStrict: true },
        ),
        { reasoning_effort: "high", max_completion_tokens: 1000 },
    );
    for (const modelId of ["openai/o4-mini", "gpt-5.1"]) {
        assertEquals(
            buildProviderGenerationParams(
                { maxTokens: 512 }, SUPPORTED_CAP, openaiTransport, { modelId },
            ),
            { max_completion_tokens: 512 },
        );
    }
    assertEquals(
        buildProviderGenerationParams(
            { maxTokens: 512 }, SUPPORTED_CAP, openaiTransport, { modelId: "gpt-4o" },
        ),
        { max_tokens: 512 },
    );

    for (
        const invalid of [{ temperature: 2.5 }, { topP: -0.1 }, {
            maxTokens: -5,
        }]
    ) {
        assertThrows(
            () => buildProviderGenerationParams(invalid, SUPPORTED_CAP),
            ReasoningValidationError,
        );
    }
});

test("Reasoning: resolveEffectiveGenerationConfig follows strict precedence hierarchy", () => {
    const cap: ReasoningCapability = { ...SUPPORTED_CAP, source: "preset" };
    const userDefaults: AiGenerationDefaultsDto = {
        default: {
            temperature: 0.8,
            topP: 0.95,
            maxTokens: 2000,
            reasoningEffort: "low",
        },
        models: {
            "gpt-4o": { temperature: 0.5, maxTokens: 1500 },
            "o1": { reasoningEffort: "high", maxTokens: 4000 },
        },
    };

    const cases: Array<[
        GenerationConfig,
        string,
        boolean | undefined,
        GenerationConfig,
    ]> = [
        [
            {
                temperature: 0.2,
                topP: 0.3,
                maxTokens: 500,
                reasoningEffort: "high",
            },
            "gpt-4o",
            undefined,
            {
                temperature: 0.2,
                topP: 0.3,
                maxTokens: 500,
                reasoningEffort: "high",
            },
        ],
        [{}, "gpt-4o", undefined, {
            temperature: 0.5,
            topP: 0.95,
            maxTokens: 1500,
            reasoningEffort: "low",
        }],
        [{}, "other-model", undefined, {
            temperature: 0.8,
            topP: 0.95,
            maxTokens: 2000,
            reasoningEffort: "low",
        }],
        [{}, "o1", true, {
            temperature: undefined,
            topP: undefined,
            maxTokens: 4000,
            reasoningEffort: "high",
        }],
    ];

    for (const [requestConfig, modelId, isReasoningStrict, expected] of cases) {
        const resolved = resolveEffectiveGenerationConfig({
            requestConfig,
            userDefaults,
            modelId,
            capability: cap,
            isReasoningStrict,
        });
        assertEquals(resolved.temperature, expected.temperature);
        assertEquals(resolved.topP, expected.topP);
        assertEquals(resolved.maxTokens, expected.maxTokens);
        assertEquals(resolved.reasoningEffort, expected.reasoningEffort);
    }

    for (const requestConfig of [{ temperature: 0.7 }, { topP: 0.5 }]) {
        assertThrows(
            () =>
                resolveEffectiveGenerationConfig({
                    requestConfig,
                    userDefaults,
                    modelId: "o1",
                    capability: cap,
                    isReasoningStrict: true,
                }),
            ReasoningValidationError,
        );
    }
});

test("Reasoning: resolveModelSwitchGenerationConfig resolves config cleanly on model switch", () => {
    const userDefaults: AiGenerationDefaultsDto = {
        default: {
            temperature: 0.7,
            topP: 0.9,
            maxTokens: 2048,
            reasoningEffort: "medium",
        },
        models: { "o1": { reasoningEffort: "high", maxTokens: 4096 } },
    };
    const standardModel = makeModelDto({
        id: "m-std",
        modelId: "gpt-4o",
        displayName: "GPT-4o",
        isDefault: true,
    });
    const strictModel = makeModelDto({
        id: "m-strict",
        modelId: "o1",
        displayName: "o1",
        supportsVision: false,
        supportsTools: false,
        supportsReasoning: true,
        reasoningEfforts: ["low", "medium", "high"],
        defaultReasoningEffort: "medium",
        isReasoningStrict: true,
    });

    const toStandard = resolveModelSwitchGenerationConfig({
        currentConfig: undefined,
        targetModel: standardModel,
        userDefaults,
    });
    assertEquals(toStandard, {
        temperature: 0.7,
        topP: 0.9,
        maxTokens: 2048,
        reasoningEffort: undefined,
    });

    const toStrict = resolveModelSwitchGenerationConfig({
        currentConfig: toStandard,
        targetModel: strictModel,
        userDefaults,
    });
    assertEquals(toStrict, { maxTokens: 4096, reasoningEffort: "high" });
    assertEquals([toStrict.temperature, toStrict.topP], [undefined, undefined]);

    for (
        const [effort, expected] of [
            ["low", "low"],
            ["xhigh", "high"],
        ] as const
    ) {
        assertEquals(
            resolveModelSwitchGenerationConfig({
                currentConfig: { reasoningEffort: effort },
                targetModel: strictModel,
                userDefaults,
            }).reasoningEffort,
            expected,
        );
    }
});

test("Reasoning: resolveModelSwitchGenerationConfig drops reasoningEffort when effective capability is false", () => {
    const failedReasoningModel = makeModelDto({
        id: "m-ds",
        modelId: "deepseek-v4.1-flash",
        displayName: "DeepSeek-V4.1-Flash",
        supportsReasoning: true,
        reasoningEfforts: ["low", "high"],
        defaultReasoningEffort: "high",
        capabilityStates: {
            chat: { declared: true, effective: true, automatic: true, status: "passed" },
            reasoning: { declared: true, effective: false, automatic: false, status: "failed" },
            vision: { declared: false, effective: false, automatic: false, status: "unverified" },
            tools: { declared: true, effective: true, automatic: true, status: "unverified" },
            nativeWebSearch: { declared: false, effective: false, automatic: false, status: "unverified" },
            imageGeneration: { declared: false, effective: false, automatic: false, status: "unverified" },
            imageEditing: { declared: false, effective: false, automatic: false, status: "unverified" },
        },
    });
    const resolved = resolveModelSwitchGenerationConfig({
        currentConfig: { reasoningEffort: "high", temperature: 0.3 },
        targetModel: failedReasoningModel,
        userDefaults: {
            default: { reasoningEffort: "low", temperature: 0.7 },
            models: { "deepseek-v4.1-flash": { reasoningEffort: "high" } },
        },
    });
    assertEquals(resolved.reasoningEffort, undefined);
    assertEquals(resolved.temperature, 0.3);
});

test("incompatibleToolsForModel matches DeepSeek, no-tools, external search, and Gemini conflict rules", () => {
    const deepseek = makeModelDto({
        id: "m-ds",
        modelId: "deepseek-v4.1-flash",
        supportsTools: true,
        nativeWebSearchMode: "disabled",
    });
    assertEquals(
        incompatibleToolsForModel({
            model: deepseek,
            tools: { documents: true, apps: true, webSearch: true },
            externalWebSearch: false,
        }),
        ["webSearch"],
    );
    assertEquals(
        incompatibleToolsForModel({
            model: deepseek,
            tools: { documents: true, webSearch: true },
            externalWebSearch: true,
        }),
        [],
    );

    const plainText = makeModelDto({
        id: "m-plain",
        modelId: "plain-chat",
        supportsTools: false,
        nativeWebSearchMode: "disabled",
    });
    assertEquals(
        incompatibleToolsForModel({
            model: plainText,
            tools: { documents: true, apps: true, images: true, webSearch: true },
            externalWebSearch: true,
        }),
        ["documents", "apps", "images"],
    );
    assertEquals(
        incompatibleToolsForModel({
            model: plainText,
            tools: { documents: true, apps: true, images: true, webSearch: true },
            externalWebSearch: false,
        }),
        ["documents", "apps", "images", "webSearch"],
    );
    assertEquals(
        incompatibleToolsForModel({
            model: plainText,
            tools: { documents: true, apps: true, webSearch: true },
            externalWebSearch: false,
            eligibleKeys: ["webSearch"],
        }),
        ["webSearch"],
    );

    const gemini = makeModelDto({
        id: "m-gem",
        modelId: "gemini-2.5-pro",
        supportsTools: true,
        nativeWebSearchMode: "gemini_native",
    });
    assertEquals(
        incompatibleToolsForModel({
            model: gemini,
            tools: { documents: true, webSearch: true },
            externalWebSearch: false,
        }),
        ["webSearch"],
    );
    // When only function tools are eligible (webSearch is explicit), drop all remaining function tools.
    assertEquals(
        incompatibleToolsForModel({
            model: gemini,
            tools: { documents: true, apps: true, webSearch: true },
            externalWebSearch: false,
            eligibleKeys: ["documents", "apps"],
        }),
        ["documents", "apps"],
    );
    // When one function tool is explicit, do not partially drop the other inherited function tool.
    assertEquals(
        incompatibleToolsForModel({
            model: gemini,
            tools: { documents: true, apps: true, webSearch: true },
            externalWebSearch: false,
            eligibleKeys: ["documents"],
        }),
        [],
    );
    assertEquals(
        incompatibleToolsForModel({
            model: gemini,
            tools: { documents: true, webSearch: true },
            externalWebSearch: true,
        }),
        [],
    );
});
