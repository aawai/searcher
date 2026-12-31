import type { ProviderProtocol } from "./provider-protocol.ts";
import type { ModelFields } from "./provider-preview.ts";
import type { CatalogPrice } from "./pricing.ts";
/**
 * Model reasoning capabilities, resolution hierarchy, discovery normalization,
 * and metadata JSON persistence.
 */

export type ReasoningEffort =
    | "none"
    | "auto"
    | "minimal"
    | "low"
    | "medium"
    | "high"
    | "xhigh"
    | "max";

export const CANONICAL_REASONING_EFFORTS = [
    "none",
    "auto",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
] as const;

export type ReasoningCapabilityStatus = "supported" | "unsupported" | "unknown";
export type ReasoningCapabilitySource =
    | "manual"
    | "provider"
    | "modelsDev"
    | "liteLLM"
    | "preset"
    | "inferred"
    | "unknown";

export interface ReasoningCapability {
    status: ReasoningCapabilityStatus;
    levels: ReasoningEffort[];
    defaultLevel?: ReasoningEffort;
    source: ReasoningCapabilitySource;
}

export interface ReasoningOverride {
    enabled: boolean;
    levels?: ReasoningEffort[];
    /** null leaves the provider default untouched. Legacy omissions use a local fallback. */
    defaultLevel?: ReasoningEffort | null;
}

export type DiscoveryMode = "auto" | "openai-compatible";

export const NATIVE_WEB_SEARCH_MODES = [
    "disabled",
    "openai_responses",
    "gemini_native",
] as const;
export type NativeWebSearchMode = (typeof NATIVE_WEB_SEARCH_MODES)[number];

export interface NativeWebSearchOverride {
    mode: NativeWebSearchMode;
}

export function isValidNativeWebSearchMode(
    val: unknown,
): val is NativeWebSearchMode {
    return (
        typeof val === "string" &&
        (NATIVE_WEB_SEARCH_MODES as readonly string[]).includes(val)
    );
}

export type ReasoningTransport =
    | { type: "openai_reasoning_effort" }
    | { type: "anthropic_thinking" }
    | { type: "gemini_thinking" }
    | { type: "boolean"; parameter: string }
    | {
          type: "custom";
          parameter: string;
          valueMap: Partial<Record<ReasoningEffort, string | number | boolean>>;
      }
    | { type: "unsupported" };

export function defaultReasoningTransportForProtocol(
    protocol: ProviderProtocol,
): ReasoningTransport {
    switch (protocol) {
        case "openai-compatible":
            return { type: "openai_reasoning_effort" };
        case "anthropic":
            return { type: "anthropic_thinking" };
        case "gemini":
            return { type: "gemini_thinking" };
        case "ollama":
            return { type: "unsupported" };
    }
}

const capacityKeys = ["contextWindow", "context_length", "maxInputTokens", "contextLength"] as const;
type CapacityFields = Partial<Record<(typeof capacityKeys)[number], number>>;

export function capacityFields(raw?: Record<string, unknown>): CapacityFields {
    const fields: CapacityFields = {};
    if (raw) {
        for (const key of capacityKeys) {
            const value = raw[key];
            if (typeof value === "number" && Number.isSafeInteger(value) && value > 0)
                fields[key] = value;
        }
    }
    return fields;
}

export function modelCapacity(metadataJson?: string | null): number | null {
    const metadata = parseModelMetadata(metadataJson);
    const context = metadata.contextWindow ?? metadata.context_length ?? metadata.contextLength;
    const input = metadata.maxInputTokens;
    return context && input ? Math.min(context, input) : context ?? input ?? null;
}

export function outputTokenLimit(
    modelId: string,
    limit: number,
    strict = false,
): { max_tokens: number } | { max_completion_tokens: number } {
    return strict || /(?:^|\/)(?:o\d+|gpt-5)(?:[-_.]|$)/i.test(modelId)
        ? { max_completion_tokens: limit }
        : { max_tokens: limit };
}

/** Preserve direct chat declarations separately from modality-based conclusions. */
export interface ChatSignals {
    chat?: boolean;
    nonTextInput?: boolean;
    textOutput?: boolean;
}

export interface ModelMetadata extends CapacityFields {
    legacyChat?: ChatSignals;
    legacyUnverified?: true;
    fields?: ModelFields;
    manualFields?: ModelFields;
    alias?: string;
    originalName?: string;
    deprecated?: boolean;
    withdrawn?: { enabled: boolean; visibleToUsers: boolean; isDefault: boolean };
    pendingChatReselection?: true;
    catalogPrice?: CatalogPrice;
    catalogSource?: import("./provider-preview.ts").CatalogSource | "manual";
    suggestedImageGeneration?: boolean;
    capabilities?: {
        discovered?: {
            chat?: boolean;
            tools?: boolean;
            vision?: boolean;
            imageGeneration?: boolean;
            imageEditing?: boolean;
            imageProtocol?: "openai" | "gemini";
            reasoning?: ReasoningCapability;
            transport?: ReasoningTransport;
        };
        overrides?: {
            reasoning?: ReasoningOverride;
            transport?: ReasoningTransport;
            nativeWebSearch?: NativeWebSearchOverride;
            vision?: boolean;
            chat?: boolean;
            tools?: boolean;
            imageGeneration?: boolean;
            imageEditing?: boolean;
            imageProtocol?: "openai" | "gemini";
        };
        transport?: ReasoningTransport;
    };
    discoveryMode?: DiscoveryMode;
    transport?: ReasoningTransport;
    reasoningTransport?: ReasoningTransport;
    isReasoningStrict?: boolean;
    strictReasoning?: boolean;
    [key: string]: unknown;
}

export function isValidReasoningEffort(val: unknown): val is ReasoningEffort {
    return (
        typeof val === "string" &&
        CANONICAL_REASONING_EFFORTS.includes(val as ReasoningEffort)
    );
}

const O_SERIES_PATTERN = /^o[13](?:-(?:mini|pro|preview))?(?:-\d{4}-\d{2}-\d{2})?$/i;

const O_SERIES_PRESET: {
    status: ReasoningCapabilityStatus;
    levels: ReasoningEffort[];
    defaultLevel: ReasoningEffort;
} = {
    status: "supported",
    levels: ["low", "medium", "high"],
    defaultLevel: "medium",
};

const UNSUPPORTED_PRESET: {
    status: ReasoningCapabilityStatus;
    levels: ReasoningEffort[];
} = { status: "unsupported", levels: [] };

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function filterValidLevels(raw: unknown): ReasoningEffort[] {
    return Array.isArray(raw) ? raw.filter(isValidReasoningEffort) : [];
}

function resolveValidDefault(
    raw: unknown,
    levels: readonly ReasoningEffort[],
): ReasoningEffort | undefined {
    return isValidReasoningEffort(raw) && levels.includes(raw)
        ? raw
        : undefined;
}

/**
 * Built-in presets for models with officially documented reasoning_effort support.
 * Third-party models (e.g. DeepSeek, Claude) do not assume OpenAI reasoning_effort
 * without explicit provider capability metadata or manual configuration.
 */
export const BUILTIN_MODEL_PRESETS: Record<
    string,
    {
        status: ReasoningCapabilityStatus;
        levels: ReasoningEffort[];
        defaultLevel?: ReasoningEffort;
    }
> = {
    o1: O_SERIES_PRESET,
    "o1-preview": O_SERIES_PRESET,
    "o1-mini": O_SERIES_PRESET,
    o3: O_SERIES_PRESET,
    "o3-mini": O_SERIES_PRESET,
    "gpt-4o": UNSUPPORTED_PRESET,
    "gpt-4o-mini": UNSUPPORTED_PRESET,
    "gpt-4-turbo": UNSUPPORTED_PRESET,
    "claude-3-5-sonnet": UNSUPPORTED_PRESET,
};

/**
 * Infer reasoning capability from model name as a low-confidence fallback.
 * Strictly limited to official OpenAI o-series models.
 */
export function inferReasoningCapabilityFromName(
    modelId: string,
): ReasoningCapability | null {
    if (O_SERIES_PATTERN.test(modelId.toLowerCase().trim())) {
        return {
            status: "supported",
            levels: ["low", "medium", "high"],
            defaultLevel: "medium",
            source: "inferred",
        };
    }
    return null;
}

export function validateReasoningTransport(
    raw: unknown,
): ReasoningTransport | undefined {
    if (!isRecord(raw)) return undefined;
    if (raw.type === "openai_reasoning_effort") {
        return { type: "openai_reasoning_effort" };
    }
    if (raw.type === "anthropic_thinking") {
        return { type: "anthropic_thinking" };
    }
    if (raw.type === "gemini_thinking") {
        return { type: "gemini_thinking" };
    }
    if (raw.type === "boolean" && typeof raw.parameter === "string") {
        return { type: "boolean", parameter: raw.parameter };
    }
    if (
        raw.type === "custom" &&
        typeof raw.parameter === "string" &&
        isRecord(raw.valueMap)
    ) {
        return {
            type: "custom",
            parameter: raw.parameter,
            valueMap: raw.valueMap as Partial<
                Record<ReasoningEffort, string | number | boolean>
            >,
        };
    }
    if (raw.type === "unsupported") {
        return { type: "unsupported" };
    }
    return undefined;
}

/**
 * Validate and sanitize parsed JSON at runtime into a safe ModelMetadata structure.
 * Malformed arrays or fields cannot crash the resolver.
 */
export function validateModelMetadata(raw: unknown): ModelMetadata {
    if (!isRecord(raw)) return {};

    const result: ModelMetadata = capacityFields(raw);
    for (const key of ["fields", "manualFields"] as const) {
        const fields = raw[key];
        if (!isRecord(fields)) continue;
        const valid: ModelFields = {};
        for (const [name, field] of Object.entries(fields)) {
            if (isRecord(field) && typeof field.source === "string" &&
                typeof field.version === "string" && typeof field.updatedAt === "number" &&
                Object.hasOwn(field, "value"))
                valid[name] = { value: field.value, source: field.source, version: field.version, updatedAt: field.updatedAt,
                    ...(typeof field.conflictingSupportAt === "number" && { conflictingSupportAt: field.conflictingSupportAt }),
                    ...(field.stale === true && { stale: true }),
                    ...(isRecord(field.automatic) && typeof field.automatic.source === "string" && Object.hasOwn(field.automatic, "value") &&
                        { automatic: { source: field.automatic.source, value: field.automatic.value } }) };
        }
        result[key] = valid;
    }
    if (raw.legacyUnverified === true) result.legacyUnverified = true;
    if (isRecord(raw.legacyChat)) {
        for (const key of ["chat", "nonTextInput", "textOutput"] as const) {
            const value = raw.legacyChat[key];
            if (typeof value === "boolean") (result.legacyChat ??= {})[key] = value;
        }
    }
    if (typeof raw.alias === "string") result.alias = raw.alias;
    if (typeof raw.originalName === "string") result.originalName = raw.originalName;
    if (typeof raw.deprecated === "boolean") result.deprecated = raw.deprecated;
    if (isRecord(raw.catalogPrice)) result.catalogPrice = raw.catalogPrice as unknown as CatalogPrice;
    if (raw.pendingChatReselection === true) result.pendingChatReselection = true;
    const withdrawn = raw.withdrawn;
    if (isRecord(withdrawn) && typeof withdrawn.enabled === "boolean" &&
        typeof withdrawn.visibleToUsers === "boolean" && typeof withdrawn.isDefault === "boolean")
        result.withdrawn = { enabled: withdrawn.enabled, visibleToUsers: withdrawn.visibleToUsers, isDefault: withdrawn.isDefault };
    if (raw.catalogSource === "provider" || raw.catalogSource === "preset" ||
        raw.catalogSource === "manual" || raw.catalogSource === "suggestion" ||
        raw.catalogSource === "unknown") result.catalogSource = raw.catalogSource;
    if (raw.suggestedImageGeneration === true) result.suggestedImageGeneration = true;
    if (raw.isReasoningStrict === true) result.isReasoningStrict = true;
    if (raw.strictReasoning === true) result.strictReasoning = true;

    const topTransport = validateReasoningTransport(
        raw.transport ?? raw.reasoningTransport,
    );
    if (topTransport) result.transport = topTransport;

    // Validate discoveryMode
    if (
        raw.discoveryMode === "auto" ||
        raw.discoveryMode === "openai-compatible"
    ) {
        result.discoveryMode = raw.discoveryMode;
    }

    // Validate capabilities
    if (isRecord(raw.capabilities)) {
        const capsRecord = raw.capabilities;
        const capabilities: NonNullable<ModelMetadata["capabilities"]> = {};

        // 1. discovered.reasoning
        if (isRecord(capsRecord.discovered)) {
            const discRecord = capsRecord.discovered;
            if (isRecord(discRecord.reasoning)) {
                const r = discRecord.reasoning;
                const status =
                    r.status === "supported" ||
                    r.status === "unsupported" ||
                    r.status === "unknown"
                        ? r.status
                        : "unknown";
                const source =
                    r.source === "manual" ||
                    r.source === "provider" ||
                    r.source === "modelsDev" ||
                    r.source === "liteLLM" ||
                    r.source === "preset" ||
                    r.source === "unknown" ||
                    r.source === "inferred"
                        ? r.source
                        : "provider";
                const levels = filterValidLevels(r.levels);
                capabilities.discovered = {
                    reasoning: {
                        status,
                        levels,
                        defaultLevel: resolveValidDefault(
                            r.defaultLevel,
                            levels,
                        ),
                        source,
                    },
                };
            }
            for (const key of ["chat", "tools", "vision", "imageGeneration", "imageEditing"] as const) {
                if (typeof discRecord[key] === "boolean")
                    (capabilities.discovered ??= {})[key] = discRecord[key];
            }
            if (discRecord.imageProtocol === "openai" || discRecord.imageProtocol === "gemini")
                (capabilities.discovered ??= {}).imageProtocol = discRecord.imageProtocol;
            const discTransport = validateReasoningTransport(
                discRecord.transport,
            );
            if (discTransport) {
                capabilities.discovered = {
                    ...capabilities.discovered,
                    transport: discTransport,
                };
            }
        }

        // 2. overrides.reasoning
        if (isRecord(capsRecord.overrides)) {
            const overRecord = capsRecord.overrides;
            const o = overRecord.reasoning;
            if (isRecord(o) && typeof o.enabled === "boolean") {
                const levels = filterValidLevels(o.levels);
                capabilities.overrides = {
                    reasoning: {
                        enabled: o.enabled,
                        levels,
                        defaultLevel: o.defaultLevel === null ? null : resolveValidDefault(
                            o.defaultLevel,
                            levels,
                        ),
                    },
                };
            }
            const overTransport = validateReasoningTransport(
                overRecord.transport,
            );
            if (overTransport) {
                capabilities.overrides = {
                    ...capabilities.overrides,
                    transport: overTransport,
                };
            }
            if (
                isRecord(overRecord.nativeWebSearch) &&
                isValidNativeWebSearchMode(overRecord.nativeWebSearch.mode)
            ) {
                capabilities.overrides = {
                    ...capabilities.overrides,
                    nativeWebSearch: {
                        mode: overRecord.nativeWebSearch.mode,
                    },
                };
            }
            for (const key of [
                "chat",
                "tools",
                "imageGeneration",
                "imageEditing",
            ] as const) {
                if (typeof overRecord[key] === "boolean") {
                    (capabilities.overrides ??= {})[key] = overRecord[key];
                }
            }
            if (
                overRecord.imageProtocol === "openai" ||
                overRecord.imageProtocol === "gemini"
            ) {
                (capabilities.overrides ??= {}).imageProtocol =
                    overRecord.imageProtocol;
            }
            if (typeof overRecord.vision === "boolean") {
                capabilities.overrides = {
                    ...capabilities.overrides,
                    vision: overRecord.vision,
                };
            }
        }

        const capTransport = validateReasoningTransport(capsRecord.transport);
        if (capTransport) capabilities.transport = capTransport;

        if (
            capabilities.discovered ||
            capabilities.overrides ||
            capabilities.transport
        ) {
            result.capabilities = capabilities;
        }
    }
    return result;
}

/**
 * Safely parse metadata JSON string into validated ModelMetadata.
 */
export function parseModelMetadata(
    metadataJson: string | null | undefined,
): ModelMetadata {
    if (!metadataJson || typeof metadataJson !== "string") return {};
    try {
        const parsed = JSON.parse(metadataJson);
        return validateModelMetadata(parsed);
    } catch {
        return {};
    }
}

function normalizeReasoningObject(
    reasoning: Record<string, unknown>,
): ReasoningCapability | null {
    if (reasoning.status === "unsupported" || reasoning.supported === false) {
        return { status: "unsupported", levels: [], source: "provider" };
    }
    if (Array.isArray(reasoning.levels)) {
        const levels = filterValidLevels(reasoning.levels);
        return {
            status: "supported",
            levels,
            defaultLevel: resolveValidDefault(reasoning.defaultLevel, levels),
            source: "provider",
        };
    }
    if (reasoning.status === "supported" || reasoning.supported === true) {
        // Provider returned supported without explicit levels: DO NOT invent levels!
        return {
            status: "supported",
            levels: [],
            defaultLevel: undefined,
            source: "provider",
        };
    }
    return null;
}

/**
 * Normalize raw model object from provider /models response.
 * Strictly exposes only Provider-returned levels without inventing defaults.
 * Unknown capabilities return status "unknown" with source "unknown", NOT "unsupported".
 */
export function normalizeRawModelCapabilities(
    rawModel: Record<string, unknown>,
    _modelId: string,
): ReasoningCapability {
    if (!rawModel || typeof rawModel !== "object") {
        return { status: "unknown", levels: [], source: "unknown" };
    }

    // 1. Check capabilities.reasoning
    if (
        isRecord(rawModel.capabilities) &&
        isRecord(rawModel.capabilities.reasoning)
    ) {
        const normalized = normalizeReasoningObject(
            rawModel.capabilities.reasoning,
        );
        if (normalized) return normalized;
    }

    // 2. Check reasoning_efforts or supported_reasoning_efforts array
    const effortsArray =
        rawModel.reasoning_efforts ?? rawModel.supported_reasoning_efforts;
    if (Array.isArray(effortsArray)) {
        return {
            status: "supported",
            levels: filterValidLevels(effortsArray),
            defaultLevel: undefined,
            source: "provider",
        };
    }

    // 3. Check reasoning field (boolean or object)
    if (typeof rawModel.reasoning === "boolean") {
        // Provider returned boolean true: supported, but no levels returned. DO NOT invent levels.
        return {
            status: rawModel.reasoning ? "supported" : "unsupported",
            levels: [],
            ...(rawModel.reasoning ? { defaultLevel: undefined } : {}),
            source: "provider",
        };
    }
    if (isRecord(rawModel.reasoning)) {
        const normalized = normalizeReasoningObject(rawModel.reasoning);
        if (normalized) return normalized;
    }

    // 4. No recognized reasoning metadata: must be "unknown", never assume "unsupported"!
    return { status: "unknown", levels: [], source: "unknown" };
}

/**
 * Resolve effective reasoning capability following the strict precedence:
 * manual override -> discovered provider capability -> preset -> inference -> unknown
 */
export function resolveEffectiveCapability(
    metadataJson: string | null | undefined,
    modelId: string,
): ReasoningCapability {
    return resolveEffectiveCapabilityFromMetadata(parseModelMetadata(metadataJson), modelId);
}

export function connectionDenies(metadata: ModelMetadata, key: string): boolean {
    const field = metadata.fields?.[key];
    if (!field || !["legacy", "provider", "derived"].includes(field.source)) return false;
    return field.value === false ||
        (key === "reasoning" && isRecord(field.value) && field.value.status === "unsupported");
}

export function resolveEffectiveCapabilityFromMetadata(metadata: ModelMetadata, modelId: string): ReasoningCapability {
    const discovered = metadata.capabilities?.discovered?.reasoning;
    const field = metadata.fields?.reasoning;
    const source = field?.source;
    const declared = source === "provider" || source === "legacy" || source === "derived";
    if (declared && (discovered?.status === "unsupported" || connectionDenies(metadata, "reasoning"))) {
        return discovered?.status === "unsupported"
            ? discovered
            : { status: "unsupported", levels: [], source: source === "provider" ? "provider" : "unknown" };
    }
    const override = metadata.capabilities?.overrides?.reasoning;
    if (override && typeof override === "object") {
        if (!override.enabled) {
            return { status: "unsupported", levels: [], source: "manual" };
        }
        let levels: ReasoningEffort[] = Array.isArray(override.levels)
            ? filterValidLevels(override.levels)
            : ["low", "medium", "high"];
        const declaredLevels = declared
            ? (discovered?.levels.length ? discovered.levels : (isRecord(field?.value) ? filterValidLevels(field.value.levels) : []))
            : [];
        if (declaredLevels.length) {
            levels = levels.filter(level => declaredLevels.includes(level));
            if (!levels.length) return { status: "unsupported", levels, source: "manual" };
        }
        const defaultLevel = override.defaultLevel === null ? undefined :
            resolveValidDefault(override.defaultLevel, levels) ??
            (levels.includes("medium") ? "medium" : levels[0]);
        return { status: "supported", levels, defaultLevel, source: "manual" };
    }

    if (source === "conflict") return { status: "unknown", levels: [], source: "unknown" };
    if (
        discovered &&
        typeof discovered === "object" &&
        (discovered.status === "supported" ||
            discovered.status === "unsupported")
    ) {
        return {
            status: discovered.status,
            levels: filterValidLevels(discovered.levels),
            defaultLevel: isValidReasoningEffort(discovered.defaultLevel)
                ? discovered.defaultLevel
                : undefined,
            // Older snapshots labeled exact catalog matches as name guesses.
            source: discovered.source === "inferred" && (source === "modelsDev" || source === "liteLLM")
                ? source : discovered.source,
        };
    }

    if (metadata.legacyUnverified) return { status: "unknown", levels: [], source: "unknown" };

    // 3. Searcher built-in model preset
    const key = modelId.toLowerCase();
    const preset = Object.hasOwn(BUILTIN_MODEL_PRESETS, key)
        ? BUILTIN_MODEL_PRESETS[key]
        : undefined;
    if (preset) {
        return {
            status: preset.status,
            levels: [...preset.levels],
            defaultLevel: preset.defaultLevel,
            source: "preset",
        };
    }

    // 4. Model-name inference
    return (
        inferReasoningCapabilityFromName(modelId) ??
            // 5. Unknown fallback
            { status: "unknown", levels: [], source: "unknown" }
    );
}

/**
 * Merge newly discovered capability into existing metadata JSON string.
 * Manual overrides are strictly preserved.
 */
export function mergeModelMetadata(
    existingMetadataJson: string | null | undefined,
    discoveredCapability: ReasoningCapability,
    options?: DiscoveryFields,
): string {
    const metadata = parseModelMetadata(existingMetadataJson);
    updateDiscovery(metadata, discoveredCapability, options);
    return JSON.stringify(metadata);
}

type DiscoveryFields = {
    discoveryMode?: DiscoveryMode;
    catalogSource?: ModelMetadata["catalogSource"];
    suggestedImageGeneration?: boolean;
    imageProtocol?: "openai" | "gemini";
    overrides?: NonNullable<ModelMetadata["capabilities"]>["overrides"];
    capacity?: CapacityFields;
    chat?: boolean;
    tools?: boolean;
    vision?: boolean;
    imageGeneration?: boolean;
    imageEditing?: boolean;
};

export function updateDiscovery(metadata: ModelMetadata, discoveredCapability: ReasoningCapability, options?: DiscoveryFields) {
    metadata.capabilities = metadata.capabilities || {};
    metadata.capabilities.discovered = metadata.capabilities.discovered || {};
    metadata.capabilities.discovered.reasoning = discoveredCapability;
    if (options?.capacity) {
        for (const key of capacityKeys) delete metadata[key];
        Object.assign(metadata, capacityFields(options.capacity));
    }
    for (const key of ["chat", "tools", "vision"] as const) {
        if (options?.[key] !== undefined)
            metadata.capabilities.discovered[key] = options[key];
    }

    if (options && "imageGeneration" in options)
        metadata.capabilities.discovered.imageGeneration =
            options.imageGeneration;
    if (options && "imageEditing" in options)
        metadata.capabilities.discovered.imageEditing = options.imageEditing;
    if (options && "imageProtocol" in options)
        metadata.capabilities.discovered.imageProtocol = options.imageProtocol;
    if (options?.catalogSource) metadata.catalogSource = options.catalogSource;
    if (options && "suggestedImageGeneration" in options)
        metadata.suggestedImageGeneration = options.suggestedImageGeneration;
    if (options?.overrides) metadata.capabilities.overrides = {
        ...metadata.capabilities.overrides, ...options.overrides,
    };
    if (options?.discoveryMode) {
        metadata.discoveryMode = options.discoveryMode;
    }
}

/**
 * Apply or clear manual reasoning override in metadata JSON string.
 * If override is null, removes overrides.reasoning (reverting to auto-discovered).
 * Discovered capabilities are strictly preserved.
 */
export function applyManualOverride(
    existingMetadataJson: string | null | undefined,
    override: ReasoningOverride | null,
): string {
    const metadata = parseModelMetadata(existingMetadataJson);
    metadata.capabilities = metadata.capabilities || {};

    if (override === null) {
        if (metadata.capabilities.overrides) {
            delete metadata.capabilities.overrides.reasoning;
            delete metadata.capabilities.overrides.transport;
            if (Object.keys(metadata.capabilities.overrides).length === 0) {
                delete metadata.capabilities.overrides;
            }
        }
    } else {
        metadata.capabilities.overrides = metadata.capabilities.overrides || {};
        metadata.capabilities.overrides.reasoning = override;
    }

    return JSON.stringify(metadata);
}

/**
 * Determine if a model is a strict reasoning model (e.g. o1/o3) that disallows custom temperature/topP.
 */
export function isStrictReasoningModel(
    modelId: string,
    metadata?: ModelMetadata,
): boolean {
    if (
        metadata?.isReasoningStrict === true ||
        metadata?.strictReasoning === true
    ) {
        return true;
    }
    return O_SERIES_PATTERN.test(modelId.toLowerCase().trim());
}

/**
 * Return the intersection of levels supported by both the transport and the model capability.
 * Never invents semantics (e.g. boolean transport strictly excludes "auto").
 */
export function getTransportSupportedLevels(
    transport: ReasoningTransport,
    capability?: ReasoningCapability,
): ReasoningEffort[] {
    if (capability && capability.levels.length === 0) return [];
    let transportSupported: readonly ReasoningEffort[];

    switch (transport.type) {
        case "openai_reasoning_effort": {
            // Modern OpenAI-compatible transports support minimal through max.
            // "none" and "auto" are supported only if the provider/model capability explicitly declares them.
            const standard: ReasoningEffort[] = [
                "minimal",
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
            ];
            if (capability?.levels.includes("none")) {
                standard.unshift("none");
            }
            if (capability?.levels.includes("auto")) {
                standard.push("auto");
            }
            transportSupported = standard;
            break;
        }
        case "anthropic_thinking":
        case "gemini_thinking": {
            transportSupported = [
                "none",
                "auto",
                "minimal",
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
            ];
            break;
        }
        case "boolean": {
            // Boolean transports map "none" -> false, and explicit intensities -> true.
            // "auto" has no boolean semantics and is strictly excluded.
            transportSupported = [
                "none",
                "minimal",
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
            ];
            break;
        }
        case "custom": {
            transportSupported = (
                Object.keys(transport.valueMap) as ReasoningEffort[]
            ).filter((k) => CANONICAL_REASONING_EFFORTS.includes(k));
            break;
        }
        case "unsupported": {
            return [];
        }
    }

    if (!capability) {
        return [...transportSupported];
    }

    // Intersect with model capability levels
    return transportSupported.filter((level) =>
        capability.levels.includes(level),
    );
}

/**
 * Resolve transport configuration from model metadata.
 * Defaults to standard "openai_reasoning_effort" if unspecified.
 */
export function resolveReasoningTransport(
    metadataJson?: string | null,
    protocol: ProviderProtocol = "openai-compatible",
): ReasoningTransport {
    return resolveReasoningTransportFromMetadata(parseModelMetadata(metadataJson), protocol);
}

export function resolveReasoningTransportFromMetadata(
    metadata: ModelMetadata,
    protocol: ProviderProtocol = "openai-compatible",
): ReasoningTransport {
    const rawTransport =
        metadata.capabilities?.overrides?.transport ??
        metadata.capabilities?.discovered?.transport ??
        metadata.capabilities?.transport ??
        metadata.reasoningTransport ??
        metadata.transport;
    const transport = validateReasoningTransport(rawTransport);
    if (transport?.type === "unsupported") return transport;
    // Built-in mappings follow the current protocol, including after a provider edit.
    if (protocol === "openai-compatible" && (transport?.type === "custom" || transport?.type === "boolean")) return transport;
    return defaultReasoningTransportForProtocol(protocol);
}

/**
 * Helper to populate DTO convenience fields from model metadata and modelId.
 * Strictly filters reasoningEfforts by transport so unmappable levels are never offered.
 */
export function populateModelDtoCapabilities(
    model: {
        id: string;
        modelId: string;
        metadataJson?: string | null;
    },
    transport?: ReasoningTransport,
): {
    supportsReasoning: boolean;
    reasoningEfforts: ReasoningEffort[];
    defaultReasoningEffort: ReasoningEffort | null;
    reasoningCapabilitySource: ReasoningCapabilitySource;
    isReasoningStrict: boolean;
} {
    const metadata = parseModelMetadata(model.metadataJson);
    const cap = resolveEffectiveCapability(model.metadataJson, model.modelId);
    const actualTransport =
        transport ?? resolveReasoningTransport(model.metadataJson);
    const isStrict = isStrictReasoningModel(model.modelId, metadata);

    const canReason =
        cap.status === "supported" && actualTransport.type !== "unsupported";
    const effectiveLevels = canReason
        ? getTransportSupportedLevels(actualTransport, cap)
        : [];
    const supportsReasoning =
        canReason && (cap.levels.length === 0 || effectiveLevels.length > 0);

    return {
        supportsReasoning,
        reasoningEfforts: supportsReasoning ? effectiveLevels : [],
        defaultReasoningEffort:
            supportsReasoning &&
            cap.defaultLevel &&
            effectiveLevels.includes(cap.defaultLevel)
                ? cap.defaultLevel
                : null,
        reasoningCapabilitySource: cap.source,
        isReasoningStrict: isStrict,
    };
}

/**
 * Resolve configured native web search mode from model metadata.
 * Defaults conservatively to "disabled" unless explicitly enabled.
 */
export function resolveNativeWebSearchMode(
    metadataJson?: string | null,
): NativeWebSearchMode {
    const metadata = parseModelMetadata(metadataJson);
    if (connectionDenies(metadata, "nativeWebSearch")) return "disabled";
    const mode = metadata.capabilities?.overrides?.nativeWebSearch?.mode;
    return isValidNativeWebSearchMode(mode) ? mode : "disabled";
}

/**
 * Record the chosen native web search mode in metadata JSON without
 * clobbering reasoning overrides or discovered capabilities.
 */
export function applyNativeWebSearchOverride(
    existingMetadataJson: string | null | undefined,
    mode: NativeWebSearchMode,
): string {
    const metadata = parseModelMetadata(existingMetadataJson);
    metadata.capabilities = metadata.capabilities || {};
    metadata.capabilities.overrides = metadata.capabilities.overrides || {};

    // An explicit off is a choice, not a request to rediscover the protocol.
    metadata.capabilities.overrides.nativeWebSearch = { mode };

    return JSON.stringify(metadata);
}

/**
 * Resolve manual vision capability override from model metadata.
 * Returns null if no manual override has been set (use auto-detected value).
 */
export function resolveVisionOverride(
    metadataJson?: string | null,
): boolean | null {
    const metadata = parseModelMetadata(metadataJson);
    const vision = metadata.capabilities?.overrides?.vision;
    return typeof vision === "boolean" ? vision : null;
}

/**
 * Apply or clear manual vision capability override in metadata JSON string without
 * clobbering reasoning or nativeWebSearch overrides.
 */
export function applyVisionOverride(
    existingMetadataJson: string | null | undefined,
    supportsVision: boolean | null,
): string {
    const metadata = parseModelMetadata(existingMetadataJson);
    metadata.capabilities = metadata.capabilities || {};

    if (supportsVision === null) {
        if (metadata.capabilities.overrides) {
            delete metadata.capabilities.overrides.vision;
            if (Object.keys(metadata.capabilities.overrides).length === 0) {
                delete metadata.capabilities.overrides;
            }
        }
    } else {
        metadata.capabilities.overrides = metadata.capabilities.overrides || {};
        metadata.capabilities.overrides.vision = supportsVision;
    }

    return JSON.stringify(metadata);
}
