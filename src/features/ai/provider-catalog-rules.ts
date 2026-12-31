import { eligibleChat } from "@shared/ai/capability.ts";
import type { ModelFields } from "@shared/ai/provider-preview.ts";
import { referencePrices } from "./reference-prices.ts";
import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { resolveKnownModelProfile } from "./chat-presets.ts";
import { defaultReasoningTransportForProtocol, getTransportSupportedLevels, isValidReasoningEffort, normalizeRawModelCapabilities, type ReasoningCapability, type ChatSignals, type ModelMetadata } from "./model-capabilities.ts";
import type { DiscoveredModelWithCapabilities } from "./provider-adapter.ts";

export const RULE_VERSION = "catalog-3.0.0";
type Raw = Record<string, unknown>;
type Evidence = NonNullable<DiscoveredModelWithCapabilities["evidence"]>;

function record(value: unknown): Raw | undefined {
    return value && typeof value === "object" && !Array.isArray(value) ? value as Raw : undefined;
}

function list(value: unknown): string[] | undefined {
    return Array.isArray(value) && value.every(item => typeof item === "string") ? value : undefined;
}

function status(value: unknown) {
    if (typeof value === "boolean") return value;
    const entry = record(value);
    if (typeof entry?.supported === "boolean") return entry.supported;
    return entry?.status === "supported" ? true : entry?.status === "unsupported" ? false : undefined;
}

function limit(...values: unknown[]) {
    return values.find((n): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0);
}

function declarations(raw: Raw, id: string, protocol: ProviderProtocol) {
    const caps = record(raw.capabilities);
    let conflictingFlags: string[] | undefined;
    function flag(field: keyof Evidence, ...keys: string[]) {
        let supported: boolean | undefined;
        for (const source of [raw, caps]) {
            for (const key of keys) {
                const value = status(source?.[key]);
                if (value === undefined) continue;
                if (supported !== undefined && supported !== value) {
                    (conflictingFlags ??= []).push(field);
                    return false;
                }
                supported = value;
            }
        }
        return supported;
    }
    const arch = record(raw.architecture);
    const modalities = record(raw.modalities) ?? record(caps?.modalities);
    const known = modalities?.status === "unknown" ? undefined : modalities;
    const input = list(raw.input_modalities) ?? list(raw.inputModalities) ?? list(arch?.input_modalities) ?? list(known?.input);
    const output = list(raw.output_modalities) ?? list(raw.outputModalities) ?? list(arch?.output_modalities) ?? list(known?.output);
    const params = list(raw.supported_parameters);
    const paths = (list(raw.endpoints) ?? list(raw.supported_endpoints))
        ?.map(path => "/" + path.replace(/^\/?(?:(?:api\/)?v1\/)?/, ""));
    const gemini = protocol === "gemini";
    const anthropic = protocol === "anthropic";
    const ollama = protocol === "ollama" ? list(raw.capabilities) : undefined;
    const methods = gemini ? list(raw.supportedGenerationMethods) : undefined;
    const generateContent = methods?.includes("generateContent");
    const effort = record(raw.effort);
    const reasoningFlag = flag("reasoning", "reasoning", "supports_reasoning", "supportsReasoning", "thinking") ?? ollama?.includes("thinking");
    let reasoning = normalizeRawModelCapabilities(raw, id);
    if (reasoningFlag === false || reasoning.status === "unsupported") {
        reasoning = { status: "unsupported", levels: [], source: "provider" };
    } else if (!reasoning.levels.length && list(effort?.supported_levels)?.length) {
        reasoning = normalizeRawModelCapabilities({ reasoning: {
            levels: effort?.supported_levels, defaultLevel: effort?.default_level,
        } }, id);
    } else if (reasoning.status === "unknown" && (reasoningFlag || params?.includes("reasoning") || params?.includes("reasoning_effort"))) {
        reasoning = { status: "supported", levels: [], source: "provider" };
    }
    const imageOutput = output?.some(value => value.toLowerCase() === "image");
    const textOutput = output?.some(value => value.toLowerCase() === "text");
    function images(route: string, explicit?: boolean) {
        if (explicit === false || imageOutput === false || generateContent === false) return false;
        if (gemini) return explicit ?? (route === "/images/generations" && imageOutput ? true : undefined);
        if (protocol !== "openai-compatible" || paths?.includes(route) === false) return false;
        return explicit ?? paths?.includes(route);
    }
    const chatEndpoint = paths?.includes("/chat/completions");
    const text = flag("chat", "supports_text", "supportsText", "text", "chat", "supports_chat");
    const streaming = flag("streaming", "supports_streaming", "supportsStreaming", "streaming");
    const vision = flag("vision", "supports_vision", "supportsVision", "vision", "image_input", "supports_image_input");
    const tools = flag("tools", "supports_tools", "supportsTools", "tools", "tool_calling", "function_calling", "supports_function_calling");
    const nativeWebSearch = protocol === "openai-compatible" && paths && !paths.includes("/responses") ? false :
        flag("nativeWebSearch", "nativeWebSearch", "supports_web_search", "web_search", "supports_native_web_search");
    const direct = {
        nativeWebSearch: nativeWebSearch !== undefined,
        chat: text !== undefined || chatEndpoint !== undefined || ollama !== undefined,
        streaming: streaming !== undefined,
        vision: vision !== undefined || ollama !== undefined,
        tools: tools !== undefined || ollama !== undefined || params !== undefined,
        reasoning: reasoningFlag !== undefined || reasoning.levels.length > 0,
    };
    const modelInfo = record(raw.model_info);
    const architecture = modelInfo?.["general.architecture"];
    return {
        direct,
        displayName: [raw.display_name, raw.displayName, gemini ? undefined : raw.name]
            .find((name): name is string => typeof name === "string" && !!name.trim())?.trim(),
        chat: chatEndpoint === false || textOutput === false || generateContent === false ? false :
            text ?? chatEndpoint ?? ollama?.includes("completion"),
        textOutput,
        nonTextInput: input?.length ? !input.some(value => value.toLowerCase() === "text") : undefined,
        streaming: streaming ?? generateContent ?? ollama?.includes("completion") ?? (anthropic || undefined),
        vision: vision ?? input?.some(value => value.toLowerCase() === "image") ?? ollama?.includes("vision"),
        tools: tools ?? params?.includes("tools") ?? ollama?.includes("tools"),
        imageGeneration: images("/images/generations", flag("imageGeneration", "supports_image_generation", "supportsImageGeneration", "imageGeneration")),
        imageEditing: images("/images/edits", flag("imageEditing", "supports_image_editing", "supportsImageEditing", "imageEditing")),
        reasoning: reasoning.status === "unknown" ? undefined : reasoning,
        nativeWebSearch: nativeWebSearch ?? (params?.includes("web_search_options") || undefined),
        maxInputTokens: limit(raw.maxInputTokens, raw.max_input_tokens, raw.inputTokenLimit),
        contextWindow: limit(raw.contextWindow, raw.context_length, raw.contextLength, raw.context_window,
            typeof architecture === "string" ? modelInfo?.[`${architecture}.context_length`] : undefined),
        maxOutputTokens: limit(raw.maxOutputTokens, raw.max_output_tokens, raw.outputTokenLimit, record(raw.top_provider)?.max_completion_tokens),
        deprecated: typeof raw.deprecated === "boolean" ? raw.deprecated : raw.status === "deprecated" ? true : undefined,
        generateContent, conflictingFlags,
    };
}

// Exact endpoint and published IDs only; never trim tenant prefixes or billing suffixes.
// https://developers.openai.com/api/docs/models/gpt-image-2
const imageIds = ["gpt-image-2", "gpt-image-2-2026-04-21"];
// https://ai.google.dev/gemini-api/docs/image-generation
const geminiImages = ["gemini-2.5-flash-image", "gemini-3-pro-image-preview", "gemini-3.1-flash-image-preview"];
const imageHint = /(?:^|[./:_-])(?:images?|dall-e|stable-diffusion|flux|imagen)(?:$|[./:_-])/i;
export function suggestsImageGeneration(id: string) {
    return imageHint.test(id);
}
const nonChatHint = /(?:^|[./:_-])(?:embed(?:ding)?s?|rerank(?:er)?|moderation|tts|stt|asr|whisper|transcrib(?:e|er)|transcription|speech|audio|voice|realtime|video)(?:$|[./:_-])/i;

function chatSignals({ chat, nonTextInput, textOutput }: ChatSignals): ChatSignals | undefined {
    if (chat === undefined && nonTextInput === undefined && textOutput === undefined) return;
    return { chat, nonTextInput, textOutput };
}

function catalogSource(chat: Evidence["chat"], likelyImage: boolean, generation?: boolean, editing?: boolean): DiscoveredModelWithCapabilities["source"] {
    if (chat === "provider" || chat === "legacy" || generation || editing || (likelyImage && generation === false))
        return "provider";
    return chat === "suggestion" ? "suggestion" : "unknown";
}

export function isOfficialEndpoint(protocol: ProviderProtocol, endpoint?: string): boolean {
    if (!endpoint) return false;
    if (protocol === "openai-compatible") {
        return endpoint === "https://api.openai.com/v1/models" ||
            endpoint === "https://api.deepseek.com/v1/models" ||
            endpoint === "https://api.deepseek.com/models";
    }
    if (protocol === "gemini") {
        return /^https:\/\/generativelanguage\.googleapis\.com\/v1(?:beta)?\/models$/.test(endpoint);
    }
    if (protocol === "anthropic") {
        return endpoint === "https://api.anthropic.com/v1/models";
    }
    return false;
}

export function classifyCatalogModel(id: string, raw: Raw, endpoint?: string, protocol: ProviderProtocol = "openai-compatible"): DiscoveredModelWithCapabilities {
    const primary = declarations(raw, id, protocol);
    const reference = referencePrices.capabilities(endpoint?.replace(/\/models$/, "") ?? "", id);
    const officialOpenAi = protocol === "openai-compatible" && endpoint === "https://api.openai.com/v1/models";
    const official = isOfficialEndpoint(protocol, endpoint);
    const image = officialOpenAi && imageIds.includes(id);
    const primaryChat = chatSignals(primary);
    const gemini = protocol === "gemini";
    const google = gemini && official;
    const geminiImage = google && geminiImages.includes(id);
    const imagePreset = image || geminiImage;
    const likelyImage = suggestsImageGeneration(id);
    const evidence: Evidence = {};
    function field<K extends keyof Evidence & keyof typeof primary>(key: K, preset?: (typeof primary)[K]): (typeof primary)[K] | undefined {
        if (primary[key] !== undefined) {
            evidence[key] = key in primary.direct && !primary.direct[key as keyof typeof primary.direct] ? "derived" : "provider";
            return primary[key];
        }
        const entry = reference?.fields[key];
        if (entry) {
            evidence[key] = entry.source as Evidence[K];
            if (entry.source === "conflict") return undefined;
            return entry.value as (typeof primary)[K];
        }
        evidence[key] = preset !== undefined ? "preset" : "unknown";
        return preset;
    }
    const generation = field("imageGeneration", imagePreset || undefined);
    const editing = field("imageEditing", imagePreset || undefined);
    const suggest = likelyImage && generation === undefined && endpoint !== "https://openrouter.ai/api/v1/models";
    if (suggest) evidence.imageGeneration = "suggestion";
    const restricted = !!(generation || editing || likelyImage || nonChatHint.test(id) || primary.nonTextInput);
    const knownProfile = !restricted && !imagePreset ? resolveKnownModelProfile(id) : undefined;
    const text = field("chat", imagePreset ? false : knownProfile ? true : undefined);
    let supportsText = text ?? false;
    if (primary.chat === undefined && restricted) {
        supportsText = false;
        if (!imagePreset && !(text === false && (evidence.chat === "modelsDev" || evidence.chat === "liteLLM"))) {
            evidence.chat = "suggestion";
        }
    } else if (evidence.chat === "unknown") {
        supportsText = primary.generateContent === true || protocol === "anthropic" || protocol === "openai-compatible";
        if (primary.generateContent || protocol === "anthropic") evidence.chat = "provider";
        else if (primary.textOutput) evidence.chat = "derived";
    }
    // A declared input restriction outweighs protocol defaults and survives sparse refreshes.
    if (primary.nonTextInput && !primary.direct.chat) {
        supportsText = false;
        evidence.chat = "derived";
    }
    // Endpoint/gateway layer: native web search is auto-enabled ONLY on official endpoints or explicit catalog declaration.
    const search = field(
        "nativeWebSearch",
        official && knownProfile?.officialNativeWebSearch ? true : undefined,
    );
    const reasoningPreset = knownProfile
        ? knownProfile.reasoning.status === "supported"
            ? {
                  status: "supported" as const,
                  levels: [...knownProfile.reasoning.levels],
                  ...(knownProfile.reasoning.defaultLevel
                      ? { defaultLevel: knownProfile.reasoning.defaultLevel }
                      : {}),
                  source: "preset" as const,
              }
            : { status: "unsupported" as const, levels: [], source: "preset" as const }
        : undefined;
    let reasoning = field("reasoning", reasoningPreset);
    if (reasoning && (evidence.reasoning === "modelsDev" || evidence.reasoning === "liteLLM")) {
        const levels = getTransportSupportedLevels(defaultReasoningTransportForProtocol(protocol), reasoning);
        reasoning = { ...reasoning, levels, defaultLevel: reasoning.defaultLevel && levels.includes(reasoning.defaultLevel) ? reasoning.defaultLevel : undefined };
    }
    const maxInputTokens = field("maxInputTokens");
    const contextWindow = field("contextWindow", knownProfile?.contextWindow);
    const maxOutputTokens = field("maxOutputTokens", knownProfile?.maxOutputTokens);
    const deprecated = field("deprecated", image || undefined);
    const imageProtocol = generation || editing || suggest ? (gemini ? "gemini" : "openai") : undefined;
    evidence.imageProtocol = generation || suggest ? evidence.imageGeneration : editing ? evidence.imageEditing : "unknown";
    return {
        id, evidence, primaryChat, reference, maxInputTokens, conflictingFlags: primary.conflictingFlags,
        ...(evidence.chat === "provider" && !primary.direct.chat && { implicitChat: true }),
        displayName: primary.displayName ?? id,
        source: imagePreset || (knownProfile && !restricted && evidence.chat !== "conflict" && supportsText) ? "preset" : catalogSource(evidence.chat, likelyImage, generation, editing),
        supportsText,
        supportsStreaming: field("streaming", image ? false : knownProfile ? true : undefined) ?? protocol === "openai-compatible",
        supportsTools: field("tools", knownProfile?.tools) ?? false,
        supportsVision: field("vision", knownProfile ? knownProfile.vision : imagePreset ? true : undefined) ?? false,
        // Preserve the declaration; suggestions require effective chat after
        // all supplements and overrides have been merged.
        supportsNativeWebSearch: search,
        supportsImageGeneration: generation,
        supportsImageEditing: editing,
        ...(suggest && { suggestedImageGeneration: true }),
        ...(imageProtocol && { imageProtocol }),
        ...(deprecated !== undefined && { deprecated }),
        ...(contextWindow !== undefined && { contextWindow }),
        ...(maxOutputTokens !== undefined && { maxOutputTokens }),
        reasoningCapability: reasoning ?? { status: "unknown", levels: [], source: "unknown" },
        // Keep model-layer defaults out of the raw connection record.
        rawMetadata: {
            ...raw,
            ...(evidence.contextWindow === "provider" && contextWindow !== undefined ? { contextWindow } : {}),
            ...(evidence.maxOutputTokens === "provider" && maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        },
    };
}

/**
 * Deterministic flagship default selection independent of catalog ordering.
 * Excludes deprecated, non-streaming, and non-chat models; prefers stable known
 * flagship profiles over preview/experimental builds and unknown IDs.
 */
export function pickRecommendedDefaultModel(
    models: readonly DiscoveredModelWithCapabilities[],
    changes?: Map<string, { chat?: boolean }>,
): DiscoveredModelWithCapabilities | undefined {
    const eligible = models.filter((model) => {
        const edit = changes?.get(model.id)?.chat;
        const source = model.evidence?.chat ?? model.source;
        const denied = !model.supportsText && (source === "provider" || source === "legacy" || source === "derived");
        return eligibleChat({ chat: !denied && (edit ?? model.supportsText), streaming: model.supportsStreaming,
            source: edit === true ? "manual" : source, deprecated: model.deprecated });
    });
    if (!eligible.length) return undefined;
    const isPreview = (id: string) =>
        /(?:^|[-_.])(?:preview|exp|experimental|alpha|beta)(?:$|[-_.])/i.test(id);
    // P2-08: strictly prefer stable models over preview/experimental builds whenever any stable candidate exists.
    const stable = eligible.filter((model) => !isPreview(model.id));
    const pool = stable.length > 0 ? stable : eligible;
    const score = (model: DiscoveredModelWithCapabilities) => {
        const known = resolveKnownModelProfile(model.id);
        const rank = known?.defaultRank ?? (isPreview(model.id) ? 10 : 40);
        const capBonus = (model.supportsVision ? 4 : 0) + (model.supportsTools ? 2 : 0);
        const sourceBonus = model.source === "preset" ? 2 : model.source === "provider" ? 1 : 0;
        return rank * 10 + capBonus + sourceBonus;
    };
    return [...pool].sort((a, b) => {
        const diff = score(b) - score(a);
        if (diff !== 0) return diff;
        const previewDiff = Number(isPreview(a.id)) - Number(isPreview(b.id));
        if (previewDiff !== 0) return previewDiff;
        return a.id.localeCompare(b.id);
    })[0];
}

type PriorColumns = Pick<DiscoveredModelWithCapabilities, "supportsText" | "supportsStreaming" | "supportsVision" | "supportsTools">;

function isDisabledValue(key: keyof Evidence, value: unknown): boolean {
    if (key === "deprecated") return value === true;
    if (key === "reasoning") return record(value)?.status === "unsupported";
    return value === false;
}

function storedReasoning(value: unknown): ReasoningCapability | undefined {
    const raw = record(value);
    if (!raw || (raw.status !== "supported" && raw.status !== "unsupported")) return undefined;
    const levels = Array.isArray(raw.levels) ? raw.levels.filter(isValidReasoningEffort) : [];
    const defaultLevel = isValidReasoningEffort(raw.defaultLevel) && levels.includes(raw.defaultLevel)
        ? raw.defaultLevel : undefined;
    const source = raw.source === "manual" || raw.source === "provider" || raw.source === "modelsDev" ||
        raw.source === "liteLLM" || raw.source === "preset" || raw.source === "inferred" || raw.source === "unknown"
        ? raw.source : "unknown";
    return { status: raw.status, levels, ...(defaultLevel !== undefined && { defaultLevel }), source };
}

/** A new declaration can relax a connection limit only if it is direct and demonstrably newer.
 * Keep retained field records intact: refresh time is not evidence collection time. */
export function mergeConnectionEvidence(
    model: DiscoveredModelWithCapabilities,
    previous: ModelMetadata,
    now: number,
    row?: PriorColumns,
    restrictionsOnly = false,
): DiscoveredModelWithCapabilities {
    const old = previous.capabilities?.discovered;
    const evidence = { ...model.evidence };
    const retained: ModelFields = {};
    function merge<T>(key: keyof Evidence, current: T, prior: T): T {
        const field = previous.fields?.[key];
        const source = field?.source;
        const connection = source === "legacy" || source === "provider" || source === "derived";
        const legacyDisabled = source === "unknown" && field?.version === "legacy" && isDisabledValue(key, field.value);
        const unknown = (previous.legacyUnverified && (!source || source === "unknown")) || legacyDisabled;
        const signal = key === "chat" && previous.legacyChat?.chat !== undefined && !connection;
        if (prior === undefined || !(connection || unknown || signal)) return current;
        if (restrictionsOnly) {
            const restrictive = key === "deprecated" ? prior === true
                : key === "reasoning" ? (prior as ReasoningCapability)?.status === "unsupported"
                : typeof prior === "number" ? (typeof current !== "number" || prior < current)
                : prior === false;
            if (!restrictive) return current;
        }
        const fresh = evidence[key];
        const direct = fresh === "provider" && !(key === "chat" && model.implicitChat);
        if (direct && ((connection && field && field.updatedAt > 0 && now > field.updatedAt) || unknown)) return current;
        // Applying a restriction does not require permission to broaden capability.
        if (current !== prior && (fresh === "provider" || fresh === "derived")) {
            if (key === "deprecated" ? current === true : current === false) return current;
            if (typeof current === "number" && typeof prior === "number" && current < prior) return current;
            if (key === "reasoning" && model.reasoningCapability.status === "unsupported" && (prior as ReasoningCapability)?.status !== "unsupported") return current;
        }
        evidence[key] = connection ? source : signal ? "legacy" : "unknown";
        if (signal) retained[key] = { source: "legacy", value: prior, updatedAt: 0, version: "undated" };
        else if (connection && field) retained[key] = field;
        else if (unknown && isDisabledValue(key, prior)) retained[key] = { value: prior, source: "unknown", version: "legacy", updatedAt: 0 };
        else if (field) retained[key] = field;
        const denied = prior === false && current === true || key === "reasoning" &&
            (prior as ReasoningCapability)?.status === "unsupported" && model.reasoningCapability.status === "supported";
        if (direct && denied && retained[key] && (connection || signal)) {
            retained[key] = { ...retained[key], conflictingSupportAt: now };
        }
        return prior;
    }
    function flag(key: keyof Evidence, fallback?: boolean) {
        const value = previous.fields?.[key]?.value;
        return typeof value === "boolean" ? value : fallback;
    }
    function capacity(key: keyof Evidence, fallback?: number) {
        const value = previous.fields?.[key]?.value;
        return typeof value === "number" ? value : fallback;
    }
    const supportsImageGeneration = merge("imageGeneration", model.supportsImageGeneration, flag("imageGeneration", old?.imageGeneration));
    const supportsImageEditing = merge("imageEditing", model.supportsImageEditing, flag("imageEditing", old?.imageEditing));
    const suggestedImageGeneration = supportsImageGeneration === undefined && model.suggestedImageGeneration;
    const legacyChat = previous.legacyChat;
    const chat = previous.fields?.chat?.source === "provider" ? flag("chat", old?.chat) :
        legacyChat?.chat ?? flag("chat", old?.chat ?? row?.supportsText);
    let supportsText = merge("chat", model.supportsText, chat) ?? model.supportsText;
    const implicitSupport = retained.chat?.value === true && retained.chat.version.endsWith(":protocol");
    if ((!retained.chat || implicitSupport) && (model.primaryChat?.chat === undefined || (model.implicitChat && model.supportsText)) &&
        (supportsImageGeneration || supportsImageEditing || (model.primaryChat?.nonTextInput ?? legacyChat?.nonTextInput))) {
        delete retained.chat;
        supportsText = false;
        evidence.chat = model.primaryChat?.nonTextInput ? "derived" : "suggestion";
    }
    let reasoningCapability: ReasoningCapability = model.reasoningCapability;
    const priorReasoning = storedReasoning(previous.fields?.reasoning?.value) ?? old?.reasoning;
    if (priorReasoning) {
        // A bare support flag supplies no new information about allowed levels.
        if (!restrictionsOnly && priorReasoning.levels.length && reasoningCapability.status === "supported" && !reasoningCapability.levels.length &&
            (previous.fields?.reasoning?.source === "legacy" || previous.fields?.reasoning?.source === "provider")) {
            retained.reasoning = previous.fields.reasoning;
            evidence.reasoning = previous.fields.reasoning.source;
            reasoningCapability = priorReasoning;
        } else reasoningCapability = merge("reasoning", reasoningCapability, priorReasoning);
    }
    return {
        ...model, evidence, retained, legacyChat, supportsText, supportsImageGeneration, supportsImageEditing, suggestedImageGeneration,
        supportsStreaming: merge("streaming", model.supportsStreaming, flag("streaming", row?.supportsStreaming)) ?? model.supportsStreaming,
        supportsVision: merge("vision", model.supportsVision, flag("vision", old?.vision ?? row?.supportsVision)) ?? model.supportsVision,
        supportsTools: merge("tools", model.supportsTools, flag("tools", old?.tools ?? row?.supportsTools)) ?? model.supportsTools,
        supportsNativeWebSearch: merge("nativeWebSearch", model.supportsNativeWebSearch, flag("nativeWebSearch")),
        imageProtocol: supportsImageGeneration || supportsImageEditing || suggestedImageGeneration
            ? merge("imageProtocol", model.imageProtocol, old?.imageProtocol) : undefined,
        deprecated: merge("deprecated", model.deprecated, previous.deprecated),
        contextWindow: merge("contextWindow", model.contextWindow, capacity("contextWindow", previous.contextWindow ?? previous.context_length ?? previous.contextLength)),
        maxInputTokens: merge("maxInputTokens", model.maxInputTokens, capacity("maxInputTokens", previous.maxInputTokens)),
        maxOutputTokens: merge("maxOutputTokens", model.maxOutputTokens, capacity("maxOutputTokens")),
        reasoningCapability,
    };
}
