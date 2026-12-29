import type { AiModelDto, AiProviderDto } from "@shared/ai/types.ts";
import {
    type DiscoveryMode,
    parseModelMetadata,
    type ReasoningCapability,
    type ReasoningEffort,
    type ReasoningOverride,
    resolveEffectiveCapability,
} from "@shared/ai/model-capabilities.ts";

export const DISCOVERY_MODE_ITEMS: { value: DiscoveryMode; label: string }[] = [
    { value: "auto", label: "自动" },
    { value: "openai-compatible", label: "OpenAI 兼容" },
    { value: "cliproxyapi", label: "CLIProxyAPIHome" },
];

export const MODEL_FILTER_THRESHOLD = 5;

export const DEFAULT_REASONING_LEVELS: readonly ReasoningEffort[] = [
    "low",
    "medium",
    "high",
];

export function getCapabilitySourceLabel(source: string | undefined): string {
    switch (source) {
        case "manual":
            return "手动配置";
        case "provider":
            return "自动发现";
        case "preset":
            return "内置预设";
        case "inferred":
            return "名称推断";
        default:
            return "未知";
    }
}

export function getReasoningEffortLabel(effort: ReasoningEffort): string {
    switch (effort) {
        case "none":
            return "关闭";
        case "minimal":
            return "极低";
        case "low":
            return "低";
        case "medium":
            return "中";
        case "high":
            return "高";
        case "xhigh":
            return "极高";
        case "max":
            return "最高";
        case "auto":
            return "自动";
        default:
            return effort;
    }
}

export function describeReasoning(cap: ReasoningCapability): {
    label: string;
    title: string;
} {
    if (cap.status === "supported") {
        const levels =
            cap.levels.length > 0
                ? cap.levels.map(getReasoningEffortLabel).join("/")
                : "支持";
        return {
            label: `推理 ${levels}`,
            title: `${getCapabilitySourceLabel(cap.source)} · 默认 ${
                cap.defaultLevel
                    ? getReasoningEffortLabel(cap.defaultLevel)
                    : "无"
            }`,
        };
    }
    if (cap.status === "unsupported") {
        return { label: "无推理", title: "该模型不支持推理或已手动关闭" };
    }
    return { label: "未识别推理能力", title: "服务商未声明推理支持状态" };
}

export function isModelUsable(model: AiModelDto): boolean {
    return model.enabled && model.visibleToUsers;
}

export function countTotalUsableModels(
    providers: readonly AiProviderDto[],
    models: readonly AiModelDto[],
): number {
    return models.filter((model) => {
        const provider = providers.find((p) => p.id === model.providerId);
        return Boolean(provider?.enabled) && isModelUsable(model);
    }).length;
}

export function filterProviderModels(
    models: readonly AiModelDto[],
    rawFilterText: string,
): AiModelDto[] {
    const filterText = rawFilterText.trim();
    if (!filterText) return [...models];
    const q = filterText.toLowerCase();
    return models.filter(
        (model) =>
            model.displayName.toLowerCase().includes(q) ||
            model.modelId.toLowerCase().includes(q),
    );
}

export function buildModelCapabilitySummary(model: AiModelDto): string {
    return [
        model.supportsVision ? "视觉" : null,
        model.supportsImageGeneration ? "生图" : null,
        model.supportsImageEditing ? "图片编辑" : null,
        model.supportsTools ? "工具" : null,
    ]
        .filter(Boolean)
        .join(" · ");
}

export interface ReasoningConfigDraft {
    enabled: boolean;
    levels: ReasoningEffort[];
    defaultLevel: ReasoningEffort | null;
}

export function resolveInitialReasoningConfig(
    model: Pick<AiModelDto, "metadataJson" | "modelId">,
): ReasoningConfigDraft {
    const metadata = parseModelMetadata(model.metadataJson);
    const override = metadata.capabilities?.overrides?.reasoning;
    const cap = resolveEffectiveCapability(model.metadataJson, model.modelId);
    if (override) {
        const nextLevels: ReasoningEffort[] =
            Array.isArray(override.levels) && override.levels.length > 0
                ? override.levels
                : cap.levels.length > 0
                  ? cap.levels
                  : [...DEFAULT_REASONING_LEVELS];
        const nextDefault =
            override.defaultLevel ?? cap.defaultLevel ?? nextLevels[0] ?? null;
        return {
            enabled: override.enabled,
            levels: nextLevels,
            defaultLevel:
                nextDefault && nextLevels.includes(nextDefault)
                    ? nextDefault
                    : (nextLevels[0] ?? null),
        };
    }

    const nextLevels: ReasoningEffort[] =
        cap.levels.length > 0 ? cap.levels : [...DEFAULT_REASONING_LEVELS];
    const nextDefault = cap.defaultLevel ?? nextLevels[0] ?? null;
    return {
        enabled: cap.status === "supported" && cap.source !== "inferred",
        levels: nextLevels,
        defaultLevel:
            nextDefault && nextLevels.includes(nextDefault)
                ? nextDefault
                : (nextLevels[0] ?? null),
    };
}

export function toggleReasoningLevel(
    currentLevels: readonly ReasoningEffort[],
    currentDefault: ReasoningEffort | null,
    level: ReasoningEffort,
): { levels: ReasoningEffort[]; defaultLevel: ReasoningEffort | null } {
    const updated = currentLevels.includes(level)
        ? currentLevels.filter((l) => l !== level)
        : [...currentLevels, level];
    if (updated.length === 0) {
        return { levels: updated, defaultLevel: null };
    }
    if (!currentDefault || !updated.includes(currentDefault)) {
        return { levels: updated, defaultLevel: updated[0] };
    }
    return { levels: updated, defaultLevel: currentDefault };
}

export function buildReasoningOverride(
    enabled: boolean,
    selectedLevels: readonly ReasoningEffort[],
    defaultLevel: ReasoningEffort | null,
): ReasoningOverride {
    const effectiveDefault =
        enabled && defaultLevel && selectedLevels.includes(defaultLevel)
            ? defaultLevel
            : enabled
              ? selectedLevels[0]
              : undefined;
    return {
        enabled,
        levels: enabled ? [...selectedLevels] : [],
        defaultLevel: effectiveDefault,
    };
}

export function selectBatchToggleCandidates(
    scope: AiProviderDto["scope"],
    targetModels: readonly AiModelDto[],
    enable: boolean,
): AiModelDto[] {
    return targetModels.filter((m) => {
        if (scope === "user") {
            const currentlyOn = m.enabled && m.visibleToUsers;
            return enable ? !currentlyOn : currentlyOn;
        }
        return enable ? !m.enabled : m.enabled;
    });
}
