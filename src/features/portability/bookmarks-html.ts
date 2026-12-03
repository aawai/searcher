export const MAX_BOOKMARK_HTML_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_BOOKMARK_ITEMS = 5000;
export const MAX_BOOKMARK_URL_LENGTH = 2048;
export const MAX_BOOKMARK_NAME_LENGTH = 80;

export interface ParsedBookmarkItem {
    name: string;
    url: string;
    folder: string | null;
}

export interface ParsedBookmarksResult {
    items: ParsedBookmarkItem[];
    folders: string[];
    invalidCount: number;
    truncated: boolean;
}

export interface ExportBookmarkGroup {
    id: string;
    name: string;
    createdAt?: number;
}

export interface ExportBookmarkApp {
    name: string;
    url: string;
    groupId: string | null;
    createdAt?: number;
}

const NAMED_ENTITIES: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
};

export function decodeHtmlEntities(input: string): string {
    return input.replace(
        /&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g,
        (match, entity: string) => {
            if (entity.startsWith("#x") || entity.startsWith("#X")) {
                const code = Number.parseInt(entity.slice(2), 16);
                if (
                    Number.isFinite(code) &&
                    code >= 0 &&
                    code <= 0x10ffff &&
                    !(code >= 0xd800 && code <= 0xdfff)
                ) {
                    return String.fromCodePoint(code);
                }
                return match;
            }
            if (entity.startsWith("#")) {
                const code = Number.parseInt(entity.slice(1), 10);
                if (
                    Number.isFinite(code) &&
                    code >= 0 &&
                    code <= 0x10ffff &&
                    !(code >= 0xd800 && code <= 0xdfff)
                ) {
                    return String.fromCodePoint(code);
                }
                return match;
            }
            const lower = entity.toLowerCase();
            return NAMED_ENTITIES[lower] ?? match;
        },
    );
}

export function escapeHtml(input: string): string {
    return input
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

function replaceControlChars(input: string): string {
    let out = "";
    for (let i = 0; i < input.length; i++) {
        const code = input.charCodeAt(i);
        out += (code <= 0x1f || code === 0x7f) ? " " : input[i];
    }
    return out;
}

function hasControlChar(input: string): boolean {
    for (let i = 0; i < input.length; i++) {
        const code = input.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f) return true;
    }
    return false;
}

function stripTagsAndNormalizeText(raw: string): string {
    const withoutTags = raw.replace(/<[^>]*>/g, "");
    return replaceControlChars(decodeHtmlEntities(withoutTags))
        .replace(/\s+/g, " ")
        .trim();
}

function truncateName(value: string): string {
    if (value.length <= MAX_BOOKMARK_NAME_LENGTH) return value;
    return value.slice(0, MAX_BOOKMARK_NAME_LENGTH).trim();
}

const BLOCKED_HOSTS = new Set([
    "0.0.0.0",
    "::",
    "[::]",
    "169.254.169.254",
    "metadata.google.internal",
]);

/**
 * Validates and normalizes a bookmark URL.
 * Only accepts explicit http:// or https:// URLs.
 * Returns normalized URL string or null if invalid/unsafe.
 */
export function validateAndNormalizeBookmarkUrl(rawUrl: string): string | null {
    const trimmed = decodeHtmlEntities(rawUrl).trim();
    if (
        trimmed.length === 0 ||
        trimmed.length > MAX_BOOKMARK_URL_LENGTH ||
        hasControlChar(trimmed)
    ) {
        return null;
    }

    if (!/^https?:\/\//i.test(trimmed)) {
        return null;
    }

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
    }

    if (parsed.username !== "" || parsed.password !== "") {
        return null;
    }

    const hostname = parsed.hostname.toLowerCase();
    if (
        hostname.length === 0 ||
        hostname.length > 253 ||
        BLOCKED_HOSTS.has(hostname)
    ) {
        return null;
    }

    if (
        (parsed.protocol === "http:" && parsed.port === "80") ||
        (parsed.protocol === "https:" && parsed.port === "443")
    ) {
        parsed.port = "";
    }

    if (parsed.pathname === "") {
        parsed.pathname = "/";
    }

    const normalized = parsed.toString();
    if (normalized.length > MAX_BOOKMARK_URL_LENGTH) {
        return null;
    }

    return normalized;
}

function extractHrefAttribute(attrs: string): string | null {
    const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs);
    if (!match) return null;
    return match[1] ?? match[2] ?? match[3] ?? null;
}

/**
 * Parses a standard Netscape Bookmark HTML file (Chrome / Safari / Firefox / Arc).
 * Maps top-level <H3> folders to `folder` (nested folders collapse into their top-level folder).
 * Strictly filters links to valid http/https URLs.
 */
export function parseBookmarksHtml(html: string): ParsedBookmarksResult {
    // Strip script/style blocks first so embedded markup is never treated as bookmarks.
    const cleaned = html
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");

    const tokenRe =
        /<(h3)\b[^>]*>([\s\S]*?)<\/h3>|<(dl)\b[^>]*>|<\/(dl)\s*>|<(a)\b([^>]*)>([\s\S]*?)<\/a>/gi;

    const dlStack: Array<string | null> = [];
    let pendingFolder: string | null = null;

    const items: ParsedBookmarkItem[] = [];
    const folderSet = new Set<string>();
    let invalidCount = 0;
    let truncated = false;

    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(cleaned)) !== null) {
        if (match[1]) {
            // <H3>...</H3>
            const folderName = truncateName(
                stripTagsAndNormalizeText(match[2] ?? ""),
            );
            pendingFolder = folderName.length > 0 ? folderName : null;
        } else if (match[3]) {
            // <DL>
            dlStack.push(pendingFolder);
            pendingFolder = null;
        } else if (match[4]) {
            // </DL>
            if (dlStack.length > 0) {
                dlStack.pop();
            }
            pendingFolder = null;
        } else if (match[5]) {
            // <A ...>...</A>
            const rawHref = extractHrefAttribute(match[6] ?? "");
            if (rawHref === null) {
                invalidCount++;
                continue;
            }
            const normalizedUrl = validateAndNormalizeBookmarkUrl(rawHref);
            if (!normalizedUrl) {
                invalidCount++;
                continue;
            }

            if (items.length >= MAX_BOOKMARK_ITEMS) {
                truncated = true;
                break;
            }

            let name = truncateName(stripTagsAndNormalizeText(match[7] ?? ""));
            if (!name) {
                try {
                    name = truncateName(new URL(normalizedUrl).hostname);
                } catch {
                    name = "未命名书签";
                }
            }

            let topFolder: string | null = null;
            for (const entry of dlStack) {
                if (entry !== null) {
                    topFolder = entry;
                    break;
                }
            }

            if (topFolder !== null) {
                folderSet.add(topFolder);
            }

            items.push({
                name,
                url: normalizedUrl,
                folder: topFolder,
            });
        }
    }

    return {
        items,
        folders: [...folderSet],
        invalidCount,
        truncated,
    };
}

/**
 * Exports user webapps and folders as standard Netscape Bookmark HTML.
 */
export function exportBookmarksHtml(
    groups: readonly ExportBookmarkGroup[],
    apps: readonly ExportBookmarkApp[],
): string {
    const lines: string[] = [
        "<!DOCTYPE NETSCAPE-Bookmark-file-1>",
        "<!-- This is an automatically generated file. -->",
        '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">',
        "<TITLE>Bookmarks</TITLE>",
        "<H1>Bookmarks</H1>",
        "<DL><p>",
    ];

    const byGroup = new Map<string, ExportBookmarkApp[]>();
    const ungrouped: ExportBookmarkApp[] = [];
    const groupIds = new Set(groups.map((g) => g.id));

    for (const app of apps) {
        if (app.groupId && groupIds.has(app.groupId)) {
            const list = byGroup.get(app.groupId) ?? [];
            list.push(app);
            byGroup.set(app.groupId, list);
        } else {
            ungrouped.push(app);
        }
    }

    for (const group of groups) {
        const groupApps = byGroup.get(group.id) ?? [];
        const addDate = group.createdAt
            ? ` ADD_DATE="${Math.floor(group.createdAt / 1000)}"`
            : "";
        lines.push(`    <DT><H3${addDate}>${escapeHtml(group.name)}</H3>`);
        lines.push("    <DL><p>");
        for (const app of groupApps) {
            const appDate = app.createdAt
                ? ` ADD_DATE="${Math.floor(app.createdAt / 1000)}"`
                : "";
            lines.push(
                `        <DT><A HREF="${escapeHtml(app.url)}"${appDate}>${
                    escapeHtml(app.name)
                }</A>`,
            );
        }
        lines.push("    </DL><p>");
    }

    for (const app of ungrouped) {
        const appDate = app.createdAt
            ? ` ADD_DATE="${Math.floor(app.createdAt / 1000)}"`
            : "";
        lines.push(
            `    <DT><A HREF="${escapeHtml(app.url)}"${appDate}>${
                escapeHtml(app.name)
            }</A>`,
        );
    }

    lines.push("</DL><p>");
    lines.push("");
    return lines.join("\n");
}
