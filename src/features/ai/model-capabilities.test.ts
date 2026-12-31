import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyManualOverride,
    applyVisionOverride,
    getTransportSupportedLevels,
    mergeModelMetadata,
    normalizeRawModelCapabilities,
    populateModelDtoCapabilities,
    populateModelDtoCapabilitiesFromMetadata,
    type ReasoningCapability,
    resolveEffectiveCapability,
    resolveVisionOverride,
    validateModelMetadata,
} from "./model-capabilities.ts";

function capMeta(
    reasoning: Record<string, unknown>,
    extra?: {
        overrides?: Record<string, unknown>;
        transport?: Record<string, unknown>;
        discoveryMode?: string;
    },
): string {
    return JSON.stringify({
        ...(extra?.discoveryMode ? { discoveryMode: extra.discoveryMode } : {}),
        capabilities: {
            discovered: {
                reasoning,
                ...(extra?.transport ? { transport: extra.transport } : {}),
            },
            ...(extra?.overrides
                ? { overrides: { reasoning: extra.overrides } }
                : {}),
        },
    });
}

test("ModelCapabilities: only exact catalog evidence upgrades legacy guesses, within transport limits", () => {
    const reasoning = { status: "supported", levels: ["auto", "high"], source: "inferred" };
    const raw = JSON.parse(capMeta(reasoning));
    const transport = { type: "boolean", parameter: "thinking" } as const;
    const resolve = (source: string) => populateModelDtoCapabilitiesFromMetadata(
        validateModelMetadata({ ...raw, fields: { reasoning: { source, value: reasoning, version: "1", updatedAt: 1 } } }),
        "private", transport,
    );
    assertEquals(resolve("unknown").reasoningCapabilitySource, "inferred");
    assertEquals(resolve("modelsDev").reasoningCapabilitySource, "modelsDev");
    assertEquals(resolve("liteLLM").reasoningEfforts, ["high"]);
    assertEquals(resolve("conflict").supportsReasoning, false);
});

test("ModelCapabilities: legacy unsupported reasoning field blocks manual override and presets", () => {
    const metadata = JSON.stringify({
        fields: { reasoning: { source: "legacy", version: "legacy", updatedAt: 0, value: { status: "unsupported", levels: [], source: "provider" } } },
        capabilities: { overrides: { reasoning: { enabled: true, levels: ["high"] } } },
    });
    assertEquals(resolveEffectiveCapability(metadata, "o3").status, "unsupported");
    assertEquals(populateModelDtoCapabilities({ id: "m", modelId: "o3", metadataJson: metadata }).supportsReasoning, false);
});

test("ModelCapabilities: normalizeRawModelCapabilities extracts known fields without inventing levels", () => {
    const cases: Array<[
        raw: Record<string, unknown>,
        id: string,
        status: string,
        levels: string[],
        defaultLevel: string | undefined,
        source: string,
    ]> = [
        [
            {
                id: "custom-reasoner",
                reasoning_efforts: ["low", "medium", "high"],
            },
            "custom-reasoner",
            "supported",
            ["low", "medium", "high"],
            undefined,
            "provider",
        ],
        [
            {
                id: "another-model",
                supported_reasoning_efforts: [
                    "minimal",
                    "low",
                    "medium",
                    "high",
                    "max",
                ],
            },
            "another-model",
            "supported",
            ["minimal", "low", "medium", "high", "max"],
            undefined,
            "provider",
        ],
        [
            {
                id: "cli-model",
                capabilities: {
                    reasoning: {
                        status: "supported",
                        levels: ["low", "high"],
                        defaultLevel: "high",
                    },
                },
            },
            "cli-model",
            "supported",
            ["low", "high"],
            "high",
            "provider",
        ],
        [
            { id: "generic-supported", reasoning: true },
            "generic-supported",
            "supported",
            [],
            undefined,
            "provider",
        ],
        [
            { id: "non-reasoning", reasoning: false },
            "non-reasoning",
            "unsupported",
            [],
            undefined,
            "provider",
        ],
        [
            { id: "standard-chat-model", created: 1234567, owned_by: "openai" },
            "standard-chat-model",
            "unknown",
            [],
            undefined,
            "unknown",
        ],
    ];

    for (const [raw, id, status, levels, defaultLevel, source] of cases) {
        const cap = normalizeRawModelCapabilities(raw, id);
        assertEquals(cap.status, status);
        assertEquals(cap.levels, levels);
        assertEquals(cap.defaultLevel, defaultLevel);
        assertEquals(cap.source, source);
    }
});

test("ModelCapabilities: validateModelMetadata validates nested structures at runtime", () => {
    for (const bad of [null, "string", [1, 2, 3]]) {
        assertEquals(validateModelMetadata(bad), {});
    }
    const v = validateModelMetadata({
        discoveryMode: "invalid-mode",
        capabilities: {
            discovered: {
                reasoning: {
                    status: "invalid-status",
                    levels: ["invalid-level", "low", 123],
                    defaultLevel: "not-in-levels",
                },
            },
            overrides: {
                reasoning: {
                    enabled: "not-a-boolean",
                    levels: "not-an-array",
                },
            },
        },
    });
    assertEquals(v.discoveryMode, undefined);
    assertEquals(v.capabilities?.discovered?.reasoning?.status, "unknown");
    assertEquals(v.capabilities?.discovered?.reasoning?.levels, ["low"]);
    assertEquals(
        v.capabilities?.discovered?.reasoning?.defaultLevel,
        undefined,
    );
    assertEquals(v.capabilities?.overrides, undefined);
});

test("ModelCapabilities: resolveEffectiveCapability priority order", () => {
    const baseDiscovered = {
        status: "supported",
        levels: ["low", "medium"],
        defaultLevel: "medium",
        source: "provider",
    };
    const cases: Array<[
        meta: string | null,
        modelId: string,
        status: string,
        source?: string,
        levels?: string[],
        defaultLevel?: string,
    ]> = [
        [
            capMeta(baseDiscovered, {
                overrides: {
                    enabled: true,
                    levels: ["low", "medium", "high", "xhigh"],
                    defaultLevel: "xhigh",
                },
            }),
            "any-model",
            "supported",
            "manual",
            ["low", "medium", "high", "xhigh"],
            "xhigh",
        ],
        [
            capMeta(baseDiscovered, { overrides: { enabled: false } }),
            "any-model",
            "unsupported",
            "manual",
            [],
        ],
        [
            capMeta({
                status: "supported",
                levels: ["low", "high"],
                defaultLevel: "low",
                source: "provider",
            }),
            "some-model",
            "supported",
            "provider",
            ["low", "high"],
            "low",
        ],
        [null, "o1-mini", "supported", "preset"],
        [null, "o1-2024-12-17", "supported", "inferred"],
        [null, "unknown-custom-model", "unknown", "unknown"],
        [null, "DeepSeek-R1", "unknown"],
    ];

    for (const [meta, modelId, status, source, levels, defaultLevel] of cases) {
        const cap = resolveEffectiveCapability(meta, modelId);
        assertEquals(cap.status, status);
        if (source !== undefined) assertEquals(cap.source, source);
        if (levels !== undefined) assertEquals(cap.levels, levels);
        if (defaultLevel !== undefined) {
            assertEquals(cap.defaultLevel, defaultLevel);
        }
    }
});

test("ModelCapabilities: mergeModelMetadata and applyManualOverride preserve discovered/override state", () => {
    const existing = capMeta(
        { status: "supported", levels: ["low"], source: "provider" },
        {
            overrides: {
                enabled: true,
                levels: ["low", "medium", "high", "xhigh"],
                defaultLevel: "high",
            },
            discoveryMode: "openai-compatible",
        },
    );
    const next: ReasoningCapability = {
        status: "supported",
        levels: ["low", "medium", "high"],
        defaultLevel: "medium",
        source: "provider",
    };

    const merged = JSON.parse(mergeModelMetadata(existing, next));
    assertEquals(merged.capabilities.discovered.reasoning.levels, [
        "low",
        "medium",
        "high",
    ]);
    assertEquals(merged.capabilities.overrides.reasoning.levels, [
        "low",
        "medium",
        "high",
        "xhigh",
    ]);
    assertEquals(merged.capabilities.overrides.reasoning.defaultLevel, "high");
    assertEquals(merged.discoveryMode, "openai-compatible");

    const base = capMeta({
        status: "supported",
        levels: ["low"],
        source: "provider",
    });
    const updated = applyManualOverride(base, {
        enabled: true,
        levels: ["medium", "high"],
        defaultLevel: "medium",
    });
    const parsed = JSON.parse(updated);
    assertEquals(parsed.capabilities.overrides.reasoning.levels, [
        "medium",
        "high",
    ]);
    assertEquals(parsed.capabilities.discovered.reasoning.levels, ["low"]);

    const reverted = JSON.parse(applyManualOverride(updated, null));
    assertEquals(reverted.capabilities.overrides?.reasoning, undefined);
    assertEquals(reverted.capabilities.discovered.reasoning.levels, ["low"]);
});

test("ModelCapabilities: discovery without explicit default preserves Provider defaults", () => {
    for (
        const raw of [
            { reasoning_efforts: ["low", "high"] },
            { reasoning: { levels: ["low", "medium", "high"] } },
            { capabilities: { reasoning: { levels: ["low", "high"] } } },
        ]
    ) {
        const metadataJson = mergeModelMetadata(
            null,
            normalizeRawModelCapabilities(raw, "custom"),
        );
        assertEquals(
            populateModelDtoCapabilities({
                id: "m",
                modelId: "custom",
                metadataJson,
            }).defaultReasoningEffort,
            null,
        );
    }
});

test("ModelCapabilities: provider reasoning without levels offers no effort in preview or chat", () => {
    const modelId = "generic-supported";
    const reasoning = normalizeRawModelCapabilities({ reasoning: true }, modelId);
    const metadata = { capabilities: { discovered: { reasoning } } };
    const transport = { type: "openai_reasoning_effort" } as const;
    assertEquals(getTransportSupportedLevels(transport).includes("high"), true);
    for (const dto of [
        populateModelDtoCapabilitiesFromMetadata(metadata, modelId),
        populateModelDtoCapabilities({ id: "m", modelId, metadataJson: JSON.stringify(metadata) }),
    ]) {
        assertEquals(dto.supportsReasoning, true);
        assertEquals(dto.reasoningEfforts, []);
        assertEquals(dto.defaultReasoningEffort, null);
    }
});

test("ModelCapabilities: populateModelDtoCapabilities filters reasoningEfforts strictly by transport", () => {
    const transportCases: Array<[
        id: string,
        modelId: string,
        meta: string,
        supports: boolean,
        efforts: string[],
        defaultEffort: string | null,
        strict?: boolean,
    ]> = [
        [
            "m-bool",
            "deepseek-r1",
            capMeta(
                {
                    status: "supported",
                    levels: ["none", "low", "high", "auto"],
                    defaultLevel: "high",
                    source: "provider",
                },
                {
                    transport: {
                        type: "boolean",
                        parameter: "enable_thinking",
                    },
                },
            ),
            true,
            ["none", "low", "high"],
            "high",
            false,
        ],
        [
            "m-custom",
            "claude-3-7-sonnet",
            capMeta(
                {
                    status: "supported",
                    levels: ["minimal", "low", "medium", "high"],
                    defaultLevel: "medium",
                    source: "provider",
                },
                {
                    transport: {
                        type: "custom",
                        parameter: "thinking_budget",
                        valueMap: { low: 1024, high: 4096 },
                    },
                },
            ),
            true,
            ["low", "high"],
            null,
        ],
        [
            "m-unsupported",
            "unknown-model",
            capMeta(
                {
                    status: "supported",
                    levels: ["low", "high"],
                    source: "provider",
                },
                { transport: { type: "unsupported" } },
            ),
            false,
            [],
            null,
        ],
    ];

    for (
        const [id, modelId, metadataJson, supports, efforts, def, strict]
            of transportCases
    ) {
        const dto = populateModelDtoCapabilities({ id, modelId, metadataJson });
        assertEquals(dto.supportsReasoning, supports);
        assertEquals(dto.reasoningEfforts, efforts);
        assertEquals(dto.defaultReasoningEffort, def);
        if (strict !== undefined) assertEquals(dto.isReasoningStrict, strict);
    }

    for (
        const [id, modelId, strict] of [
            ["m-o1", "o1", true],
            ["m-o3", "o3-mini", true],
            ["m-4o", "gpt-4o", false],
        ] as const
    ) {
        assertEquals(
            populateModelDtoCapabilities({ id, modelId, metadataJson: null })
                .isReasoningStrict,
            strict,
        );
    }
});

test("ModelCapabilities: applyVisionOverride and resolveVisionOverride preserve sibling overrides", () => {
    assertEquals(resolveVisionOverride(null), null);
    assertEquals(resolveVisionOverride("{}"), null);

    const withReasoning = applyManualOverride(null, {
        enabled: true,
        levels: ["low", "high"],
        defaultLevel: "low",
    });
    const withVisionTrue = applyVisionOverride(withReasoning, true);
    assertEquals(resolveVisionOverride(withVisionTrue), true);
    assertEquals(
        resolveEffectiveCapability(withVisionTrue, "custom-model").status,
        "supported",
    );

    const withVisionFalse = applyVisionOverride(withVisionTrue, false);
    assertEquals(resolveVisionOverride(withVisionFalse), false);

    // Clearing vision override preserves reasoning override
    const cleared = applyVisionOverride(withVisionFalse, null);
    assertEquals(resolveVisionOverride(cleared), null);
    assertEquals(
        resolveEffectiveCapability(cleared, "custom-model").status,
        "supported",
    );

    // Merging newly discovered capabilities preserves manual vision override
    const merged = mergeModelMetadata(withVisionTrue, {
        status: "unsupported",
        levels: [],
        source: "provider",
    });
    assertEquals(resolveVisionOverride(merged), true);
});

test("ModelCapabilities: manual reasoning cannot bypass a connection denial", () => {
    const json = JSON.stringify({ fields: { reasoning: { value: { status: "unsupported" }, source: "legacy", version: "1", updatedAt: 1 } },
        capabilities: { discovered: { reasoning: { status: "unsupported", levels: [], source: "provider" } } } });
    const edited = applyManualOverride(json, { enabled: true, levels: ["high"] });
    assertEquals(resolveEffectiveCapability(edited, "o3").status, "unsupported");
    assertEquals(JSON.parse(edited).capabilities.overrides.reasoning.enabled, true);
});
