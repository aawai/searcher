import type { HistoryAnchor } from "./spaces.ts";
import type { SourceSelection } from "./sources.ts";

export type AnswerMode = "normal" | "strict" | "combined";
export type ReadingMode = "auto" | "relevant" | "full" | "analyze";
export interface ContextReference {
    type: "document" | "conversation" | "message" | "source";
    id: string;
    version?: number;
    versionId?: string;
    revision?: number;
    start?: number;
    end?: number;
    policy?: "snapshot" | "follow" | "once";
}
export interface ContextSelection {
    references?: ContextReference[];
    sources?: SourceSelection[];
    mode?: AnswerMode;
    reading?: ReadingMode;
    excludeMemoryIds?: string[];
    omittedIds?: string[];
    background?: string;
    skipSummary?: boolean;
    excludeHistoricalImages?: boolean;
    expectedSpaceRevision?: number;
}
export interface ContextEntry extends ContextReference {
    /** Only a resolved, user-selected document range can be an edit anchor. */
    origin?: "selection" | "tool";
    conversationId?: string;
    title: string;
    reason?: string;
    updated?: boolean;
    historical?: boolean;
    selectedVersion?: number;
    selectedVersionId?: string;
}
export interface EvidenceAnchor {
    key: string;
    sourceId: string;
    versionId: string;
    version: number;
    chunkId: string;
    title: string;
    location: string;
    generated: boolean;
    start: number;
    end: number;
}
export interface SourceCoverage {
    sourceId: string;
    versionId: string;
    title: string;
    expected: number;
    processed: number;
    failed: number[];
    gaps: string[];
}
export interface MessageContext {
    spaceId?: string | null;
    spaceRevision?: number;
    mode: AnswerMode;
    reading: ReadingMode;
    references: ContextEntry[];
    retrieved: EvidenceAnchor[];
    citations: EvidenceAnchor[];
    coverage: SourceCoverage[];
    verification?:
        | "pending"
        | "verified"
        | "insufficient"
        | "invalid"
        | "partial";
    summary?: boolean;
    memories: { id: string; topic: string; scope: string; revision: number }[];
    historyIds: string[];
    /** Direct edges only. Ancestors are checked through their persisted manifests. */
    inheritedAnswerIds?: string[];
    historyAnchors?: HistoryAnchor[];
    recipient: string;
    model: string;
    estimatedTokens: number;
    batchInputTokens?: number;
    capacity: number | null;
    reservedTokens: number;
    expectedCalls: number;
}
export interface ContextPreview extends MessageContext {
    price?: string;
    previewId: string;
    permitted: string[];
    excluded: string[];
    problems: string[];
    disclosure: string[];
}
export interface ConversationSummary {
    text: string;
    fromId: string;
    throughId: string;
    count: number;
    valid: boolean;
}
export interface ConversationBackground {
    references: ContextReference[];
    summary: ConversationSummary | null;
    revision: number;
}
