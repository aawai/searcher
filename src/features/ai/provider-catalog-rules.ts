import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { resolveKnownModelProfile } from "./chat-presets.ts";
import { capacityFields, normalizeRawModelCapabilities, type ChatSignals, type ModelMetadata } from "./model-capabilities.ts";
import type { DiscoveredModelWithCapabilities } from "./provider-adapter.ts";

export const RULE_VERSION = "catalog-2.2.0";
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

function hasReasoningDetails(reasoning: DiscoveredModelWithCapabilities["reasoningCapability"]) {
    return reasoning.status === "unsupported" || reasoning.levels.length > 0;
}

function declarations(raw: Raw, id: string, protocol: ProviderProtocol) {
    const caps = record(raw.capabilities);
    function flag(...keys: string[]) {
        for (const source of [raw, caps]) {
            for (const key of keys) {
                const value = status(source?.[key]);
                if (value !== undefined) return value;
            }
        }
        return undefined;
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
    const reasoningFlag = flag("reasoning", "supports_reasoning", "supportsReasoning", "thinking") ?? ollama?.includes("thinking");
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
    const text = flag("supports_text", "supportsText", "text");
    const modelInfo = record(raw.model_info);
    const architecture = modelInfo?.["general.architecture"];
    return {
        displayName: [raw.display_name, raw.displayName, gemini ? undefined : raw.name]
            .find((name): name is string => typeof name === "string" && !!name.trim())?.trim(),
        chat: chatEndpoint === false || textOutput === false || generateContent === false ? false :
            text ?? chatEndpoint ?? ollama?.includes("completion") ?? (anthropic || undefined),
        textOutput,
        nonTextInput: input?.length ? !input.some(value => value.toLowerCase() === "text") : undefined,
        streaming: flag("supports_streaming", "supportsStreaming", "streaming") ?? generateContent ?? ollama?.includes("completion") ?? (anthropic || undefined),
        vision: flag("supports_vision", "supportsVision", "vision", "image_input", "supports_image_input") ?? input?.some(value => value.toLowerCase() === "image") ?? ollama?.includes("vision"),
        tools: flag("supports_tools", "supportsTools", "tools", "tool_calling", "function_calling", "supports_function_calling") ?? params?.includes("tools") ?? ollama?.includes("tools"),
        imageGeneration: images("/images/generations", flag("supports_image_generation", "supportsImageGeneration", "imageGeneration")),
        imageEditing: images("/images/edits", flag("supports_image_editing", "supportsImageEditing", "imageEditing")),
        reasoning: reasoning.status === "unknown" ? undefined : reasoning,
        nativeWebSearch: protocol === "openai-compatible" && paths && !paths.includes("/responses") ? false :
            flag("nativeWebSearch", "supports_web_search", "web_search", "supports_native_web_search") ?? (params?.includes("web_search_options") || undefined),
        contextWindow: limit(...Object.values(capacityFields(raw)), raw.context_window, raw.max_input_tokens, raw.inputTokenLimit,
            typeof architecture === "string" ? modelInfo?.[`${architecture}.context_length`] : undefined),
        maxOutputTokens: limit(raw.maxOutputTokens, raw.max_output_tokens, raw.outputTokenLimit, record(raw.top_provider)?.max_completion_tokens),
        deprecated: typeof raw.deprecated === "boolean" ? raw.deprecated : raw.status === "deprecated" ? true : undefined,
        generateContent,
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

// Resolve both explicit declarations before drawing any conclusion from output
// modalities. Apply the identical rule to a retained Home supplement offline.
function chatSignals({ chat, nonTextInput, textOutput }: ChatSignals): ChatSignals | undefined {
    if (chat === undefined && nonTextInput === undefined && textOutput === undefined) return;
    return { chat, nonTextInput, textOutput };
}

function chatEvidence(id: string, primary?: ChatSignals, home?: ChatSignals, image?: boolean) {
    const restricted = !!(image || suggestsImageGeneration(id) || nonChatHint.test(id) ||
        (primary?.nonTextInput ?? home?.nonTextInput));
    const primaryValue = primary?.chat ?? (!restricted && home?.chat === undefined ? primary?.textOutput : undefined);
    const homeValue = home?.chat ?? (!restricted ? home?.textOutput : undefined);
    return {
        restricted,
        value: primaryValue ?? homeValue,
        source: primaryValue !== undefined ? "provider" : homeValue !== undefined ? "home" :
            restricted ? "suggestion" : "unknown",
    } as const;
}

function catalogSource(chat: Evidence["chat"], likelyImage: boolean, generation?: boolean, editing?: boolean): DiscoveredModelWithCapabilities["source"] {
    if (chat === "provider" || chat === "home" || generation || editing || (likelyImage && generation === false))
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

export function classifyCatalogModel(id: string, raw: Raw, endpoint?: string, home?: Raw, protocol: ProviderProtocol = "openai-compatible"): DiscoveredModelWithCapabilities {
    const primary = declarations(raw, id, protocol);
    const extra = home && declarations(home, id, protocol);
    const officialOpenAi = protocol === "openai-compatible" && endpoint === "https://api.openai.com/v1/models";
    const official = isOfficialEndpoint(protocol, endpoint);
    const image = officialOpenAi && imageIds.includes(id);
    const primaryChat = chatSignals(primary);
    const homeChat = extra && chatSignals(extra);
    const gemini = protocol === "gemini";
    const google = gemini && official;
    const geminiImage = google && geminiImages.includes(id);
    const imagePreset = image || geminiImage;
    const likelyImage = suggestsImageGeneration(id);
    const evidence: Evidence = {};
    function field<K extends keyof Evidence & keyof typeof primary>(key: K, preset?: (typeof primary)[K]) {
        evidence[key] = primary[key] !== undefined ? "provider" : extra?.[key] !== undefined ? "home" :
            preset !== undefined ? "preset" : "unknown";
        return primary[key] ?? extra?.[key] ?? preset;
    }
    const generation = field("imageGeneration", imagePreset || undefined);
    const editing = field("imageEditing", imagePreset || undefined);
    const suggest = likelyImage && generation === undefined && endpoint !== "https://openrouter.ai/api/v1/models";
    if (suggest) evidence.imageGeneration = "suggestion";
    const chat = chatEvidence(id, primaryChat, homeChat, generation || editing);
    const { restricted } = chat;
    // Model-layer profile applies to official endpoints AND compatible gateways matching well-known IDs (never prices!).
    const knownProfile = !restricted && !imagePreset ? resolveKnownModelProfile(id) : undefined;
    const presetChat = imagePreset ? false : knownProfile ? true : undefined;
    const text = chat.value ?? presetChat;
    evidence.chat = chat.value === undefined && presetChat !== undefined ? "preset" : chat.source;
    const contentChat = !restricted && primary.generateContent === true;
    if (text === undefined && contentChat) evidence.chat = "provider";
    const supportsText = text ?? (contentChat || (protocol === "openai-compatible" && !restricted));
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
    const primaryReasoningSupportOnly = primary.reasoning?.status === "supported" && !primary.reasoning.levels.length;
    const homeReasoning = primaryReasoningSupportOnly && extra?.reasoning && hasReasoningDetails(extra.reasoning)
        ? extra.reasoning : undefined;
    const declaredReasoning = homeReasoning ?? field("reasoning", reasoningPreset);
    if (homeReasoning) evidence.reasoning = "home";
    // Fill missing levels only after resolving both catalogs.
    const reasoning =
        declaredReasoning?.status === "supported" &&
        declaredReasoning.levels.length === 0 &&
        reasoningPreset?.status === "supported" &&
        reasoningPreset.levels.length > 0
            ? {
                  ...declaredReasoning,
                  levels: [...reasoningPreset.levels],
                  ...(reasoningPreset.defaultLevel
                      ? { defaultLevel: reasoningPreset.defaultLevel }
                      : {}),
              }
            : declaredReasoning;
    const contextWindow = field("contextWindow", knownProfile?.contextWindow);
    const maxOutputTokens = field("maxOutputTokens", knownProfile?.maxOutputTokens);
    const deprecated = field("deprecated", image || undefined);
    const imageProtocol = generation || editing || suggest ? (gemini ? "gemini" : "openai") : undefined;
    evidence.imageProtocol = generation || suggest ? evidence.imageGeneration : editing ? evidence.imageEditing : "unknown";
    return {
        id, evidence, primaryChat, homeChat,
        ...(primaryReasoningSupportOnly && { primaryReasoningSupportOnly }),
        displayName: primary.displayName ?? extra?.displayName ?? id,
        source: imagePreset || (knownProfile && !restricted) ? "preset" : catalogSource(evidence.chat, likelyImage, generation, editing),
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
        // P1-13a: preserve raw upstream metadata and provider/home limits without injecting preset defaults into rawMetadata.
        rawMetadata: {
            ...raw,
            ...(evidence.contextWindow !== "preset" && contextWindow !== undefined ? { contextWindow } : {}),
            ...(evidence.maxOutputTokens !== "preset" && maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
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
        if (model.deprecated || !model.supportsStreaming) return false;
        const explicitChat = changes?.get(model.id)?.chat;
        if (explicitChat !== undefined) return explicitChat;
        return model.supportsText && (
            model.source === "provider" ||
            model.source === "preset" ||
            model.evidence?.chat === "provider" ||
            model.evidence?.chat === "home" ||
            model.evidence?.chat === "preset"
        );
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

// On extension failure retain prior supplements, but never overwrite a fresh
// denial. Legacy catalogs have no per-field evidence: keep the value as unknown.
export function retainHomeSupplement(model: DiscoveredModelWithCapabilities, previous: ModelMetadata, streaming: boolean) {
    const old = previous.capabilities?.discovered;
    const evidence = { ...model.evidence };
    function retain<T>(key: keyof Evidence, current: T, prior: T) {
        const source = previous.fields?.[key]?.source;
        if (evidence[key] === "provider" || prior === undefined || (source && source !== "home")) return current;
        evidence[key] = source === "home" ? "home" : "unknown";
        return prior;
    }
    const supportsImageGeneration = retain("imageGeneration", model.supportsImageGeneration, old?.imageGeneration);
    const supportsImageEditing = retain("imageEditing", model.supportsImageEditing, old?.imageEditing);
    const suggestedImageGeneration = supportsImageGeneration === undefined && model.suggestedImageGeneration;
    const homeChat = previous.homeChat ?? (previous.fields?.chat?.source === "home" && old?.chat === false ? { chat: false } : undefined);
    const chat = chatEvidence(model.id, model.primaryChat, homeChat, supportsImageGeneration || supportsImageEditing);
    if (chat.source !== "unknown") evidence.chat = chat.source;
    const supportsText = chat.value ?? (chat.restricted ? false : retain("chat", model.supportsText, old?.chat ?? model.supportsText));
    const contextWindow = retain("contextWindow", model.contextWindow, Object.values(capacityFields(previous))[0]);
    const maxOutputTokens = retain("maxOutputTokens", model.maxOutputTokens, previous.fields?.maxOutputTokens?.value);
    if (model.primaryReasoningSupportOnly && previous.fields?.reasoning?.source === "home" &&
        old?.reasoning && hasReasoningDetails(old.reasoning)) {
        evidence.reasoning = "home";
    }
    return {
        ...model, evidence, homeChat, supportsImageGeneration, supportsImageEditing, suggestedImageGeneration, supportsText,
        deprecated: retain("deprecated", model.deprecated, previous.deprecated),
        source: model.source === "preset" && (!chat.restricted || imageIds.includes(model.id)) ? model.source :
            catalogSource(evidence.chat, suggestsImageGeneration(model.id), supportsImageGeneration, supportsImageEditing),
        supportsTools: retain("tools", model.supportsTools, old?.tools ?? model.supportsTools),
        supportsVision: retain("vision", model.supportsVision, old?.vision ?? model.supportsVision),
        supportsStreaming: retain("streaming", model.supportsStreaming, streaming),
        supportsNativeWebSearch: retain("nativeWebSearch", model.supportsNativeWebSearch,
            typeof previous.fields?.nativeWebSearch?.value === "boolean" ? previous.fields.nativeWebSearch.value : undefined),
        imageProtocol: supportsImageGeneration || supportsImageEditing || suggestedImageGeneration
            ? retain("imageProtocol", model.imageProtocol, old?.imageProtocol) : undefined,
        reasoningCapability: retain("reasoning", model.reasoningCapability, old?.reasoning ?? model.reasoningCapability),
        ...(contextWindow !== undefined && { contextWindow }),
        ...(maxOutputTokens !== undefined && { maxOutputTokens }),
        rawMetadata: {
            ...(evidence.contextWindow !== "preset" && contextWindow !== undefined ? { contextWindow } : {}),
            ...(evidence.maxOutputTokens !== "preset" && maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        },
    };
}
