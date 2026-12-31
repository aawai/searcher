import { digest } from "./task-state.ts";

export interface ParamCompatKey {
    providerId: string;
    credentialHash: string;
    protocol: string;
    modelId: string;
    param: string;
}

const DEFAULT_MAX_ENTRIES = 512;
const DEFAULT_TTL_MS = 30 * 60_000;

/**
 * Scoped bounded cache remembering optional auto-attached parameters rejected
 * by a specific (provider, credential, protocol, model) tuple before execution.
 * Any change to provider, key, protocol, or model isolates and invalidates the entry.
 */
export class ParamCompatCache {
    readonly #entries = new Map<string, number>();
    readonly #maxEntries: number;
    readonly #ttlMs: number;

    constructor(maxEntries = DEFAULT_MAX_ENTRIES, ttlMs = DEFAULT_TTL_MS) {
        this.#maxEntries = maxEntries;
        this.#ttlMs = ttlMs;
    }

    #cacheKey(key: ParamCompatKey): string {
        return digest([
            key.providerId,
            key.credentialHash,
            key.protocol,
            key.modelId,
            key.param,
        ]);
    }

    isUnsupported(key: ParamCompatKey, now = Date.now()): boolean {
        const k = this.#cacheKey(key);
        const expiresAt = this.#entries.get(k);
        if (expiresAt === undefined) return false;
        if (expiresAt <= now) {
            this.#entries.delete(k);
            return false;
        }
        return true;
    }

    markUnsupported(key: ParamCompatKey, now = Date.now()): void {
        const k = this.#cacheKey(key);
        if (this.#entries.has(k)) this.#entries.delete(k);
        if (this.#entries.size >= this.#maxEntries) {
            const oldest = this.#entries.keys().next().value;
            if (oldest !== undefined) this.#entries.delete(oldest);
        }
        this.#entries.set(k, now + this.#ttlMs);
    }

    clear(): void {
        this.#entries.clear();
    }
}

export const defaultParamCompatCache = new ParamCompatCache();

const rejectedName = /^(?:unsupported|unrecognized|unknown|unexpected|extra_forbidden)(?:\s+(?:parameter|field|argument))?[:\s]+['"]?([\w.]+)['"]?(?:\s+is not supported(?: (?:by|for|with) (?:this|the) model)?)?[.!]?$/i;
const rejectedValue = /^(?:(?:parameter|field|argument)\s+)?['"]?([\w.]+)['"]?\s+is (?:unsupported|not supported|not allowed)(?: (?:by|for|with) (?:this|the) model)?[.!]?$/i;

/** Retry only when the rejection identifies a single automatically supplied field. */
export function detectRejectedOptionalParam(
    httpStatus: number | undefined,
    upstreamError: string | undefined,
    autoOptionalParams: ReadonlySet<string>,
): string | null {
    if (httpStatus !== 400 && httpStatus !== 422) return null;
    if (!upstreamError || autoOptionalParams.size === 0) return null;
    let message = upstreamError.trim();
    let param: unknown;
    let code: unknown;
    if (message.startsWith("{")) {
        try {
            const body = JSON.parse(message);
            const error = body.error ?? body;
            param = error.param;
            code = error.code;
            message = typeof error === "string" ? error : typeof error.message === "string" ? error.message.trim() : "";
        } catch {
            return null;
        }
    }
    const field = rejectedName.exec(message)?.[1] ?? rejectedValue.exec(message)?.[1];
    if (field && param != null && field !== param) return null;
    const name = field ?? (code === "unsupported_parameter" ? param : null);
    if (typeof name !== "string") return null;
    const key = name === "reasoning.effort" ? "reasoning_effort" : name === "topP" ? "top_p" : name;
    return autoOptionalParams.has(key) ? key : null;
}
