import type { ProviderScope } from "./types.ts";

export interface ImageProposalPart {
    type: "image-proposal";
    prompt: string;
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
