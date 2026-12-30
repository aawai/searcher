import { remark } from "remark";
import remarkGfm from "remark-gfm";
import {
    extractRichTableCellTexts,
    parseSafeRichTableHtml,
} from "@shared/rich-table.ts";
import {
    documentSnippet,
    type ParsedDocumentMarkdown,
} from "../../shared/markdown.ts";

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

const URL_PATTERN =
    /(?<![a-zA-Z0-9+.-])[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s<>()[\]"']+/g;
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
    const withoutUrls = rawText.includes("://")
        ? rawText.replace(URL_PATTERN, " ")
        : rawText;

    if (withoutUrls.includes("#")) {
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
    }

    if (withoutUrls.includes("[[")) {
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
}

/**
 * Extracts `#tags` and `[[wikilinks]]` (including `[[target|alias]]`) from Markdown.
 * Strictly ignores fenced/indented code blocks, inline code, HTML, URL fragments,
 * and pure numeric hashtags such as `#123`.
 */
export function extractDocumentMetadata(
    body: string | ParsedDocumentMarkdown,
): DocumentLinksAndTags {
    if (!body) return { tags: [], links: [] };

    const tree = typeof body === "string" ? processor.parse(body) : body.root;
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

const FENCE_OPEN_PATTERN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HEADING_LINE_PATTERN = /^ {0,3}#{1,6}(?:\s+(.*)|\s*)$/;
const BLOCKQUOTE_PREFIX_PATTERN = /^ {0,3}>\s?(.*)$/;
const LIST_ITEM_PREFIX_PATTERN =
    /^ {0,3}(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const UNSAFE_FAST_CHARS = /[<`*_\\~]/;

function isFenceCloseLine(
    line: string,
    fenceChar: "`" | "~",
    fenceLen: number,
): boolean {
    let i = 0;
    while (i < line.length && i < 3 && line[i] === " ") i++;
    let count = 0;
    while (i < line.length && line[i] === fenceChar) {
        count++;
        i++;
    }
    if (count < fenceLen) return false;
    while (i < line.length) {
        if (line[i] !== " " && line[i] !== "\t") return false;
        i++;
    }
    return true;
}

function formatSnippetAroundMatch(
    block: string,
    matchIndex: number,
    maxLength: number,
): string {
    if (block.length <= maxLength) return block;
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

function hasOnlyWikiLinkBracketsAndPipes(text: string): boolean {
    WIKILINK_PATTERN.lastIndex = 0;
    const stripped = text.replace(WIKILINK_PATTERN, "");
    return !stripped.includes("[") && !stripped.includes("]") &&
        !stripped.includes("|");
}

function extractBacklinkSnippetFast(
    body: string,
    normalizedTarget: string,
    maxLength: number,
): string | null | "fallback" {
    if (body.includes("<")) return "fallback";

    const lines = body.split(/\r?\n/u);
    let fenceChar: "`" | "~" | null = null;
    let fenceLen = 0;
    let blockLines: string[] = [];

    const inspectBlock = (): string | null | "fallback" => {
        if (blockLines.length === 0) return null;
        const combined = blockLines.join(" ").replace(/\s+/gu, " ").trim();
        blockLines = [];
        if (!combined || !combined.includes("[[")) return null;

        WIKILINK_PATTERN.lastIndex = 0;
        let matchedIndex: number | null = null;
        for (const match of combined.matchAll(WIKILINK_PATTERN)) {
            const parsed = match[1] ? parseWikiLink(match[1]) : null;
            if (
                parsed &&
                normalizeLinkTarget(parsed.target) === normalizedTarget
            ) {
                matchedIndex = match.index ?? 0;
                break;
            }
        }
        if (matchedIndex === null) return null;

        if (
            UNSAFE_FAST_CHARS.test(combined) ||
            combined.includes("://") ||
            !hasOnlyWikiLinkBracketsAndPipes(combined)
        ) {
            return "fallback";
        }
        return formatSnippetAroundMatch(combined, matchedIndex, maxLength);
    };

    for (const line of lines) {
        if (fenceChar !== null) {
            if (isFenceCloseLine(line, fenceChar, fenceLen)) {
                fenceChar = null;
                fenceLen = 0;
            }
            continue;
        }

        const fenceMatch = FENCE_OPEN_PATTERN.exec(line);
        if (fenceMatch) {
            const marker = fenceMatch[1];
            const info = fenceMatch[2] ?? "";
            if (marker[0] === "`" && info.includes("`")) {
                return "fallback";
            }
            const flushed = inspectBlock();
            if (flushed !== null) return flushed;
            fenceChar = marker[0] as "`" | "~";
            fenceLen = marker.length;
            continue;
        }

        if (line.trim().length === 0) {
            const flushed = inspectBlock();
            if (flushed !== null) return flushed;
            continue;
        }

        if (line.startsWith("\t") || /^ {4,}/.test(line)) {
            const flushed = inspectBlock();
            if (flushed !== null) return flushed;
            return "fallback";
        }

        const headingMatch = HEADING_LINE_PATTERN.exec(line);
        if (headingMatch) {
            const flushed = inspectBlock();
            if (flushed !== null) return flushed;
            blockLines.push((headingMatch[1] ?? "").trim());
            const headingResult = inspectBlock();
            if (headingResult !== null) return headingResult;
            continue;
        }

        const blockquoteMatch = BLOCKQUOTE_PREFIX_PATTERN.exec(line);
        if (blockquoteMatch) {
            const flushed = inspectBlock();
            if (flushed !== null) return flushed;
            blockLines.push((blockquoteMatch[1] ?? "").trim());
            continue;
        }

        const listMatch = LIST_ITEM_PREFIX_PATTERN.exec(line);
        if (listMatch) {
            const flushed = inspectBlock();
            if (flushed !== null) return flushed;
            blockLines.push((listMatch[1] ?? "").trim());
            continue;
        }

        blockLines.push(line.trim());
    }

    return inspectBlock();
}

/**
 * Extracts a short readable snippet around the first wikilink mentioning `targetTitle`.
 * Uses a line-based fast path for plain Markdown blocks (skipping fenced code blocks)
 * and falls back to full remark AST parsing for HTML, inline code, or formatted blocks.
 * Falls back to `fallbackSnippet ?? documentSnippet(body, maxLength)` when no direct match is found.
 */
export function extractBacklinkSnippet(
    body: string,
    targetTitle: string,
    maxLength = 140,
    fallbackSnippet?: string,
): string {
    const normalizedTarget = normalizeLinkTarget(targetTitle);
    const resolveFallback = () =>
        fallbackSnippet ?? documentSnippet(body, maxLength);
    if (!body || !normalizedTarget) return resolveFallback();

    const fastResult = extractBacklinkSnippetFast(
        body,
        normalizedTarget,
        maxLength,
    );
    if (fastResult !== "fallback") {
        return fastResult ?? resolveFallback();
    }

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

            return formatSnippetAroundMatch(
                block,
                match.index ?? 0,
                maxLength,
            );
        }
    }

    return resolveFallback();
}
