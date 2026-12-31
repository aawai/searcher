import type { AiConversationDto } from "@shared/ai/types.ts";
import { isCustomImageSize, type ImageRequest, type ImageTarget } from "@shared/ai/image-studio.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
import { api, json } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { useAiPolicy } from "./ai-access.tsx";

export function imageScope({ conversation, spaceId, historyEnabled }: {
    conversation: AiConversationDto | null;
    spaceId?: string | null;
    historyEnabled: boolean;
}) {
    return {
        conversationId: conversation?.id ?? null,
        spaceId: (conversation ? conversation.spaceId : spaceId) ?? null,
        historyEnabled: conversation?.historyEnabled ?? historyEnabled,
        expectedRevision: conversation?.revision ?? 0,
        expectedBranchRevision: conversation?.branchRevision ?? 0,
        expectedActiveLeafMessageId: conversation?.activeLeafMessageId ?? null,
    };
}

export function targetLabel(target: ImageTarget) {
    return `${target.modelId} · ${target.providerName}`;
}
export function targetOwner(target: ImageTarget) {
    return target.scope === "system" ? "共享" : "个人";
}
export function selectTarget(targets: ImageTarget[] | undefined, editing: boolean, model = "") {
    if (!targets || (!model && targets.some((item) => item.invalidDefault))) return;
    return targets.find((item) => item.edit === editing &&
        (model ? item.modelPk === model : item.preferred || targets.length === 1));
}
export function supportsSize(target: ImageTarget, size: string) {
    return target.sizes.includes(size) || (target.supportsCustomSize && isCustomImageSize(size));
}

export function useAuthorizeImage() {
    const { refresh } = useAiPolicy();
    return async (payload: ImageRequest) => {
        const next = await refresh();
        if (next.state !== "ready" || next.policy.images !== "send" ||
            (Boolean(payload.spaceId) && next.policy.spaces !== "send") ||
            (payload.sourceId?.startsWith("source:") && next.policy.knowledge !== "send"))
            throw new Error("当前不能发送此图片请求。");
    };
}

export function sendImage(payload: ImageRequest, keys: Map<string, string>, signal: AbortSignal, expectedUserId?: string, proposalId?: string) {
    // 与任务服务一样，忽略对象字段顺序，但保留每张图的顺序。
    const fingerprint = JSON.stringify([proposalId, payload], (_, value) =>
        value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
            : value,
    );
    let requestKey = keys.get(fingerprint);
    if (!requestKey) {
        requestKey = createRandomId();
        keys.set(fingerprint, requestKey);
    }
    return api<TaskSnapshot>("/api/ai/tasks", {
        ...json("POST", {
            requestKey,
            kind: payload.edit ? "image-editing" : "image-generation",
            payload,
        }),
        expectedUserId,
        signal,
    });
}
