import { useEffect, useMemo, useRef, useState } from "react";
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

/**
 * Schedules work after a debounce window and then inside an idle callback
 * (falling back to a macrotask timer when requestIdleCallback is unavailable).
 * Returns a cancellation function that aborts both phases.
 */
export function scheduleIdleAnalysis(
    run: () => void,
    debounceMs = DEFERRED_ANALYSIS_DEBOUNCE_MS,
    idleTimeoutMs = IDLE_CALLBACK_TIMEOUT_MS,
): () => void {
    let cancelled = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let idleHandle: number | null = null;
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null;

    const idleApi = globalThis as unknown as IdleCallbackApi;

    const execute = () => {
        if (cancelled) return;
        run();
    };

    const scheduleIdle = () => {
        debounceTimer = null;
        if (cancelled) return;
        if (typeof idleApi.requestIdleCallback === "function") {
            idleHandle = idleApi.requestIdleCallback(execute, {
                timeout: idleTimeoutMs,
            });
        } else {
            fallbackTimer = setTimeout(execute, 0);
        }
    };

    debounceTimer = setTimeout(scheduleIdle, debounceMs);

    return () => {
        cancelled = true;
        if (debounceTimer !== null) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        if (
            idleHandle !== null &&
            typeof idleApi.cancelIdleCallback === "function"
        ) {
            idleApi.cancelIdleCallback(idleHandle);
            idleHandle = null;
        }
        if (fallbackTimer !== null) {
            clearTimeout(fallbackTimer);
            fallbackTimer = null;
        }
    };
}

/**
 * Analyzes document Markdown (word count, reading time, outline).
 * - Short documents (< 4,000 chars): computed synchronously via useMemo.
 * - Long documents (>= 4,000 chars): debounced and deferred to idle time so
 *   keystrokes in 20k–300k char documents never block the main thread.
 */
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
        () => (isShort ? (syncAnalysis ?? EMPTY_ANALYSIS) : EMPTY_ANALYSIS),
    );
    const latestAnalysisRef = useRef<DocumentAnalysis>(
        syncAnalysis ?? deferredAnalysis,
    );

    if (syncAnalysis !== null) {
        latestAnalysisRef.current = syncAnalysis;
    }

    useEffect(() => {
        if (syncAnalysis !== null) {
            setDeferredAnalysis(syncAnalysis);
            return;
        }

        const cancel = scheduleIdleAnalysis(
            () => {
                const next = analyzeDocumentMarkdown(body);
                latestAnalysisRef.current = next;
                setDeferredAnalysis(next);
            },
            debounceMs,
            idleTimeoutMs,
        );

        return cancel;
    }, [body, syncAnalysis, debounceMs, idleTimeoutMs]);

    return syncAnalysis ?? deferredAnalysis;
}
