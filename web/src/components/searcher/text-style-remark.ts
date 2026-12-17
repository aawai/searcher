export interface ColorPreset {
    id: string;
    label: string;
    value: string;
}

export const TEXT_COLOR_PRESETS: readonly ColorPreset[] = [
    { id: "default", label: "默认颜色", value: "" },
    { id: "gray", label: "灰色", value: "#6b7280" },
    { id: "red", label: "红色", value: "#dc2626" },
    { id: "orange", label: "橙色", value: "#d97706" },
    { id: "yellow", label: "黄色", value: "#ca8a04" },
    { id: "green", label: "绿色", value: "#16a34a" },
    { id: "blue", label: "蓝色", value: "#2563eb" },
    { id: "purple", label: "紫色", value: "#9333ea" },
    { id: "pink", label: "粉色", value: "#db2777" },
];

export const BG_COLOR_PRESETS: readonly ColorPreset[] = [
    { id: "default", label: "无背景", value: "" },
    { id: "gray", label: "灰底", value: "#e5e7eb" },
    { id: "red", label: "红底", value: "#fee2e2" },
    { id: "orange", label: "橙底", value: "#ffedd5" },
    { id: "yellow", label: "黄底", value: "#fef08a" },
    { id: "green", label: "绿底", value: "#dcfce7" },
    { id: "blue", label: "蓝底", value: "#dbeafe" },
    { id: "purple", label: "紫底", value: "#f3e8ff" },
    { id: "pink", label: "粉底", value: "#fce7f3" },
];

const TEXT_HEX_TO_PRESET = new Map(
    TEXT_COLOR_PRESETS.filter((p) => p.value).map((p) => [p.value, p.id]),
);
const BG_HEX_TO_PRESET = new Map(
    BG_COLOR_PRESETS.filter((p) => p.value).map((p) => [p.value, p.id]),
);

const HEX3_RE = /^#([0-9a-f]{3})$/i;
const HEX6_RE = /^#([0-9a-f]{6})$/i;
const RGB_RE =
    /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i;

function toHex2(n: number): string {
    return Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
}

/**
 * Strictly validates and normalizes a CSS color into lowercase `#rrggbb`, or `""`.
 * Accepts `#rgb`, `#rrggbb`, and `rgb(r, g, b)` (for browser `style.*` round-trip).
 */
export function normalizeSafeHexColor(value: unknown): string {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    if (!trimmed) return "";

    const hex6 = trimmed.match(HEX6_RE);
    if (hex6) return `#${hex6[1].toLowerCase()}`;

    const hex3 = trimmed.match(HEX3_RE);
    if (hex3) {
        const [r, g, b] = hex3[1].toLowerCase();
        return `#${r}${r}${g}${g}${b}${b}`;
    }

    const rgb = trimmed.match(RGB_RE);
    if (rgb) {
        const r = Number(rgb[1]);
        const g = Number(rgb[2]);
        const b = Number(rgb[3]);
        if (r <= 255 && g <= 255 && b <= 255) {
            return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
        }
    }

    return "";
}

export function matchTextColorPreset(hex: string): string {
    return TEXT_HEX_TO_PRESET.get(normalizeSafeHexColor(hex)) ?? "";
}

export function matchBgColorPreset(hex: string): string {
    return BG_HEX_TO_PRESET.get(normalizeSafeHexColor(hex)) ?? "";
}

const OPEN_SPAN_RE = /^<span\b([^<>]*)>$/i;
const CLOSE_SPAN_RE = /^<\/span\s*>$/i;
const ATTR_RE =
    /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/**
 * Strictly parses an opening `<span style="...">` HTML tag.
 * Rejects event handlers, unknown attributes, and non-whitelisted CSS declarations.
 */
export function parseSafeTextStyleOpenTag(
    raw: string,
): { color: string; backgroundColor: string } | null {
    const trimmed = raw.trim();
    const match = trimmed.match(OPEN_SPAN_RE);
    if (!match) return null;

    const attrSource = match[1] ?? "";
    let styleValue = "";
    for (const attr of attrSource.matchAll(ATTR_RE)) {
        const name = attr[1].toLowerCase();
        const val = attr[2] ?? attr[3] ?? attr[4] ?? "";
        if (name === "style") {
            styleValue = val;
        } else if (name.startsWith("data-")) {
            continue;
        } else {
            return null;
        }
    }

    if (!styleValue) return null;

    let color = "";
    let backgroundColor = "";
    for (const decl of styleValue.split(";")) {
        const trimmedDecl = decl.trim();
        if (!trimmedDecl) continue;
        const colonIdx = trimmedDecl.indexOf(":");
        if (colonIdx === -1) return null;
        const prop = trimmedDecl.slice(0, colonIdx).trim().toLowerCase();
        const val = trimmedDecl.slice(colonIdx + 1).trim();
        if (prop === "color") {
            const hex = normalizeSafeHexColor(val);
            if (!hex) return null;
            color = hex;
        } else if (prop === "background-color") {
            const hex = normalizeSafeHexColor(val);
            if (!hex) return null;
            backgroundColor = hex;
        } else {
            return null;
        }
    }

    if (!color && !backgroundColor) return null;
    return { color, backgroundColor };
}

export function isClosingSpanTag(raw: string): boolean {
    return CLOSE_SPAN_RE.test(raw.trim());
}

/** Builds an external-compatible opening `<span style="...">` tag, or `""` if empty. */
export function buildTextStyleOpenTag(
    color: string,
    backgroundColor: string,
): string {
    const safeColor = normalizeSafeHexColor(color);
    const safeBg = normalizeSafeHexColor(backgroundColor);
    const decls: string[] = [];
    if (safeColor) decls.push(`color: ${safeColor}`);
    if (safeBg) decls.push(`background-color: ${safeBg}`);
    if (decls.length === 0) return "";
    return `<span style="${decls.join("; ")}">`;
}

interface MdastNode {
    type: string;
    value?: string;
    color?: string;
    backgroundColor?: string;
    data?: Record<string, unknown>;
    children?: MdastNode[];
}

function buildTextStyleMdastNode(
    color: string,
    backgroundColor: string,
    children: MdastNode[],
): MdastNode {
    const colorPreset = matchTextColorPreset(color);
    const bgPreset = matchBgColorPreset(backgroundColor);
    const hProperties: Record<string, string> = {};
    if (color) hProperties.dataTextColor = color;
    if (backgroundColor) hProperties.dataBgColor = backgroundColor;
    if (colorPreset) hProperties.dataColorPreset = colorPreset;
    if (bgPreset) hProperties.dataBgPreset = bgPreset;

    return {
        type: "textStyle",
        color,
        backgroundColor,
        data: {
            color,
            backgroundColor,
            hName: "span",
            hProperties,
        },
        children,
    };
}

/**
 * Walks mdast children arrays and pairs safe `<span style="...">` + `</span>`
 * inline HTML nodes into `textStyle` phrasing containers.
 */
export function transformSafeTextStyles(tree: unknown): void {
    if (typeof tree !== "object" || tree === null) return;
    const node = tree as MdastNode;
    if (!Array.isArray(node.children)) return;

    // Recurse into existing children first.
    for (const child of node.children) {
        transformSafeTextStyles(child);
    }

    const input = node.children;
    interface OpenFrame {
        color: string;
        backgroundColor: string;
        openNode: MdastNode;
        collected: MdastNode[];
    }

    const stack: OpenFrame[] = [];
    const output: MdastNode[] = [];

    const pushToCurrent = (item: MdastNode) => {
        if (stack.length > 0) {
            stack[stack.length - 1].collected.push(item);
        } else {
            output.push(item);
        }
    };

    for (const child of input) {
        if (child.type === "html" && typeof child.value === "string") {
            const opened = parseSafeTextStyleOpenTag(child.value);
            if (opened) {
                stack.push({
                    color: opened.color,
                    backgroundColor: opened.backgroundColor,
                    openNode: child,
                    collected: [],
                });
                continue;
            }
            if (stack.length > 0 && isClosingSpanTag(child.value)) {
                const frame = stack.pop()!;
                pushToCurrent(
                    buildTextStyleMdastNode(
                        frame.color,
                        frame.backgroundColor,
                        frame.collected,
                    ),
                );
                continue;
            }
        }
        pushToCurrent(child);
    }

    // Flush any unmatched opening spans verbatim so nothing is lost.
    while (stack.length > 0) {
        const frame = stack.shift()!;
        output.push(frame.openNode, ...frame.collected);
    }

    node.children = output;
}

/** Standard remark plugin usable by both react-markdown and Milkdown. */
export function remarkSafeTextStyle() {
    return (tree: unknown) => {
        transformSafeTextStyles(tree);
    };
}
