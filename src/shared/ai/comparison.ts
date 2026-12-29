import type { SourceSelection } from "./sources.ts";
import type { TaskSnapshot } from "./tasks.ts";

export const comparisonModes = {
    parallel: "并行回答",
    review: "交叉审阅",
    synthesis: "综合回答",
} as const;
export type ComparisonMode = keyof typeof comparisonModes;
export interface ComparisonRef {
    id: string;
    digest: string;
}
export interface ComparisonTarget {
    modelPk: string;
    configurationId: string;
}
export interface ComparisonRequest {
    conversationId: string;
    expectedBranchRevision: number;
    expectedRevision: number;
    question: ComparisonRef;
    mode: ComparisonMode;
    targets: ComparisonTarget[];
    answers: ComparisonRef[];
    sources: SourceSelection[];
    allowForwarding: boolean;
}
export interface ComparisonText extends ComparisonRef {
    text: string;
}
export interface ComparisonAnswer extends ComparisonText {
    providerId: string | null;
    modelId: string | null;
    providerName: string | null;
    inputTokens: number | null;
    outputTokens: number | null;
    mode?: ComparisonMode;
    used?: string[];
    missing?: string[];
}
export interface ComparisonChild {
    providerId: string;
    modelId: string;
    providerName: string;
    messageId?: string;
    error?: string;
}
export interface ComparisonProgress {
    mode: ComparisonMode;
    children: ComparisonChild[];
}
export interface ComparisonView {
    question: ComparisonText;
    answers: ComparisonAnswer[];
    tasks: TaskSnapshot[];
    branchRevision: number;
    revision: number;
}
