import type { AiMessageDto } from "@shared/ai/types.ts";

/** Topology rows omit parts, so load their window before classifying an answer. */
export async function latestChatReply(
    messages: readonly AiMessageDto[],
    leaf: string | null | undefined,
    load: (anchor: string) => Promise<readonly AiMessageDto[]>,
) {
    if (!leaf) return;
    const branch = new Map(messages.map((m) => [m.id, m]));
    let id: string | null = leaf;
    while (id) {
        let message = branch.get(id);
        if (!message) return;
        if (message.role === "assistant" && message.modelId) {
            if (message.unloaded) {
                for (const row of await load(id))
                    if (!row.unloaded) branch.set(row.id, row);
                message = branch.get(id);
                if (!message || message.unloaded)
                    throw new Error("无法读取原对话模型，请重新打开对话。");
            }
            if (!message.parts?.some((p) => p.type === "image-result" || p.type === "image-deleted" ||
                p.type === "image-pending" || p.type === "image-failed" || p.type === "research-report"))
                return message;
        }
        branch.delete(id);
        id = message.parentMessageId;
    }
}
export interface ConversationModelResolution {
    modelId: string | null;
    modelPinned: boolean;
    lockedProviderId: string | null;
    fallbackNotice: string | null;
}

/** A missing recipient requires an explicit choice before any further disclosure. */
export function resolveConversationModelFallback(params: {
    models: readonly {
        id: string;
        providerId: string;
        modelId: string;
        displayName: string;
        isDefault?: boolean;
    }[];
    activeMessage?: {
        providerId?: string | null;
        modelId?: string | null;
    } | null;
}): ConversationModelResolution {
    const { models, activeMessage } = params;
    if (!activeMessage?.modelId) {
        return { modelId: null, modelPinned: false, lockedProviderId: null, fallbackNotice: null };
    }
    const previousModel = models.find(
        (model) =>
            model.providerId === activeMessage.providerId &&
            model.modelId === activeMessage.modelId,
    );
    if (previousModel) {
        return {
            modelId: previousModel.id,
            modelPinned: false,
            lockedProviderId: previousModel.providerId,
            fallbackNotice: null,
        };
    }
    return {
        modelId: null,
        // A deleted provider leaves a null foreign key, not a new draft.
        modelPinned: true,
        lockedProviderId: null,
        fallbackNotice: models.length
            ? "原模型不可用，请选择本轮使用的模型。"
            : null,
    };
}
