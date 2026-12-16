import type { MessageContentPart, MetricsPart } from "@shared/ai/types.ts";

/**
 * Format duration in milliseconds for compact tabular display:
 *   < 1000ms  -> "420ms"
 *   1s..59.9s -> "4.8s"
 *   >= 60s    -> "1m 12s"
 */
export function formatDurationMs(ms: number): string {
    if (!Number.isFinite(ms) || ms < 0) return "0ms";
    if (ms < 1000) {
        return `${Math.max(1, Math.round(ms))}ms`;
    }
    const totalSeconds = ms / 1000;
    if (totalSeconds < 60) {
        return `${totalSeconds.toFixed(1)}s`;
    }
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = Math.round(totalSeconds % 60);
    if (seconds === 60) {
        return `${minutes + 1}m 0s`;
    }
    return `${minutes}m ${seconds}s`;
}

/**
 * Format live elapsed duration during waiting/thinking state (always in seconds
 * with 0.1s precision once >= 0.1s, or 1m Xs beyond a minute).
 */
export function formatLiveElapsedMs(ms: number): string {
    if (!Number.isFinite(ms) || ms < 100) return "0.1s";
    const totalSeconds = ms / 1000;
    if (totalSeconds < 60) {
        return `${totalSeconds.toFixed(1)}s`;
    }
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = Math.floor(totalSeconds % 60);
    return `${minutes}m ${seconds}s`;
}

/**
 * Extract the persisted timing metrics part from a message's parts array.
 */
export function extractMessageMetrics(
    parts?: readonly MessageContentPart[],
): MetricsPart | null {
    if (!Array.isArray(parts)) return null;
    for (let i = parts.length - 1; i >= 0; i--) {
        const part = parts[i];
        if (
            part &&
            part.type === "metrics" &&
            typeof part.durationMs === "number" &&
            Number.isFinite(part.durationMs)
        ) {
            return part;
        }
    }
    return null;
}

/**
 * Build concise tooltip summary for completed message timing.
 */
export function formatTimingSummary(metrics: MetricsPart): string {
    const segments: string[] = [`总耗时 ${formatDurationMs(metrics.durationMs)}`];
    if (
        typeof metrics.toolDurationMs === "number" &&
        metrics.toolDurationMs > 0
    ) {
        segments.push(`检索 ${formatDurationMs(metrics.toolDurationMs)}`);
    }
    if (
        typeof metrics.firstTokenMs === "number" &&
        Number.isFinite(metrics.firstTokenMs) &&
        metrics.firstTokenMs > 0
    ) {
        segments.push(`首字 ${formatDurationMs(metrics.firstTokenMs)}`);
    }
    return segments.join(" · ");
}

/**
 * Compute generation throughput in tokens/sec when outputTokens and effective
 * generation window are valid.
 */
export function computeTokensPerSecond(
    outputTokens: number | null | undefined,
    metrics: MetricsPart | null,
): number | null {
    if (!outputTokens || outputTokens <= 0 || !metrics) return null;
    const rawGenMs = typeof metrics.firstTokenMs === "number" &&
            metrics.firstTokenMs >= 0 &&
            metrics.durationMs > metrics.firstTokenMs
        ? metrics.durationMs - metrics.firstTokenMs
        : metrics.durationMs;
    if (rawGenMs < 100) return null;
    const rate = outputTokens / (rawGenMs / 1000);
    if (!Number.isFinite(rate) || rate <= 0) return null;
    return Math.round(rate * 10) / 10;
}
