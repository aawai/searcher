import { createDeferred } from "./deferred.ts";
import type { AiCostConfirmation } from "@shared/ai/confirmation.ts";

export interface Pending {
    details: Omit<AiCostConfirmation, "token">;
    decide: (approved: boolean) => void;
}

// One protected interaction at a time. Never queue an old send behind a new one.
let pending: (Pending & { inline: boolean }) | null = null;
let notify: (() => void) | undefined;

export function subscribeAiConfirmation(listener: () => void) {
    notify = listener;
    return () => {
        notify = undefined;
        cancelAiConfirmation();
    };
}

export function currentAiConfirmation() {
    return pending?.inline ? null : pending;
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
    present?: (value: Pending | null) => void,
): Promise<string | null> {
    const details = response?.data;
    if ((!notify && !present) || response?.status !== false || !validDetails(details, key))
        throw new Error("无法核对本次调用，请刷新后重试。");
    if (pending) throw new Error("请先完成当前 AI 调用确认。");
    signal?.throwIfAborted();
    const { promise, resolve } = createDeferred<string | null>();
    const abort = () => decide(false);
    // Match the server's maximum challenge lifetime; it checks the exact deadline.
    const lifetime = 5 * 60_000;
    const deadline = Date.now() + lifetime;
    const timer = setTimeout(abort, lifetime);
    const decide = (approved: boolean) => {
        if (pending?.decide !== decide) return;
        signal?.removeEventListener("abort", abort);
        clearTimeout(timer);
        globalThis.window?.removeEventListener("offline", abort);
        pending = null;
        if (present) present(null);
        else notify?.();
        resolve(approved && Date.now() < deadline ? details.token : null);
    };
    const { token: _token, ...summary } = details;
    pending = { details: summary, decide, inline: !!present };
    signal?.addEventListener("abort", abort, { once: true });
    globalThis.window?.addEventListener("offline", abort, { once: true });
    if (present) present(pending);
    else notify?.();
    return promise;
}
