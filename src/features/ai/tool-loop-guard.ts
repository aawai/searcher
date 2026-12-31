import { createHash } from "node:crypto";

export type ToolLoopStopReason = "same_error" | "loop_detected";

export interface ToolLoopRecord {
    toolName: string;
    args: unknown;
    result?: unknown;
    error?: string;
}

export interface ToolLoopStats {
    modelCalls: number;
    searchCalls: number;
    webpageCalls: number;
    stopReason: ToolLoopStopReason | null;
}

function canonicalString(value: unknown): string {
    if (value === null || value === undefined) return "null";
    if (typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonicalString).join(",") + "]";
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return "{" + keys.map((k) => `${JSON.stringify(k)}:${canonicalString(obj[k])}`).join(",") + "}";
}

function summarizeOutput(result: unknown, error?: string): string {
    if (error) return `err:${error.trim().slice(0, 240)}`;
    const text = typeof result === "string" ? result : canonicalString(result);
    // P2-06: hash full payload so equal-length pages sharing a long header stay distinct.
    const hash = createHash("sha256").update(text).digest("hex");
    return `ok:${hash}:${text.length}`;
}

/**
 * Pure server-side guard that stops stuck tool loops and repeated errors
 * without penalizing valid pagination or distinct follow-up queries.
 */
export class ToolLoopGuard {
    readonly #seenCalls = new Map<string, { lastOutput: string; round: number; failed: number }>();
    #round = 0;
    readonly #seenEvidence = new Set<string>();
    #lastError: string | null = null;
    #consecutiveSameError = 0;
    #consecutiveNoNewEvidence = 0;
    #modelCalls = 0;
    #searchCalls = 0;
    #webpageCalls = 0;
    #stopReason: ToolLoopStopReason | null = null;

    recordModelCall() {
        this.#modelCalls++;
    }

    recordSearchCall() {
        this.#searchCalls++;
    }

    recordWebpageCall() {
        this.#webpageCalls++;
    }

    shouldSkip(toolName: string, args: unknown): boolean {
        const prev = this.#seenCalls.get(`${toolName}:${canonicalString(args)}`);
        if (!prev) return false;
        // Only a later round can intentionally retry a transient failure.
        if (prev.failed === 1 && prev.round !== this.#round && !this.#stopReason) return false;
        this.#stopReason ??= prev.failed ? "same_error" : "loop_detected";
        return true;
    }

    recordToolCall(record: ToolLoopRecord): { stop: boolean; reason: ToolLoopStopReason | null; hasNewEvidence: boolean } {
        const callKey = `${record.toolName}:${canonicalString(record.args)}`;
        const outputKey = summarizeOutput(record.result, record.error);
        const prev = this.#seenCalls.get(callKey);

        if (record.error) {
            const errKey = `${record.toolName}:${record.error.trim().slice(0, 240)}`;
            if (errKey === this.#lastError) this.#consecutiveSameError++;
            else {
                this.#lastError = errKey;
                this.#consecutiveSameError = 1;
            }
            const failed = (prev?.failed ?? 0) + 1;
            this.#seenCalls.set(callKey, { lastOutput: outputKey, round: this.#round, failed });
            if (this.#consecutiveSameError >= 3 || failed >= 2) {
                this.#stopReason = "same_error";
                return { stop: true, reason: "same_error", hasNewEvidence: false };
            }
            return { stop: false, reason: null, hasNewEvidence: false };
        }

        this.#lastError = null;
        this.#consecutiveSameError = 0;
        const isRepeatNoProgress = !!prev && prev.lastOutput === outputKey;
        this.#seenCalls.set(callKey, { lastOutput: outputKey, round: this.#round, failed: 0 });

        const evidenceKey = `${record.toolName}:${outputKey}`;
        const hasNewEvidence = !isRepeatNoProgress && !this.#seenEvidence.has(evidenceKey);
        if (hasNewEvidence) this.#seenEvidence.add(evidenceKey);

        if (isRepeatNoProgress) {
            this.#stopReason = "loop_detected";
            return { stop: true, reason: "loop_detected", hasNewEvidence: false };
        }
        return { stop: false, reason: null, hasNewEvidence };
    }

    finishRound(roundHadNewEvidence: boolean): { stop: boolean; reason: ToolLoopStopReason | null } {
        this.#round++;
        if (this.#stopReason) return { stop: true, reason: this.#stopReason };
        if (roundHadNewEvidence) {
            this.#consecutiveNoNewEvidence = 0;
            return { stop: false, reason: null };
        }
        this.#consecutiveNoNewEvidence++;
        if (this.#consecutiveNoNewEvidence >= 2) {
            this.#stopReason = "loop_detected";
            return { stop: true, reason: "loop_detected" };
        }
        return { stop: false, reason: null };
    }

    stats(): ToolLoopStats {
        return {
            modelCalls: this.#modelCalls,
            searchCalls: this.#searchCalls,
            webpageCalls: this.#webpageCalls,
            stopReason: this.#stopReason,
        };
    }
}
