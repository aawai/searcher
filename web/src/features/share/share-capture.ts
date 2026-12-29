import { DOCUMENT_TITLE_MAX_LENGTH } from "@shared/documents.ts";

/** Maximum character length kept from a shared `quote` excerpt. */
export const SHARE_QUOTE_MAX_LENGTH = 2000;

/** Maximum number of normalized tags appended to a shared note. */
export const SHARE_MAX_TAGS = 10;

/** Maximum character length of a single normalized tag (excluding `#`). */
export const SHARE_TAG_MAX_LENGTH = 50;

/** The note a system share (`/share?title&text&url&quote&tags`) records. */
export interface SharedNote {
    title: string | null;
    body: string;
    append?: boolean;
}

/** Router state that hands a share to the home quick-capture flow. */
export interface SharedNoteHandoff {
    sharedNote: SharedNote;
    ownerId: string;
}

// Per tab and never sent anywhere: holds a guest's share across signing in.
const PENDING_KEY = "searcher:share:pending";

function truncateSafe(value: string, maxLength: number): string {
    if (value.length <= maxLength) return value;
    let cut = value.slice(0, maxLength);
    if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
    return cut;
}

function noteTitle(raw: string | null): string | null {
    const title = raw?.trim();
    if (!title) return null;
    return truncateSafe(title, DOCUMENT_TITLE_MAX_LENGTH);
}

function formatQuote(raw: string | null): string {
    if (!raw) return "";
    const normalized = raw.replace(/\r\n?/g, "\n").trim();
    if (!normalized) return "";
    const truncated = truncateSafe(normalized, SHARE_QUOTE_MAX_LENGTH);
    return truncated
        .split("\n")
        .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
        .join("\n");
}

function formatTags(raw: string | null): string {
    if (!raw) return "";
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const part of raw.split(/[,，]/)) {
        const cleaned = truncateSafe(
            part
                .trim()
                .replace(/^#+/, "")
                .trim()
                .replace(/#+/g, "")
                .replace(/\s+/g, "-")
                .replace(/^-+|-+$/g, ""),
            SHARE_TAG_MAX_LENGTH,
        ).replace(/-+$/, "");
        if (!cleaned) continue;
        const key = cleaned.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        tags.push(`#${cleaned}`);
        if (tags.length >= SHARE_MAX_TAGS) break;
    }
    return tags.join(" ");
}

/**
 * Title is the shared page's title; the body is its URL, optional quoted
 * excerpt, accompanying text, and normalized `#tag` list. A link sent as
 * `text` alone counts as the URL, and text that repeats the URL loses the
 * repetition.
 */
export function sharedNote(params: URLSearchParams): SharedNote | null {
    const title = noteTitle(params.get("title"));
    let url = params.get("url")?.trim() ?? "";
    let text = params.get("text")?.trim() ?? "";
    if (!url && /^https?:\/\/\S+$/.test(text)) {
        url = text;
        text = "";
    }
    if (url) text = text.replaceAll(url, " ").replace(/[ \t]+/g, " ").trim();
    const quote = formatQuote(params.get("quote"));
    if (!title && !url && !text && !quote) return null;
    const tags = formatTags(params.get("tags"));
    const body = [url, quote, text, tags].filter(Boolean).join("\n\n");
    return params.get("mode") === "append"
        ? { title, body, append: true }
        : { title, body };
}

export function isSharedNote(value: unknown): value is SharedNote {
    if (typeof value !== "object" || value === null) return false;
    const { title, body } = value as Record<string, unknown>;
    return (title === null || typeof title === "string") &&
        typeof body === "string";
}

export function stashSharedNote(note: SharedNote): boolean {
    try {
        sessionStorage.setItem(PENDING_KEY, JSON.stringify(note));
        return true;
    } catch {
        return false;
    }
}

/** Removes and returns the stashed share, if any. */
export function takeSharedNote(): SharedNote | null {
    try {
        const raw = sessionStorage.getItem(PENDING_KEY);
        sessionStorage.removeItem(PENDING_KEY);
        if (!raw) return null;
        const value: unknown = JSON.parse(raw);
        return isSharedNote(value) ? value : null;
    } catch {
        return null;
    }
}
