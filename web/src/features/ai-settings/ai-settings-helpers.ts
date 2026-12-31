import type { AiModelDto, AiProviderDto } from "@shared/ai/types.ts";
import {
    type ReasoningCapability,
    type ReasoningEffort,
    type ReasoningOverride,
    resolveEffectiveCapability,
} from "@shared/ai/model-capabilities.ts";

export const MODEL_FILTER_THRESHOLD = 5;

export function getCapabilitySourceLabel(source: string | undefined): string {
    switch (source) {
        case "manual":
            return "手动配置";
        case "provider":
            return "自动发现";
        case "legacy":
            return "历史连接声明";
        case "modelsDev":
            return "Models.dev";
        case "liteLLM":
            return "LiteLLM";
        case "conflict":
            return "资料冲突";
        case "derived":
            return "间接推断";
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
    const cap = resolveEffectiveCapability(model.metadataJson, model.modelId);
    if (cap.status !== "supported" || cap.source === "inferred")
        return { enabled: false, levels: [], defaultLevel: null };
    return {
        enabled: true,
        levels: cap.levels,
        defaultLevel: cap.defaultLevel && cap.levels.includes(cap.defaultLevel) ? cap.defaultLevel : null,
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
    // Enabling a dial is not a preference for that effort on future requests.
    return { levels: updated, defaultLevel: currentDefault && updated.includes(currentDefault) ? currentDefault : null };
}

export function buildReasoningOverride(
    enabled: boolean,
    selectedLevels: readonly ReasoningEffort[],
    defaultLevel: ReasoningEffort | null,
): ReasoningOverride {
    const effectiveDefault = !enabled ? undefined
        : defaultLevel === null || selectedLevels.includes(defaultLevel) ? defaultLevel : selectedLevels[0];
    return {
        enabled,
        levels: enabled ? [...selectedLevels] : [],
        defaultLevel: effectiveDefault,
    };
}

// A provider refresh can withdraw a model before an earlier PATCH replies.
// Only an explicit default selection may promote a previously unselected row.
export function mergeModel(model: AiModelDto, updated: AiModelDto | undefined) {
    if (!updated || model.updatedAt > updated.updatedAt) return model;
    return updated.isDefault && !model.isDefault ? { ...updated, isDefault: false } : updated;
}

export function applyModelUpdate(models: AiModelDto[], updated: AiModelDto, selectingDefault: boolean) {
    if (!selectingDefault || !updated.isDefault)
        return models.map(model => model.id === updated.id ? mergeModel(model, updated) : model);
    const target = models.find((model) => model.id === updated.id);
    if (!target || target.updatedAt > updated.updatedAt || models.some((model) =>
        model.providerId === updated.providerId && model.isDefault && model.updatedAt > updated.updatedAt
    )) return models;
    return models.map((model) => {
        if (model.id === updated.id) return updated;
        return model.providerId === updated.providerId && model.isDefault
            ? { ...model, isDefault: false }
            : model;
    });
}

export function selectBatchToggleCandidates(
    scope: AiProviderDto["scope"],
    targetModels: readonly AiModelDto[],
    enable: boolean,
): AiModelDto[] {
    return targetModels.filter((m) => {
        if (enable && m.missing) return false;
        if (scope === "user") {
            const currentlyOn = m.enabled && m.visibleToUsers;
            return enable ? !currentlyOn : currentlyOn;
        }
        return enable ? !m.enabled : m.enabled;
    });
}
