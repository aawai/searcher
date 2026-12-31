import type { ImageResultPart, ImageSpecItem } from "@shared/ai/image-studio.ts";
export function imageUrl(
    id: string,
    view: "thumb" | "grid" | "original" | "icon" | "download" = "thumb",
) {
    return "/api/ai/images/" + encodeURIComponent(id) + "/file?view=" + view;
}
export function referenceUrl(
    id: string,
    scope: { conversationId: string | null; spaceId: string | null },
) {
    const q = new URLSearchParams({ reference: "true" });
    if (scope.conversationId) q.set("conversationId", scope.conversationId);
    if (scope.spaceId) q.set("spaceId", scope.spaceId);
    return imageUrl(id) + "&" + q;
}
export function fileName(part: ImageResultPart) {
    return "image-" + part.imageId + "." + part.mimeType.split("/")[1];
}
export interface ImageDraft {
    prompt: string;
    edit: boolean;
    count: number;
    sourceId?: string | null;
    sourceLabel?: string;
    sourceTaskId?: string;
    modelPk?: string;
    size?: string;
    items?: ImageSpecItem[];
}
export function reusable(part: ImageResultPart): ImageDraft {
    return {
        prompt: part.prompt,
        count: 1,
        edit: !!part.sourceId,
        sourceId: part.sourceId,
        sourceTaskId: part.taskId,
        modelPk: part.modelPk,
        size: part.size,
    };
}
export interface ImageActions {
    conversationId: string | null;
    compose: (draft: ImageDraft) => void;
    open: (conversationId: string, messageId: string) => void;
}
