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
    /** Rendered excerpts require live source access but never grant full-text replay. */
    excerptMessageIds?: string[];
    /** Rendered selection only. Origin IDs without text are exclusions. */
    excerptBackground?: string;
    /** One turn only; never copied to the message manifest. */
    background?: string;
    skipSummary?: boolean;
    excludeHistoricalImages?: boolean;
    expectedSpaceRevision?: number;
}
/** Routing and planning must agree on which pins and full messages survive this turn. */
export function selectContextReferences(selection: ContextSelection, pins?: ContextReference[]) {
    const excerpts = new Set(selection.excerptMessageIds);
    const skip = new Set(selection.omittedIds);
    const explicit = selection.references ?? [];
    for (const ref of explicit)
        if (ref.type === "message" && ref.start !== undefined) excerpts.add(ref.id);
    const background = selection.mode === "strict" ? undefined : pins;
    // Omitting a pin must not put its full message back into automatic history.
    for (const ref of background ?? [])
        if (ref.type === "message" && skip.has(ref.id)) excerpts.add(ref.id);
    const saved = background?.filter((r) =>
        !skip.has(r.id) && !(r.type === "message" && excerpts.has(r.id))) ?? [];
    for (const ref of saved)
        if (ref.type === "message" && ref.start !== undefined) excerpts.add(ref.id);
    const references = [...saved, ...explicit].filter((ref) =>
        ref.type !== "message" || ref.start !== undefined || ref.end !== undefined || !excerpts.has(ref.id));
    return { saved, references, excerpts, skip };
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
    omittedIds?: string[];
    excludeMemoryIds?: string[];
    excludeHistoricalImages?: boolean;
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
    excerptMessageIds?: string[];
    excerptBackground?: string;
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
