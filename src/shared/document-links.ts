import { remark } from "remark";
import remarkGfm from "remark-gfm";
import { parseSafeRichTableHtml } from "./rich-table.ts";
import type { ParsedDocumentMarkdown } from "./markdown.ts";

const parser = remark().use(remarkGfm);

export function parseDocumentHref(href: string) {
    const match = /^\/documents\/([\w-]+)(?:#([^\s#]+))?$/.exec(href);
    if (!match) return null;
    try {
        return {
            id: match[1],
            section: match[2] ? decodeURIComponent(match[2]) : null,
        };
    } catch {
        return null;
    }
}

export function documentHref(id: string, section?: string | null) {
    return (
        `/documents/${id}` +
        (section
            ? `#${encodeURIComponent(section).replaceAll("(", "%28").replaceAll(")", "%29")}`
            : "")
    );
}

export function documentLinkMarkdown(
    id: string,
    alias: string,
    section?: string | null,
) {
    return `[${alias.replace(/[\r\n]/g, " ").replace(/[\\[\]`*_<>~|]/g, "\\$&")}](${documentHref(id, section)})`;
}

interface MarkdownNode {
    type: string;
    position?: { start: { offset?: number }; end: { offset?: number } };
    url?: string;
    value?: string;
    children?: MarkdownNode[];
}

/** Only bare Markdown text can offer a title candidate. */
export function isLinkText(body: string, offset: number) {
    function contains(node: MarkdownNode): boolean {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (
            start === undefined ||
            end === undefined ||
            offset < start ||
            offset >= end
        )
            return false;
        if (node.type === "text") return true;
        if (node.type === "link" || node.type === "linkReference") return false;
        return node.children?.some(contains) ?? false;
    }
    return contains(parser.parse(body));
}
export interface DocumentBinding {
    id: string;
    section: string | null;
    start: number;
    end: number;
    label: string;
    destination: number;
}

/** Source ranges are for actual links only, never examples, image URLs or plain text. */
export function documentBindings(source: string | ParsedDocumentMarkdown): DocumentBinding[] {
    const body = typeof source === "string" ? source : source.body;
    const found: DocumentBinding[] = [];
    if (!body.includes("/documents/")) return found;
    function visit(node: MarkdownNode) {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start === undefined || end === undefined) return;
        if (node.type === "link" && node.url) {
            const target = parseDocumentHref(node.url);
            if (!target) return;
            const source = body.slice(start, end);
            const boundary =
                (node.children?.at(-1)?.position?.end.offset ?? start + 1) -
                start;
            const marker = /^\]\(\s*<?/.exec(source.slice(boundary));
            if (!marker) return;
            const destination = start + boundary + marker[0].length;
            if (!body.startsWith(node.url, destination)) return;
            found.push({
                ...target,
                start,
                end,
                label: source.slice(1, boundary),
                destination,
            });
        } else if (
            node.type === "html" &&
            node.value?.includes("/documents/") &&
            parseSafeRichTableHtml(node.value)
        ) {
            const source = body.slice(start, end);
            for (const match of source.matchAll(
                /<a\s+[^>]*?\bhref=(["'])([^"']+)\1[^>]*>([\s\S]*?)<\/a>/gi,
            )) {
                const target = parseDocumentHref(match[2]);
                if (target) {
                    const at = start + match.index;
                    const destination =
                        at +
                        match[0].indexOf(match[1] + match[2] + match[1]) +
                        1;
                    found.push({
                        ...target,
                        start: at,
                        end: at + match[0].length,
                        label: match[3],
                        destination,
                    });
                }
            }
        } else node.children?.forEach(visit);
    }
    visit(typeof source === "string" ? parser.parse(body) : source.root);
    return found;
}

export function documentLinkIds(body: string | ParsedDocumentMarkdown): string[] {
    return [...new Set(documentBindings(body).map((link) => link.id))];
}

/** Preserve source bytes outside each occurrence, including the user's alias and chapter. */
export function rewriteDocumentLinks(
    body: string,
    ids: ReadonlyMap<string, string>,
): string {
    let offset = 0;
    let result = "";
    for (const link of documentBindings(body)) {
        result += body.slice(offset, link.start);
        const id = ids.get(link.id);
        if (!id) result += link.label;
        else {
            const at = link.destination + "/documents/".length;
            result +=
                body.slice(link.start, at) +
                id +
                body.slice(at + link.id.length, link.end);
        }
        offset = link.end;
    }
    return offset ? result + body.slice(offset) : body;
}
