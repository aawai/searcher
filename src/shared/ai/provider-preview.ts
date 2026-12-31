import type { ProviderProtocol } from "./provider-protocol.ts";
import type { ImageProtocol } from "./types.ts";
import type { ReasoningEffort } from "./model-capabilities.ts";

export type CatalogSource = "provider" | "preset" | "suggestion" | "unknown";

/** Proposed overrides only. Not evidence of a successful call to this provider. */
export interface ChatSuggestion {
    vision?: true;
    tools?: true;
    reasoning?: { enabled: true; levels: ReasoningEffort[]; defaultLevel?: ReasoningEffort };
    nativeWebSearch?: { mode: "openai_responses" | "gemini_native" };
}

export interface PreviewModel {
    chatSuggestion?: ChatSuggestion;
    previous?: PreviewModel;
    changed?: boolean;
    /** Existing model protected from edits because the primary catalog is incomplete. */
    locked?: boolean;
    missing?: boolean;
    defaults?: string[];
    manual?: boolean;
    fields?: ModelFields;
    price?: string;
    contextWindow?: number;
    outputLimit?: number;
    id: string;
    displayName: string;
    chat: boolean;
    streaming: boolean;
    vision: boolean;
    tools: boolean;
    imageGeneration: boolean;
    imageEditing: boolean;
    imageProtocol: ImageProtocol;
    source: CatalogSource;
    suggestedImageGeneration?: boolean;
    deprecated?: boolean;
    reasoning?: string[];
}

export interface ProviderPreview {
    imageDefaults?: string;
    protocol?: ProviderProtocol;
    previewId: string;
    complete: boolean;
    models: PreviewModel[];
}

export interface ModelChoice {
    acceptChatSuggestions?: boolean;
    alias?: string;
    id: string;
    chat?: boolean;
    imageGeneration?: boolean;
    imageEditing?: boolean;
    imageProtocol?: ImageProtocol;
}

export interface ProviderSelection {
    expectedImageDefaults?: string;
    replaceDefaults?: boolean;
    previewId?: string;
    requestKey?: string;
    changes?: ModelChoice[];
    manualModels?: ModelChoice[];
    generationDefault?: string;
    editingDefault?: string;
}

export type ModelFields = Record<string, {
    value: unknown;
    source: string;
    version: string;
    updatedAt: number;
    stale?: boolean;
    conflictingSupportAt?: number;
    automatic?: { value: unknown; source: string };
}>;

export interface ApplyProviderPreview extends Omit<ProviderSelection, "manualModels"> {
    previewId: string;
    selected: string[];
}
