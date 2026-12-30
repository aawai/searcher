import { remark } from "remark";
import remarkGfm from "remark-gfm";
import {
    collectRichTableAssetIds,
    extractRichTablePlainText,
    parseSafeRichTableHtml,
} from "./rich-table.ts";

// Pre-create the processor for performance
const processor = remark().use(remarkGfm);

interface MdastNode {
    type: string;
    value?: string;
    lang?: string | null;
    alt?: string | null;
    url?: string;
    identifier?: string;
    label?: string | null;
    position?: {
        start?: { offset?: number };
        end?: { offset?: number };
    };
    children?: MdastNode[];
    checked?: boolean | null;
}

import {
    firstCommandPreviewLine,
    normalizeCodeLang,
    PRIMARY_COMMAND_LANG_MAX_LENGTH,
    PRIMARY_COMMAND_MAX_LENGTH,
} from "./command-preview.ts";
export {
    firstCommandPreviewLine,
    normalizeCodeLang,
    PRIMARY_COMMAND_LANG_MAX_LENGTH,
    PRIMARY_COMMAND_MAX_LENGTH,
};

/** Bind source offsets and the GFM tree for one save, never across users or versions. */
export function parseDocumentMarkdown(body: string) {
    return { body, root: processor.parse(body) };
}

export type ParsedDocumentMarkdown = ReturnType<typeof parseDocumentMarkdown>;
type MarkdownInput = string | ParsedDocumentMarkdown;

function markdownRoot(input: MarkdownInput): MdastNode {
    return typeof input === "string" ? processor.parse(input) : input.root;
}

/** 仅统计 Markdown 任务列表节点，避免把代码示例误当作待办。 */
export function analyzeDocumentTasks(
    body: MarkdownInput,
): { open: number; total: number } {
    if (!body) return { open: 0, total: 0 };
    let open = 0;
    let total = 0;
    const walk = (node: MdastNode): void => {
        if (node.type === "listItem" && typeof node.checked === "boolean") {
            total += 1;
            if (!node.checked) open += 1;
        }
        for (const child of node.children ?? []) walk(child);
    };
    walk(markdownRoot(body));
    return { open, total };
}

export function countOpenTasks(body: string): number {
    return analyzeDocumentTasks(body).open;
}

export interface PrimaryCommandInfo {
    command: string;
    preview: string;
    lang: string | null;
}

/**
 * Extracts the first meaningful fenced code block or standalone inline-code
 * paragraph from a Markdown document (leading prose/headings are allowed).
 */
export function extractPrimaryCommand(
    body: MarkdownInput,
): PrimaryCommandInfo | null {
    if (!body) return null;
    const root = markdownRoot(body);
    const find = (nodes: readonly MdastNode[]): PrimaryCommandInfo | null => {
        for (const node of nodes) {
            if (node.type === "code" && typeof node.value === "string") {
                const command = node.value.replace(/\r\n/gu, "\n").trim();
                if (command.length > 0) {
                    const lang = normalizeCodeLang(node.lang);
                    return {
                        command: command.slice(0, PRIMARY_COMMAND_MAX_LENGTH),
                        preview: firstCommandPreviewLine(command, lang),
                        lang,
                    };
                }
            }
            if (node.type === "paragraph") {
                const meaningful = (node.children ?? []).filter((child) =>
                    !(child.type === "text" &&
                        (!child.value || !child.value.trim()))
                );
                if (
                    meaningful.length === 1 &&
                    meaningful[0].type === "inlineCode" &&
                    typeof meaningful[0].value === "string"
                ) {
                    const command = meaningful[0].value.trim();
                    if (command.length > 0) {
                        return {
                            command: command.slice(
                                0,
                                PRIMARY_COMMAND_MAX_LENGTH,
                            ),
                            preview: firstCommandPreviewLine(command, null),
                            lang: null,
                        };
                    }
                }
            }
        }
        return null;
    };
    return find(root.children ?? []);
}

export function normalizeTaskText(rawText: string): string {
    return rawText.replace(/[\r\n]+/gu, " ").replace(/\s+/gu, " ").trim();
}

function nodeContainsTask(node: MdastNode): boolean {
    if (node.type === "listItem" && typeof node.checked === "boolean") {
        return true;
    }
    return (node.children ?? []).some(nodeContainsTask);
}

/**
 * Inserts `- [ ] <text>` at the end of the last top-level task list in `body`,
 * preserving trailing sections (pagebreaks, references, attachments). Falls
 * back to appending at the end when the document has no task list yet.
 */
export function insertTaskIntoMarkdown(
    body: string,
    rawText: string,
): string | null {
    const clean = normalizeTaskText(rawText);
    if (!clean) return null;
    const line = `- [ ] ${clean}`;
    if (body.length === 0) return line;

    const root = processor.parse(body) as MdastNode;
    let lastTaskList: MdastNode | null = null;
    for (const child of root.children ?? []) {
        if (child.type === "list" && nodeContainsTask(child)) {
            lastTaskList = child;
        }
    }

    const endOffset = lastTaskList?.position?.end?.offset;
    if (typeof endOffset === "number" && endOffset > 0 && endOffset <= body.length) {
        const before = body.slice(0, endOffset).replace(/[ \t\r]+$/u, "");
        const after = body.slice(endOffset);
        const sepBefore = before.endsWith("\n") ? "" : "\n";
        const sepAfter = after.length > 0 && !after.startsWith("\n") &&
                !after.startsWith("\r")
            ? "\n"
            : "";
        return `${before}${sepBefore}${line}${sepAfter}${after}`;
    }

    return body.endsWith("\n") ? `${body}${line}` : `${body}\n${line}`;
}

const BLOCK_CONTAINERS: Record<string, true> = {
    root: true,
    blockquote: true,
    list: true,
    listItem: true,
    table: true,
    tableRow: true,
};

function extractNodeText(node: MdastNode): string {
    if (!node) return "";
    if (
        node.type === "text" ||
        node.type === "inlineCode" ||
        node.type === "code"
    ) {
        return node.value ?? "";
    }
    if (node.type === "html") {
        const raw = node.value ?? "";
        const richTable = parseSafeRichTableHtml(raw);
        if (richTable) {
            return extractRichTablePlainText(richTable);
        }
        return raw
            .replace(/<!--[\s\S]*?(-->|$)/g, "")
            .replace(/<style[\s\S]*?(<\/style>|$)/gi, "")
            .replace(/<script[\s\S]*?(<\/script>|$)/gi, "")
            .replace(/<(?:\/(?:td|th|tr|p|div|li|h[1-6])|br\s*\/?)>/gi, " ")
            .replace(/<[^>]*>?/g, "");
    }
    if (node.type === "image" || node.type === "imageReference") {
        return node.alt ?? "";
    }
    if (Array.isArray(node.children)) {
        const childTexts = node.children
            .map(extractNodeText)
            .filter((t) => t.length > 0);
        return childTexts.join(BLOCK_CONTAINERS[node.type] ? "\n" : "");
    }
    return "";
}

/**
 * Extracts plain text from Markdown content using remark + remark-gfm parser.
 * Strips HTML tags and markdown formatting syntax while preserving readable structure.
 */
export function documentPlainText(body: string): string {
    if (!body || typeof body !== "string") return "";

    return extractNodeText(processor.parse(body) as MdastNode)
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join("\n");
}

/**
 * Derives a short plain-text snippet from Markdown content.
 * Guarantees no HTML tags, normalized single-space separation, and maximum length boundary.
 */
export function documentSnippet(body: MarkdownInput, maxLength = 160): string {
    if (!body) return "";
    const singleLine = extractNodeText(markdownRoot(body)).replace(/\s+/g, " ").trim();
    return singleLine.length <= maxLength
        ? singleLine
        : singleLine.slice(0, maxLength).trim();
}

export function documentDisplayTitle(
    title: string | null,
    body: MarkdownInput,
): string {
    const explicit = title?.trim();
    if (explicit) return explicit;
    const firstReadable = (node: MdastNode): string => {
        if (node.type === "heading" || node.type === "paragraph") {
            return extractNodeText(node).replace(/\s+/g, " ").trim().slice(
                0,
                100,
            );
        }
        for (const child of node.children ?? []) {
            const text = firstReadable(child);
            if (text) return text;
        }
        return "";
    };
    return firstReadable(markdownRoot(body)) || "无标题文档";
}

export function documentAssetIdFromUrl(url: string | undefined) {
    if (!url?.startsWith("asset://")) return;
    return url.slice("asset://".length).trim() || undefined;
}

function addAssetUrl(url: string | undefined, refs: Set<string>): void {
    const id = documentAssetIdFromUrl(url);
    if (id) refs.add(id);
}

const HTML_IMG_SRC_RE =
    /<img\b[^>]*\bsrc\s*=\s*(?:"(asset:\/\/[^"]+)"|'(asset:\/\/[^']+)'|(asset:\/\/[^\s"'=<>`]+))/gi;

function walkAstForAssets(
    node: MdastNode,
    definitions: Map<string, string>,
    refIds: string[],
    refs: Set<string>,
): void {
    if (!node) return;

    if (node.type === "definition" && node.identifier) {
        const key = node.identifier.toLowerCase().trim();
        if (!definitions.has(key)) definitions.set(key, node.url ?? "");
    } else if (node.type === "image" || node.type === "link") {
        addAssetUrl(node.url, refs);
    } else if (
        (node.type === "imageReference" || node.type === "linkReference") &&
        node.identifier
    ) {
        refIds.push(node.identifier.toLowerCase().trim());
    } else if (node.type === "html" && typeof node.value === "string") {
        const richTable = parseSafeRichTableHtml(node.value);
        if (richTable) {
            for (const id of collectRichTableAssetIds(richTable)) {
                refs.add(id);
            }
        } else {
            HTML_IMG_SRC_RE.lastIndex = 0;
            for (const match of node.value.matchAll(HTML_IMG_SRC_RE)) {
                addAssetUrl(match[1] ?? match[2] ?? match[3], refs);
            }
        }
    }

    for (const child of node.children ?? []) {
        walkAstForAssets(child, definitions, refIds, refs);
    }
}

/**
 * Extracts asset IDs referenced as images or attachment links from Markdown content.
 * Walks AST for direct `image`/`link` URLs and `imageReference`/`linkReference` nodes resolved against definitions.
 * Ignores `asset://` occurrences inside code blocks, inline code, and plain text.
 * Returns a Set of bare asset IDs (e.g. "uuid" without "asset://" prefix).
 */
export function documentAssetReferences(body: string): Set<string> {
    const refs = new Set<string>();
    // Markdown entities can spell the scheme without a literal "asset".
    if (!body || typeof body !== "string" || !/asset|&/.test(body)) return refs;

    const definitions = new Map<string, string>();
    const refIds: string[] = [];
    walkAstForAssets(
        processor.parse(body) as MdastNode,
        definitions,
        refIds,
        refs,
    );

    for (const refId of refIds) {
        addAssetUrl(definitions.get(refId), refs);
    }

    return refs;
}
