import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { AiModelDto, AiProviderDto } from "@shared/ai/types.ts";
import {
    buildModelCapabilitySummary,
    buildReasoningOverride,
    countTotalUsableModels,
    describeReasoning,
    filterProviderModels,
    getCapabilitySourceLabel,
    getReasoningEffortLabel,
    isModelUsable,
    resolveInitialReasoningConfig,
    selectBatchToggleCandidates,
    toggleReasoningLevel,
} from "./ai-settings-helpers.ts";

const makeProvider = (
    id: string,
    overrides: Partial<AiProviderDto> = {},
): AiProviderDto => ({
    id,
    ownerUserId: "user-1",
    scope: "user",
    name: `Provider ${id}`,
    baseUrl: "https://api.example.com/v1",
    apiKeyMasked: "sk-***1234",
    discoveryMode: "auto",
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
});

const makeModel = (
    id: string,
    overrides: Partial<AiModelDto> = {},
): AiModelDto => ({
    id,
    providerId: "prov-1",
    modelId: id,
    displayName: id,
    enabled: true,
    visibleToUsers: true,
    isDefault: false,
    providerEnabled: true,
    supportsText: true,
    supportsVision: false,
    supportsTools: true,
    supportsStreaming: true,
    supportsReasoning: false,
    reasoningEfforts: [],
    defaultReasoningEffort: null,
    reasoningCapabilitySource: "unknown",
    metadataJson: null,
    updatedAt: 0,
    ...overrides,
});

test("capability source, reasoning effort labels, and describeReasoning", () => {
    for (const [source, label] of [
        ["manual", "手动配置"],
        ["provider", "自动发现"],
        ["legacy", "历史连接声明"],
        ["modelsDev", "Models.dev"],
        ["liteLLM", "LiteLLM"],
        ["conflict", "资料冲突"],
        ["derived", "间接推断"],
        ["preset", "内置预设"],
        ["inferred", "名称推断"],
        [undefined, "未知"],
    ] as const)
        assertEquals(getCapabilitySourceLabel(source), label);

    for (const [effort, label] of [
        ["none", "关闭"],
        ["minimal", "极低"],
        ["low", "低"],
        ["medium", "中"],
        ["high", "高"],
        ["xhigh", "极高"],
        ["max", "最高"],
        ["auto", "自动"],
    ] as const)
        assertEquals(getReasoningEffortLabel(effort), label);

    const expectDesc = (
        input: Parameters<typeof describeReasoning>[0],
        label: string,
        title: string,
    ) => assertEquals(describeReasoning(input), { label, title });

    expectDesc(
        {
            status: "supported",
            levels: ["low", "high"],
            defaultLevel: "high",
            source: "manual",
        },
        "推理 低/高",
        "手动配置 · 默认 高",
    );
    expectDesc(
        {
            status: "supported",
            levels: [],
            defaultLevel: undefined,
            source: "provider",
        },
        "推理 支持",
        "自动发现 · 默认 无",
    );
    expectDesc(
        {
            status: "unsupported",
            levels: [],
            defaultLevel: undefined,
            source: "preset",
        },
        "无推理",
        "该模型不支持推理或已手动关闭",
    );
    expectDesc(
        {
            status: "unknown",
            levels: [],
            defaultLevel: undefined,
            source: "unknown",
        },
        "未识别推理能力",
        "服务商未声明推理支持状态",
    );
});

test("model usability, filtering, capability summary, and batch toggle candidates", () => {
    const providers = [
        makeProvider("p1", { enabled: true }),
        makeProvider("p2", { enabled: false }),
    ];
    const usableModels = [
        makeModel("m1", { providerId: "p1", visibleToUsers: true }),
        makeModel("m2", { providerId: "p1", visibleToUsers: false }),
        makeModel("m3", { providerId: "p2", visibleToUsers: true }),
    ];
    assertEquals(isModelUsable(usableModels[0]), true);
    assertEquals(isModelUsable(usableModels[1]), false);
    assertEquals(countTotalUsableModels(providers, usableModels), 1);

    const searchModels = [
        makeModel("gpt-4o", { displayName: "GPT-4 Omni" }),
        makeModel("claude-3-7", { displayName: "Claude Sonnet" }),
    ];
    assertEquals(filterProviderModels(searchModels, "   ").length, 2);
    assertEquals(
        filterProviderModels(searchModels, "OMNI").map((m) => m.id),
        ["gpt-4o"],
    );
    assertEquals(
        filterProviderModels(searchModels, "3-7").map((m) => m.id),
        ["claude-3-7"],
    );

    assertEquals(
        buildModelCapabilitySummary(makeModel("m1", { supportsVision: true })),
        "视觉 · 工具",
    );
    assertEquals(
        buildModelCapabilitySummary(
            makeModel("m2", { supportsTools: false, supportsStreaming: false }),
        ),
        "",
    );

    assertEquals(
        buildModelCapabilitySummary(
            makeModel("edit-only", {
                supportsTools: false,
                supportsImageEditing: true,
            }),
        ),
        "图片编辑",
    );
    assertEquals(
        buildModelCapabilitySummary(
            makeModel("generation-only", {
                supportsTools: false,
                supportsImageGeneration: true,
            }),
        ),
        "生图",
    );
    assertEquals(
        resolveInitialReasoningConfig(makeModel("o1-2024-12-17")).enabled,
        false,
    );
    const batchModels = [
        makeModel("both-on", { enabled: true, visibleToUsers: true }),
        makeModel("admin-only", { enabled: true, visibleToUsers: false }),
        makeModel("both-off", { enabled: false, visibleToUsers: false }),
    ];
    const ids = (scope: "user" | "system", target: boolean) =>
        selectBatchToggleCandidates(scope, batchModels, target).map(
            (m) => m.id,
        );
    assertEquals(ids("user", true), ["admin-only", "both-off"]);
    assertEquals(ids("user", false), ["both-on"]);
    assertEquals(ids("system", true), ["both-off"]);
    assertEquals(ids("system", false), ["both-on", "admin-only"]);
});

test("reasoning config resolution, level toggling, and override payload construction", () => {
    const overridden = makeModel("gpt-4o", {
        metadataJson: JSON.stringify({
            capabilities: {
                overrides: {
                    reasoning: {
                        enabled: true,
                        levels: ["low", "high"],
                        defaultLevel: "high",
                    },
                },
            },
        }),
    });
    assertEquals(resolveInitialReasoningConfig(overridden), {
        enabled: true,
        levels: ["low", "high"],
        defaultLevel: "high",
    });
    assertEquals(
        resolveInitialReasoningConfig(makeModel("plain-custom-model")),
        {
            enabled: false,
            levels: [],
            defaultLevel: null,
        },
    );

    assertEquals(resolveInitialReasoningConfig(makeModel("no-dials", { metadataJson: JSON.stringify({
        capabilities: { discovered: { reasoning: { status: "supported", levels: [], source: "provider" } } },
    }) })), { enabled: true, levels: [], defaultLevel: null });

    const expectToggle = (
        levels: Parameters<typeof toggleReasoningLevel>[0],
        def: Parameters<typeof toggleReasoningLevel>[1],
        toggle: Parameters<typeof toggleReasoningLevel>[2],
        expLevels: Parameters<typeof toggleReasoningLevel>[0],
        expDef: Parameters<typeof toggleReasoningLevel>[1],
    ) =>
        assertEquals(toggleReasoningLevel(levels, def, toggle), {
            levels: expLevels,
            defaultLevel: expDef,
        });
    expectToggle(["low", "medium"], "low", "low", ["medium"], null);
    expectToggle(["medium"], "medium", "medium", [], null);
    expectToggle([], null, "high", ["high"], null);
    expectToggle(["low", "medium"], null, "medium", ["low"], null);
    expectToggle(["low"], "low", "high", ["low", "high"], "low");

    assertEquals(buildReasoningOverride(true, ["low", "high"], null), {
        enabled: true,
        levels: ["low", "high"],
        defaultLevel: null,
    });
    assertEquals(buildReasoningOverride(true, ["low", "high"], "high"), {
        enabled: true,
        levels: ["low", "high"],
        defaultLevel: "high",
    });
    assertEquals(buildReasoningOverride(true, ["low", "high"], "medium"), {
        enabled: true,
        levels: ["low", "high"],
        defaultLevel: "low",
    });
    assertEquals(buildReasoningOverride(false, ["low", "high"], "high"), {
        enabled: false,
        levels: [],
        defaultLevel: undefined,
    });
});
