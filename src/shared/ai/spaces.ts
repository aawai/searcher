export interface AiSpace {
    id: string;
    name: string;
    instruction: string;
    historySearch: boolean;
    toolPreference: "ask" | "off";
    revision: number;
    createdAt: number;
    updatedAt: number;
}
export interface SpaceSummary extends AiSpace {
    conversationCount: number;
    memoryCount: number;
    sourceCount: number;
}
export interface SpaceConversation {
    id: string;
    title: string;
    updatedAt: number;
}
export type MemoryScope = "global" | "space" | "conversation";
export function memoryTopicKey(topic: string) {
    return topic.normalize("NFKC").trim().toLowerCase();
}
export interface MemoryDraft {
    scope: MemoryScope;
    spaceId?: string | null;
    conversationId?: string | null;
    sourceMessageId?: string | null;
    replace?: { id: string; revision: number };
    topic: string;
    content: string;
    expiresAt?: number | null;
}
export interface AiMemory extends Required<Omit<MemoryDraft, "replace">> {
    id: string;
    sourceConversationId: string | null;
    confirmedAt: number;
    lastUsedAt: number | null;
    revision: number;
    enabled: boolean;
    status: "active" | "expired" | "disabled" | "unavailable";
}
export interface HistoryAnchor {
    conversationId: string;
    messageId: string;
    digest: string;
}
export interface SpaceHistoryHit extends HistoryAnchor {
    text: string;
}
export interface SpaceContext {
    space: AiSpace | null;
    memories: AiMemory[];
    history: SpaceHistoryHit[];
    fingerprint: string;
}
export interface AiChange {
    sequence: number;
    kind: "conversation" | "space" | "source" | "task" | "memory" | "reset";
    id: string;
    revision?: number;
}
export interface MemoryChange {
    expectedRevision: number;
    content?: string;
    enabled?: boolean;
    expiresAt?: number | null;
}
export interface SpaceChange {
    name?: string;
    instruction?: string;
    historySearch?: boolean;
    toolPreference?: AiSpace["toolPreference"];
}
export interface SpaceDecision {
    id: string;
    topic: string;
    content: string;
    conversationId: string;
    title: string;
    sourceMessageId: string | null;
}
export interface SpaceRemovalImpact {
    name: string;
    revision: number;
    conversationCount: number;
    memoryCount: number;
    sourceCount: number;
    token: string;
}
