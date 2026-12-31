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
    canProbe?: boolean;
    effective: boolean;
    availability?: "available" | "tentative" | "unavailable";
    automatic?: boolean;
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
    if (reasoningEffort) requested.push("reasoning");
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

const chatSources = ["provider", "legacy", "preset", "manual", "modelsDev", "liteLLM"];

/** Explicit defaults can retain deprecated models, never unknowns or hard denials. */
export function eligibleChat(input: {
    chat: boolean;
    streaming: boolean;
    source?: string;
    deprecated?: boolean;
    unverified?: boolean;
    explicit?: boolean;
}): boolean {
    return input.chat && input.streaming && !input.unverified &&
        (!input.deprecated || !!input.explicit) && chatSources.includes(input.source ?? "");
}

type ChatCandidate = Pick<AiModelDto, "id"> & Partial<Pick<AiModelDto,
    "fields" | "deprecated" | "isDefault" | "supportsText" | "supportsStreaming" |
    "enabled" | "visibleToUsers" | "providerEnabled" | "missing" | "capabilityStates"
>>;

function automaticChatCandidate(model: ChatCandidate) {
    const chat = model.fields?.chat;
    const state = model.capabilityStates?.chat;
    if (model.enabled === false || model.visibleToUsers === false || model.providerEnabled === false ||
        model.missing || state?.effective === false || state?.automatic === false ||
        state?.status === "failed" || chat?.value === false || model.fields?.streaming?.value === false) return false;
    if (state?.automatic) return model.supportsText !== false && model.supportsStreaming !== false;
    return eligibleChat({
        chat: model.supportsText !== false && (state?.effective ?? chat?.value === true),
        streaming: model.supportsStreaming !== false,
        source: state?.status === "passed" ? "provider" : chat?.source,
        deprecated: model.deprecated,
        explicit: model.isDefault,
    });
}

/** Only called on usable chat models. Unclassified models remain manually selectable. */
export function pickDefaultAiModel<T extends ChatCandidate>(
    models: readonly T[],
    withdrawnDefault = false,
): T | null {
    if (withdrawnDefault) return null;
    let first: T | null = null;
    for (const model of models) {
        if (!automaticChatCandidate(model)) continue;
        if (model.isDefault) return model;
        first ??= model;
    }
    return first;
}

export function automaticCapability(
    model: AiModelDto,
    purpose: ModelPurpose,
): boolean {
    if (
        !effectiveCapability(model, purpose) ||
        (requiresChat(purpose) && !effectiveCapability(model, "chat"))
    ) {
        return false;
    }
    const states = model.capabilityStates;
    if (states) {
        return (
            states[purpose]?.automatic !== false &&
            (!requiresChat(purpose) || states.chat?.automatic !== false)
        );
    }
    if (purpose === "chat") return automaticChatCandidate(model);
    return true;
}

export function effectiveCapability(
    model: AiModelDto,
    purpose: ModelPurpose,
): boolean {
    if (
        model.missing ||
        !model.enabled ||
        !model.visibleToUsers ||
        model.providerEnabled === false
    )
        return false;
    if (requiresChat(purpose) && (!model.supportsText || !model.supportsStreaming)) return false;
    const state = model.capabilityStates?.[purpose];
    if (state) return state.effective && state.status !== "failed";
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

export type ReconcilableToolKey = "documents" | "apps" | "images" | "webSearch";

const functionToolKeys: readonly ("documents" | "apps" | "images")[] = [
    "documents",
    "apps",
    "images",
];

/**
 * Returns enabled tool keys that are incompatible with `model` (filtered to `eligibleKeys` if provided).
 * Matches `matchModelsForRequirements` and backend `chat-plan.ts`, including Gemini native search vs function tools.
 */
export function incompatibleToolsForModel(params: {
    model: AiModelDto;
    tools: ToolsConfig;
    externalWebSearch: boolean;
    eligibleKeys?: readonly ReconcilableToolKey[];
}): ReconcilableToolKey[] {
    const { model, tools, externalWebSearch, eligibleKeys } = params;
    const supportsChat = effectiveCapability(model, "chat");
    const supportsTools = effectiveCapability(model, "tools");
    const canExternalSearch = externalWebSearch && supportsChat;
    const canNativeSearch = effectiveCapability(model, "nativeWebSearch");
    const canSearch = canExternalSearch || canNativeSearch;
    const eligible = new Set<ReconcilableToolKey>(
        eligibleKeys ?? ["documents", "apps", "images", "webSearch"],
    );
    const incompatible: ReconcilableToolKey[] = [];

    if (!supportsTools) {
        for (const key of functionToolKeys) {
            if (tools[key] && eligible.has(key)) incompatible.push(key);
        }
    }
    if (tools.webSearch && !canSearch && eligible.has("webSearch")) {
        incompatible.push("webSearch");
    }

    // Gemini native search cannot share a request with custom function tools when external search is absent.
    if (
        !canExternalSearch &&
        canNativeSearch &&
        model.nativeWebSearchMode === "gemini_native"
    ) {
        const remainingFnTools = functionToolKeys.filter(
            (key) => Boolean(tools[key]) && !incompatible.includes(key),
        );
        const webSearchStillActive =
            Boolean(tools.webSearch) && !incompatible.includes("webSearch");
        if (webSearchStillActive && remainingFnTools.length > 0) {
            if (eligible.has("webSearch")) {
                incompatible.push("webSearch");
            } else if (remainingFnTools.every((key) => eligible.has(key))) {
                incompatible.push(...remainingFnTools);
            }
        }
    }

    return incompatible;
}

export interface ModelMatchResult<T extends AiModelDto = AiModelDto> {
    compatible: boolean;
    missing: ModelPurpose[];
    sameProviderCandidate: T | null;
    anyCandidate: T | null;
}

/**
 * Pure capability matching helper shared by frontend and backend.
 * Evaluates all required purposes against the active model; when incompatible,
 * prefers a compatible default/stable model inside the SAME provider before
 * suggesting a cross-provider candidate (never silently crossing billing scopes).
 */
export function matchModelsForRequirements<T extends AiModelDto>(params: {
    models: readonly T[];
    currentModel: T | null;
    required: readonly ModelPurpose[];
    externalWebSearch?: boolean;
    reasoningEffort?: string;
    hasTools?: boolean;
    /** Suggestions require an explicit user action before changing recipients. */
    manualSuggestion?: boolean;
}): ModelMatchResult<T> {
    const {
        models,
        currentModel,
        required,
        externalWebSearch = false,
        reasoningEffort,
        hasTools = required.includes("tools"),
    } = params;
    const satisfies = (model: T, purpose: ModelPurpose) => {
        if (purpose === "reasoning") {
            if (!effectiveCapability(model, "reasoning")) return false;
            if (
                reasoningEffort &&
                !model.reasoningEfforts.includes(
                    reasoningEffort as (typeof model.reasoningEfforts)[number],
                )
            ) {
                return false;
            }
            return true;
        }
        // Gemini native search and custom function tools require separate channels.
        if (purpose === "nativeWebSearch") {
            if (externalWebSearch && effectiveCapability(model, "chat")) {
                return true;
            }
            if (!effectiveCapability(model, "nativeWebSearch")) return false;
            if (hasTools && model.nativeWebSearchMode === "gemini_native") return false;
            return true;
        }
        return effectiveCapability(model, purpose);
    };
    const allPurposes: readonly ModelPurpose[] = required.includes("chat")
        ? required
        : ["chat", ...required];
    const missing = currentModel
        ? allPurposes.filter((purpose) => !satisfies(currentModel, purpose))
        : [...allPurposes];
    if (currentModel && missing.length === 0) {
        return {
            compatible: true,
            missing: [],
            sameProviderCandidate: null,
            anyCandidate: null,
        };
    }
    const eligible = models.filter(
        (m) =>
            m.enabled &&
            m.visibleToUsers &&
            m.providerEnabled !== false &&
            (params.manualSuggestion ? !m.deprecated : automaticChatCandidate(m)) &&
            allPurposes.every((purpose) => satisfies(m, purpose)),
    );
    const pickBest = (list: readonly T[]): T | null =>
        [...list].sort((a, b) => {
            const defDiff = Number(Boolean(b.isDefault)) - Number(Boolean(a.isDefault));
            if (defDiff !== 0) return defDiff;
            return a.modelId.localeCompare(b.modelId);
        })[0] ?? null;
    const sameProviderCandidate = currentModel
        ? pickBest(eligible.filter((m) => m.providerId === currentModel.providerId))
        : null;
    const anyCandidate = sameProviderCandidate ?? pickBest(eligible);
    return {
        compatible: false,
        missing,
        sameProviderCandidate,
        anyCandidate,
    };
}
