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
