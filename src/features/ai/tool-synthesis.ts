import type { OpenAIChatMessage } from "./client.ts";

export interface CollectedToolEvidence {
    toolName: string;
    args: Record<string, unknown>;
    output: string;
}

const MAX_EVIDENCE_ITEM_CHARS = 3_000;
const MAX_EVIDENCE_TOTAL_CHARS = 24_000;

/**
 * Matches DeepSeek DSML raw tool markup start markers such as:
 *   `<｜DSML｜function_calls>`, `<｜｜DSML｜｜ calls>`, `< | DSML | calls>`
 */
export const RAW_TOOL_MARKUP_START_PATTERN =
    /<\s*[|｜]+\s*DSML\s*[|｜]+/i;

const RAW_TOOL_MARKUP_BLOCK_PATTERN =
    /<\s*[|｜]+\s*DSML\s*[|｜]+\s*(?:function_)?calls\b[\s\S]*?<\/\s*[|｜]+\s*DSML\s*[|｜]+\s*(?:function_)?calls\s*>/gi;

const RAW_TOOL_MARKUP_TAIL_PATTERN =
    /<\s*[|｜]+\s*DSML\s*[|｜]+[\s\S]*$/i;

/**
 * Check whether text contains leaked raw DSML tool-call markup.
 */
export function containsRawToolMarkup(text: string): boolean {
    return RAW_TOOL_MARKUP_START_PATTERN.test(text);
}

/**
 * Strip leaked DeepSeek DSML tool-call blocks (closed or truncated) while preserving normal text.
 */
export function stripRawToolMarkup(text: string): string {
    if (!text) return text;
    if (!RAW_TOOL_MARKUP_START_PATTERN.test(text)) return text;
    return text
        .replace(RAW_TOOL_MARKUP_BLOCK_PATTERN, "")
        .replace(RAW_TOOL_MARKUP_TAIL_PATTERN, "")
        .trim();
}

/**
 * Check if the trailing suffix of a streaming buffer could still turn into a
 * DSML start tag (`<`, `< `, `<|`, `<｜`, `<｜DSML`, etc.), so we can hold back
 * only that tiny prefix until the next token arrives.
 */
export function findPendingRawToolMarkupPrefixIndex(buffer: string): number {
    const ltIdx = buffer.lastIndexOf("<");
    if (ltIdx < 0) return -1;
    const tail = buffer.slice(ltIdx);
    if (tail.length > 24) return -1;
    if (/^<\s*$/.test(tail)) return ltIdx;
    if (/^<\s*[|｜]+\s*$/.test(tail)) return ltIdx;
    if (/^<\s*[|｜]+\s*D?S?M?L?\s*[|｜]*$/i.test(tail)) return ltIdx;
    return -1;
}

/**
 * Streaming guard that forwards normal tokens with zero noticeable latency,
 * holds back only tiny `<|DSML` candidate prefixes, and suppresses leaked
 * DSML raw tool-call markup from reaching the client.
 */
export class RawToolMarkupStreamGuard {
    #pending = "";
    #suppressed = false;

    get suppressed(): boolean {
        return this.#suppressed;
    }

    push(token: string): string {
        if (this.#suppressed) return "";
        const combined = this.#pending + token;
        this.#pending = "";

        const match = RAW_TOOL_MARKUP_START_PATTERN.exec(combined);
        if (match) {
            this.#suppressed = true;
            return combined.slice(0, match.index);
        }

        const holdIdx = findPendingRawToolMarkupPrefixIndex(combined);
        if (holdIdx >= 0) {
            this.#pending = combined.slice(holdIdx);
            return combined.slice(0, holdIdx);
        }

        return combined;
    }

    flush(): string {
        if (this.#suppressed) {
            this.#pending = "";
            return "";
        }
        const rest = this.#pending;
        this.#pending = "";
        return rest;
    }
}

function sanitizeHistoryMessage(msg: OpenAIChatMessage): OpenAIChatMessage {
    if (msg.role === "assistant" && typeof msg.content === "string") {
        const cleaned = stripRawToolMarkup(msg.content);
        if (cleaned !== msg.content) {
            return { ...msg, content: cleaned };
        }
    }
    return msg;
}

function formatEvidenceBlock(
    evidence: readonly CollectedToolEvidence[],
): string {
    const sections: string[] = [];
    let totalChars = 0;

    for (let i = 0; i < evidence.length; i++) {
        const item = evidence[i];
        const argSummary = JSON.stringify(item.args);
        const clippedOutput = item.output.length > MAX_EVIDENCE_ITEM_CHARS
            ? `${item.output.slice(0, MAX_EVIDENCE_ITEM_CHARS)}…[已截断]`
            : item.output;
        const entry = `[${i + 1}] ${item.toolName}(${argSummary})\n${clippedOutput}`;

        if (totalChars + entry.length > MAX_EVIDENCE_TOTAL_CHARS) {
            const remaining = MAX_EVIDENCE_TOTAL_CHARS - totalChars;
            if (remaining > 120) {
                sections.push(`${entry.slice(0, remaining)}…[已截断]`);
            }
            break;
        }
        sections.push(entry);
        totalChars += entry.length;
    }

    return sections.join("\n\n");
}

/**
 * Build plain-text synthesis messages for the final forced round (when `tools`
 * is omitted). Stripping intermediate `tool_calls` and `role: "tool"` messages
 * prevents DeepSeek / OpenAI-compatible backends without a tool parser from
 * emitting raw `<｜DSML｜calls>` markup into the assistant response.
 */
export function buildFinalSynthesisMessages(
    baseMessages: readonly OpenAIChatMessage[],
    evidence: readonly CollectedToolEvidence[],
): OpenAIChatMessage[] {
    const cleanBase = baseMessages
        .filter((m) => m.role !== "tool" && !m.tool_calls)
        .map(sanitizeHistoryMessage);

    const evidenceText = formatEvidenceBlock(evidence);
    const synthesisInstruction = evidenceText
        ? [
            "以下是你刚才通过检索工具获取的全部参考资料：",
            "",
            evidenceText,
            "",
            "工具检索已结束，请直接基于以上资料用清晰、自然的语言回答用户的提问。",
            "严禁再次调用工具，也不要输出任何工具调用指令、DSML、XML 或内部格式标记。",
        ].join("\n")
        : [
            "工具检索已结束，请直接用清晰、自然的语言回答用户的提问。",
            "严禁再次调用工具，也不要输出任何工具调用指令、DSML、XML 或内部格式标记。",
        ].join("\n");

    return [
        ...cleanBase,
        {
            role: "system",
            content: synthesisInstruction,
        },
    ];
}
