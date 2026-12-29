import { markdownDestinationRange } from "../../shared/markdown-destination.ts";
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import { DocumentValidationError } from "./errors.ts";
import { documentAssetReferences } from "./markdown.ts";

const markdown = remark().use(remarkGfm);

/** Preserve the exact source outside destinations, including code and labels. */
export function rewriteAssetReferences(
    body: string,
    ids: ReadonlyMap<string, string>,
): string {
    if (!ids.size) return body;
    const tree = markdown.parse(body);
    const edits: Array<{ start: number; end: number; value: string }> = [];
    const references = new Set<string>();
    const definitions = new Map<
        string,
        { url: string; start: number; end: number }
    >();
    function replace(
        url: string,
        start: number,
        end: number,
        type: "link" | "image" | "definition",
        labelEnd?: number,
    ) {
        if (!url.startsWith("asset://")) return;
        const id = ids.get(url.slice(8).trim());
        if (!id) return;
        const value = "asset://" + id;
        if (type === "link" && body[start] === "<" && body.slice(start, end) === `<${url}>`) {
            edits.push({ start: start + 1, end: end - 1, value });
            return;
        }
        const range = markdownDestinationRange(body, type, start, end, labelEnd);
        if (!range) throw new DocumentValidationError("无法准确定位 Markdown 链接");
        edits.push({ ...range, value });
    }
    function walk(nodes: typeof tree.children) {
        for (const node of nodes) {
            const start = node.position?.start.offset;
            const end = node.position?.end.offset;
            if (start === undefined || end === undefined) continue;
            if (
                node.type === "linkReference" ||
                node.type === "imageReference"
            ) {
                references.add(node.identifier);
            } else if (node.type === "definition") {
                if (!definitions.has(node.identifier))
                    definitions.set(node.identifier, {
                        url: node.url,
                        start,
                        end,
                    });
            } else if (node.type === "link" || node.type === "image") {
                replace(
                    node.url,
                    start,
                    end,
                    node.type,
                    node.type === "link"
                        ? node.children.at(-1)?.position?.end.offset
                        : undefined,
                );
            } else if (node.type === "html") {
                const pattern =
                    /<img\b[^>]*?\s+src\s*=\s*["']?asset:\/\/([^\s"'=<>`]+)/gi;
                for (const match of body.slice(start, end).matchAll(pattern)) {
                    const value = ids.get(match[1]);
                    if (!value) continue;
                    const after = start + match.index + match[0].length;
                    edits.push({
                        start: after - match[1].length,
                        end: after,
                        value,
                    });
                }
            }
            if ("children" in node) walk(node.children);
        }
    }
    walk(tree.children);
    for (const name of references) {
        const def = definitions.get(name);
        if (def) replace(def.url, def.start, def.end, "definition");
    }
    let cursor = 0;
    const parts: string[] = [];
    for (const edit of edits.sort((a, b) => a.start - b.start)) {
        parts.push(body.slice(cursor, edit.start), edit.value);
        cursor = edit.end;
    }
    parts.push(body.slice(cursor));
    const result = parts.join("");
    const refs = documentAssetReferences(result);
    for (const [before, after] of ids) {
        if (refs.has(before) || !refs.has(after)) {
            throw new DocumentValidationError(
                "附件链接格式不受支持，请检查后重试",
            );
        }
    }
    return result;
}
