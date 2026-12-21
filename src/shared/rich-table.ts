export const MIN_TABLE_COL_WIDTH = 48;
export const MAX_TABLE_COL_WIDTH = 960;
export const MAX_TABLE_COLSPAN = 50;
export const MAX_TABLE_ROWSPAN = 200;
export const MIN_RICH_IMG_WIDTH = 80;
export const MAX_RICH_IMG_WIDTH = 2000;

export type TableAlign = "left" | "center" | "right";
export type TableHeaderScope = "col" | "row" | "colgroup" | "rowgroup";

export type RichTableInlineNode =
    | { type: "text"; value: string }
    | { type: "hardBreak" }
    | { type: "inlineCode"; value: string }
    | { type: "strong"; children: RichTableInlineNode[] }
    | { type: "emphasis"; children: RichTableInlineNode[] }
    | { type: "delete"; children: RichTableInlineNode[] }
    | {
        type: "link";
        href: string;
        title?: string;
        children: RichTableInlineNode[];
    }
    | {
        type: "textStyle";
        color: string;
        backgroundColor: string;
        children: RichTableInlineNode[];
    }
    | {
        type: "image";
        src: string;
        alt: string;
        title?: string;
        width?: string;
    };

export interface RichTableCell {
    isHeader: boolean;
    colspan: number;
    rowspan: number;
    align: TableAlign | null;
    scope?: TableHeaderScope;
    /** Optional per-spanned-column pixel widths (length === colspan when present). */
    colWidths?: (number | null)[];
    inline: RichTableInlineNode[];
}

export interface RichTableRow {
    cells: RichTableCell[];
}

export interface RichTableAst {
    colWidths: (number | null)[];
    rows: RichTableRow[];
}

const HEX3_RE = /^#([0-9a-f]{3})$/i;
const HEX6_RE = /^#([0-9a-f]{6})$/i;
const RGB_RE = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i;
const PX_WIDTH_RE = /^(\d+(?:\.\d+)?)(?:px)?$/i;
const SAFE_ASSET_ID_RE = /^[a-zA-Z0-9_.-]+$/;
const SAFE_DATA_IMAGE_RE =
    /^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i;
const VALID_SCOPES = new Set<TableHeaderScope>([
    "col",
    "row",
    "colgroup",
    "rowgroup",
]);
const SKIPPED_SUBTREE_TAGS = new Set([
    "script",
    "style",
    "iframe",
    "svg",
    "object",
    "embed",
    "math",
    "template",
    "textarea",
    "noscript",
]);

function toHex2(n: number): string {
    return Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
}

/** Validates and normalizes a CSS color into lowercase `#rrggbb`, or `""`. */
export function normalizeSafeTableColor(value: unknown): string {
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

/** Clamps a pixel column width into `[MIN_TABLE_COL_WIDTH, MAX_TABLE_COL_WIDTH]`, or `null`. */
export function normalizeTableColWidth(value: unknown): number | null {
    if (value == null || value === "") return null;
    const raw = typeof value === "number"
        ? (Number.isFinite(value) ? value : NaN)
        : typeof value === "string"
        ? Number(value.trim().match(PX_WIDTH_RE)?.[1] ?? NaN)
        : NaN;
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return Math.max(
        MIN_TABLE_COL_WIDTH,
        Math.min(MAX_TABLE_COL_WIDTH, Math.round(raw)),
    );
}

/** Normalizes table cell alignment to `"left" | "center" | "right" | null`. */
export function normalizeTableAlign(value: unknown): TableAlign | null {
    if (typeof value !== "string") return null;
    const lower = value.trim().toLowerCase();
    if (lower === "left" || lower === "center" || lower === "right") {
        return lower;
    }
    return null;
}

/** Clamps `colspan` / `rowspan` integers to safe upper bounds. */
export function normalizeTableSpan(
    value: unknown,
    maxSpan: number,
): number {
    const raw = typeof value === "number"
        ? value
        : typeof value === "string"
        ? Number.parseInt(value.trim(), 10)
        : 1;
    if (!Number.isFinite(raw) || raw < 1) return 1;
    return Math.min(maxSpan, Math.floor(raw));
}

/** Validates image src protocols for persisted rich tables. */
export function isSafeRichTableImageUrl(src: string): boolean {
    const trimmed = src.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith("asset://")) {
        const assetId = trimmed.slice("asset://".length).trim();
        return (
            assetId.length > 0 &&
            !assetId.includes("..") &&
            SAFE_ASSET_ID_RE.test(assetId)
        );
    }
    if (trimmed.startsWith("/api/documents/")) {
        return !trimmed.includes("..");
    }
    if (/^https?:\/\//i.test(trimmed)) return true;
    return SAFE_DATA_IMAGE_RE.test(trimmed);
}

/** Validates link href protocols for persisted rich tables. */
export function normalizeSafeRichTableHref(href: string): string | null {
    const trimmed = href.trim();
    if (!trimmed) return null;
    if (/^(?:https?:|mailto:)/i.test(trimmed)) return trimmed;
    if (
        trimmed.startsWith("/") ||
        trimmed.startsWith("./") ||
        trimmed.startsWith("../") ||
        trimmed.startsWith("#")
    ) {
        return trimmed;
    }
    return null;
}

function normalizeRichImgWidth(value: unknown): string {
    if (value == null) return "";
    const raw = typeof value === "number"
        ? String(value)
        : typeof value === "string"
        ? value.trim()
        : "";
    if (!raw) return "";
    const match = raw.match(PX_WIDTH_RE);
    if (!match) return "";
    const num = Math.round(Number(match[1]));
    if (
        !Number.isFinite(num) || num < MIN_RICH_IMG_WIDTH ||
        num > MAX_RICH_IMG_WIDTH
    ) {
        return "";
    }
    return String(num);
}

function escapeHtml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
}

function escapeHtmlAttr(value: string): string {
    return escapeHtml(value).replaceAll('"', "&quot;");
}

function decodeHtmlEntities(value: string): string {
    if (!value.includes("&")) return value;
    return value.replace(
        /&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos|nbsp));/gi,
        (full, hex?: string, dec?: string, named?: string) => {
            if (hex) {
                const code = Number.parseInt(hex, 16);
                return Number.isFinite(code) && code > 0 && code <= 0x10ffff
                    ? String.fromCodePoint(code)
                    : full;
            }
            if (dec) {
                const code = Number.parseInt(dec, 10);
                return Number.isFinite(code) && code > 0 && code <= 0x10ffff
                    ? String.fromCodePoint(code)
                    : full;
            }
            switch (named?.toLowerCase()) {
                case "amp":
                    return "&";
                case "lt":
                    return "<";
                case "gt":
                    return ">";
                case "quot":
                    return '"';
                case "apos":
                    return "'";
                case "nbsp":
                    return " ";
                default:
                    return full;
            }
        },
    );
}

interface ParsedStyle {
    align: TableAlign | null;
    width: number | null;
    color: string;
    backgroundColor: string;
}

function parseSafeStyleAttr(styleValue: string): ParsedStyle {
    const out: ParsedStyle = {
        align: null,
        width: null,
        color: "",
        backgroundColor: "",
    };
    if (!styleValue) return out;
    for (const decl of styleValue.split(";")) {
        const idx = decl.indexOf(":");
        if (idx === -1) continue;
        const prop = decl.slice(0, idx).trim().toLowerCase();
        const val = decl.slice(idx + 1).trim();
        if (!val || /url\s*\(|expression\s*\(|javascript:/i.test(val)) {
            continue;
        }
        if (prop === "text-align") {
            out.align = normalizeTableAlign(val);
        } else if (prop === "width") {
            out.width = normalizeTableColWidth(val);
        } else if (prop === "color") {
            out.color = normalizeSafeTableColor(val);
        } else if (prop === "background-color") {
            out.backgroundColor = normalizeSafeTableColor(val);
        }
    }
    return out;
}

const ATTR_RE =
    /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function parseSafeAttrs(attrSource: string): Record<string, string> {
    const attrs: Record<string, string> = {};
    if (!attrSource) return attrs;
    ATTR_RE.lastIndex = 0;
    for (const match of attrSource.matchAll(ATTR_RE)) {
        const name = match[1].toLowerCase();
        if (name.startsWith("on")) continue;
        const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
        attrs[name] = decodeHtmlEntities(rawVal);
    }
    return attrs;
}

type HtmlToken =
    | { kind: "text"; value: string }
    | {
        kind: "open";
        tag: string;
        attrs: Record<string, string>;
        selfClosing: boolean;
    }
    | { kind: "close"; tag: string };

const TAG_SCAN_RE =
    /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>|<([a-zA-Z][a-zA-Z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;

function tokenizeHtml(raw: string): HtmlToken[] {
    const tokens: HtmlToken[] = [];
    let cursor = 0;
    TAG_SCAN_RE.lastIndex = 0;

    for (const match of raw.matchAll(TAG_SCAN_RE)) {
        const index = match.index ?? 0;
        if (index > cursor) {
            tokens.push({
                kind: "text",
                value: decodeHtmlEntities(raw.slice(cursor, index)),
            });
        }
        const full = match[0];
        if (full.startsWith("<!--")) {
            cursor = index + full.length;
            continue;
        }
        if (match[1]) {
            tokens.push({ kind: "close", tag: match[1].toLowerCase() });
        } else if (match[2]) {
            const tag = match[2].toLowerCase();
            const selfClosing = match[4] === "/" || tag === "br" ||
                tag === "img" || tag === "col";
            tokens.push({
                kind: "open",
                tag,
                attrs: parseSafeAttrs(match[3] ?? ""),
                selfClosing,
            });
        }
        cursor = index + full.length;
    }

    if (cursor < raw.length) {
        tokens.push({
            kind: "text",
            value: decodeHtmlEntities(raw.slice(cursor)),
        });
    }
    return tokens;
}

function parseColWidthsAttr(raw: string | undefined): (number | null)[] | null {
    if (!raw) return null;
    const parts = raw.split(",").map((part) => normalizeTableColWidth(part));
    return parts.some((w) => w !== null) ? parts : null;
}

interface InlineFrame {
    kind:
        | "strong"
        | "emphasis"
        | "delete"
        | "link"
        | "textStyle"
        | "code"
        | "p";
    attrs?: Record<string, string>;
    style?: ParsedStyle;
    children: RichTableInlineNode[];
    rawCode?: string;
}

function finalizeInlineFrame(
    frame: InlineFrame,
): RichTableInlineNode | RichTableInlineNode[] | null {
    switch (frame.kind) {
        case "code":
            return { type: "inlineCode", value: frame.rawCode ?? "" };
        case "strong":
            return frame.children.length > 0
                ? { type: "strong", children: frame.children }
                : null;
        case "emphasis":
            return frame.children.length > 0
                ? { type: "emphasis", children: frame.children }
                : null;
        case "delete":
            return frame.children.length > 0
                ? { type: "delete", children: frame.children }
                : null;
        case "link": {
            const href = normalizeSafeRichTableHref(frame.attrs?.href ?? "");
            if (!href) return frame.children;
            const title = frame.attrs?.title?.trim() || undefined;
            return {
                type: "link",
                href,
                ...(title ? { title } : {}),
                children: frame.children,
            };
        }
        case "textStyle": {
            const color = frame.style?.color ?? "";
            const backgroundColor = frame.style?.backgroundColor ?? "";
            if (!color && !backgroundColor) return frame.children;
            return {
                type: "textStyle",
                color,
                backgroundColor,
                children: frame.children,
            };
        }
        case "p":
            return frame.children;
    }
}

function pushInlineNode(
    target: RichTableInlineNode[],
    item: RichTableInlineNode | RichTableInlineNode[] | null,
): void {
    if (!item) return;
    if (Array.isArray(item)) target.push(...item);
    else target.push(item);
}

/** Ensures a cell has exact column width alignment when parsing `<colgroup>`. */
function resolveTableColWidths(
    colgroupWidths: (number | null)[],
    rows: RichTableRow[],
): (number | null)[] {
    const occupied = new Set<string>();
    let maxCols = colgroupWidths.length;
    const widths: (number | null)[] = [...colgroupWidths];

    for (let r = 0; r < rows.length; r++) {
        let c = 0;
        for (const cell of rows[r].cells) {
            while (occupied.has(`${r}:${c}`)) c++;
            if (c + cell.colspan > maxCols) maxCols = c + cell.colspan;
            while (widths.length < maxCols) widths.push(null);

            if (cell.colWidths) {
                for (let k = 0; k < cell.colspan; k++) {
                    const colIdx = c + k;
                    if (widths[colIdx] == null && cell.colWidths[k] != null) {
                        widths[colIdx] = cell.colWidths[k];
                    }
                }
            }
            for (let dr = 0; dr < cell.rowspan; dr++) {
                for (let dc = 0; dc < cell.colspan; dc++) {
                    occupied.add(`${r + dr}:${c + dc}`);
                }
            }
            c += cell.colspan;
        }
    }

    while (widths.length < maxCols) widths.push(null);
    return widths.some((w) => w !== null) ? widths : [];
}

function trimEdgeWhitespaceInlines(
    nodes: RichTableInlineNode[],
): RichTableInlineNode[] {
    const copy = [...nodes];
    while (copy.length > 0 && copy[0].type === "text") {
        const trimmed = copy[0].value.replace(/^\s+/, "");
        if (!trimmed) copy.shift();
        else {
            copy[0] = { type: "text", value: trimmed };
            break;
        }
    }
    while (copy.length > 0 && copy[copy.length - 1].type === "text") {
        const last = copy[copy.length - 1] as { type: "text"; value: string };
        const trimmed = last.value.replace(/\s+$/, "");
        if (!trimmed) copy.pop();
        else {
            copy[copy.length - 1] = { type: "text", value: trimmed };
            break;
        }
    }
    return copy;
}

/**
 * Strictly parses a standalone whitelisted HTML `<table>...</table>` block.
 * Returns `null` when input is not a single valid table block.
 */
export function parseSafeRichTableHtml(raw: string): RichTableAst | null {
    if (!raw || typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!/^<table\b/i.test(trimmed) || !/<\/table\s*>$/i.test(trimmed)) {
        return null;
    }

    const tokens = tokenizeHtml(trimmed);
    let tableDepth = 0;
    let sawRootTable = false;
    let closedRootTable = false;
    let skipTag: string | null = null;
    let skipDepth = 0;

    const colgroupWidths: (number | null)[] = [];
    const rows: RichTableRow[] = [];
    let currentRow: RichTableRow | null = null;
    let currentCell: RichTableCell | null = null;
    const inlineStack: InlineFrame[] = [];
    let cellHasCompletedParagraph = false;

    const currentInlineTarget = (): RichTableInlineNode[] => {
        if (inlineStack.length > 0) {
            return inlineStack[inlineStack.length - 1].children;
        }
        return currentCell!.inline;
    };

    const flushInlineStack = () => {
        while (inlineStack.length > 0) {
            const frame = inlineStack.pop()!;
            pushInlineNode(currentInlineTarget(), finalizeInlineFrame(frame));
        }
    };

    const finishCell = () => {
        if (!currentCell || !currentRow) return;
        flushInlineStack();
        currentCell.inline = trimEdgeWhitespaceInlines(currentCell.inline);
        currentRow.cells.push(currentCell);
        currentCell = null;
        cellHasCompletedParagraph = false;
    };

    const finishRow = () => {
        if (!currentRow) return;
        finishCell();
        if (currentRow.cells.length > 0) {
            rows.push(currentRow);
        }
        currentRow = null;
    };

    for (const token of tokens) {
        if (closedRootTable) {
            if (token.kind === "text" && !token.value.trim()) continue;
            return null;
        }

        if (skipTag) {
            if (
                token.kind === "open" && token.tag === skipTag &&
                !token.selfClosing
            ) {
                skipDepth++;
            } else if (token.kind === "close" && token.tag === skipTag) {
                skipDepth--;
                if (skipDepth <= 0) skipTag = null;
            }
            continue;
        }

        if (token.kind === "open") {
            const { tag, attrs, selfClosing } = token;

            if (SKIPPED_SUBTREE_TAGS.has(tag)) {
                if (!selfClosing) {
                    skipTag = tag;
                    skipDepth = 1;
                }
                continue;
            }

            if (tag === "table") {
                if (!sawRootTable) {
                    sawRootTable = true;
                    tableDepth = 1;
                } else {
                    tableDepth++;
                }
                continue;
            }

            if (tableDepth !== 1) continue;

            if (tag === "col") {
                const span = normalizeTableSpan(attrs.span, MAX_TABLE_COLSPAN);
                const parsedStyle = parseSafeStyleAttr(attrs.style ?? "");
                const width = parsedStyle.width ??
                    normalizeTableColWidth(attrs.width);
                for (let i = 0; i < span; i++) {
                    colgroupWidths.push(width);
                }
                continue;
            }

            if (tag === "tr") {
                finishRow();
                currentRow = { cells: [] };
                continue;
            }

            if (tag === "th" || tag === "td") {
                if (!currentRow) currentRow = { cells: [] };
                finishCell();
                const parsedStyle = parseSafeStyleAttr(attrs.style ?? "");
                const align = parsedStyle.align ??
                    normalizeTableAlign(attrs.align);
                const colspan = normalizeTableSpan(
                    attrs.colspan,
                    MAX_TABLE_COLSPAN,
                );
                const rowspan = normalizeTableSpan(
                    attrs.rowspan,
                    MAX_TABLE_ROWSPAN,
                );
                const scopeRaw = attrs.scope?.trim().toLowerCase() as
                    | TableHeaderScope
                    | undefined;
                const scope = tag === "th" && scopeRaw &&
                        VALID_SCOPES.has(scopeRaw)
                    ? scopeRaw
                    : undefined;
                const dataColWidths = parseColWidthsAttr(
                    attrs["data-colwidth"],
                );
                let colWidths: (number | null)[] | undefined;
                if (dataColWidths) {
                    colWidths = Array.from(
                        { length: colspan },
                        (_, idx) => dataColWidths[idx] ?? null,
                    );
                } else if (parsedStyle.width !== null && colspan === 1) {
                    colWidths = [parsedStyle.width];
                } else {
                    const attrWidth = normalizeTableColWidth(attrs.width);
                    if (attrWidth !== null && colspan === 1) {
                        colWidths = [attrWidth];
                    }
                }
                currentCell = {
                    isHeader: tag === "th",
                    colspan,
                    rowspan,
                    align,
                    ...(scope ? { scope } : {}),
                    ...(colWidths ? { colWidths } : {}),
                    inline: [],
                };
                continue;
            }

            if (!currentCell) continue;

            // Inside <code>, ignore nested tags except closing </code>.
            if (inlineStack.some((f) => f.kind === "code")) continue;

            if (tag === "br") {
                currentInlineTarget().push({ type: "hardBreak" });
                continue;
            }

            if (tag === "img") {
                const src = (attrs.src ?? "").trim();
                if (!isSafeRichTableImageUrl(src)) continue;
                const alt = attrs.alt ?? "";
                const title = attrs.title?.trim() || undefined;
                const width = normalizeRichImgWidth(attrs.width) || undefined;
                currentInlineTarget().push({
                    type: "image",
                    src,
                    alt,
                    ...(title ? { title } : {}),
                    ...(width ? { width } : {}),
                });
                continue;
            }

            if (selfClosing) continue;

            if (tag === "p") {
                if (
                    cellHasCompletedParagraph &&
                    currentInlineTarget().length > 0
                ) {
                    currentInlineTarget().push({ type: "hardBreak" });
                }
                inlineStack.push({ kind: "p", children: [] });
            } else if (tag === "strong" || tag === "b") {
                inlineStack.push({ kind: "strong", children: [] });
            } else if (tag === "em" || tag === "i") {
                inlineStack.push({ kind: "emphasis", children: [] });
            } else if (tag === "del" || tag === "s") {
                inlineStack.push({ kind: "delete", children: [] });
            } else if (tag === "code") {
                inlineStack.push({ kind: "code", children: [], rawCode: "" });
            } else if (tag === "a") {
                inlineStack.push({ kind: "link", attrs, children: [] });
            } else if (tag === "span") {
                const style = parseSafeStyleAttr(attrs.style ?? "");
                inlineStack.push({ kind: "textStyle", style, children: [] });
            }
            continue;
        }

        if (token.kind === "close") {
            const { tag } = token;
            if (tag === "table") {
                if (tableDepth === 1) {
                    finishRow();
                    tableDepth = 0;
                    closedRootTable = true;
                } else if (tableDepth > 1) {
                    tableDepth--;
                }
                continue;
            }
            if (tableDepth !== 1) continue;
            if (tag === "tr") {
                finishRow();
                continue;
            }
            if (tag === "th" || tag === "td") {
                finishCell();
                continue;
            }
            if (!currentCell) continue;

            const matchKind = tag === "strong" || tag === "b"
                ? "strong"
                : tag === "em" || tag === "i"
                ? "emphasis"
                : tag === "del" || tag === "s"
                ? "delete"
                : tag === "code"
                ? "code"
                : tag === "a"
                ? "link"
                : tag === "span"
                ? "textStyle"
                : tag === "p"
                ? "p"
                : null;
            if (!matchKind) continue;

            let idx = -1;
            for (let i = inlineStack.length - 1; i >= 0; i--) {
                if (inlineStack[i].kind === matchKind) {
                    idx = i;
                    break;
                }
            }
            if (idx === -1) continue;
            while (inlineStack.length > idx) {
                const frame = inlineStack.pop()!;
                pushInlineNode(
                    currentInlineTarget(),
                    finalizeInlineFrame(frame),
                );
                if (frame.kind === "p") cellHasCompletedParagraph = true;
            }
            continue;
        }

        // Text token
        if (!currentCell) continue;
        const codeFrame = inlineStack.find((f) => f.kind === "code");
        if (codeFrame) {
            codeFrame.rawCode = (codeFrame.rawCode ?? "") + token.value;
            continue;
        }
        const normalized = token.value.replace(/\r?\n\s*/g, " ");
        if (!normalized) continue;
        if (!normalized.trim() && currentInlineTarget().length === 0) continue;
        currentInlineTarget().push({ type: "text", value: normalized });
    }

    if (!sawRootTable || rows.length === 0) return null;
    finishRow();

    return {
        colWidths: resolveTableColWidths(colgroupWidths, rows),
        rows,
    };
}

/** Returns `true` when a table cannot be losslessly stored as standard GFM pipe syntax. */
export function needsRichTableHtml(table: RichTableAst): boolean {
    if (table.rows.length < 2) return true;
    if (
        table.colWidths.some((w) =>
            w !== null && normalizeTableColWidth(w) !== null
        )
    ) {
        return true;
    }

    const expectedCols = table.rows[0].cells.length;
    if (expectedCols === 0) return true;

    for (let r = 0; r < table.rows.length; r++) {
        const row = table.rows[r];
        if (row.cells.length !== expectedCols) return true;
        for (const cell of row.cells) {
            if (cell.colspan > 1 || cell.rowspan > 1) return true;
            if (
                cell.colWidths?.some((w) =>
                    w !== null && normalizeTableColWidth(w) !== null
                )
            ) {
                return true;
            }
            if (r === 0 && !cell.isHeader) return true;
            if (r > 0 && cell.isHeader) return true;
        }
    }
    return false;
}

function serializeInlineNode(node: RichTableInlineNode): string {
    switch (node.type) {
        case "text":
            return escapeHtml(node.value);
        case "hardBreak":
            return "<br />";
        case "inlineCode":
            return `<code>${escapeHtml(node.value)}</code>`;
        case "strong":
            return `<strong>${
                node.children.map(serializeInlineNode).join("")
            }</strong>`;
        case "emphasis":
            return `<em>${
                node.children.map(serializeInlineNode).join("")
            }</em>`;
        case "delete":
            return `<del>${
                node.children.map(serializeInlineNode).join("")
            }</del>`;
        case "link": {
            const href = normalizeSafeRichTableHref(node.href);
            const inner = node.children.map(serializeInlineNode).join("");
            if (!href) return inner;
            const titleAttr = node.title
                ? ` title="${escapeHtmlAttr(node.title)}"`
                : "";
            return `<a href="${escapeHtmlAttr(href)}"${titleAttr}>${inner}</a>`;
        }
        case "textStyle": {
            const color = normalizeSafeTableColor(node.color);
            const bg = normalizeSafeTableColor(node.backgroundColor);
            const inner = node.children.map(serializeInlineNode).join("");
            const parts: string[] = [];
            if (color) parts.push(`color: ${color}`);
            if (bg) parts.push(`background-color: ${bg}`);
            return parts.length > 0
                ? `<span style="${parts.join("; ")}">${inner}</span>`
                : inner;
        }
        case "image": {
            if (!isSafeRichTableImageUrl(node.src)) return "";
            const attrs = [
                `src="${escapeHtmlAttr(node.src)}"`,
                `alt="${escapeHtmlAttr(node.alt)}"`,
            ];
            if (node.title) attrs.push(`title="${escapeHtmlAttr(node.title)}"`);
            const width = normalizeRichImgWidth(node.width);
            if (width) attrs.push(`width="${width}"`);
            return `<img ${attrs.join(" ")} />`;
        }
    }
}

function inferHeaderScope(
    cell: RichTableCell,
    rowIndex: number,
    colIndex: number,
): TableHeaderScope | undefined {
    if (!cell.isHeader) return undefined;
    if (cell.scope && VALID_SCOPES.has(cell.scope)) {
        return cell.scope;
    }
    if (cell.colspan > 1 && cell.rowspan > 1) return undefined;
    if (cell.colspan > 1) return "colgroup";
    if (cell.rowspan > 1) return "rowgroup";
    if (rowIndex === 0) return "col";
    if (colIndex === 0) return "row";
    return undefined;
}

/** Serializes a `RichTableAst` into compact, readable, strictly whitelisted HTML. */
export function serializeRichTableHtml(table: RichTableAst): string {
    const lines: string[] = ["<table>"];
    const normalizedCols = table.colWidths.map((w) =>
        normalizeTableColWidth(w)
    );
    if (normalizedCols.some((w) => w !== null)) {
        const colTags = normalizedCols
            .map((
                w,
            ) => (w !== null ? `<col style="width: ${w}px" />` : "<col />"))
            .join("");
        lines.push(`<colgroup>${colTags}</colgroup>`);
    }

    lines.push("<tbody>");
    const occupied = new Set<string>();
    for (let r = 0; r < table.rows.length; r++) {
        const row = table.rows[r];
        let c = 0;
        const cellTags: string[] = [];
        for (const cell of row.cells) {
            while (occupied.has(`${r}:${c}`)) c++;
            const colspan = normalizeTableSpan(
                cell.colspan,
                MAX_TABLE_COLSPAN,
            );
            const rowspan = normalizeTableSpan(
                cell.rowspan,
                MAX_TABLE_ROWSPAN,
            );
            const tag = cell.isHeader ? "th" : "td";
            const attrs: string[] = [];
            const scope = inferHeaderScope(
                { ...cell, colspan, rowspan },
                r,
                c,
            );
            if (scope) attrs.push(`scope="${scope}"`);
            if (colspan > 1) attrs.push(`colspan="${colspan}"`);
            if (rowspan > 1) attrs.push(`rowspan="${rowspan}"`);
            const align = normalizeTableAlign(cell.align);
            if (align) attrs.push(`style="text-align: ${align}"`);

            const attrStr = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
            const content = cell.inline.map(serializeInlineNode).join("");
            cellTags.push(`<${tag}${attrStr}>${content}</${tag}>`);

            for (let dr = 0; dr < rowspan; dr++) {
                for (let dc = 0; dc < colspan; dc++) {
                    occupied.add(`${r + dr}:${c + dc}`);
                }
            }
            c += colspan;
        }
        lines.push(`<tr>${cellTags.join("")}</tr>`);
    }
    lines.push("</tbody>", "</table>");
    return lines.join("\n");
}

function collectInlinePlainText(
    nodes: RichTableInlineNode[],
    options?: { skipCodeAndUrlLinks?: boolean },
): string {
    const parts: string[] = [];
    for (const node of nodes) {
        switch (node.type) {
            case "text":
                parts.push(node.value);
                break;
            case "hardBreak":
                parts.push(" ");
                break;
            case "inlineCode":
                if (!options?.skipCodeAndUrlLinks) parts.push(node.value);
                break;
            case "image":
                if (!options?.skipCodeAndUrlLinks && node.alt) {
                    parts.push(node.alt);
                }
                break;
            case "link": {
                const text = collectInlinePlainText(node.children, options);
                if (options?.skipCodeAndUrlLinks) {
                    const trimmed = text.trim();
                    if (
                        !trimmed ||
                        trimmed === node.href.trim() ||
                        /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:\/\/|mailto:|www\.)/i
                            .test(trimmed)
                    ) {
                        break;
                    }
                }
                parts.push(text);
                break;
            }
            case "strong":
            case "emphasis":
            case "delete":
            case "textStyle":
                parts.push(collectInlinePlainText(node.children, options));
                break;
        }
    }
    return parts.join("");
}

/** Extracts plain text from a rich table with spaces between cells and newlines between rows. */
export function extractRichTablePlainText(table: RichTableAst): string {
    return table.rows
        .map((row) =>
            row.cells
                .map((cell) =>
                    collectInlinePlainText(cell.inline)
                        .replace(/\s+/g, " ")
                        .trim()
                )
                .filter((text) => text.length > 0)
                .join(" ")
        )
        .filter((line) => line.length > 0)
        .join("\n");
}

/** Extracts cell-level texts (omitting inline code and URL-only links) for tags/wikilinks indexing. */
export function extractRichTableCellTexts(table: RichTableAst): string[] {
    const out: string[] = [];
    for (const row of table.rows) {
        for (const cell of row.cells) {
            const text = collectInlinePlainText(cell.inline, {
                skipCodeAndUrlLinks: true,
            }).replace(/\s+/g, " ").trim();
            if (text.length > 0) out.push(text);
        }
    }
    return out;
}

function collectAssetsFromInlines(
    nodes: RichTableInlineNode[],
    refs: Set<string>,
): void {
    for (const node of nodes) {
        if (node.type === "image" && node.src.startsWith("asset://")) {
            const id = node.src.slice("asset://".length).trim();
            if (
                id.length > 0 && !id.includes("..") && SAFE_ASSET_ID_RE.test(id)
            ) {
                refs.add(id);
            }
        } else if ("children" in node && Array.isArray(node.children)) {
            collectAssetsFromInlines(node.children, refs);
        }
    }
}

/** Collects bare `asset://` IDs referenced by `<img>` nodes inside a rich table. */
export function collectRichTableAssetIds(table: RichTableAst): Set<string> {
    const refs = new Set<string>();
    for (const row of table.rows) {
        for (const cell of row.cells) {
            collectAssetsFromInlines(cell.inline, refs);
        }
    }
    return refs;
}

/** Returns `true` when any cell spans multiple rows or columns. */
export function richTableHasSpans(table: RichTableAst): boolean {
    return table.rows.some((row) =>
        row.cells.some((cell) => cell.colspan > 1 || cell.rowspan > 1)
    );
}
