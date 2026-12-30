import type { AiModelDto, ToolsConfig } from "./types.ts";

export const purposes = [
    "chat",
    "reasoning",
    "vision",
    "tools",
    "nativeWebSearch",
    "imageGeneration",
    "imageEditing",
] as const;
export type ModelPurpose = (typeof purposes)[number];
export function requiresChat(purpose: ModelPurpose) {
    return purpose !== "imageGeneration" && purpose !== "imageEditing";
}
export type PurposeDefaults = Partial<Record<ModelPurpose, string>>;
export interface CapabilityState {
    declared: boolean;
    effective: boolean;
    status: "unverified" | "passed" | "failed" | "expired";
    checkedAt?: number;
    reason?: string;
}
export type CapabilityMatrix = Record<ModelPurpose, CapabilityState>;
export interface PurposePolicy {
    withdrawnDefault?: boolean;
    models: AiModelDto[];
    defaults: PurposeDefaults;
}

/** Ordered by input requirements. Web search can ultimately use an external tool. */
export function chatPurposes({
    vision,
    tools,
    reasoningEffort,
}: {
    vision?: boolean;
    tools?: ToolsConfig;
    reasoningEffort?: string;
}): ModelPurpose[] {
    const requested: ModelPurpose[] = [];
    if (vision) requested.push("vision");
    if (tools?.documents || tools?.apps || tools?.images)
        requested.push("tools");
    if (tools?.webSearch) requested.push("nativeWebSearch");
    if (reasoningEffort && reasoningEffort !== "none")
        requested.push("reasoning");
    return requested;
}

/** Do not filter unavailable IDs: a stale preference must prompt, not reroute. */
export function preferredChatModel(
    requested: readonly ModelPurpose[],
    space?: PurposeDefaults,
    user?: PurposeDefaults,
): string | undefined {
    for (const defaults of [space, user]) {
        if (!defaults) continue;
        for (const purpose of requested) {
            if (defaults[purpose] !== undefined) return defaults[purpose];
        }
    }
    return space?.chat ?? user?.chat;
}

type ChatCandidate = Pick<AiModelDto, "id" | "fields" | "deprecated"> & { isDefault?: boolean };

/** Only called on usable chat models. Unclassified models remain manually selectable. */
export function pickDefaultAiModel<T extends ChatCandidate>(
    models: readonly T[],
    withdrawnDefault = false,
): T | null {
    if (withdrawnDefault) return null;
    const starred = models.find((model) => model.isDefault);
    if (starred) return starred;
    return models.find(({ deprecated, fields }) => {
        if (deprecated) return false;
        const chat = fields?.chat;
        // Older configurations predate per-field provenance.
        return !chat || (chat.value === true && ["provider", "preset", "home", "manual"].includes(chat.source));
    }) ?? null;
}

export function effectiveCapability(
    model: AiModelDto,
    purpose: ModelPurpose,
): boolean {
    const state = model.capabilityStates?.[purpose];
    if (state) return state.effective;
    if (
        !model.enabled ||
        !model.visibleToUsers ||
        model.providerEnabled === false
    )
        return false;
    switch (purpose) {
        case "chat":
            return model.supportsText && model.supportsStreaming;
        case "vision":
            return model.supportsVision;
        case "tools":
            return model.supportsTools;
        case "reasoning":
            return model.supportsReasoning;
        case "nativeWebSearch":
            return (
                !!model.nativeWebSearchMode &&
                model.nativeWebSearchMode !== "disabled"
            );
        case "imageGeneration":
            return !!model.supportsImageGeneration;
        case "imageEditing":
            return !!model.supportsImageEditing;
    }
}
