import { Fragment, type Node as ProseNode } from "@milkdown/prose/model";
import { DOCUMENT_BODY_MAX_LENGTH } from "@shared/documents.ts";

export interface FindRange {
    from: number;
    to: number;
}

export interface DocumentHit extends FindRange {
    protected: boolean;
    label?: FindRange;
}

export type ReplaceScope = "current" | "selection" | "all";

/** Offsets are native textarea or ProseMirror positions, never Markdown offsets in rich mode. */
export function findDocumentText(
    doc: ProseNode | string,
    terms: readonly string[],
) {
    const hits: DocumentHit[] = [];
    const words = [...new Set(terms.filter(Boolean))].sort(
        (a, b) => b.length - a.length,
    );
    if (!words.length) return hits;
    const literal = new RegExp(
        words.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
        "giu",
    );
    function scan(text: string, start: number, protectedText: boolean) {
        for (let m; (m = literal.exec(text));) {
            const from = start + m.index;
            hits.push({
                from,
                to: from + m[0].length,
                protected: protectedText,
            });
        }
    }
    if (typeof doc === "string") {
        scan(doc, 0, false);
        return hits;
    }
    function scanLabel(node: ProseNode, from: number) {
        const label =
            node.type.name === "document_attachment"
                ? (node.attrs.name ?? "未命名附件")
                : node.type.name === "image"
                  ? node.attrs.title
                  : null;
        if (typeof label !== "string") return;
        for (let m; (m = literal.exec(label));) {
            hits.push({
                from,
                to: from + node.nodeSize,
                protected: true,
                label: { from: m.index, to: m.index + m[0].length },
            });
        }
    }
    doc.descendants((block, pos) => {
        if (!block.isTextblock) return scanLabel(block, pos);
        // Join adjacent styles for literal search. Never splice across an atom,
        // link boundary, code span, cell, or block when replacing.
        let text = "";
        let start = 0;
        const boundaries: number[] = [];
        const protectedRuns: FindRange[] = [];
        let previousLink: string | undefined;
        function flush() {
            if (!text) return;
            const first = hits.length;
            scan(
                text,
                start,
                Boolean(
                    block.type.spec.code || block.type.name === "code_block",
                ),
            );
            let b = 0,
                p = 0;
            for (let i = first; i < hits.length; i++) {
                const hit = hits[i];
                while (boundaries[b] <= hit.from) b++;
                while (
                    p < protectedRuns.length &&
                    protectedRuns[p].to <= hit.from
                )
                    p++;
                if (boundaries[b] < hit.to || protectedRuns[p]?.from < hit.to)
                    hit.protected = true;
            }
            text = "";
            boundaries.length = protectedRuns.length = 0;
        }
        block.forEach((node, offset) => {
            const from = pos + 1 + offset;
            if (!node.isText) {
                flush();
                return scanLabel(node, from);
            }
            const link = node.marks.find((m) => m.type.name === "link")?.attrs
                .href as string | undefined;
            if (!text) start = from;
            else if (link !== previousLink) boundaries.push(from);
            previousLink = link;
            if (
                node.marks.some(
                    (m) => m.type.spec.code || m.type.name === "inlineCode",
                ) ||
                link?.startsWith("asset://") ||
                link === node.text
            ) {
                protectedRuns.push({ from, to: from + node.nodeSize });
            }
            text += node.text;
        });
        flush();
        return false;
    });
    return hits;
}

export function replacementHits(
    hits: readonly DocumentHit[],
    index: number,
    scope: ReplaceScope,
    ranges: FindRange[],
) {
    if (scope === "current")
        return hits[index] && !hits[index].protected ? [hits[index]] : [];
    if (scope === "all") return hits.filter((hit) => !hit.protected);
    // CellSelection.ranges need not be in document order and may not be contiguous.
    const sorted = ranges.toSorted((a, b) => a.from - b.from);
    let i = 0;
    return hits.filter((hit) => {
        while (i < sorted.length && sorted[i].to <= hit.from) i++;
        return (
            !hit.protected &&
            sorted[i]?.from <= hit.from &&
            hit.to <= sorted[i].to
        );
    });
}

// The browser treats a CR followed by LF as one break. Joining previously
// separate fragments must not turn two line breaks into one (e.g. CR X LF).
export function replaceSourceRanges(
    body: string,
    hits: readonly FindRange[],
    replacement: string,
) {
    let result = "";
    let cursor = 0;
    let trailingCR = false;
    function append(part: string) {
        if (!part) return;
        if (trailingCR && part.startsWith("\n")) result += "\n";
        result += part;
        trailingCR = part.endsWith("\r");
    }
    for (const hit of hits) {
        append(body.slice(cursor, hit.from));
        append(replacement);
        cursor = hit.to;
    }
    append(body.slice(cursor));
    return result;
}

/** Linear even for one-character searches in a long paragraph. Never interpret $& or Markdown. */
export function replaceDocumentText<T extends string | ProseNode>(
    doc: T,
    hits: readonly FindRange[],
    replacement: string,
): T | null {
    if (hits.length * replacement.length > DOCUMENT_BODY_MAX_LENGTH)
        return null;
    let i = 0;
    function rewrite(text: string, pos: number) {
        const end = pos + text.length;
        let cursor = pos;
        let result = "";
        while (i < hits.length && hits[i].from < end) {
            const hit = hits[i];
            if (hit.from >= pos)
                result +=
                    text.slice(cursor - pos, hit.from - pos) + replacement;
            cursor = hit.to;
            if (cursor > end) return result;
            i++;
        }
        return result + text.slice(cursor - pos);
    }
    if (typeof doc === "string") return replaceSourceRanges(doc, hits, replacement) as T;
    function visit(node: ProseNode, start: number): ProseNode {
        const children: ProseNode[] = [];
        node.forEach((child, offset) => {
            const pos = start + offset;
            if (i >= hits.length || hits[i].from >= pos + child.nodeSize)
                children.push(child);
            else if (!child.isText) children.push(visit(child, pos + 1));
            else {
                const value = rewrite(child.text!, pos);
                if (value)
                    children.push(node.type.schema.text(value, child.marks));
            }
        });
        return node.copy(Fragment.fromArray(children));
    }
    return visit(doc, 0) as T;
}
