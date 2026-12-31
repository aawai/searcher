/**
 * Reasoning canonical levels, validation, effective effort resolution,
 * transport mapping, and generation parameters synthesis.
 */

import { effectiveCapability } from "./capability.ts";
import {
    CANONICAL_REASONING_EFFORTS,
    getTransportSupportedLevels,
    isStrictReasoningModel,
    outputTokenLimit,
    type ReasoningCapability,
    type ReasoningEffort,
    type ReasoningTransport,
    resolveReasoningTransport,
} from "./model-capabilities.ts";
import type {
    AiGenerationDefaultsDto,
    UserGenerationConfig,
} from "@shared/contracts.ts";
import type { AiModelDto } from "./types.ts";

export {
    CANONICAL_REASONING_EFFORTS,
    getTransportSupportedLevels,
    isStrictReasoningModel,
    type ReasoningEffort,
    type ReasoningTransport,
    resolveReasoningTransport,
};

export interface GenerationConfig {
    reasoningEffort?: ReasoningEffort;
    temperature?: number;
    topP?: number;
    maxTokens?: number;
}

export class ReasoningValidationError extends Error {
    readonly statusCode: number = 400;

    constructor(message: string) {
        super(message);
        this.name = "ReasoningValidationError";
    }
}

/**
 * Validate that an explicitly provided reasoning effort matches the model's effective capability.
 * Throws ReasoningValidationError (HTTP 400) if invalid.
 */
export function validateReasoningEffort(
    effort: ReasoningEffort | undefined,
    capability: ReasoningCapability,
    modelId?: string,
): void {
    if (effort === undefined) return;

    if (capability.status === "unsupported") {
        throw new ReasoningValidationError(
            `模型 ${modelId ? `"${modelId}" ` : ""}不支持推理强度设置`,
        );
    }

    if (capability.status === "unknown" && capability.levels.length === 0) {
        throw new ReasoningValidationError(
            `模型${modelId ? `“${modelId}”` : ""}未配置可用的推理强度`,
        );
    }

    if (!capability.levels.includes(effort)) {
        const supported = capability.levels.length > 0
            ? capability.levels.join("、")
            : "无";
        throw new ReasoningValidationError(
            `当前模型不支持该推理强度（支持：${supported}）`,
        );
    }
}

function findSupportedEffort(
    candidates: readonly (ReasoningEffort | undefined)[],
    supportedLevels: readonly ReasoningEffort[],
): ReasoningEffort | undefined {
    return candidates.find((effort) =>
        effort !== undefined && supportedLevels.includes(effort)
    );
}

function assertStrictReasoningSampling(config: {
    temperature?: number;
    topP?: number;
}): void {
    if (config.temperature !== undefined) {
        throw new ReasoningValidationError("当前模型不支持自定义温度参数");
    }
    if (config.topP !== undefined) {
        throw new ReasoningValidationError(
            "当前模型不支持自定义采样阈值（Top-P）",
        );
    }
}

/**
 * Resolve effective reasoning effort for a generation request following priority order:
 * 1. Explicit request effort
 * 2. User's saved default for model
 * 3. User's saved global default
 * 4. Model defaultLevel
 * 5. undefined
 */
export function resolveEffectiveReasoningEffort(params: {
    explicitEffort?: ReasoningEffort;
    userDefaultEffort?: ReasoningEffort;
    globalDefaultEffort?: ReasoningEffort;
    capability: ReasoningCapability;
    transport?: ReasoningTransport;
    modelId?: string;
}): ReasoningEffort | undefined {
    const {
        explicitEffort,
        userDefaultEffort,
        globalDefaultEffort,
        capability,
        transport,
        modelId,
    } = params;

    const supportedLevels = transport
        ? getTransportSupportedLevels(transport, capability)
        : capability.levels;

    if (explicitEffort !== undefined) {
        validateReasoningEffort(explicitEffort, capability, modelId);
        if (transport && !supportedLevels.includes(explicitEffort)) {
            throw new ReasoningValidationError("当前模型不支持所选的推理强度");
        }
        return explicitEffort;
    }

    if (capability.status !== "supported") return undefined;

    return findSupportedEffort(
        [userDefaultEffort, globalDefaultEffort, capability.defaultLevel],
        supportedLevels,
    );
}

/**
 * Normalize reasoning effort when switching active model.
 * Retains current choice if supported; falls back to user default -> global default -> model default -> undefined.
 */
export function normalizeReasoningEffortOnModelSwitch(
    currentEffort: ReasoningEffort | undefined,
    targetCapability: ReasoningCapability,
    userDefaultEffort?: ReasoningEffort,
    globalDefaultEffort?: ReasoningEffort,
    targetTransport?: ReasoningTransport,
): ReasoningEffort | undefined {
    if (targetCapability.status !== "supported") return undefined;

    const supportedLevels = targetTransport
        ? getTransportSupportedLevels(targetTransport, targetCapability)
        : targetCapability.levels;

    return findSupportedEffort(
        [
            currentEffort,
            userDefaultEffort,
            globalDefaultEffort,
            targetCapability.defaultLevel,
        ],
        supportedLevels,
    );
}

/**
 * Resolve full generation parameters adhering to strict precedence:
 * request param -> per-model user default -> global user default -> model default.
 * Strict reasoning models reject custom temperature/topP from request, and suppress them from defaults.
 */
export function resolveEffectiveGenerationConfig(params: {
    requestConfig: GenerationConfig;
    userDefaults?: AiGenerationDefaultsDto;
    modelId: string;
    modelDbId?: string;
    capability: ReasoningCapability;
    transport?: ReasoningTransport;
    isReasoningStrict?: boolean;
}): GenerationConfig {
    const {
        requestConfig,
        userDefaults,
        modelId,
        modelDbId,
        capability,
        transport = { type: "openai_reasoning_effort" },
        isReasoningStrict = false,
    } = params;

    const modelUserDefault = userDefaults?.models?.[modelId] ??
        (modelDbId ? userDefaults?.models?.[modelDbId] : undefined);
    const globalUserDefault = userDefaults?.default;

    const reasoningEffort = resolveEffectiveReasoningEffort({
        explicitEffort: requestConfig.reasoningEffort,
        userDefaultEffort: modelUserDefault?.reasoningEffort,
        globalDefaultEffort: globalUserDefault?.reasoningEffort,
        capability,
        transport,
        modelId,
    });
    const maxTokens = requestConfig.maxTokens ??
        modelUserDefault?.maxTokens ??
        globalUserDefault?.maxTokens;

    if (isReasoningStrict) {
        assertStrictReasoningSampling(requestConfig);
        return { reasoningEffort, maxTokens };
    }

    return {
        reasoningEffort,
        temperature: requestConfig.temperature ??
            modelUserDefault?.temperature ??
            globalUserDefault?.temperature,
        topP: requestConfig.topP ??
            modelUserDefault?.topP ??
            globalUserDefault?.topP,
        maxTokens,
    };
}

/**
 * Resolve generation configuration when switching models in UI:
 * Applies per-model user defaults if present, else global user defaults, else currentConfig.
 * Omit temperature/topP for strict reasoning models; filters reasoningEffort against targetModel.reasoningEfforts.
 */
export function resolveModelSwitchGenerationConfig(params: {
    currentConfig?: UserGenerationConfig;
    targetModel: AiModelDto;
    userDefaults?: AiGenerationDefaultsDto;
}): UserGenerationConfig {
    const { currentConfig, targetModel, userDefaults } = params;
    const modelDefault = userDefaults?.models?.[targetModel.modelId] ??
        userDefaults?.models?.[targetModel.id];
    const globalDefault = userDefaults?.default;

    const reasoningEffort = effectiveCapability(targetModel, "reasoning")
        ? findSupportedEffort(
            [
                currentConfig?.reasoningEffort,
                modelDefault?.reasoningEffort,
                globalDefault?.reasoningEffort,
                targetModel.defaultReasoningEffort ?? undefined,
            ],
            targetModel.reasoningEfforts,
        )
        : undefined;
    const maxTokens = modelDefault?.maxTokens ??
        currentConfig?.maxTokens ??
        globalDefault?.maxTokens;

    if (targetModel.isReasoningStrict) {
        return { reasoningEffort, maxTokens };
    }

    return {
        reasoningEffort,
        temperature: modelDefault?.temperature ??
            currentConfig?.temperature ??
            globalDefault?.temperature,
        topP: modelDefault?.topP ??
            currentConfig?.topP ??
            globalDefault?.topP,
        maxTokens,
    };
}

/**
 * Map canonical reasoning level to provider transport payload.
 * Rejects unmappable explicit values with ReasoningValidationError rather than silently dropping.
 */
export function mapReasoningTransport(
    effort: ReasoningEffort | undefined,
    transport: ReasoningTransport = { type: "openai_reasoning_effort" },
    capability?: ReasoningCapability,
): Record<string, unknown> {
    if (effort === undefined) return {};

    const supported = getTransportSupportedLevels(transport, capability);
    if (!supported.includes(effort)) {
        throw new ReasoningValidationError("当前模型不支持所选的推理强度");
    }

    switch (transport.type) {
        case "openai_reasoning_effort": {
            return { reasoning_effort: effort };
        }
        case "anthropic_thinking": {
            if (effort === "none") return {};
            const budgets: Record<Exclude<ReasoningEffort, "none">, number> = {
                minimal: 2048,
                low: 2048,
                medium: 8192,
                auto: 8192,
                high: 16384,
                xhigh: 32768,
                max: 32768,
            };
            return {
                thinking: { type: "enabled", budget_tokens: budgets[effort] },
            };
        }
        case "gemini_thinking": {
            if (effort === "none") {
                return { thinkingConfig: { thinkingBudget: 0 } };
            }
            const budgets: Record<Exclude<ReasoningEffort, "none">, number> = {
                minimal: 2048,
                low: 2048,
                medium: 8192,
                auto: -1,
                high: 16384,
                xhigh: 24576,
                max: 24576,
            };
            return {
                thinkingConfig: { thinkingBudget: budgets[effort] },
            };
        }
        case "boolean": {
            return { [transport.parameter]: effort !== "none" };
        }
        case "custom": {
            const val = transport.valueMap[effort];
            if (val !== undefined) {
                return { [transport.parameter]: val };
            }
            throw new ReasoningValidationError(
                `自定义参数缺少针对推理强度 "${effort}" 的映射`,
            );
        }
        case "unsupported": {
            throw new ReasoningValidationError("该模型不支持推理强度传输");
        }
    }
}

/**
 * Build generation parameters for OpenAI-compatible providers,
 * validating bounds and rejecting incompatible sampling parameters for strict reasoning models.
 */
export function buildProviderGenerationParams(
    config: GenerationConfig,
    capability: ReasoningCapability,
    transport: ReasoningTransport = { type: "openai_reasoning_effort" },
    options?: { isReasoningStrict?: boolean; modelId?: string },
): Record<string, unknown> {
    if (
        config.temperature !== undefined &&
        (config.temperature < 0 || config.temperature > 2)
    ) {
        throw new ReasoningValidationError("温度参数需在 0 到 2 之间");
    }

    if (config.topP !== undefined && (config.topP < 0 || config.topP > 1)) {
        throw new ReasoningValidationError("采样阈值（Top-P）需在 0 到 1 之间");
    }

    if (
        config.maxTokens !== undefined &&
        (!Number.isInteger(config.maxTokens) || config.maxTokens <= 0)
    ) {
        throw new ReasoningValidationError("最大输出长度需为大于 0 的正整数");
    }

    validateReasoningEffort(config.reasoningEffort, capability);

    // Strict reasoning models (e.g. o1/o3) strictly forbid temperature/top_p.
    // Explicit values must throw 4xx rather than being silently stripped.
    if (options?.isReasoningStrict) {
        assertStrictReasoningSampling(config);
    }

    const result: Record<string, unknown> = {};

    if (config.temperature !== undefined) {
        result.temperature = config.temperature;
    }
    if (config.topP !== undefined) {
        result.top_p = config.topP;
    }

    if (config.maxTokens !== undefined) {
        Object.assign(result, outputTokenLimit(
            options?.modelId ?? "",
            config.maxTokens,
            options?.isReasoningStrict,
        ));
    }

    const reasoningPayload = mapReasoningTransport(
        config.reasoningEffort,
        transport,
        capability,
    );
    return { ...result, ...reasoningPayload };
}
