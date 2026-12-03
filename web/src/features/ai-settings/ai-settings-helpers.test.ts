import { assertEquals } from "@std/assert";
import type {
    AiModelDto,
    AiProviderDto,
} from "../../../../src/features/ai/types.ts";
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

function makeProvider(
    id: string,
    overrides: Partial<AiProviderDto> = {},
): AiProviderDto {
    return {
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
    };
}

function makeModel(
    id: string,
    overrides: Partial<AiModelDto> = {},
): AiModelDto {
    return {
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
    };
}

Deno.test("getCapabilitySourceLabel & getReasoningEffortLabel map known values", () => {
    assertEquals(getCapabilitySourceLabel("manual"), "手动配置");
    assertEquals(getCapabilitySourceLabel("provider"), "服务商自动发现");
    assertEquals(getCapabilitySourceLabel("preset"), "内置预设");
    assertEquals(getCapabilitySourceLabel("inferred"), "名称推断");
    assertEquals(getCapabilitySourceLabel(undefined), "未知");
    assertEquals(getReasoningEffortLabel("none"), "关闭");
    assertEquals(getReasoningEffortLabel("minimal"), "极低");
    assertEquals(getReasoningEffortLabel("low"), "低");
    assertEquals(getReasoningEffortLabel("medium"), "中");
    assertEquals(getReasoningEffortLabel("high"), "高");
    assertEquals(getReasoningEffortLabel("xhigh"), "极高");
    assertEquals(getReasoningEffortLabel("max"), "最高");
    assertEquals(getReasoningEffortLabel("auto"), "自动");
});

Deno.test("describeReasoning formats supported, unsupported, and unknown states", () => {
    assertEquals(
        describeReasoning({
            status: "supported",
            levels: ["low", "high"],
            defaultLevel: "high",
            source: "manual",
        }),
        {
            label: "推理：低/高（手动）",
            title: "来源：手动配置，默认强度：高",
        },
    );
    assertEquals(
        describeReasoning({
            status: "supported",
            levels: [],
            defaultLevel: undefined,
            source: "provider",
        }),
        {
            label: "推理：支持",
            title: "来源：服务商自动发现，默认强度：无",
        },
    );
    assertEquals(
        describeReasoning({
            status: "unsupported",
            levels: [],
            defaultLevel: undefined,
            source: "preset",
        }),
        {
            label: "无推理",
            title: "该模型不支持推理或已手动关闭",
        },
    );
    assertEquals(
        describeReasoning({
            status: "unknown",
            levels: [],
            defaultLevel: undefined,
            source: "unknown",
        }),
        {
            label: "未识别推理能力",
            title: "服务商未声明推理支持状态",
        },
    );
});

Deno.test("isModelUsable & countTotalUsableModels respect provider enabled state", () => {
    const providers = [
        makeProvider("p1", { enabled: true }),
        makeProvider("p2", { enabled: false }),
    ];
    const models = [
        makeModel("m1", {
            providerId: "p1",
            enabled: true,
            visibleToUsers: true,
        }),
        makeModel("m2", {
            providerId: "p1",
            enabled: true,
            visibleToUsers: false,
        }),
        makeModel("m3", {
            providerId: "p2",
            enabled: true,
            visibleToUsers: true,
        }),
    ];
    assertEquals(isModelUsable(models[0]), true);
    assertEquals(isModelUsable(models[1]), false);
    assertEquals(countTotalUsableModels(providers, models), 1);
});

Deno.test("filterProviderModels matches displayName and modelId case-insensitively", () => {
    const models = [
        makeModel("gpt-4o", { displayName: "GPT-4 Omni" }),
        makeModel("claude-3-7", { displayName: "Claude Sonnet" }),
    ];
    assertEquals(filterProviderModels(models, "   ").length, 2);
    assertEquals(
        filterProviderModels(models, "OMNI").map((m) => m.id),
        ["gpt-4o"],
    );
    assertEquals(
        filterProviderModels(models, "3-7").map((m) => m.id),
        ["claude-3-7"],
    );
});

Deno.test("buildModelCapabilitySummary joins enabled capabilities", () => {
    const full = makeModel("m1", {
        supportsText: true,
        supportsVision: true,
        supportsTools: true,
        supportsStreaming: true,
    });
    assertEquals(
        buildModelCapabilitySummary(full),
        "文本 · 视觉 · 工具 · 流式",
    );

    const textOnly = makeModel("m2", {
        supportsText: true,
        supportsVision: false,
        supportsTools: false,
        supportsStreaming: false,
    });
    assertEquals(buildModelCapabilitySummary(textOnly), "文本");
});

Deno.test("resolveInitialReasoningConfig handles manual override and fallback", () => {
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

    const plain = makeModel("plain-custom-model", { metadataJson: null });
    assertEquals(resolveInitialReasoningConfig(plain), {
        enabled: false,
        levels: ["low", "medium", "high"],
        defaultLevel: "low",
    });
});

Deno.test("toggleReasoningLevel maintains valid defaultLevel", () => {
    assertEquals(toggleReasoningLevel(["low", "medium"], "low", "low"), {
        levels: ["medium"],
        defaultLevel: "medium",
    });
    assertEquals(toggleReasoningLevel(["medium"], "medium", "medium"), {
        levels: [],
        defaultLevel: null,
    });
    assertEquals(toggleReasoningLevel([], null, "high"), {
        levels: ["high"],
        defaultLevel: "high",
    });
    assertEquals(toggleReasoningLevel(["low"], "low", "high"), {
        levels: ["low", "high"],
        defaultLevel: "low",
    });
});

Deno.test("buildReasoningOverride constructs enabled and disabled payloads", () => {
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

Deno.test("selectBatchToggleCandidates distinguishes user vs system scope", () => {
    const models = [
        makeModel("both-on", { enabled: true, visibleToUsers: true }),
        makeModel("admin-only", { enabled: true, visibleToUsers: false }),
        makeModel("both-off", { enabled: false, visibleToUsers: false }),
    ];
    assertEquals(
        selectBatchToggleCandidates("user", models, true).map((m) => m.id),
        ["admin-only", "both-off"],
    );
    assertEquals(
        selectBatchToggleCandidates("user", models, false).map((m) => m.id),
        ["both-on"],
    );
    assertEquals(
        selectBatchToggleCandidates("system", models, true).map((m) => m.id),
        ["both-off"],
    );
    assertEquals(
        selectBatchToggleCandidates("system", models, false).map((m) => m.id),
        ["both-on", "admin-only"],
    );
});
