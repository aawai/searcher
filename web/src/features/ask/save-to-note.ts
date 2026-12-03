import {
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentDto,
    type DocumentPageDto,
    type DocumentSummaryDto,
} from "@shared/documents.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import { orderSources } from "../inline-ai/inline-answer.ts";
import type { SourceCitation } from "./types.ts";

export type SaveToNoteMode = "create" | "append";

const DEFAULT_NOTE_TITLE = "AI 问答笔记";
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
        const title = normalizeSingleLine(source.title) || "无标题笔记";
        return `- 笔记：${title}`;
    }
    const url = source.url.trim();
    const title = normalizeSingleLine(source.title);
    if (url.length > 0) {
        const label = escapeMarkdownLinkLabel(title || url);
        return `- [${label}](${url})`;
    }
    if (title.length > 0) {
        return `- ${title}`;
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
): string {
    const body = content.trimEnd();
    const orderedSources = orderSources(sources);
    const sourceLines = orderedSources
        .map(formatSourceLine)
        .filter((line): line is string => line !== null);

    if (sourceLines.length === 0) {
        return body;
    }

    const referencesSection = `## 参考来源\n\n${sourceLines.join("\n")}`;
    if (body.length === 0) {
        return referencesSection;
    }
    return `${body}\n\n${referencesSection}`;
}

/**
 * Appends new Markdown content to an existing note body separated by a
 * horizontal rule (`---`).
 */
export function appendToNoteMarkdown(
    existingBody: string,
    addition: string,
): string {
    const normalizedAddition = addition.trim();
    if (existingBody.trim().length === 0) {
        return normalizedAddition;
    }
    if (normalizedAddition.length === 0) {
        return existingBody;
    }
    return `${existingBody.trimEnd()}\n\n---\n\n${normalizedAddition}`;
}

export function formatSaveToNoteError(
    error: unknown,
    mode: SaveToNoteMode,
): string {
    if (error instanceof ApiError) {
        if (error.code === 409) {
            return "目标笔记已在别处修改（版本冲突），请重试以基于最新版本追加。";
        }
        if (error.code === 404) {
            return "目标笔记不存在或已被删除，请重新选择其他笔记。";
        }
        if (error.message) {
            return error.message;
        }
    }
    if (error instanceof Error && error.message) {
        return error.message;
    }
    return mode === "create"
        ? "创建笔记失败，请稍后重试。"
        : "追加到笔记失败，请稍后重试。";
}

export async function fetchRecentNotes(
    limit = 30,
): Promise<DocumentSummaryDto[]> {
    const page = await api<DocumentPageDto>(
        `/api/documents?scope=recent&limit=${limit}`,
    );
    return page.items;
}

export async function createNoteFromAiAnswer(params: {
    title: string;
    content: string;
    sources?: readonly SourceCitation[];
}): Promise<DocumentDto> {
    const trimmedTitle = params.title.trim().slice(
        0,
        DOCUMENT_TITLE_MAX_LENGTH,
    );
    const body = buildNoteMarkdown(params.content, params.sources);
    return await api<DocumentDto>(
        "/api/documents",
        json("POST", {
            title: trimmedTitle.length > 0 ? trimmedTitle : null,
            body,
            isHomeFixed: false,
            isFavorite: false,
        }),
    );
}

export async function appendAiAnswerToNote(params: {
    documentId: string;
    content: string;
    sources?: readonly SourceCitation[];
}): Promise<DocumentDto> {
    const encodedId = encodeURIComponent(params.documentId);
    const current = await api<DocumentDto>(`/api/documents/${encodedId}`);
    const addition = buildNoteMarkdown(params.content, params.sources);
    const mergedBody = appendToNoteMarkdown(current.body, addition);
    return await api<DocumentDto>(
        `/api/documents/${encodedId}`,
        json("PATCH", {
            version: current.version,
            body: mergedBody,
            origin: "manual",
        }),
    );
}
