export * from "@shared/ai/model-capabilities.ts";
import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import {
    connectionDenies,
    resolveEffectiveCapabilityFromMetadata,
    resolveReasoningTransportFromMetadata,
    getTransportSupportedLevels,
    isStrictReasoningModel,
    isValidNativeWebSearchMode,
    type ModelMetadata,
    type NativeWebSearchMode,
    type ReasoningCapabilitySource,
    type ReasoningEffort,
    type ReasoningTransport,
} from "@shared/ai/model-capabilities.ts";

export function resolveNativeWebSearchModeFromMetadata(
    metadata: ModelMetadata,
    protocol?: ProviderProtocol,
): NativeWebSearchMode {
    if (connectionDenies(metadata, "nativeWebSearch")) return "disabled";
    const mode = metadata.capabilities?.overrides?.nativeWebSearch?.mode;
    if (isValidNativeWebSearchMode(mode)) return mode;
    const discovered = metadata.fields?.nativeWebSearch;
    if (
        discovered?.value === true &&
        (discovered.source === "provider" ||
            discovered.source === "legacy" ||
            discovered.source === "preset")
    ) {
        if (protocol === "gemini") return "gemini_native";
        if (protocol === "openai-compatible") return "openai_responses";
    }
    return "disabled";
}

export function populateModelDtoCapabilitiesFromMetadata(
    metadata: ModelMetadata,
    modelId: string,
    transport?: ReasoningTransport,
): {
    supportsReasoning: boolean;
    reasoningEfforts: ReasoningEffort[];
    defaultReasoningEffort: ReasoningEffort | null;
    reasoningCapabilitySource: ReasoningCapabilitySource;
    isReasoningStrict: boolean;
} {
    const cap = resolveEffectiveCapabilityFromMetadata(metadata, modelId);
    const actualTransport = transport ??
        resolveReasoningTransportFromMetadata(metadata);
    const isStrict = isStrictReasoningModel(modelId, metadata);

    const canReason = cap.status === "supported" &&
        actualTransport.type !== "unsupported";
    const effectiveLevels = canReason
        ? getTransportSupportedLevels(actualTransport, cap)
        : [];
    const supportsReasoning = canReason &&
        (cap.levels.length === 0 || effectiveLevels.length > 0);

    return {
        supportsReasoning,
        reasoningEfforts: supportsReasoning ? effectiveLevels : [],
        defaultReasoningEffort: supportsReasoning && cap.defaultLevel &&
                effectiveLevels.includes(cap.defaultLevel)
            ? cap.defaultLevel
            : null,
        reasoningCapabilitySource: cap.source,
        isReasoningStrict: isStrict,
    };
}
