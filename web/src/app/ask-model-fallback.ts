import { pickDefaultModelId } from "../features/ask/ask-ui-helpers.ts";

export interface ConversationModelResolution {
    modelId: string | null;
    fallbackNotice: string | null;
}

/**
 * Resolves which model should be selected when opening an existing conversation.
 * If its saved model is offline and other models are available, falls back to
 * the default available model with a non-blocking notice.
 */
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
        return { modelId: null, fallbackNotice: null };
    }
    const previousModel = models.find((model) =>
        model.providerId === activeMessage.providerId &&
        model.modelId === activeMessage.modelId
    );
    if (previousModel) {
        return { modelId: previousModel.id, fallbackNotice: null };
    }
    const fallbackModelId = pickDefaultModelId(models);
    if (!fallbackModelId) {
        return { modelId: null, fallbackNotice: null };
    }
    const fallbackModel = models.find((model) => model.id === fallbackModelId);
    const label = fallbackModel?.displayName ?? fallbackModel?.modelId ??
        "默认模型";
    return {
        modelId: fallbackModelId,
        fallbackNotice: `原模型已下线，已自动切换至 ${label}`,
    };
}
