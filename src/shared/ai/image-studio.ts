import type { ProviderScope } from "./types.ts";

export const imageRatios = ["auto", "1:1", "16:9", "9:16", "4:3", "3:4"] as const;
export const geminiRatios = [...imageRatios, "21:9", "3:2", "2:3"] as const;

export function openAiImageSize(size: string) {
    switch (size) {
        case "1:1": return "1024x1024";
        case "16:9":
        case "4:3": return "1536x1024";
        case "9:16":
        case "3:4": return "1024x1536";
        default: return size;
    }
}

export function isCustomImageSize(size: string) {
    return /^\d{3,4}x\d{3,4}$/.test(size) &&
        size.split("x").every((edge) => Number(edge) >= 256 && Number(edge) <= 4096);
}

export interface ImageSpecItem {
    size: string;
    prompt?: string;
}
export interface ImagePendingPart {
    type: "image-pending";
    taskId: string;
    position: number;
    size: string;
    prompt: string;
}
export interface ImageFailedPart extends Omit<ImagePendingPart, "type"> {
    type: "image-failed";
    reason?: string;
    uncertain?: boolean;
    modelPk?: string;
    sourceId?: string | null;
    edit?: boolean;
}
export interface ImageProposalPart {
    type: "image-proposal";
    prompt: string;
    size?: string;
    items?: ImageSpecItem[];
    count: number;
    edit: boolean;
}
export interface ImageResultPart {
    type: "image-result";
    imageId: string;
    assetId: string;
    sourceId: string | null;
    prompt: string;
    modelPk: string;
    modelId: string;
    providerName: string;
    size: string;
    mimeType: string;
    position: number;
    requestedCount?: number;
    taskId: string;
    bytes: number;
}
export interface GalleryItem extends ImageResultPart {
    conversationId: string;
    messageId: string;
    createdAt: number;
    title: string;
}
export interface ImageTarget {
    scope: ProviderScope;
    modelPk: string;
    modelId: string;
    providerName: string;
    origin: string;
    configurationId: string;
    sizes: string[];
    supportsCustomSize: boolean;
    edit: boolean;
    preferred: boolean;
    invalidDefault?: boolean;
}
export interface ImageRequest {
    conversationId: string | null;
    spaceId: string | null;
    historyEnabled: boolean;
    expectedRevision: number;
    expectedBranchRevision: number;
    expectedActiveLeafMessageId: string | null;
    modelPk: string;
    configurationId: string;
    prompt: string;
    count: number;
    size: string;
    items?: ImageSpecItem[];
    sourceId: string | null;
    edit: boolean;
}
export type ImageRecoveryScope = Pick<ImageRequest,
    "conversationId" | "spaceId" | "historyEnabled" | "expectedRevision" |
    "expectedBranchRevision" | "expectedActiveLeafMessageId">;
export type RecoveredImageDraft = Pick<ImageRequest,
    "prompt" | "edit" | "sourceId" | "modelPk" | "size"> & { count: 1 };
export interface GalleryPage {
    items: GalleryItem[];
    total: number;
    bytes: number;
    next: string | null;
}
