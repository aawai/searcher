import { markdownDestinationRange } from "../../shared/markdown-destination.ts";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import * as v from "valibot";
import { escapeMarkdownLinkLabel } from "../../shared/document-attachments.ts";
import { DOCUMENT_JSON_MAX_BYTES } from "../../shared/documents.ts";
import {
    ArchivePaths,
    decode,
    MAX_MANIFEST_BYTES,
    requireImport,
} from "./archive.ts";

// Identify personal exports even without the optional document manifest.
export const PERSONAL_EXPORT_MARKER = "\n<!-- Searcher personal export -->";

export function digest(input: Uint8Array | string) {
    return createHash("sha256").update(input).digest("hex");
}

// Reserved under each exported notebook to distinguish Markdown attachments
// even after removing the optional manifest.
export const PERSONAL_ASSET_DIR = "assets";

const id = v.pipe(v.string(), v.minLength(1), v.maxLength(256));
const manifest = v.object({
    version: v.literal(2),
    directories: v.array(
        v.object({
            id,
            parentId: v.nullable(id),
            name: v.string(),
            path: v.string(),
        }),
    ),
    documents: v.array(
        v.object({
            id,
            path: v.string(),
            directoryId: v.nullable(id),
            title: v.nullable(v.string()),
            sha256: v.string(),
            prefix: v.string(),
            suffix: v.string(),
            // One slot per parsed destination, including ordinary unbound links.
            links: v.array(
                v.nullable(
                    v.union([
                        v.object({ documentId: id }),
                        v.object({ assetPath: v.string() }),
                    ]),
                ),
            ),
            linksSha256: v.string(),
            missing: v.boolean(),
            unresolved: v.optional(v.number()),
            assets: v.array(
                v.object({
                    path: v.string(),
                    name: v.string(),
                    kind: v.picklist(["image", "file"]),
                    mimeType: v.string(),
                    sha256: v.string(),
                    size: v.number(),
                    listed: v.boolean(),
                    mounted: v.boolean(),
                    problem: v.optional(v.picklist(["missing", "checksum"])),
                }),
            ),
        }),
    ),
});
export type Manifest = v.InferOutput<typeof manifest>;
export type PackageDoc = Manifest["documents"][number];

export function relativeUrl(source: string, destination: string) {
    const relative = posix.relative(posix.dirname(source), destination);
    const url = relative
        .split("/")
        .map((p) =>
            encodeURIComponent(p).replaceAll("(", "%28").replaceAll(")", "%29"),
        )
        .join("/");
    return url.startsWith("../") ? url : `./${url}`;
}

export function decoration(
    doc: Pick<PackageDoc, "title" | "assets" | "path">,
    body: string,
) {
    const listed = doc.assets
        .filter((a) => a.listed)
        .map(
            (a) =>
                `- [${escapeMarkdownLinkLabel(a.name)}](${relativeUrl(doc.path, a.path)})`,
        );
    const suffix = listed.length
        ? `${body ? "\n\n" : ""}## 附件\n\n${listed.join("\n")}`
        : "";
    const prefix = doc.title
        ? `# ${doc.title}\n${body || suffix ? "\n" : ""}`
        : "";
    return { prefix, suffix };
}

export function internalAssetUrl(url: string) {
    if (!url.includes("/") && !url.includes("%")) return false;
    try {
        const path = decodeURIComponent(
            new URL(url, "https://package.invalid/").pathname,
        );
        return /^\/api\/documents\/[^/]+\/assets(?:\/|$)/i.test(path);
    } catch {
        return /\/api\/documents\/[^/]+\/assets(?:[/?#]|$)/i.test(url);
    }
}
const parser = remark().use(remarkGfm);

// Change only Markdown destinations (including definitions and table HTML), never
// literal examples, labels, titles, or unrelated text containing a similar path.
export function destinations(
    body: string,
    map: (url: string, index: number, unusedDefinition: boolean) => string,
) {
    const tree = parser.parse(body);
    const changes: { start: number; end: number; value: string }[] = [];
    let index = 0;
    const rewrites = new Map<number, string>();
    let references: Set<string> | undefined;
    function collectReferences(nodes: typeof tree.children, ids: Set<string>) {
        for (const node of nodes) {
            if (node.type === "linkReference" || node.type === "imageReference")
                ids.add(node.identifier);
            if ("children" in node) collectReferences(node.children, ids);
        }
    }
    function mapped(url: string, unusedDefinition = false) {
        const value = map(url, index, unusedDefinition);
        if (url !== value) rewrites.set(index, value);
        index++;
        return value;
    }
    function walk(nodes: typeof tree.children) {
        for (const node of nodes) {
            const start = node.position?.start.offset;
            const end = node.position?.end.offset;
            if (start === undefined || end === undefined) continue;
            if (
                node.type === "link" ||
                node.type === "image" ||
                node.type === "definition"
            ) {
                let unused = false;
                if (node.type === "definition") {
                    if (!references) {
                        references = new Set();
                        collectReferences(tree.children, references);
                    }
                    // Only the first definition for a label can resolve references.
                    unused = !references.delete(node.identifier);
                }
                const value = mapped(node.url, unused);
                if (value !== node.url) {
                    if (node.type === "link" && body[start] !== "[") {
                        changes.push({ start, end, value: `[附件](${value})` });
                    } else {
                        const range = markdownDestinationRange(
                            body,
                            node.type,
                            start,
                            end,
                            node.type === "link"
                                ? node.children.at(-1)?.position?.end.offset
                                : undefined,
                        );
                        requireImport(range, "无法准确定位 Markdown 链接");
                        changes.push({ ...range, value });
                    }
                }
            } else if (node.type === "html") {
                for (const match of body
                    .slice(start, end)
                    .matchAll(
                        /<(?:img\b[^>]*?\ssrc|a\b[^>]*?\shref)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gi,
                    )) {
                    const url = match[1] ?? match[2] ?? match[3];
                    const value = mapped(url);
                    if (value !== url) {
                        const end =
                            start +
                            match.index +
                            match[0].length -
                            (match[3] === undefined ? 1 : 0);
                        changes.push({ start: end - url.length, end, value });
                    }
                }
            }
            if ("children" in node) walk(node.children);
        }
    }
    walk(tree.children);
    let pos = 0;
    let output = "";
    for (const change of changes.sort((a, b) => a.start - b.start)) {
        output += body.slice(pos, change.start) + change.value;
        pos = change.end;
    }
    if (!pos) return body;
    output += body.slice(pos);
    // A rewrite can change Markdown structure. Never publish a vanished or
    // differently parsed link, even if another occurrence still holds the file.
    let count = 0;
    destinations(output, (url, ordinal) => {
        count++;
        const expected = rewrites.get(ordinal);
        requireImport(
            expected === undefined || expected === url,
            "Markdown 链接改写不符",
        );
        return url;
    });
    requireImport(count === index, "Markdown 链接数量变化");
    return output;
}

export function readManifest(
    entries: Map<string, Uint8Array>,
    bytes: Uint8Array,
) {
    requireImport(bytes.byteLength <= MAX_MANIFEST_BYTES, "清单超过 32 MB");
    const data = v.parse(manifest, JSON.parse(decode(bytes)));
    const paths = new ArchivePaths();
    const folders = new Map(data.directories.map((d) => [d.id, d.path]));
    const ids = new Set(data.documents.map((d) => d.id));
    const mismatch = "文档清单与文件不符";
    requireImport(
        ids.size === data.documents.length &&
            folders.size === data.directories.length,
        mismatch,
    );
    for (const folder of data.directories) {
        paths.add(folder.path, true);
        requireImport(
            folder.name.trim() &&
                posix.dirname(folder.path) ===
                    (folder.parentId ? folders.get(folder.parentId) : "notes"),
            mismatch,
        );
    }
    const claimed = new Set<string>();
    for (const doc of data.documents) {
        paths.add(doc.path);
        claimed.add(doc.path);
        requireImport(
            digest(JSON.stringify(doc.links)) === doc.linksSha256 &&
                doc.links.every(
                    (link) =>
                        !link ||
                        !("documentId" in link) ||
                        ids.has(link.documentId),
                ) &&
                /\.md$/i.test(doc.path) &&
                posix.dirname(doc.path) ===
                    (doc.directoryId ? folders.get(doc.directoryId) : "notes"),
            mismatch,
        );
        for (const asset of doc.assets) {
            paths.add(asset.path);
            claimed.add(asset.path);
            requireImport(
                asset.path.startsWith("notes/") &&
                    (!asset.listed || asset.mounted),
                mismatch,
            );
        }
        const file = entries.get(doc.path);
        if (!file) continue;
        requireImport(file.byteLength <= DOCUMENT_JSON_MAX_BYTES, mismatch);
        const text = decode(file);
        const body = text.slice(
            doc.prefix.length,
            text.length - doc.suffix.length,
        );
        const { prefix, suffix } = decoration(doc, body);
        requireImport(
            digest(file) === doc.sha256 &&
                doc.prefix === prefix &&
                doc.suffix === suffix &&
                text === prefix + body + suffix,
            mismatch,
        );
    }
    for (const path of entries.keys()) {
        if (path.startsWith("notes/") && /\.(md|markdown)$/i.test(path))
            requireImport(claimed.has(path), mismatch);
    }
    return data;
}
