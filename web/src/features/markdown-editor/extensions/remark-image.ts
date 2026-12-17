import { imageSchema } from "@milkdown/preset-commonmark";
import { $remark } from "@milkdown/utils";

import {
    normalizeImageWidth,
    serializeResizableImageHtml,
    transformSafeHtmlImages,
} from "../../../components/searcher/resizable-image-remark.ts";

/**
 * Remark plugin to normalize mdast image nodes and parse safe persisted HTML `<img>` tags:
 * - Converts safe `<img src="..." alt="..." width="...">` HTML nodes into mdast `image` nodes.
 * - Converts `title: null` from remark-parse into `undefined` to avoid ProseMirror validation errors.
 * - Preserves canonical `asset://...` URLs and HTTP URLs exactly.
 */
export const remarkImageSanitizer = $remark(
    "remarkImageSanitizer",
    () => () => (tree: unknown) => {
        transformSafeHtmlImages(tree);
        function normalize(node: unknown): void {
            if (typeof node !== "object" || node === null) return;
            const record = node as Record<string, unknown>;
            if (record.type === "image") {
                if (record.title === null) {
                    record.title = undefined;
                }
            }
            if (Array.isArray(record.children)) {
                for (const child of record.children) {
                    normalize(child);
                }
            }
        }
        normalize(tree);
    },
);

/**
 * Extends CommonMark `imageSchema` with a persistent `width` attribute.
 * Unresized images (`width === ""`) serialize as standard Markdown `![alt](src)`.
 * Resized images serialize as safe HTML `<img src="..." alt="..." width="N">`.
 */
export const resizableImageSchema = imageSchema.extendSchema(
    (prev) => (ctx) => {
        const base = prev(ctx);
        return {
            ...base,
            attrs: {
                ...base.attrs,
                width: {
                    default: "",
                    validate: "string",
                },
            },
            parseDOM: [
                {
                    tag: "img[src]",
                    getAttrs: (dom) => {
                        if (!(dom instanceof HTMLElement)) return false;
                        const width = normalizeImageWidth(
                            dom.getAttribute("width") ?? dom.style.width,
                        );
                        return {
                            src: dom.getAttribute("data-canonical-src") ||
                                dom.getAttribute("src") ||
                                "",
                            alt: dom.getAttribute("alt") || "",
                            title: dom.getAttribute("title") || "",
                            width,
                        };
                    },
                },
            ],
            toDOM: (node) => {
                const width = normalizeImageWidth(node.attrs.width);
                const attrs: Record<string, string> = {
                    src: String(node.attrs.src ?? ""),
                    alt: String(node.attrs.alt ?? ""),
                };
                if (node.attrs.title) {
                    attrs.title = String(node.attrs.title);
                }
                if (width) {
                    attrs.width = width;
                }
                return ["img", attrs];
            },
            parseMarkdown: {
                match: ({ type }) => type === "image",
                runner: (state, node, type) => {
                    const data = node.data as
                        | Record<string, unknown>
                        | undefined;
                    const width = normalizeImageWidth(data?.width);
                    state.addNode(type, {
                        src: typeof node.url === "string" ? node.url : "",
                        alt: typeof node.alt === "string" ? node.alt : "",
                        title: typeof node.title === "string" ? node.title : "",
                        width,
                    });
                },
            },
            toMarkdown: {
                match: (node) => node.type.name === "image",
                runner: (state, node) => {
                    const width = normalizeImageWidth(node.attrs.width);
                    if (width) {
                        state.addNode(
                            "html",
                            undefined,
                            serializeResizableImageHtml({
                                src: String(node.attrs.src ?? ""),
                                alt: String(node.attrs.alt ?? ""),
                                title: node.attrs.title
                                    ? String(node.attrs.title)
                                    : undefined,
                                width,
                            }),
                        );
                        return;
                    }
                    base.toMarkdown.runner(state, node);
                },
            },
        };
    },
);
