export type TaskStatus =
    | "queued"
    | "running"
    | "cancel_requested"
    | "succeeded"
    | "partial"
    | "failed"
    | "cancelled"
    | "unknown";
export interface TaskBudget {
    maxCalls: number;
    maxImages: number;
    maxDurationMs: number;
    maxCostMicros: number | null;
    currency: string;
}
export interface TaskRequest {
    requestKey: string;
    kind: string;
    payload: unknown;
    confirmUnknownCost?: boolean;
    budget?: Partial<TaskBudget>;
    predecessorId?: string;
}
export interface TaskSnapshot {
    taskId: string;
    kind: string;
    conversationId: string | null;
    providerId: string;
    modelId: string;
    status: TaskStatus;
    seq: number;
    generation: number;
    resultId: string | null;
    progress: unknown;
    reason: string | null;
    createdAt: number;
    updatedAt: number;
    budget: TaskBudget;
    attempts: TaskAttempt[];
}
export interface TaskAttempt {
    attemptId: string;
    providerId: string;
    modelId: string;
    status: "prepared" | "dispatching" | "settled" | "released" | "unknown";
    upperMicros: number | null;
    costMicros: number | null;
    personalCostMicros?: number | null;
    currency: string;
    priceVersion: string | null;
    durationMs: number | null;
    inputTokens: number | null;
    outputTokens: number | null;
    images: number;
    upstreamId: string | null;
    overLimit: boolean;
}
export interface UsageLimits extends TaskBudget {
    maxConcurrent: number;
    maxStorageBytes: number;
}
export interface UsageReport {
    reservedMs: number;
    pending: {
        taskId: string;
        attemptId: string;
        providerId: string;
        modelId: string;
        currency: string;
        upperMicros: number | null;
        dispatchedAt: number;
    }[];
    limits: UsageLimits;
    calls: number;
    images: number;
    durationMs: number;
    storageBytes: number;
    reclaimableBytes: number;
    unknown: number;
    overLimit: boolean;
    totals: {
        currency: string;
        settledMicros: number;
        reservedMicros: number;
    }[];
    revision: number;
}
export function isTaskActive(status: TaskStatus) {
    return (
        status === "queued" ||
        status === "running" ||
        status === "cancel_requested"
    );
}

export interface TaskDelta {
    taskId: string;
    seq: number;
    generation: number;
    changes: Partial<
        Pick<
            TaskSnapshot,
            | "conversationId"
            | "status"
            | "resultId"
            | "progress"
            | "reason"
            | "updatedAt"
            | "attempts"
        >
    >;
    textDelta?: string;
}
export type TaskEvent = TaskSnapshot | TaskDelta;
export function mergeTaskEvent(
    previous: TaskSnapshot | undefined,
    event: TaskEvent,
): TaskSnapshot {
    if (previous?.taskId === event.taskId && event.seq <= previous.seq)
        return previous;
    if (!("changes" in event)) return event;
    if (
        !previous ||
        previous.taskId !== event.taskId ||
        event.generation !== previous.generation ||
        event.seq !== previous.seq + 1
    )
        throw new Error("任务进度中断，请重新获取快照");
    const next = { ...previous, ...event.changes, seq: event.seq };
    if (event.textDelta !== undefined) {
        const old = previous.progress;
        if (
            !old ||
            typeof old !== "object" ||
            !("text" in old) ||
            typeof old.text !== "string"
        )
            throw new Error("任务文本已变化，请重新获取快照");
        next.progress = {
            ...(next.progress as Record<string, unknown>),
            text: old.text + event.textDelta,
        };
    }
    return next;
}
