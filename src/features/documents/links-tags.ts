import { remark } from "remark";
import remarkGfm from "remark-gfm";
import {
    extractRichTableCellTexts,
    parseSafeRichTableHtml,
} from "@shared/rich-table.ts";
import { documentSnippet } from "./markdown.ts";

const processor = remark().use(remarkGfm);

interface MdastNode {
    type: string;
    value?: string;
    url?: string;
    children?: MdastNode[];
}

export interface WikiLinkRef {
    readonly target: string;
    readonly alias: string | null;
}

export interface DocumentLinksAndTags {
    readonly tags: string[];
    readonly links: WikiLinkRef[];
}

const SKIPPED_NODE_TYPES = new Set([
    "code",
    "inlineCode",
    "html",
    "definition",
    "image",
    "imageReference",
]);

const URL_PATTERN = /[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s<>()[\]"']+/g;
const TAG_PATTERN =
    /(?:^|[\s(\[{（【「『,，。、;；：])#([\p{L}\p{N}_](?:[\p{L}\p{N}_/-]*[\p{L}\p{N}_])?)/gu;
const PURE_NUMERIC_PATTERN = /^\p{N}+$/u;
const WIKILINK_PATTERN = /\[\[([^[\]\r\n]+?)\]\]/g;

/** Normalizes a tag by stripping an optional leading `#`, trimming and lowercasing. */
export function normalizeTag(raw: string): string {
    return raw.trim().replace(/^#+/, "").trim().toLowerCase();
}

/** Normalizes a document title / wikilink target for case-insensitive matching. */
export function normalizeLinkTarget(title: string): string {
    return title.trim().replace(/\s+/gu, " ").toLowerCase();
}

function parseWikiLink(inner: string): WikiLinkRef | null {
    const pipeIndex = inner.indexOf("|");
    const target = (pipeIndex >= 0 ? inner.slice(0, pipeIndex) : inner).trim();
    if (target.length === 0) return null;
    const aliasRaw = pipeIndex >= 0 ? inner.slice(pipeIndex + 1).trim() : "";
    return { target, alias: aliasRaw.length > 0 ? aliasRaw : null };
}

function collectLinkText(node: MdastNode): string {
    if (typeof node.value === "string") return node.value;
    if (!Array.isArray(node.children)) return "";
    return node.children.map(collectLinkText).join("");
}

function isUrlLike(text: string): boolean {
    const trimmed = text.trim();
    return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ||
        /^mailto:/i.test(trimmed) ||
        /^www\./i.test(trimmed);
}

function walkTextNodes(node: MdastNode, visit: (text: string) => void): void {
    if (!node) return;
    if (node.type === "html" && typeof node.value === "string") {
        const richTable = parseSafeRichTableHtml(node.value);
        if (richTable) {
            for (const cellText of extractRichTableCellTexts(richTable)) {
                visit(cellText);
            }
        }
        return;
    }
    if (SKIPPED_NODE_TYPES.has(node.type)) return;

    if (node.type === "link") {
        const text = collectLinkText(node).trim();
        if (!text || text === node.url?.trim() || isUrlLike(text)) return;
    }

    if (node.type === "text" && typeof node.value === "string") {
        visit(node.value);
        return;
    }

    for (const child of node.children ?? []) {
        walkTextNodes(child, visit);
    }
}

function extractFromText(
    rawText: string,
    tags: string[],
    seenTags: Set<string>,
    links: WikiLinkRef[],
    seenLinks: Set<string>,
): void {
    const withoutUrls = rawText.replace(URL_PATTERN, " ");

    TAG_PATTERN.lastIndex = 0;
    for (const match of withoutUrls.matchAll(TAG_PATTERN)) {
        const candidate = match[1];
        if (
            !candidate ||
            PURE_NUMERIC_PATTERN.test(candidate) ||
            candidate.includes("//")
        ) continue;
        const normalized = normalizeTag(candidate);
        if (!normalized || seenTags.has(normalized)) continue;
        seenTags.add(normalized);
        tags.push(normalized);
    }

    WIKILINK_PATTERN.lastIndex = 0;
    for (const match of withoutUrls.matchAll(WIKILINK_PATTERN)) {
        const parsed = match[1] ? parseWikiLink(match[1]) : null;
        if (!parsed) continue;
        const key = normalizeLinkTarget(parsed.target);
        if (!key || seenLinks.has(key)) continue;
        seenLinks.add(key);
        links.push(parsed);
    }
}

/**
 * Extracts `#tags` and `[[wikilinks]]` (including `[[target|alias]]`) from Markdown.
 * Strictly ignores fenced/indented code blocks, inline code, HTML, URL fragments,
 * and pure numeric hashtags such as `#123`.
 */
export function extractDocumentMetadata(body: string): DocumentLinksAndTags {
    if (!body || typeof body !== "string") return { tags: [], links: [] };

    const tree = processor.parse(body) as MdastNode;
    const tags: string[] = [];
    const seenTags = new Set<string>();
    const links: WikiLinkRef[] = [];
    const seenLinks = new Set<string>();

    walkTextNodes(tree, (text) => {
        extractFromText(text, tags, seenTags, links, seenLinks);
    });

    return { tags, links };
}

/** Extracts unique normalized `#tags` in order of first appearance. */
export function extractTags(body: string): string[] {
    return extractDocumentMetadata(body).tags;
}

/** Extracts unique `[[wikilinks]]` (by normalized target) in order of first appearance. */
export function extractWikiLinks(body: string): WikiLinkRef[] {
    return extractDocumentMetadata(body).links;
}

const CONTEXT_BLOCK_TYPES = new Set(["paragraph", "heading", "tableCell"]);

function extractContextBlocks(node: MdastNode, blocks: string[]): void {
    if (!node) return;
    if (node.type === "html" && typeof node.value === "string") {
        const richTable = parseSafeRichTableHtml(node.value);
        if (richTable) {
            for (const cellText of extractRichTableCellTexts(richTable)) {
                blocks.push(cellText);
            }
        }
        return;
    }
    if (SKIPPED_NODE_TYPES.has(node.type)) return;
    if (CONTEXT_BLOCK_TYPES.has(node.type)) {
        const parts: string[] = [];
        walkTextNodes(node, (text) => parts.push(text));
        const combined = parts.join("").replace(/\s+/gu, " ").trim();
        if (combined.length > 0) blocks.push(combined);
        return;
    }
    for (const child of node.children ?? []) {
        extractContextBlocks(child, blocks);
    }
}

/**
 * Extracts a short readable snippet around the first wikilink mentioning `targetTitle`.
 * Falls back to `documentSnippet(body, maxLength)` when no direct block match is found.
 */
export function extractBacklinkSnippet(
    body: string,
    targetTitle: string,
    maxLength = 140,
): string {
    const normalizedTarget = normalizeLinkTarget(targetTitle);
    if (!body || !normalizedTarget) return documentSnippet(body, maxLength);

    const blocks: string[] = [];
    extractContextBlocks(processor.parse(body) as MdastNode, blocks);

    for (const block of blocks) {
        WIKILINK_PATTERN.lastIndex = 0;
        for (const match of block.matchAll(WIKILINK_PATTERN)) {
            const parsed = match[1] ? parseWikiLink(match[1]) : null;
            if (
                !parsed ||
                normalizeLinkTarget(parsed.target) !== normalizedTarget
            ) continue;

            if (block.length <= maxLength) return block;
            const matchIndex = match.index ?? 0;
            const start = Math.max(
                0,
                Math.min(
                    matchIndex - Math.floor(maxLength / 2),
                    block.length - maxLength,
                ),
            );
            const end = Math.min(block.length, start + maxLength);
            return `${start > 0 ? "…" : ""}${block.slice(start, end).trim()}${
                end < block.length ? "…" : ""
            }`;
        }
    }

    return documentSnippet(body, maxLength);
}
