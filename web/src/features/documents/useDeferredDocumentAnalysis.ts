import { useEffect, useMemo, useState } from "react";
import {
    analyzeDocumentMarkdown,
    type DocumentAnalysis,
} from "./editor-content.ts";

/** Documents shorter than this threshold are analyzed synchronously on render. */
export const SYNC_ANALYSIS_MAX_LENGTH = 4_000;
/** Debounce interval before scheduling idle analysis for long documents. */
export const DEFERRED_ANALYSIS_DEBOUNCE_MS = 250;
/** Upper bound for requestIdleCallback so stats/outline stay reasonably fresh. */
export const IDLE_CALLBACK_TIMEOUT_MS = 1_000;

const EMPTY_ANALYSIS: DocumentAnalysis = {
    wordCount: 0,
    readingMinutes: 0,
    outline: [],
};

export interface DeferredDocumentAnalysisOptions {
    syncThreshold?: number;
    debounceMs?: number;
    idleTimeoutMs?: number;
}

interface IdleCallbackApi {
    requestIdleCallback?: (
        callback: () => void,
        options?: { timeout?: number },
    ) => number;
    cancelIdleCallback?: (handle: number) => void;
}

/** Schedules work after a debounce window and then inside an idle callback. */
export function scheduleIdleAnalysis(
    run: () => void,
    debounceMs = DEFERRED_ANALYSIS_DEBOUNCE_MS,
    idleTimeoutMs = IDLE_CALLBACK_TIMEOUT_MS,
): () => void {
    let cancelled = false;
    let cancelIdle: (() => void) | null = null;
    const idleApi = globalThis as unknown as IdleCallbackApi;

    const execute = () => {
        if (!cancelled) run();
    };
    const debounceTimer = setTimeout(() => {
        if (cancelled) return;
        if (typeof idleApi.requestIdleCallback === "function") {
            const handle = idleApi.requestIdleCallback(execute, {
                timeout: idleTimeoutMs,
            });
            cancelIdle = () => idleApi.cancelIdleCallback?.(handle);
        } else {
            const fallbackTimer = setTimeout(execute, 0);
            cancelIdle = () => clearTimeout(fallbackTimer);
        }
    }, debounceMs);

    return () => {
        cancelled = true;
        clearTimeout(debounceTimer);
        cancelIdle?.();
        cancelIdle = null;
    };
}

/** Analyzes short documents synchronously and long documents via debounced idle callback. */
export function useDeferredDocumentAnalysis(
    body: string,
    options?: DeferredDocumentAnalysisOptions,
): DocumentAnalysis {
    const syncThreshold = options?.syncThreshold ?? SYNC_ANALYSIS_MAX_LENGTH;
    const debounceMs = options?.debounceMs ?? DEFERRED_ANALYSIS_DEBOUNCE_MS;
    const idleTimeoutMs = options?.idleTimeoutMs ?? IDLE_CALLBACK_TIMEOUT_MS;
    const isShort = body.length < syncThreshold;

    const syncAnalysis = useMemo(
        () => (isShort ? analyzeDocumentMarkdown(body) : null),
        [body, isShort],
    );
    const [deferredAnalysis, setDeferredAnalysis] = useState<DocumentAnalysis>(
        () => syncAnalysis ?? EMPTY_ANALYSIS,
    );

    useEffect(() => {
        if (syncAnalysis !== null) {
            setDeferredAnalysis(syncAnalysis);
            return;
        }
        return scheduleIdleAnalysis(
            () => setDeferredAnalysis(analyzeDocumentMarkdown(body)),
            debounceMs,
            idleTimeoutMs,
        );
    }, [body, syncAnalysis, debounceMs, idleTimeoutMs]);

    return syncAnalysis ?? deferredAnalysis;
}
