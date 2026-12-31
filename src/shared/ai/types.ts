import type { GenerationConfig, ReasoningEffort } from "./reasoning.ts";
import type { ImageFailedPart, ImagePendingPart, ImageProposalPart, ImageResultPart } from "./image-studio.ts";
import type { ChatSuggestion, ModelFields, ProviderSelection } from "./provider-preview.ts";
import type { AuthMode, ProtocolChoice, ProviderProtocol } from "./provider-protocol.ts";
import type {
    DiscoveryMode,
    NativeWebSearchMode,
    ReasoningCapabilitySource,
    ReasoningOverride,
} from "./model-capabilities.ts";

export {
    CANONICAL_REASONING_EFFORTS,
    type GenerationConfig,
    type ReasoningEffort,
} from "./reasoning.ts";
export {
    type DiscoveryMode,
    NATIVE_WEB_SEARCH_MODES,
    type NativeWebSearchMode,
    type NativeWebSearchOverride,
    type ReasoningCapability,
    type ReasoningCapabilitySource,
    type ReasoningCapabilityStatus,
    type ReasoningOverride,
} from "./model-capabilities.ts";

import { ICON_STYLE_IDS } from "@shared/icon-prompts.ts";

export type ProviderScope = "system" | "user";
export const IMAGE_PROTOCOLS = ["openai", "gemini"] as const;
export type ImageProtocol = (typeof IMAGE_PROTOCOLS)[number];
export const LOGO_STYLES = ICON_STYLE_IDS;

export type LogoStyle = string;

export const WEB_SEARCH_PROVIDER_TYPES = [
    "searxng",
    "brave",
    "serper",
    "google_cse",
] as const;
export type WebSearchProviderType = (typeof WEB_SEARCH_PROVIDER_TYPES)[number];

export interface AiWebSearchConfigDto {
    source: "db" | "env" | "none";
    enabled: boolean;
    providerType: WebSearchProviderType | null;
    baseUrl: string | null;
    googleCseCx: string | null;
    hasApiKey: boolean;
    apiKeyMasked: string;
    preferNative: boolean;
    updatedAt: number | null;
}

export interface UpdateAiWebSearchConfigInput {
    providerType: WebSearchProviderType;
    enabled: boolean;
    baseUrl?: string | null;
    apiKey?: string | null;
    googleCseCx?: string | null;
    preferNative?: boolean;
}

export interface TestWebSearchResultDto {
    ok: boolean;
    mode: string;
    latencyMs: number;
    resultCount: number;
    sampleTitles?: string[];
    snippet?: string;
    message: string;
}

export interface AiProviderDto {
    protocol?: ProviderProtocol;
    authMode?: AuthMode;
    id: string;
    ownerUserId: string | null;
    scope: ProviderScope;
    name: string;
    baseUrl: string;
    apiKeyMasked: string;
    discoveryMode: DiscoveryMode;
    sharedUsagePending?: boolean;
    manualOnly?: boolean;
    enabled: boolean;
    createdAt: number;
    updatedAt: number;
}

export interface AiModelDto {
    chatSuggestion?: ChatSuggestion;
    protocol?: ProviderProtocol;
    providerName?: string;
    alias?: string;
    fields?: ModelFields;
    deprecated?: boolean;
    manual?: boolean;
    missing?: boolean;
    suggestedImageGeneration?: boolean;
    supportsImageGeneration?: boolean;
    supportsImageEditing?: boolean;
    imageProtocol?: ImageProtocol;
    configurationId?: string;
    capabilityStates?: import("./capability.ts").CapabilityMatrix;
    capabilityConfidence?: "tentative" | "verified";
    id: string;
    providerId: string;
    modelId: string;
    displayName: string;
    enabled: boolean;
    visibleToUsers: boolean;
    isDefault: boolean;
    providerEnabled?: boolean;
    supportsText: boolean;
    supportsVision: boolean;
    supportsTools: boolean;
    supportsStreaming: boolean;
    supportsReasoning: boolean;
    reasoningEfforts: ReasoningEffort[];
    defaultReasoningEffort: ReasoningEffort | null;
    reasoningCapabilitySource: ReasoningCapabilitySource;
    isReasoningStrict?: boolean;
    nativeWebSearchMode?: NativeWebSearchMode;
    metadataJson?: string | null;
    updatedAt: number;
}

export interface CreateProviderInput extends ProviderSelection {
    protocol?: ProtocolChoice;
    authMode?: AuthMode;
    requestKey?: string;
    name: string;
    baseUrl: string;
    apiKey?: string;
    scope?: ProviderScope;
    discoveryMode?: DiscoveryMode;
    enabled?: boolean;
}

export interface UpdateProviderInput {
    protocol?: ProtocolChoice;
    authMode?: AuthMode;
    approveSharedUsage?: boolean;
    expectedUpdatedAt?: number;
    name?: string;
    baseUrl?: string;
    apiKey?: string;
    scope?: ProviderScope;
    discoveryMode?: DiscoveryMode;
    enabled?: boolean;
}

export interface UpdateModelInput {
    alias?: string | null;
    convertToManual?: boolean;
    reset?: "all" | "chat" | "vision" | "tools" | "reasoning" | "nativeWebSearch" | "imageGeneration" | "imageEditing" | "imageProtocol";
    resetCapabilities?: boolean;
    supportsText?: boolean;
    supportsTools?: boolean;
    supportsImageGeneration?: boolean;
    supportsImageEditing?: boolean;
    imageProtocol?: ImageProtocol;
    displayName?: string;
    enabled?: boolean;
    visibleToUsers?: boolean;
    isDefault?: boolean;
    reasoningOverride?: ReasoningOverride | null;
    nativeWebSearchMode?: NativeWebSearchMode;
    supportsVision?: boolean;
    metadataJson?: string | null;
}

export interface DiscoveredModel {
    id: string;
    displayName?: string;
    supportsText?: boolean;
    supportsVision?: boolean;
    supportsTools?: boolean;
    supportsStreaming?: boolean;
}

export interface ConversationInteraction {
    /** Omitted keeps legacy continuation; null selects automatically; a string fixes the model row. */
    modelPk?: string | null;
    /** Missing flags inherit. Preferences never grant permission to send. */
    tools?: ToolsConfig;
}

export interface AiConversationDto {
    /** Valid automatic history boundary in this conversation snapshot. */
    summaryThroughId?: string;
    /** Only identifiers and range markers are needed for local routing. */
    pinnedReferences?: Pick<import("./context.ts").ContextReference, "type" | "id" | "start">[];
    interaction?: ConversationInteraction;
    id: string;
    userId: string;
    title: string;
    historyEnabled: boolean;
    activeLeafMessageId?: string | null;
    branchRevision?: number;
    revision?: number;
    spaceId?: string | null;
    titleManual?: boolean;
    pinnedAt?: number | null;
    archivedAt?: number | null;
    favoriteAt?: number | null;
    closedAt?: number | null;
    temporaryLease?: { id: string; expiresAt: number };
    systemInstruction?: string | null;
    deletedAt?: number | null;
    createdAt: number;
    updatedAt: number;
}

export interface ConversationPatch {
    /** Complete replacement, guarded by expectedRevision. */
    interaction?: ConversationInteraction;
    title?: string;
    historyEnabled?: boolean;
    confirmTemporary?: boolean;
    activeLeafMessageId?: string | null;
    expectedBranchRevision?: number;
    expectedRevision?: number;
    expectedSpaceRevision?: number;
    systemInstruction?: string | null;
    spaceId?: string | null;
    pinned?: boolean;
    archived?: boolean;
    favorite?: boolean;
    closed?: boolean;
}

export type MessageRole = "system" | "user" | "assistant";
export type MessageStatus = "streaming" | "complete" | "interrupted" | "failed";

export interface WebSourceCitation {
    type?: "web";
    title: string;
    url: string;
    snippet?: string;
}

export interface DocumentSourceCitation {
    version?: number;
    start?: number;
    end?: number;
    type: "document";
    documentId: string;
    title: string;
    snippet?: string;
}

export type SourceCitation = WebSourceCitation | DocumentSourceCitation;

export interface TextContentPart {
    type: "text";
    text: string;
}

export interface AttachmentPart {
    type: "attachment";
    id: string;
    name: string;
    mimeType: string;
    size?: number;
    url?: string;
    data?: string;
}

export interface ToolCallPart {
    type: "tool-call";
    callId: string;
    toolName: "documents" | "apps" | "webSearch";
    args: Record<string, unknown>;
}

export interface ToolResultPart {
    type: "tool-result";
    callId: string;
    toolName: "documents" | "apps" | "webSearch";
    result: unknown;
    error?: string;
    durationMs?: number;
}

export interface SourcesPart {
    type: "sources";
    sources: SourceCitation[];
}

export interface MetricsPart {
    type: "metrics";
    durationMs: number;
    firstTokenMs?: number | null;
    toolDurationMs?: number;
}

export type MessageContentPart =
    | TextContentPart
    | AttachmentPart
    | ToolCallPart
    | ToolResultPart
    | SourcesPart
    | MetricsPart
    | { type: "image-deleted"; position?: number }
    | { type: "research-report"; taskId: string; title: string; evidenceCount: number }
    | ImagePendingPart
    | ImageFailedPart
    | ImageResultPart
    | ImageProposalPart;
export interface AiMessageDto {
    id: string;
    conversationId: string;
    parentMessageId: string | null;
    role: MessageRole;
    content: string;
    /** Persisted visible text when it differs from the original message. */
    projection?: string;
    parts?: MessageContentPart[];
    favoriteAt?: number | null;
    excluded?: boolean;
    sideThreadId?: string | null;
    unloaded?: boolean;
    /** Image input on an unloaded user node; no attachment bytes or names. */
    hasImageInput?: boolean;
    context?: import("./context.ts").MessageContext;
    providerId: string | null;
    modelId: string | null;
    status: MessageStatus;
    uncertainOutcome?: boolean;
    variantGroupId: string | null;
    inputTokens: number | null;
    outputTokens: number | null;
    createdAt: number;
}

export interface AttachmentInput {
    id: string;
    name: string;
    type: "image" | "text";
    mimeType: string;
    data: string;
    size?: number;
}

export interface ToolsConfig {
    documents?: boolean;
    apps?: boolean;
    webSearch?: boolean;
    images?: boolean;
}

export interface ChatStreamRequest extends GenerationConfig {
    /** Resolved IDs came from automatic routing, not an explicit model selection. */
    automaticModel?: boolean;
    /** Only for creation of a non-temporary conversation. */
    interaction?: ConversationInteraction;
    /** Enabled tools following personal defaults; omitted for explicit choices or legacy clients. */
    inheritedTools?: Array<"documents" | "apps" | "webSearch">;
    entry?: "editor" | "inline";
    conversationId?: string;
    providerId?: string;
    modelId?: string;
    message: string;
    parentMessageId?: string;
    expectedActiveLeafMessageId?: string | null;
    expectedBranchRevision?: number;
    expectedRevision?: number;
    spaceId?: string | null;
    sideThreadId?: string;
    context?: import("./context.ts").ContextSelection;
    previewId?: string;
    requestKey?: string;
    confirmUnknownCost?: boolean;
    configurationId?: string;
    editMessageId?: string;
    regenerateMessageId?: string;
    historyEnabled?: boolean;
    systemInstruction?: string;
    attachments?: AttachmentInput[];
    tools?: ToolsConfig;
}

export interface AiCapabilitiesDto {
    models?: AiModelDto[];
    defaults?: import("./capability.ts").PurposeDefaults;
    withdrawnDefault?: boolean;
    tools: {
        documents: boolean;
        apps: boolean;
        webSearch: boolean;
    };
    webSearch?: {
        externalConfigured: boolean;
        externalProvider: WebSearchProviderType | null;
        preferNative: boolean;
    };
    attachments: {
        maxFiles: number;
        maxImageSize: number;
        maxTextSize: number;
        allowedImageMimeTypes: string[];
        allowedTextMimeTypes: string[];
    };
}
