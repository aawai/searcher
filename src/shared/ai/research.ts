import type { SourceSelection } from "./sources.ts";
import type { TaskSnapshot } from "./tasks.ts";
import type { EvidenceAnchor } from "./context.ts";
export interface ResearchScope {
    plan: string;
    sources: SourceSelection[];
    pages: string[];
    web: boolean;
}
export interface ResearchChannel {
    name: string;
    version: string;
}
export interface ResearchRequest extends ResearchScope {
    conversationId: string;
    revision: number;
    branchRevision: number;
    spaceId: string | null;
    modelPk: string;
    configurationId: string;
    search: ResearchChannel | null;
    approved: true;
}
export interface ResearchEvidence {
    key: string;
    title: string;
    text: string;
    anchor?: EvidenceAnchor;
    url?: string;
    page?: string;
    query?: string;
}
export interface ResearchState {
    reportVersion?: 2;
    request: ResearchRequest;
    paused: boolean;
    completed: string[];
    evidence: ResearchEvidence[];
    gaps: string[];
    analysis?: string;
    disputes?: string;
    finished?: boolean;
    synthesis?: {
        estimatedTokens: number;
        capacity: number | null;
        reservedTokens: number;
        inputTokens?: number;
        outputTokens?: number;
    };
}
export interface ResearchProgressSnapshot {
    revision: number;
    paused: boolean;
    status: TaskSnapshot["status"];
    step?: string;
    evidenceCount: number;
    hasSources: boolean;
    inSpace: boolean;
}
export interface ResearchRecord extends ResearchState {
    taskId: string;
    revision: number;
    messageId: string | null;
    report: string;
    task: TaskSnapshot;
}
