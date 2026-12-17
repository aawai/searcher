export const MIN_IMAGE_WIDTH = 80;
export const MAX_IMAGE_WIDTH = 2000;

export interface ParsedImgHtmlTag {
    src: string;
    alt: string;
    title?: string;
    width: string;
}

/** Normalizes a pixel width into an integer string within [MIN_IMAGE_WIDTH, MAX_IMAGE_WIDTH], or "". */
export function normalizeImageWidth(value: unknown): string {
    if (value == null) return "";
    const raw = typeof value === "number"
        ? String(value)
        : typeof value === "string"
        ? value.trim()
        : "";
    if (!raw) return "";
    const match = raw.match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
    if (!match) return "";
    const num = Math.round(Number(match[1]));
    if (!Number.isFinite(num) || num < MIN_IMAGE_WIDTH || num > MAX_IMAGE_WIDTH) {
        return "";
    }
    return String(num);
}

/** Validates image src protocols for persisted HTML <img> tags. */
export function isSafeImageUrl(src: string): boolean {
    const trimmed = src.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith("asset://")) {
        const assetId = trimmed.slice("asset://".length).trim();
        return (
            assetId.length > 0 &&
            !assetId.includes("..") &&
            /^[a-zA-Z0-9_.-]+$/.test(assetId)
        );
    }
    if (trimmed.startsWith("/api/documents/")) {
        return !trimmed.includes("..");
    }
    if (/^https?:\/\//i.test(trimmed)) {
        return true;
    }
    if (/^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i.test(trimmed)) {
        return true;
    }
    return false;
}

function unescapeHtmlAttr(value: string): string {
    return value
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&#x27;", "'")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&amp;", "&");
}

function escapeHtmlAttr(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
}

const SINGLE_IMG_TAG_RE = /^<img\b([^<>]*?)\s*\/?>$/i;
const ATTR_RE =
    /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/**
 * Strictly parses a standalone void `<img ...>` HTML tag.
 * Rejects any extra markup, unsafe URLs, or event handler attributes.
 */
export function parseSafeImgHtmlTag(raw: string): ParsedImgHtmlTag | null {
    const trimmed = raw.trim();
    const tagMatch = trimmed.match(SINGLE_IMG_TAG_RE);
    if (!tagMatch) return null;

    const attrSource = tagMatch[1] ?? "";
    const attrs: Record<string, string> = {};
    for (const match of attrSource.matchAll(ATTR_RE)) {
        const name = match[1].toLowerCase();
        if (name.startsWith("on")) return null;
        const val = match[2] ?? match[3] ?? match[4] ?? "";
        attrs[name] = unescapeHtmlAttr(val);
    }

    const src = attrs.src?.trim() ?? "";
    if (!src || !isSafeImageUrl(src)) return null;

    const alt = attrs.alt ?? "";
    const title = attrs.title ? attrs.title : undefined;
    const width = normalizeImageWidth(attrs.width);

    return { src, alt, title, width };
}

/** Serializes a resized image into a safe standalone HTML `<img>` tag. */
export function serializeResizableImageHtml(attrs: {
    src: string;
    alt?: string;
    title?: string;
    width: string;
}): string {
    const parts: string[] = [
        `src="${escapeHtmlAttr(attrs.src)}"`,
        `alt="${escapeHtmlAttr(attrs.alt ?? "")}"`,
    ];
    if (attrs.title) {
        parts.push(`title="${escapeHtmlAttr(attrs.title)}"`);
    }
    const width = normalizeImageWidth(attrs.width);
    if (width) {
        parts.push(`width="${width}"`);
    }
    return `<img ${parts.join(" ")}>`;
}

interface MdastNode {
    type: string;
    value?: string;
    url?: string;
    alt?: string;
    title?: string | null;
    data?: Record<string, unknown>;
    children?: MdastNode[];
}

function toMdastImageNode(parsed: ParsedImgHtmlTag): MdastNode {
    const data: Record<string, unknown> = {};
    if (parsed.width) {
        data.width = parsed.width;
        data.hProperties = { width: Number(parsed.width) };
    }
    return {
        type: "image",
        url: parsed.src,
        alt: parsed.alt,
        title: parsed.title,
        ...(Object.keys(data).length > 0 ? { data } : {}),
    };
}

/**
 * Walks an mdast tree and converts safe standalone `<img ...>` HTML nodes
 * into canonical mdast `image` nodes carrying `data.width` and `data.hProperties.width`.
 */
export function transformSafeHtmlImages(tree: unknown): void {
    if (typeof tree !== "object" || tree === null) return;
    const node = tree as MdastNode;
    if (!Array.isArray(node.children)) return;

    for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i];
        if (!child || typeof child !== "object") continue;

        if (child.type === "html" && typeof child.value === "string") {
            const parsed = parseSafeImgHtmlTag(child.value);
            if (parsed) {
                const imgNode = toMdastImageNode(parsed);
                // Block-level HTML at root/container becomes a paragraph wrapping the inline image.
                if (node.type === "root" || node.type === "blockquote" || node.type === "listItem") {
                    node.children[i] = {
                        type: "paragraph",
                        children: [imgNode],
                    };
                } else {
                    node.children[i] = imgNode;
                }
                continue;
            }
        }

        transformSafeHtmlImages(child);
    }
}

/** Standard remark plugin usable by both react-markdown and Milkdown. */
export function remarkSafeHtmlImage() {
    return (tree: unknown) => {
        transformSafeHtmlImages(tree);
    };
}
