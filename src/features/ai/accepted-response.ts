import { AiServiceError } from "./errors.ts";
import type { TaskContext } from "./task-executor.ts";

/** Only a definite HTTP outcome can release an external call's reservation. */
export async function requireFinalResponse(response: Response, task: TaskContext, attempt: string) {
    if (response.status === 202) {
        const id = await acceptedResponseId(response);
        if (id) await task.accepted(attempt, id);
        throw new AiServiceError("上游已受理，结果尚未返回", 502);
    }
    if (response.status === 408 || response.status >= 500) {
        await response.body?.cancel();
        throw new AiServiceError("上游执行状态未知，请核对用量", 502);
    }
}

function receiptId(value: unknown) {
    if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
    return typeof value === "string" ? value.trim().slice(0, 200) || undefined : undefined;
}

function bodyId(value: unknown): string | undefined {
    if (!value || typeof value !== "object") return;
    const item = value as Record<string, unknown>;
    return receiptId(item.task_id) ?? receiptId(item.taskId) ?? receiptId(item.job_id) ??
        receiptId(item.jobId) ?? receiptId(item.id) ?? receiptId(item.responseId) ??
        receiptId(item.request_id) ?? receiptId(item.requestId);
}

function jsonId(text: string) {
    try {
        const receipt = JSON.parse(text);
        return bodyId(receipt?.data) ?? bodyId(receipt?.response) ?? bodyId(receipt);
    } catch {
        return undefined;
    }
}

function eventId(event: string) {
    const data = event.split(/\r\n?|\n/).filter(line => line.startsWith("data:"));
    if (data.length) return jsonId(data.map(line => line.slice(5)).join("\n"));
}

/** A 202 may carry a job receipt instead of a stream. Never wait for a long-lived body. */
export async function acceptedResponseId(response: Response): Promise<string | undefined> {
    const fallback = receiptId(response.headers.get("x-request-id")) ?? receiptId(response.headers.get("request-id"));
    if (!response.body) return fallback;
    const reader = response.body.getReader();
    let expired = false;
    const timer = setTimeout(() => {
        expired = true;
        void reader.cancel().catch(() => {});
    }, 2000);
    try {
        let remaining = 64 * 1024;
        const decoder = new TextDecoder();
        let text = "";
        let start = 0;
        const boundary = /\r?\n\r?\n|\r\r/g;
        while (true) {
            const { done, value } = await reader.read();
            if (expired) return fallback;
            if (done) break;
            if (!value.length) return fallback;
            // Keep the overlap for a delimiter split across chunks.
            boundary.lastIndex = Math.max(start, text.length - 3);
            text += decoder.decode(value.length > remaining ? value.subarray(0, remaining) : value, { stream: true });
            let match;
            while ((match = boundary.exec(text))) {
                const id = eventId(text.slice(start, match.index));
                if (id) return id;
                start = boundary.lastIndex;
            }
            remaining -= value.length;
            if (remaining < 0) return fallback;
        }
        text += decoder.decode();
        return jsonId(text) ?? eventId(text.slice(start)) ?? fallback;
    } catch {
        return fallback;
    } finally {
        clearTimeout(timer);
        void reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}
