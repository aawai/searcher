import { useLayoutEffect, useRef } from "react";
import type { ImageResultPart, ImageSpecItem } from "@shared/ai/image-studio.ts";
import type { TaskSnapshot } from "@shared/ai/tasks.ts";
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
// A denial during a read must outlive a later task refresh that clears it.
export function useImageReadRevocations(blocked?: ReadonlySet<string>) {
    const pending = useRef<Set<string> | null>(null);
    useLayoutEffect(() => {
        if (pending.current && blocked) {
            for (const id of blocked) pending.current.add(id);
        }
    }, [blocked]);
    return pending;
}
export interface ImageVersion {
    id: string;
    sourceId: string | null;
    createdAt: number;
    messageId: string;
    conversationId: string;
}
export function generatedSource(id?: string | null): id is string {
    return !!id && !id.startsWith("source:") && !id.startsWith("attachment:");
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
export function reusable(part: ImageResultPart, sourceTaskId: string | undefined): ImageDraft {
    return {
        prompt: part.prompt,
        count: 1,
        edit: !!part.sourceId,
        sourceId: part.sourceId,
        sourceTaskId,
        modelPk: part.modelPk,
        size: part.size,
    };
}
export interface ImageActions {
    tasks?: readonly TaskSnapshot[];
    conversationId: string | null;
    compose: (draft: ImageDraft) => void;
    open: (conversationId: string, messageId: string) => void;
}
