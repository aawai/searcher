export interface HistoryQuery {
    query?: string;
    spaceId?: string;
    role?: "assistant" | "user";
    modelId?: string;
    providerId?: string | null;
    from?: number;
    to?: number;
    hasAttachment?: boolean;
    hasDocument?: boolean;
    documentId?: string;
    scope?: "title" | "message";
    view?: "recent" | "pinned" | "archived" | "favorite" | "closed";
    cursor?: string;
    limit?: number;
}

export interface HistoryFacets {
    models: { modelId: string; providerId: string | null; label: string }[];
    documents: { id: string; label: string }[];
}
export interface HistoryHit {
    conversationId: string;
    title: string;
    spaceId: string | null;
    spaceName: string | null;
    messageId: string | null;
    branchAnchor: string | null;
    role: "assistant" | "user" | null;
    modelId: string | null;
    createdAt: number;
    favoriteAt: number | null;
    snippet: string;
}

export interface HistoryPage {
    items: HistoryHit[];
    total: number;
    nextCursor: string | null;
}
