import type {
    AiCapabilitiesDto,
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
    AiProviderDto,
    AttachmentInput,
    GenerationConfig,
    MessageContentPart,
    ReasoningEffort,
    SourceCitation,
    ToolsConfig,
} from "@shared/ai/types.ts";

export type {
    AiCapabilitiesDto,
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
    AiProviderDto,
    AttachmentInput,
    GenerationConfig,
    MessageContentPart,
    ReasoningEffort,
    SourceCitation,
    ToolsConfig,
};

export const CANONICAL_REASONING_EFFORTS: readonly ReasoningEffort[] = [
    "none",
    "auto",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
] as const;

export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
    none: "关闭",
    minimal: "极低",
    low: "低",
    medium: "中",
    high: "高",
    xhigh: "极高",
    max: "最高",
    auto: "自动",
};

export interface AttachmentItem extends AttachmentInput {
    file?: File;
    status?: "uploading" | "ready" | "error";
    error?: string;
}

export interface StreamMeta {
    type: "meta";
    taskId?: string;
    activeLeafMessageId?: string | null;
    branchRevision?: number;
    revision?: number;
    conversationId: string;
    userMessageId?: string;
    assistantMessageId?: string;
    title?: string;
    providerId?: string;
    modelId?: string;
    temporaryLease?: { id: string; expiresAt: number };
}

export type AskMessageDto = AiMessageDto & {
    failureReason?: string;
};

export interface ConversationFullData {
    conversation: AiConversationDto;
    messages: AskMessageDto[];
}
