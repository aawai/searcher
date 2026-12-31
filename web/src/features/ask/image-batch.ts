import type { ImageFailedPart, ImagePendingPart, ImageResultPart } from "@shared/ai/image-studio.ts";
import { isTaskActive, type TaskSnapshot } from "@shared/ai/tasks.ts";
import { uncertainOutcome } from "./GenerationStatus.tsx";
import type { AiMessageDto } from "./types.ts";

export type ImageSlot = ImagePendingPart | ImageFailedPart | ImageResultPart;
export type ImageCell = ImageSlot | { type: "image-deleted"; position?: number };
export function imageCells(message: AiMessageDto) {
    const cells = message.parts?.filter((part): part is ImageCell => part.type === "image-pending" || part.type === "image-failed" ||
        part.type === "image-result" || part.type === "image-deleted");
    if (cells?.every(cell => cell.position !== undefined)) cells.sort((a, b) => a.position! - b.position!);
    return cells;
}
export function imageTask(task: TaskSnapshot) {
    return task.kind === "image-generation" || task.kind === "image-editing";
}

// Historical checks need positions and task identity, never prompts or assets.
export type ImageEvidenceCell = (Pick<ImageSlot, "type" | "taskId" | "position"> & { uncertain?: boolean })
    | Extract<ImageCell, { type: "image-deleted" }>;

interface Checkpoint { count: number; saved: number; failed: number[] }
function checkpoint(progress: unknown, cells: ImageEvidenceCell[], id: string) {
    if (!progress || typeof progress !== "object") return;
    const { count, saved, failed } = progress as Checkpoint;
    if (count !== cells.length || count < 1 || count > 4 || !Number.isInteger(saved) || saved < 0 || !Array.isArray(failed)) return;
    const done = saved + failed.length;
    if (done > count || failed.some((n, i) => !Number.isInteger(n) || n < 1 || n > done || (i && n <= failed[i - 1]))) return;
    for (let i = 0; i < count; i++) {
        const cell = cells[i];
        if (cell.position !== i + 1 || (cell.type !== "image-deleted" && cell.taskId !== id)) return;
        if (i < done && (failed.includes(i + 1) ? cell.type !== "image-failed" :
            cell.type !== "image-result" && cell.type !== "image-deleted")) return;
    }
    return { count, done, failed };
}

// Attempts are ordinal, not slot ids. Only a settled prefix, a matching
// checkpoint and the same message prefix prove which request is in flight.
function serial(task: TaskSnapshot, cells: ImageEvidenceCell[]) {
    if (!Number.isSafeInteger(task.generation) || !Number.isSafeInteger(task.seq)) return;
    const point = checkpoint(task.progress, cells, task.taskId);
    if (!point) return;
    const { done, count } = point;
    const active = isTaskActive(task.status);
    // An interrupted batch is partial after any settled attempt, even a failed one.
    if (task.status === "queued" || (task.status === "partial" && !done)) return;
    for (let i = done; i < count; i++) {
        if (cells[i].type !== (active ? "image-pending" : "image-failed")) return;
    }
    const attempts = task.attempts;
    if (attempts.length < done || attempts.length > Math.min(count, done + 1)) return;
    for (let i = 0; i < attempts.length; i++) {
        const attempt = attempts[i];
        if (!attempt.attemptId || (attempt.requestedImages != null && attempt.requestedImages !== 1) ||
            attempts.some((other, j) => j < i && other.attemptId === attempt.attemptId)) return;
        if (i < done && attempt.status !== "settled") return;
    }
    const next = attempts[done];
    if (next && (active ? next.status !== "prepared" && next.status !== "dispatching" : next.status !== "released")) return;
    return { ...point, dispatching: next?.status === "dispatching" };
}

export function projectImageBatch(id: string, cells: ImageCell[], task?: TaskSnapshot, uncertainMessage = false, now = Date.now()) {
    return imageBatchEvidence(id, cells, task, uncertainMessage, now);
}

export function imageBatchEvidence<Cell extends ImageEvidenceCell>(id: string, cells: Cell[], task?: TaskSnapshot, uncertainMessage = false, now = Date.now()) {
    const active = !!task && isTaskActive(task.status);
    const expired = task?.expiresAt !== undefined && task.expiresAt <= now;
    const unknown = uncertainMessage || (!!task && uncertainOutcome(task)) || cells.some(cell => cell.type === "image-failed" && cell.uncertain);
    const pending = cells.some(cell => cell.type === "image-pending");
    const failed = cells.some(cell => cell.type === "image-failed");
    const saved = cells.reduce((n, cell) => cell.type === "image-result" ? n + 1 : n, 0);
    const point = task && imageTask(task) && task.taskId === id && !unknown && !expired ? serial(task, cells) : undefined;
    const generating = task?.status === "running" && point?.dispatching ? point.done + 1 : undefined;
    const beforeStart = task?.progress === null && !cells.length && !task.attempts.length && !unknown &&
        (task.status === "failed" || task.status === "cancelled");
    const settled = !!point && (task?.status === "cancelled" || task?.status === "failed" || task?.status === "partial");
    const syncing = !unknown && !beforeStart && (active ? !point && (task?.progress !== null || !!cells.length) :
        pending || (failed && !settled));
    return { id, cells, task, active, expired, unknown, saved, generating, beforeStart, syncing, settled,
        checkpointFailed: point?.failed, uncertainMessage };
}
export interface ImageBatch {
    id: string;
    cells: ImageCell[];
    task?: TaskSnapshot;
    active: boolean;
    expired: boolean;
    unknown: boolean;
    saved: number;
    generating?: number;
    beforeStart: boolean;
    syncing: boolean;
    settled: boolean;
    checkpointFailed?: number[];
    uncertainMessage: boolean;
}

export function imageSlotState(part: ImageSlot, batch?: ImageBatch) {
    if (part.type === "image-result") return "saved";
    if (batch?.unknown || (part.type === "image-failed" && part.uncertain)) return "unknown";
    if (part.type === "image-pending") {
        if (!batch?.active || batch.syncing) return "syncing";
        return batch.generating === part.position ? "generating" : "waiting";
    }
    if (batch?.settled && batch.task?.status === "cancelled" && !batch.checkpointFailed?.includes(part.position)) return "stopped";
    return "failed";
}
