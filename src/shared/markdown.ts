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
    alt?: string | null;
    url?: string;
    identifier?: string;
    label?: string | null;
    children?: MdastNode[];
    checked?: boolean | null;
}

/** 仅统计 Markdown 任务列表节点，避免把代码示例误当作待办。 */
export function countOpenTasks(body: string): number {
    const count = (node: MdastNode): number => {
        let open = node.type === "listItem" && node.checked === false ? 1 : 0;
        for (const child of node.children ?? []) open += count(child);
        return open;
    };
    return count(processor.parse(body) as MdastNode);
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
export function documentSnippet(body: string, maxLength = 160): string {
    const singleLine = documentPlainText(body).replace(/\s+/g, " ").trim();
    return singleLine.length <= maxLength
        ? singleLine
        : singleLine.slice(0, maxLength).trim();
}

export function documentDisplayTitle(
    title: string | null,
    body: string,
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
    return firstReadable(processor.parse(body) as MdastNode) || "无标题笔记";
}

function addAssetUrl(url: string | undefined, refs: Set<string>): void {
    if (!url?.startsWith("asset://")) return;
    const id = url.slice("asset://".length).trim();
    if (id.length > 0) refs.add(id);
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

    if (node.type === "definition" && node.identifier && node.url) {
        definitions.set(node.identifier.toLowerCase().trim(), node.url);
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
    if (!body || typeof body !== "string") return refs;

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
