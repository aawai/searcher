export interface SourceSelection {
    sourceId: string;
    versionId: string;
    revision: number;
}
export interface SourceOrigin {
    messageId: string | null;
    conversationId: string | null;
    modelId: string | null;
    providerId: string | null;
    evidence: {
        id: string;
        version?: number | string;
        versionId?: string;
        chunkId?: string;
    }[];
}
export interface SourceVersion extends SourceSelection {
    spaceId: string;
    title: string;
    version: number;
    current: boolean;
    kind: "file" | "text" | "document" | "answer" | "image" | "attachment";
    documentId: string | null;
    documentVersion: number | null;
    generated: SourceOrigin | null;
    size: number;
    characters: number;
    chunks: number;
    gaps: string[];
    assetId: string | null;
    createdAt: number;
    available: boolean;
}
export interface SourceChunk {
    sourceId: string;
    versionId: string;
    version: number;
    chunkId: string;
    index: number;
    start: number;
    end: number;
    location: string;
    text: string;
    title: string;
    generated: boolean;
}
export interface SourceScope {
    userId: string;
    spaceId: string | null;
    versions: SourceVersion[];
}
export const SOURCE_LIMITS = {
    file: 16 * 1024 * 1024,
    batch: 48 * 1024 * 1024,
    count: 20,
    account: 256 * 1024 * 1024,
    space: 200,
    characters: 2000000,
};
export interface SourceImport {
    title: string;
    kind: SourceVersion["kind"] | "reuse";
    text?: string;
    gaps?: string[];
    documentId?: string;
    documentVersion?: number;
    messageId?: string;
    assetId?: string;
    imageId?: string;
    confirmed?: boolean;
    attachmentIndex?: number;
    reuse?: SourceSelection;
    replace?: SourceSelection;
    separate?: boolean;
}
export interface SourceItem {
    id: string;
    title: string;
    revision: number;
    spaceId: string;
    current: SourceVersion | null;
    pending: {
        versionId: string;
        taskId: string | null;
        status: string;
    } | null;
}
export interface SourceList {
    items: SourceItem[];
    used: number;
    name: string;
    storage?: { used: number; limit: number };
}
export interface SourceCandidates {
    documents: {
        title: string;
        documentId: string;
        documentVersion: number;
        folder: string | null;
        folderId: string | null;
        size: number;
        preview: string;
    }[];
    attachments: {
        title: string;
        messageId: string;
        attachmentIndex: number;
        conversation: string;
        size: number;
        preview: string | null;
    }[];
}
export interface SourceDetail {
    version: SourceVersion;
    history: SourceVersion[];
    chunks: SourceChunk[];
}
export interface SourceImpact {
    rows: {
        id: string;
        spaceId: string;
        name: string;
        revision: number;
        current: number;
    }[];
    token: string;
}
