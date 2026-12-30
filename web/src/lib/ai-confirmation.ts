import { createDeferred } from "./deferred.ts";
import type { AiCostConfirmation } from "@shared/ai/confirmation.ts";

interface Pending {
    details: AiCostConfirmation;
    decide: (approved: boolean) => void;
}

// One protected interaction at a time. Never queue an old send behind a new one.
let pending: Pending | null = null;
let notify: (() => void) | undefined;

export function subscribeAiConfirmation(listener: () => void) {
    notify = listener;
    return () => {
        notify = undefined;
        cancelAiConfirmation();
    };
}

export function currentAiConfirmation() {
    return pending;
}

export function cancelAiConfirmation() {
    pending?.decide(false);
}

function validDetails(data: AiCostConfirmation | undefined, key: unknown): data is AiCostConfirmation {
    return data?.kind === "ai-cost-confirmation" &&
        typeof key === "string" && !!key && data.requestKey === key &&
        typeof data.token === "string" && !!data.token.trim() &&
        typeof data.scope === "string" && !!data.scope.trim() &&
        typeof data.eachTime === "boolean" &&
        Number.isSafeInteger(data.maximumCalls) && data.maximumCalls > 0 &&
        Number.isSafeInteger(data.images) && data.images >= 0 &&
        Array.isArray(data.recipients) && data.recipients.length > 0 &&
        data.recipients.every(r => typeof r?.provider === "string" && !!r.provider.trim() &&
            typeof r.model === "string" && !!r.model.trim() &&
            (r.price === undefined || typeof r.price === "string"));
}

export async function askAiConfirmation(
    response: { status: boolean; data?: AiCostConfirmation },
    key: unknown,
    signal?: AbortSignal | null,
): Promise<string | null> {
    const details = response?.data;
    if (!notify || response?.status !== false || !validDetails(details, key))
        throw new Error("无法核对本次调用，请刷新后重试。");
    if (pending) throw new Error("请先完成当前 AI 调用确认。");
    signal?.throwIfAborted();
    const { promise, resolve } = createDeferred<string | null>();
    const abort = () => decide(false);
    const decide = (approved: boolean) => {
        if (pending?.decide !== decide) return;
        signal?.removeEventListener("abort", abort);
        pending = null;
        notify?.();
        resolve(approved ? details.token : null);
    };
    pending = { details, decide };
    signal?.addEventListener("abort", abort, { once: true });
    notify();
    return promise;
}
