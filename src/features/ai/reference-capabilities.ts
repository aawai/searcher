import { CANONICAL_REASONING_EFFORTS, type ReasoningCapability, type ReasoningEffort } from "../../shared/ai/model-capabilities.ts";
import type { ModelFields } from "../../shared/ai/provider-preview.ts";
import { day, type Source } from "./reference-matching.ts";

export type ReferenceCapabilities = { fields: ModelFields; expiresAt: number };
type Row = Record<string, unknown>;
interface Values {
    chat?: boolean;
    vision?: boolean;
    tools?: boolean;
    reasoning?: boolean;
    levels?: ReasoningEffort[];
    contextWindow?: number;
    maxInputTokens?: number;
    maxOutputTokens?: number;
}
export interface Profile {
    source: Source;
    updatedAt: number;
    reference: string;
    rawId: string;
    values: Values;
}

function modalities(value: unknown): string[] | undefined {
    if (Array.isArray(value) && value.length && value.every(x => ["text", "image", "audio", "video", "pdf"].includes(x))) return value;
}
function positive(value: unknown) {
    if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
}

export function parseCapabilities(source: Source, row: Row): Values {
    const dev = source === "modelsDev";
    const mode = dev ? row.type : row.mode;
    const media = row.modalities as Row | undefined;
    const input = modalities(dev ? media?.input : row.supported_modalities);
    const output = modalities(dev ? media?.output : row.supported_output_modalities);
    const result: Values = {};
    if ((input && !input.includes("text")) || (output && !output.includes("text")) ||
        (typeof mode === "string" && ["embedding", "rerank", "speech", "transcription", "audio_speech", "audio_transcription", "image", "image_generation", "moderation", "completion"].includes(mode))) {
        result.chat = false;
    } else if (mode === "chat" || (dev && mode === undefined && input?.includes("text") && output?.includes("text"))) {
        result.chat = true;
    }
    const vision = dev ? input?.includes("image") : row.supports_vision;
    const tools = dev ? row.tool_call : row.supports_function_calling;
    const reasoning = dev ? row.reasoning : row.supports_reasoning;
    if (typeof vision === "boolean") result.vision = vision;
    if (typeof tools === "boolean") result.tools = tools;
    if (typeof reasoning === "boolean") result.reasoning = reasoning;
    const options = row.reasoning_options;
    const levels = dev ? Array.isArray(options) && options.find(option => option?.type === "effort")?.values : row.reasoning_effort_levels;
    if (Array.isArray(levels) && reasoning !== false) {
        const known = CANONICAL_REASONING_EFFORTS.filter(level => levels.includes(level));
        if (known.length) {
            result.levels = known;
            result.reasoning = true;
        }
    }
    const limit = row.limit as Row | undefined;
    const context = dev && positive(limit?.context);
    const inputLimit = !dev && positive(row.max_input_tokens);
    const outputLimit = positive(dev ? limit?.output : row.max_output_tokens);
    if (context) result.contextWindow = context;
    if (inputLimit) result.maxInputTokens = inputLimit;
    if (outputLimit) result.maxOutputTokens = outputLimit;
    return result;
}

function version(profile: Profile) {
    const { source, reference, rawId, updatedAt } = profile;
    return `${source}:${reference}${reference.endsWith(`/${rawId}`) ? "" : `(${rawId})`}@${updatedAt}`;
}

export function mergeCapabilities(first: Profile, second: Profile | undefined, now: number): ReferenceCapabilities | undefined {
    const fields: ModelFields = {};
    let expiresAt = Infinity;
    for (const key of ["chat", "vision", "tools", "reasoning", "contextWindow", "maxInputTokens", "maxOutputTokens"] as const) {
        const a = first.values[key];
        const b = second?.values[key];
        const primary = a !== undefined ? first : second;
        if (!primary || (a === undefined && b === undefined)) continue;
        const both = a !== undefined && b !== undefined && second;
        const updatedAt = both ? Math.min(first.updatedAt, both.updatedAt) : primary.updatedAt;
        expiresAt = Math.min(expiresAt, updatedAt + 30 * day);
        let conflict = both && typeof a === "boolean" && a !== b;
        let source: string = primary.source;
        let value: unknown = typeof a === "number" && typeof b === "number" ? Math.min(a, b) : conflict ? false : a ?? b;
        if (key === "reasoning") {
            const left = first.values.levels;
            const right = second?.values.levels;
            const levels = left && right ? left.filter(level => right.includes(level)) : left ?? right ?? [];
            if (left && right && !levels.length) conflict = true;
            const reasoningSource = !left && right && second ? second.source : primary.source;
            source = reasoningSource;
            value = {
                status: conflict ? "unknown" : value ? "supported" : "unsupported",
                source: conflict ? "unknown" : reasoningSource,
                levels: conflict ? [] : levels,
            } satisfies ReasoningCapability;
        }
        fields[key] = { value, source: conflict ? "conflict" : source, updatedAt,
            version: both ? `${version(first)}|${version(both)}` : version(primary), ...(now - updatedAt > 7 * day && { stale: true }) };
    }
    if (expiresAt !== Infinity) return { fields, expiresAt };
}
