import type { DocumentPageDto, DocumentSummaryDto } from "@shared/documents.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import type { ArtifactWrite, ArtifactReceipt } from "@shared/ai/artifacts.ts";
import { orderSources } from "../inline-ai/inline-answer.ts";
import type { SourceCitation } from "./types.ts";

export type SaveToNoteMode = ArtifactWrite["target"]["mode"];

const DEFAULT_NOTE_TITLE = "AI 问答文档";
const SUGGESTED_TITLE_MAX_LENGTH = 80;

function normalizeSingleLine(text: string): string {
    return text.replace(/\s+/g, " ").trim();
}

function truncateTitle(text: string, maxLength: number): string {
    if (text.length <= maxLength) return text;
    return `${text.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

function stripMarkdownLine(line: string): string {
    return line
        .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/, "")
        .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/(\*\*|__|\*|_)(.*?)\1/g, "$2")
        .replace(/~~(.*?)~~/g, "$1")
        .replace(/#+$/, "")
        .trim();
}

/**
 * Derives a readable default title from an explicit preferred title (e.g. user
 * question) or the first meaningful line of the assistant Markdown response.
 */
export function deriveSuggestedNoteTitle(
    content: string,
    preferredTitle?: string,
): string {
    const preferred = normalizeSingleLine(preferredTitle ?? "");
    if (preferred.length > 0) {
        return truncateTitle(preferred, SUGGESTED_TITLE_MAX_LENGTH);
    }

    let inFence = false;
    for (const rawLine of content.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
            inFence = !inFence;
            continue;
        }
        if (inFence || trimmed.length === 0) continue;
        if (/^[-*_]{3,}$/.test(trimmed)) continue;

        const cleaned = normalizeSingleLine(stripMarkdownLine(trimmed));
        if (cleaned.length > 0) {
            return truncateTitle(cleaned, SUGGESTED_TITLE_MAX_LENGTH);
        }
    }

    return DEFAULT_NOTE_TITLE;
}

function escapeMarkdownLinkLabel(label: string): string {
    return label.replace(/([[\]\\])/g, "\\$1");
}

function formatSourceLine(source: SourceCitation): string | null {
    if (source.type === "document") {
        const title = normalizeSingleLine(source.title) || "无标题文档";
        const range =
            source.start !== undefined && source.end !== undefined
                ? " · 字符 " + (source.start + 1) + "–" + source.end
                : "";
        const version =
            source.version === undefined ? "" : " · v" + source.version;
        return (
            "- 文档：" +
            escapeMarkdownLinkLabel(title) +
            "（" +
            encodeURIComponent(source.documentId) +
            version +
            range +
            "）"
        );
    }
    const url = source.url.trim();
    const title = normalizeSingleLine(source.title);
    if (URL.canParse(url) && /^https?:\/\//i.test(url)) {
        const label = escapeMarkdownLinkLabel(title || url);
        return `- [${label}](${url.replace(/[()\s\\]/g, (c) => "%" + c.charCodeAt(0).toString(16))})`;
    }
    if (title.length > 0) {
        return "- " + escapeMarkdownLinkLabel(title);
    }
    return null;
}

/**
 * Builds the Markdown body for a saved AI answer, automatically appending a
 * deduplicated "参考来源" section when citations are present.
 */
export function buildNoteMarkdown(
    content: string,
    sources: readonly SourceCitation[] = [],
    context?: MessageContext,
): string {
    const body = content.trimEnd();
    const seen = new Set<string>();
    const sourceLines: string[] = [];
    for (const source of orderSources(sources)) {
        const key =
            source.type === "document"
                ? JSON.stringify([
                      source.documentId,
                      source.version,
                      source.start,
                      source.end,
                  ])
                : source.url;
        if (seen.has(key)) continue;
        seen.add(key);
        const line = formatSourceLine(source);
        if (line) sourceLines.push(line);
    }
    for (const ref of context?.references ?? []) {
        if (
            ref.type === "source" &&
            ref.versionId &&
            !context?.citations?.some(
                (a) => a.sourceId === ref.id && a.versionId === ref.versionId,
            )
        ) {
            sourceLines.push(
                "- 资料：" +
                    escapeMarkdownLinkLabel(normalizeSingleLine(ref.title)) +
                    "（" +
                    encodeURIComponent(ref.id) +
                    "/" +
                    encodeURIComponent(ref.versionId) +
                    "）",
            );
        }
        if (ref.type !== "document") continue;
        const key = JSON.stringify([ref.id, ref.version, ref.start, ref.end]);
        if (seen.has(key)) continue;
        seen.add(key);
        const line = formatSourceLine({
            type: "document",
            documentId: ref.id,
            title: ref.title,
            version: ref.version,
            start: ref.start,
            end: ref.end,
        });
        if (line) sourceLines.push(line);
    }
    for (const a of context?.citations ?? []) {
        const label = escapeMarkdownLinkLabel(normalizeSingleLine(a.title));
        const location = escapeMarkdownLinkLabel(
            normalizeSingleLine(a.location),
        );
        sourceLines.push(
            `- [${a.key}] ${label} · v${a.version} · ${location} · 字符 ${a.start + 1}–${a.end}（${[a.sourceId, a.versionId, a.chunkId].map(encodeURIComponent).join("/")}）`,
        );
    }

    if (sourceLines.length === 0) {
        return body;
    }

    const referencesSection = `## 参考来源\n\n${sourceLines.join("\n")}`;
    if (body.length === 0) {
        return referencesSection;
    }
    return `${body}\n\n${referencesSection}`;
}

export function formatSaveToNoteError(
    error: unknown,
    mode: SaveToNoteMode,
): string {
    if (error instanceof ApiError) {
        if (error.code === 409) {
            return mode === "create"
                ? "来源或提交状态已变化，未创建文档。请重新核对。"
                : "文档或来源已被修改。草稿仍在，请加载新版并比较。";
        }
        if (error.code === 404) {
            return "文档不存在或已删除，请重选";
        }
        if (error.message) {
            return error.message;
        }
    }
    if (error instanceof Error && error.message) {
        return error.message;
    }
    if (mode === "create") return "创建失败，请重试";
    return mode === "replace" ? "更新失败，请重试" : "追加失败，请重试";
}

export function fetchRecentNotes(
    query: string,
    signal: AbortSignal,
): Promise<DocumentSummaryDto[]>;
export function fetchRecentNotes(
    query: string,
    signal: AbortSignal,
    cursor: string | null,
): Promise<DocumentPageDto>;
export async function fetchRecentNotes(
    query: string,
    signal: AbortSignal,
    cursor?: string | null,
): Promise<DocumentSummaryDto[] | DocumentPageDto> {
    const paged = cursor !== undefined;
    const path = query.trim()
        ? "/api/documents/search?q=" + encodeURIComponent(query.trim()) + "&limit=30"
        : "/api/documents?scope=recent&limit=30";
    for (;;) {
        const page = await api<DocumentPageDto>(
            cursor ? path + "&cursor=" + encodeURIComponent(cursor) : path,
            { signal },
        );
        signal.throwIfAborted();
        const items = page.items.filter((item) => !item.isLocked && item.kind === "doc");
        cursor = page.nextCursor;
        if (items.length || !cursor)
            return paged ? { items, nextCursor: cursor } : items;
    }
}
export function saveAnswer(input: ArtifactWrite) {
    return api<ArtifactReceipt>("/api/ai/artifacts", json("POST", input));
}
