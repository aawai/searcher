import type { DatabaseSync } from "node:sqlite";
import type { TaskBudget } from "../../shared/ai/tasks.ts";
export interface TaskTarget {
    connectionFingerprint?: string;
    disclosure?: { scope: string; spaceId?: string | null; estimatedInput?: number; eachTime?: boolean };
    /** Strict evidence refusal without a model call, computed only by the executor. */
    localOnly?: true;
    /** Server-owned mode, never read from caller payloads. */
    interactiveChat?: true;
    recipients?: { providerId: string; modelId: string }[];
    providerId: string;
    modelId: string;
    conversationId?: string | null;
    authorizationVersion: string;
    budget?: Partial<TaskBudget>;
}
export interface TaskIdentity {
    userId: string;
    taskId: string;
    payload: unknown;
    queuedBehind?: boolean;
    predecessor?: {
        resultId: string;
        branchRevision: number;
        revision: number;
    };
}
export interface AttemptQuote {
    purpose?: string;
    durationMs?: number;
    providerId?: string;
    modelId?: string;
    billingScope?: "personal" | "shared";
    reservedTokens?: number;
    images?: number;
    upperMicros?: number | null;
    priceVersion?: string;
    currency?: string;
}
export interface AttemptUsage {
    currency?: string;
    priceVersion?: string | null;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    size?: string;
    quality?: string;
    tools?: number;
    inputImages?: number;
    durationMs?: number;
    costMicros?: number | null;
    inputTokens?: number;
    outputTokens?: number;
    images?: number;
    upstreamId?: string;
}
export interface TaskCompletion {
    status?: "succeeded" | "partial" | "failed";
    resultId?: string;
    reason?: string;
    commit?: (db: DatabaseSync) => void;
    commitCancelled?: (db: DatabaseSync) => void;
    advance?: { branchRevision: number; revision: number };
    finalAttempt?: { attemptId: string; usage: AttemptUsage };
}
export interface TaskContext extends TaskIdentity {
    bindConversation(id: string): Promise<void>;
    signal: AbortSignal;
    budget: TaskBudget;
    checkpoint(progress: unknown, guard?: (db: DatabaseSync) => void): Promise<void>;
    reserve(quote?: AttemptQuote): Promise<string>;
    dispatch(attemptId: string): Promise<void>;
    accepted(attemptId: string, upstreamId: string): Promise<void>;
    settle(
        attemptId: string,
        usage: AttemptUsage,
        commit?: (db: DatabaseSync) => void,
    ): Promise<void>;
}
export interface TaskExecutor {
    /** Bind owned resources atomically with the very first accepted submission. */
    queued?(db: DatabaseSync, input: TaskIdentity, now: number): void;
    interrupt?(db: DatabaseSync, input: TaskIdentity): void;
    authorize(
        input: TaskIdentity,
        phase: "submit" | "claim" | "dispatch" | "result" | "read",
        quote?: AttemptQuote,
    ): Promise<TaskTarget>;
    execute(ctx: TaskContext): Promise<TaskCompletion>;
    guard?(
        db: DatabaseSync,
        input: TaskIdentity,
        phase: "submit" | "claim" | "dispatch" | "result",
        quote?: AttemptQuote,
    ): void;
    guardRead?(db: DatabaseSync, input: TaskIdentity): void;
    /** Read-only provider lookup. Never resubmit; must echo receipt identity. */
    reconcile?(
        input: TaskIdentity,
        attemptId: string,
        upstreamId: string,
    ): Promise<(AttemptUsage & {
        upstreamId: string;
        currency: string;
        priceVersion: string | null;
    }) | null>;
}
