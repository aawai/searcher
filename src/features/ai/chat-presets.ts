import type { ModelMetadata, ReasoningEffort } from "@shared/ai/model-capabilities.ts";
import type { ChatSuggestion } from "@shared/ai/provider-preview.ts";
import type { ProviderProtocol } from "@shared/ai/provider-protocol.ts";

interface ChatProfile {
    // Only unrestricted Chat Completions functions count here. A Responses tool
    // or a function restricted to a particular reasoning effort is not enough.
    tools: boolean;
    levels?: ReasoningEffort[];
    defaultLevel?: ReasoningEffort;
}

export interface ModelCapabilityProfile {
    vision: boolean;
    tools: boolean;
    reasoning:
        | { status: "supported"; levels: ReasoningEffort[]; defaultLevel?: ReasoningEffort }
        | { status: "unsupported"; levels: [] };
    contextWindow?: number;
    maxOutputTokens?: number;
    officialNativeWebSearch?: "openai_responses" | "gemini_native";
    defaultRank: number;
}

// https://developers.openai.com/api/docs/models/<exact ID> and /guides/reasoning.
// Never remove provider, tenant, version or billing affixes to obtain a match.
const fixed: ReasoningEffort[] = ["low", "medium", "high", "xhigh", "max"];
const optional: ReasoningEffort[] = ["none", ...fixed];
const fifth: ReasoningEffort[] = ["none", "low", "medium", "high", "xhigh"];
const profiles: Record<string, ChatProfile> = {
    "gpt-6.3-astra": { tools: true, levels: fixed },
    "gpt-6.2-sol": { tools: true, levels: fixed },
    "gpt-6.1-terra": { tools: false, levels: optional, defaultLevel: "medium" },
    "gpt-6-luna": { tools: false, levels: optional, defaultLevel: "medium" },
    "gpt-5.5": { tools: true, levels: fifth, defaultLevel: "medium" },
    "gpt-5.5-2026-04-23": { tools: true, levels: fifth, defaultLevel: "medium" },
    "gpt-5.4": { tools: true, levels: fifth, defaultLevel: "none" },
    "gpt-5.4-2026-03-05": { tools: true, levels: fifth, defaultLevel: "none" },
    "gpt-4.1": { tools: true },
    "gpt-4.1-mini": { tools: true },
    "gpt-4o": { tools: true },
    "gpt-4o-mini": { tools: true },
};

const KNOWN_GATEWAY_PREFIXES = [
    "models/",
    "openai/",
    "anthropic/",
    "google/",
    "deepseek/",
];

/** Strip only well-known gateway namespaces; never trim custom tenant or billing suffixes. */
export function canonicalModelId(rawId: string): string {
    const lower = rawId.trim().toLowerCase();
    for (const prefix of KNOWN_GATEWAY_PREFIXES) {
        if (lower.startsWith(prefix)) {
            return lower.slice(prefix.length);
        }
    }
    return lower;
}

const thinkingOptional: ReasoningEffort[] = ["none", "low", "medium", "high"];
const thinkingFixed: ReasoningEffort[] = ["low", "medium", "high"];
const unsupportedReasoning = { status: "unsupported" as const, levels: [] as [] };

function rankPenalty(id: string): number {
    if (/(?:^|[-_.])(?:preview|exp|experimental|alpha|beta)(?:$|[-_.])/i.test(id)) return -40;
    return 0;
}

/**
 * Resolve built-in model-layer capabilities (never prices!) for official endpoints
 * and compatible gateways matching well-known model IDs or tightly bounded families.
 */
export function resolveKnownModelProfile(rawId: string): ModelCapabilityProfile | undefined {
    const id = canonicalModelId(rawId);
    const penalty = rankPenalty(id);

    // Exact OpenAI profiles
    if (Object.hasOwn(profiles, id)) {
        const p = profiles[id];
        const baseRank = id.startsWith("gpt-5.4") ? 96
            : id.startsWith("gpt-5.5") ? 94
            : id === "gpt-4.1" ? 90
            : id === "gpt-4o" ? 88
            : id.startsWith("gpt-6") ? 86
            : id === "gpt-4.1-mini" ? 72
            : id === "gpt-4o-mini" ? 70
            : 80;
        return {
            vision: true,
            tools: p.tools,
            reasoning: p.levels
                ? { status: "supported", levels: [...p.levels], defaultLevel: p.defaultLevel }
                : unsupportedReasoning,
            officialNativeWebSearch: "openai_responses",
            defaultRank: baseRank + penalty,
        };
    }

    // OpenAI GPT-5 / o-series families
    if (/^gpt-5(?:-nano|-mini)?(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) {
        const isMini = id.includes("-mini");
        const isNano = id.includes("-nano");
        return {
            vision: true,
            tools: true,
            reasoning: { status: "supported", levels: ["minimal", "low", "medium", "high"], defaultLevel: "medium" },
            contextWindow: 400000,
            officialNativeWebSearch: "openai_responses",
            defaultRank: (isNano ? 65 : isMini ? 74 : 95) + penalty,
        };
    }
    if (/^o4-mini(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) {
        return {
            vision: true,
            tools: true,
            reasoning: { status: "supported", levels: [...thinkingFixed], defaultLevel: "medium" },
            contextWindow: 200000,
            officialNativeWebSearch: "openai_responses",
            defaultRank: 76 + penalty,
        };
    }
    if (/^o[13](?:-(?:mini|pro|preview))?(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) {
        const isMini = id.includes("-mini");
        return {
            vision: !isMini,
            tools: true,
            reasoning: { status: "supported", levels: [...thinkingFixed], defaultLevel: "medium" },
            contextWindow: 200000,
            officialNativeWebSearch: "openai_responses",
            defaultRank: (isMini ? 68 : 78) + penalty,
        };
    }

    // Anthropic Claude families (tight version/date suffixes only; never match arbitrary private variants)
    const claudeSuffix = "(?:-latest|-\\d{8}|-\\d{4}-\\d{2}-\\d{2}|-v\\d+(?::\\d+)?|-preview(?:-\\d{2}-\\d{2})?)?";
    if (new RegExp(`^claude-(?:sonnet-4(?:\\.\\d+|-\\d+)?|opus-4(?:\\.\\d+|-\\d+)?|haiku-4-5|3-7-sonnet)${claudeSuffix}$`).test(id)) {
        const baseRank = id.startsWith("claude-sonnet-4") ? 96
            : id.startsWith("claude-3-7-sonnet") ? 88
            : id.startsWith("claude-opus-4") ? 84
            : 72;
        return {
            vision: true,
            tools: true,
            reasoning: { status: "supported", levels: [...thinkingOptional] },
            contextWindow: 200000,
            defaultRank: baseRank + penalty,
        };
    }
    if (new RegExp(`^claude-(?:3-5-sonnet|3-5-haiku|3-opus|3-haiku)${claudeSuffix}$`).test(id)) {
        const baseRank = id.startsWith("claude-3-5-sonnet") ? 86
            : id.startsWith("claude-3-opus") ? 76
            : 66;
        return {
            vision: true,
            tools: true,
            reasoning: unsupportedReasoning,
            contextWindow: 200000,
            defaultRank: baseRank + penalty,
        };
    }

    // Google Gemini families (tight version/date/preview suffixes only)
    const geminiSuffix = "(?:-latest|-00\\d|-\\d{2}-\\d{2}|-preview(?:-\\d{2}-\\d{2})?|-exp(?:-\\d{4})?|-lite)?";
    if (new RegExp(`^gemini-(?:2\\.5-pro|2\\.5-flash|3(?:\\.\\d+)?-(?:pro|flash))${geminiSuffix}$`).test(id)) {
        const isPro25 = id.startsWith("gemini-2.5-pro");
        const baseRank = isPro25 ? 94
            : id.startsWith("gemini-2.5-flash") ? 90
            : 88;
        return {
            vision: true,
            tools: true,
            reasoning: { status: "supported", levels: [...(isPro25 ? thinkingFixed : thinkingOptional)] },
            contextWindow: 1048576,
            officialNativeWebSearch: "gemini_native",
            defaultRank: baseRank + penalty,
        };
    }
    if (new RegExp(`^gemini-2\\.0-flash-thinking${geminiSuffix}$`).test(id)) {
        return {
            vision: true,
            tools: true,
            reasoning: { status: "supported", levels: [...thinkingFixed] },
            contextWindow: 1048576,
            officialNativeWebSearch: "gemini_native",
            defaultRank: 74 + penalty,
        };
    }
    if (new RegExp(`^gemini-(?:2\\.0-flash|1\\.5-(?:pro|flash))${geminiSuffix}$`).test(id)) {
        const baseRank = id.startsWith("gemini-2.0-flash") ? 80 : 72;
        return {
            vision: true,
            tools: true,
            reasoning: unsupportedReasoning,
            contextWindow: 1048576,
            officialNativeWebSearch: "gemini_native",
            defaultRank: baseRank + penalty,
        };
    }

    // DeepSeek families (tight release/date suffixes only)
    const deepseekSuffix = "(?:-0324|-0528|-1226|-\\d{4}|-\\d{8}|-v\\d+(?:\\.\\d+)?)?";
    if (new RegExp(`^deepseek-(?:chat|v3(?:\\.\\d+)?|v4(?:\\.\\d+)?)${deepseekSuffix}$`).test(id)) {
        return {
            vision: false,
            tools: true,
            reasoning: unsupportedReasoning,
            contextWindow: 65536,
            defaultRank: 90 + penalty,
        };
    }
    if (new RegExp(`^deepseek-(?:reasoner|r1)${deepseekSuffix}$`).test(id)) {
        return {
            vision: false,
            tools: true,
            reasoning: { status: "supported", levels: [...thinkingFixed] },
            contextWindow: 65536,
            defaultRank: 80 + penalty,
        };
    }

    return undefined;
}

export function openAiChatProfile(id: string) {
    return Object.hasOwn(profiles, id) ? profiles[id] : undefined;
}

/** A matching ID on a gateway is a suggestion, not a provider declaration.
 * Never infer a rate, an Images endpoint, or permission to search. */
export function chatSuggestion(id: string, protocol: ProviderProtocol, meta: ModelMetadata, streaming: boolean): ChatSuggestion | undefined {
    const found = meta.capabilities?.discovered;
    const manual = meta.capabilities?.overrides;
    if (!streaming || !(manual?.chat ?? found?.chat) || meta.withdrawn || meta.catalogSource === "manual" ||
        (protocol !== "openai-compatible" && protocol !== "gemini")) return;
    const profile = protocol === "openai-compatible" ? openAiChatProfile(id) : undefined;
    const web = meta.fields?.nativeWebSearch?.value;
    const gemini = protocol === "gemini" && id.startsWith("gemini-");
    if (!profile && !gemini && web !== true) return;
    const suggestion: ChatSuggestion = {};
    const unknown = (key: keyof ChatSuggestion) => manual?.[key] === undefined && meta.fields?.[key]?.source === "unknown";
    if (profile) {
        if (unknown("vision") && !found?.vision) suggestion.vision = true;
        if (profile.tools && unknown("tools") && !found?.tools) suggestion.tools = true;
        if (profile.levels && unknown("reasoning") && found?.reasoning?.status === "unknown" && !manual?.transport && !found.transport && !meta.capabilities?.transport && !meta.transport)
            suggestion.reasoning = { enabled: true, levels: profile.levels, defaultLevel: profile.defaultLevel };
    }
    if (!manual?.nativeWebSearch && (web === true || unknown("nativeWebSearch")))
        suggestion.nativeWebSearch = { mode: protocol === "gemini" ? "gemini_native" : "openai_responses" };
    return Object.keys(suggestion).length ? suggestion : undefined;
}
