import { commandsCtx } from "@milkdown/core";
import type { Ctx, MilkdownPlugin } from "@milkdown/ctx";
import { paragraphSchema } from "@milkdown/preset-commonmark";
import { InputRule } from "@milkdown/prose/inputrules";
import type {
    Attrs,
    Node as ProseNode,
    NodeType,
    Schema,
} from "@milkdown/prose/model";
import {
    Plugin,
    PluginKey,
    Selection,
    TextSelection,
} from "@milkdown/prose/state";
import { closeHistory } from "@milkdown/prose/history";
import {
    columnResizing,
    columnResizingPluginKey,
    goToNextCell,
    isInTable,
    selectedRect,
    tableEditing,
    TableMap,
} from "@milkdown/prose/tables";
import type { EditorView } from "@milkdown/prose/view";
import {
    $command,
    $inputRule,
    $nodeSchema,
    $prose,
    $remark,
    $useKeymap,
} from "@milkdown/utils";
import {
    MAX_TABLE_COL_WIDTH,
    MAX_TABLE_COLSPAN,
    MAX_TABLE_ROWSPAN,
    MIN_TABLE_COL_WIDTH,
    needsRichTableHtml,
    normalizeSafeTableColor,
    normalizeTableAlign,
    normalizeTableColWidth,
    normalizeTableSpan,
    parseSafeRichTableHtml,
    type RichTableAst,
    type RichTableCell,
    type RichTableInlineNode,
    serializeRichTableHtml,
    type TableAlign,
} from "@shared/rich-table.ts";

import { DocumentTableView } from "./table-view.ts";

/** Builds a clean unified table node (`table_row+`, `(table_cell | table_header)+`). */
export function createRichTableNode(
    schema: Schema,
    rowsCount = 3,
    colsCount = 3,
): ProseNode {
    const safeRows = Math.max(1, Math.min(50, Math.floor(rowsCount)));
    const safeCols = Math.max(1, Math.min(20, Math.floor(colsCount)));
    const {
        table,
        table_row: tableRow,
        table_header: tableHeader,
        table_cell: tableCell,
    } = schema.nodes;
    const rows: ProseNode[] = [];
    for (let r = 0; r < safeRows; r++) {
        const cellType = r === 0 ? tableHeader : tableCell;
        const cells: ProseNode[] = [];
        for (let c = 0; c < safeCols; c++) {
            const cell = cellType.createAndFill();
            if (cell) cells.push(cell);
        }
        rows.push(tableRow.create(null, cells));
    }
    return table.create(null, rows);
}

function parseCellAlignmentFromDom(dom: HTMLElement): TableAlign | null {
    return normalizeTableAlign(
        dom.style.textAlign || dom.getAttribute("align"),
    );
}

function parseCellColWidthFromDom(
    dom: HTMLElement,
    colspan: number,
): number[] | null {
    const attr = dom.getAttribute("data-colwidth");
    if (attr) {
        const parts = attr.split(",").map((p) => normalizeTableColWidth(p));
        if (parts.some((w) => w !== null)) {
            return Array.from(
                { length: colspan },
                (_, idx) => parts[idx] ?? 0,
            );
        }
    }
    if (colspan === 1) {
        const w = normalizeTableColWidth(
            dom.style.width || dom.getAttribute("width"),
        );
        if (w !== null) return [w];
    }
    return null;
}

function buildCellAttrs(extra: Record<string, unknown> = {}): Attrs {
    return {
        colspan: 1,
        rowspan: 1,
        colwidth: null,
        alignment: null,
        ...extra,
    };
}

function buildCommonCellDomAttrs(node: ProseNode): Record<string, string> {
    const attrs: Record<string, string> = {};
    const colspan = normalizeTableSpan(node.attrs.colspan, MAX_TABLE_COLSPAN);
    const rowspan = normalizeTableSpan(node.attrs.rowspan, MAX_TABLE_ROWSPAN);
    if (colspan > 1) attrs.colspan = String(colspan);
    if (rowspan > 1) attrs.rowspan = String(rowspan);
    if (Array.isArray(node.attrs.colwidth)) {
        const normalized = node.attrs.colwidth.map((w: unknown) =>
            normalizeTableColWidth(w) ?? 0
        );
        if (normalized.some((w) => w > 0)) {
            attrs["data-colwidth"] = normalized.join(",");
        }
    }
    const align = normalizeTableAlign(node.attrs.alignment);
    if (align) {
        attrs.style = `text-align: ${align}`;
        attrs["data-align"] = align;
    }
    return attrs;
}

const cellAttrsSpec = {
    colspan: { default: 1 },
    rowspan: { default: 1 },
    colwidth: { default: null },
    alignment: { default: null },
};

function parseCellFromDom(dom: Node): false | Attrs {
    if (!(dom instanceof HTMLElement)) return false;
    const colspan = normalizeTableSpan(
        dom.getAttribute("colspan"),
        MAX_TABLE_COLSPAN,
    );
    const rowspan = normalizeTableSpan(
        dom.getAttribute("rowspan"),
        MAX_TABLE_ROWSPAN,
    );
    const colwidth = parseCellColWidthFromDom(dom, colspan);
    const alignment = parseCellAlignmentFromDom(dom);
    return { colspan, rowspan, colwidth, alignment };
}

function serializeCellInlineNodes(
    cell: ProseNode,
): RichTableInlineNode[] {
    const out: RichTableInlineNode[] = [];
    const wrapMarks = (
        base: RichTableInlineNode,
        marks: readonly { type: { name: string }; attrs: Attrs }[],
    ): RichTableInlineNode => {
        const hasInlineCode = marks.some((m) => m.type.name === "inlineCode");
        let cur: RichTableInlineNode = hasInlineCode && base.type === "text"
            ? { type: "inlineCode", value: base.value }
            : base;
        for (const mark of marks) {
            switch (mark.type.name) {
                case "inlineCode":
                    break;
                case "strong":
                    cur = { type: "strong", children: [cur] };
                    break;
                case "emphasis":
                    cur = { type: "emphasis", children: [cur] };
                    break;
                case "strike_through":
                    cur = { type: "delete", children: [cur] };
                    break;
                case "link":
                    cur = {
                        type: "link",
                        href: String(mark.attrs.href ?? ""),
                        ...(mark.attrs.title
                            ? { title: String(mark.attrs.title) }
                            : {}),
                        children: [cur],
                    };
                    break;
                case "textStyle": {
                    const color = normalizeSafeTableColor(mark.attrs.color);
                    const backgroundColor = normalizeSafeTableColor(
                        mark.attrs.backgroundColor,
                    );
                    if (color || backgroundColor) {
                        cur = {
                            type: "textStyle",
                            color,
                            backgroundColor,
                            children: [cur],
                        };
                    }
                    break;
                }
            }
        }
        return cur;
    };

    const appendInline = (block: ProseNode) => {
        block.forEach((child) => {
            if (child.isText && child.text) {
                out.push(
                    wrapMarks({ type: "text", value: child.text }, child.marks),
                );
            } else if (child.type.name === "hardbreak") {
                out.push({ type: "hardBreak" });
            } else if (child.type.name === "image") {
                out.push({
                    type: "image",
                    src: String(child.attrs.src ?? ""),
                    alt: String(child.attrs.alt ?? ""),
                    ...(child.attrs.title
                        ? { title: String(child.attrs.title) }
                        : {}),
                    ...(child.attrs.width
                        ? { width: String(child.attrs.width) }
                        : {}),
                });
            }
        });
    };

    let blockIdx = 0;
    cell.forEach((child) => {
        if (blockIdx > 0 && out.length > 0) out.push({ type: "hardBreak" });
        if (child.isTextblock) {
            appendInline(child);
        } else if (child.type.name === "image") {
            out.push({
                type: "image",
                src: String(child.attrs.src ?? ""),
                alt: String(child.attrs.alt ?? ""),
                ...(child.attrs.title
                    ? { title: String(child.attrs.title) }
                    : {}),
                ...(child.attrs.width
                    ? { width: String(child.attrs.width) }
                    : {}),
            });
        }
        blockIdx++;
    });

    return out;
}

function tableNodeToRichAst(tableNode: ProseNode): RichTableAst {
    let colWidths: (number | null)[] = [];
    const rows: RichTableAst["rows"] = [];
    try {
        const map = TableMap.get(tableNode);
        colWidths = Array(map.width).fill(null);
        for (let r = 0; r < map.height; r++) {
            for (let c = 0; c < map.width; c++) {
                const pos = map.map[r * map.width + c];
                const cell = tableNode.nodeAt(pos);
                if (!cell || !Array.isArray(cell.attrs.colwidth)) continue;
                const startCol = map.colCount(pos);
                const w = normalizeTableColWidth(
                    cell.attrs.colwidth[c - startCol],
                );
                if (w !== null && colWidths[c] === null) colWidths[c] = w;
            }
        }
    } catch {
        colWidths = [];
    }

    tableNode.forEach((rowNode) => {
        const cells: RichTableCell[] = [];
        rowNode.forEach((cellNode) => {
            cells.push({
                isHeader: cellNode.type.name === "table_header",
                colspan: normalizeTableSpan(
                    cellNode.attrs.colspan,
                    MAX_TABLE_COLSPAN,
                ),
                rowspan: normalizeTableSpan(
                    cellNode.attrs.rowspan,
                    MAX_TABLE_ROWSPAN,
                ),
                align: normalizeTableAlign(cellNode.attrs.alignment),
                inline: serializeCellInlineNodes(cellNode),
            });
        });
        rows.push({ cells });
    });

    return {
        colWidths: colWidths.some((w) => w !== null) ? colWidths : [],
        rows,
    };
}

function serializeGfmCellContent(
    state: { next: (content: ProseNode["content"]) => void },
    node: ProseNode,
): void {
    const paragraph = node.firstChild;
    if (node.childCount !== 1 || paragraph?.type.name !== "paragraph") {
        state.next(node.content);
        return;
    }
    const last = paragraph.lastChild;
    const content = last?.type.name === "hardbreak"
        ? paragraph.content.cut(0, paragraph.content.size - last.nodeSize)
        : paragraph.content;
    state.next(content);
}

interface MdastNode {
    [key: string]: unknown;
    type: string;
    value?: string;
    url?: string;
    alt?: string;
    title?: string;
    color?: string;
    backgroundColor?: string;
    align?: (TableAlign | null)[];
    isHeader?: boolean;
    richTableAst?: RichTableAst;
    richCellAttrs?: Attrs;
    richCellIsHeader?: boolean;
    children?: MdastNode[];
}

function richInlineToMdast(node: RichTableInlineNode): MdastNode {
    switch (node.type) {
        case "text":
            return { type: "text", value: node.value };
        case "hardBreak":
            return { type: "break" };
        case "inlineCode":
            return { type: "inlineCode", value: node.value };
        case "strong":
            return {
                type: "strong",
                children: node.children.map(richInlineToMdast),
            };
        case "emphasis":
            return {
                type: "emphasis",
                children: node.children.map(richInlineToMdast),
            };
        case "delete":
            return {
                type: "delete",
                children: node.children.map(richInlineToMdast),
            };
        case "link":
            return {
                type: "link",
                url: node.href,
                ...(node.title ? { title: node.title } : {}),
                children: node.children.map(richInlineToMdast),
            };
        case "textStyle":
            return {
                type: "textStyle",
                color: node.color,
                backgroundColor: node.backgroundColor,
                children: node.children.map(richInlineToMdast),
            };
        case "image":
            return {
                type: "image",
                url: node.src,
                alt: node.alt,
                ...(node.title ? { title: node.title } : {}),
                ...(node.width ? { data: { width: node.width } } : {}),
            } as MdastNode;
    }
}

function emitRichTableViaParserState(
    state: {
        schema: Schema;
        openNode: (type: NodeType, attrs?: Attrs) => unknown;
        closeNode: () => unknown;
        next: (nodes?: MdastNode[]) => unknown;
    },
    tableType: NodeType,
    ast: RichTableAst,
): void {
    const {
        table_row: rowType,
        table_header: headerType,
        table_cell: cellType,
        paragraph: paragraphType,
    } = state.schema.nodes;
    if (!rowType || !headerType || !cellType || !paragraphType) return;

    const occupied = new Set<string>();
    const hasGlobalWidths = ast.colWidths.some((w) => w !== null);

    state.openNode(tableType);
    for (let r = 0; r < ast.rows.length; r++) {
        const srcRow = ast.rows[r];
        let colCursor = 0;
        const rowCells: Array<
            { isHeader: boolean; attrs: Attrs; inline: RichTableInlineNode[] }
        > = [];
        for (const srcCell of srcRow.cells) {
            while (occupied.has(`${r}:${colCursor}`)) colCursor++;
            const colspan = normalizeTableSpan(
                srcCell.colspan,
                MAX_TABLE_COLSPAN,
            );
            const rowspan = normalizeTableSpan(
                srcCell.rowspan,
                MAX_TABLE_ROWSPAN,
            );

            let colwidth: number[] | null = null;
            if (hasGlobalWidths) {
                const slice = Array.from({ length: colspan }, (_, idx) => {
                    const globalW = normalizeTableColWidth(
                        ast.colWidths[colCursor + idx],
                    );
                    const cellW = normalizeTableColWidth(
                        srcCell.colWidths?.[idx],
                    );
                    return globalW ?? cellW ?? 0;
                });
                if (slice.some((w) => w > 0)) colwidth = slice;
            } else if (srcCell.colWidths) {
                const slice = Array.from(
                    { length: colspan },
                    (_, idx) =>
                        normalizeTableColWidth(srcCell.colWidths?.[idx]) ?? 0,
                );
                if (slice.some((w) => w > 0)) colwidth = slice;
            }

            rowCells.push({
                isHeader: srcCell.isHeader,
                attrs: {
                    colspan,
                    rowspan,
                    colwidth,
                    alignment: srcCell.align ?? null,
                },
                inline: srcCell.inline,
            });

            for (let dr = 0; dr < rowspan; dr++) {
                for (let dc = 0; dc < colspan; dc++) {
                    occupied.add(`${r + dr}:${colCursor + dc}`);
                }
            }
            colCursor += colspan;
        }
        if (rowCells.length === 0) continue;

        state.openNode(rowType);
        for (const cell of rowCells) {
            state.openNode(cell.isHeader ? headerType : cellType, cell.attrs);
            state.openNode(paragraphType);
            if (cell.inline.length > 0) {
                state.next(cell.inline.map(richInlineToMdast));
            }
            state.closeNode();
            state.closeNode();
        }
        state.closeNode();
    }
    state.closeNode();
}

/** Remark plugin converting standalone whitelisted HTML `<table>` blocks into `richTable` mdast nodes. */
export const remarkRichTablePlugin = $remark(
    "remarkRichTable",
    () => () => (tree: unknown) => {
        if (typeof tree !== "object" || tree === null) return;
        const walk = (node: MdastNode) => {
            if (!Array.isArray(node.children)) return;
            node.children = node.children.map((child) => {
                if (child.type === "html" && typeof child.value === "string") {
                    const parsed = parseSafeRichTableHtml(child.value);
                    if (parsed) {
                        return {
                            type: "richTable",
                            richTableAst: parsed,
                        };
                    }
                }
                if (
                    child.type === "paragraph" &&
                    Array.isArray(child.children) &&
                    child.children.length === 1 &&
                    child.children[0].type === "html" &&
                    typeof child.children[0].value === "string"
                ) {
                    const parsed = parseSafeRichTableHtml(
                        child.children[0].value,
                    );
                    if (parsed) {
                        return {
                            type: "richTable",
                            richTableAst: parsed,
                        };
                    }
                }
                walk(child);
                return child;
            });
        };
        walk(tree as MdastNode);
    },
);

export const richTableSchema = $nodeSchema("table", () => ({
    content: "table_row+",
    tableRole: "table",
    isolating: true,
    group: "block",
    disableDropCursor: true,
    parseDOM: [{ tag: "table" }],
    toDOM() {
        return ["table", ["tbody", 0]];
    },
    parseMarkdown: {
        match: (node) => node.type === "table" || node.type === "richTable",
        runner: (state, node, type) => {
            const mdNode = node as unknown as MdastNode;
            if (mdNode.type === "richTable" && mdNode.richTableAst) {
                emitRichTableViaParserState(state, type, mdNode.richTableAst);
                return;
            }
            const align = mdNode.align ?? [];
            const rows = (mdNode.children ?? []).map((row, rowIdx) => ({
                ...row,
                align,
                isHeader: rowIdx === 0,
            }));
            state.openNode(type);
            state.next(rows as unknown as typeof node.children);
            state.closeNode();
        },
    },
    toMarkdown: {
        match: (node) => node.type.name === "table",
        runner: (state, node) => {
            const ast = tableNodeToRichAst(node);
            if (needsRichTableHtml(ast)) {
                state.addNode("html", undefined, serializeRichTableHtml(ast));
                return;
            }
            const firstRow = node.firstChild;
            if (!firstRow) return;
            const align: (TableAlign | null)[] = [];
            firstRow.forEach((cell) => {
                align.push(normalizeTableAlign(cell.attrs.alignment));
            });
            state.openNode("table", undefined, { align });
            state.next(node.content);
            state.closeNode();
        },
    },
}));

export const richTableRowSchema = $nodeSchema("table_row", () => ({
    content: "(table_cell | table_header)*",
    tableRole: "row",
    disableDropCursor: true,
    parseDOM: [{ tag: "tr" }],
    toDOM() {
        return ["tr", 0];
    },
    parseMarkdown: {
        match: (node) => node.type === "tableRow",
        runner: (state, node, type) => {
            const mdNode = node as unknown as MdastNode;
            const align = mdNode.align ?? [];
            const children = (mdNode.children ?? []).map((cell, i) => ({
                ...cell,
                align: align[i] ?? null,
                isHeader: Boolean(mdNode.isHeader),
            }));
            state.openNode(type);
            state.next(children as unknown as typeof node.children);
            state.closeNode();
        },
    },
    toMarkdown: {
        match: (node) => node.type.name === "table_row",
        runner: (state, node) => {
            if (node.content.size === 0) return;
            state.openNode("tableRow");
            state.next(node.content);
            state.closeNode();
        },
    },
}));

export const richTableCellSchema = $nodeSchema("table_cell", () => ({
    content: "block+",
    attrs: cellAttrsSpec,
    tableRole: "cell",
    isolating: true,
    disableDropCursor: true,
    parseDOM: [{ tag: "td", getAttrs: parseCellFromDom }],
    toDOM(node) {
        return ["td", buildCommonCellDomAttrs(node), 0];
    },
    parseMarkdown: {
        match: (node) =>
            node.type === "tableCell" &&
            !(node as unknown as MdastNode).isHeader,
        runner: (state, node, type) => {
            const align = normalizeTableAlign(
                (node as unknown as MdastNode).align,
            );
            state
                .openNode(type, buildCellAttrs({ alignment: align }))
                .openNode(state.schema.nodes.paragraph)
                .next(node.children)
                .closeNode()
                .closeNode();
        },
    },
    toMarkdown: {
        match: (node) => node.type.name === "table_cell",
        runner: (state, node) => {
            state.openNode("tableCell");
            serializeGfmCellContent(state, node);
            state.closeNode();
        },
    },
}));

export const richTableHeaderSchema = $nodeSchema("table_header", () => ({
    content: "block+",
    attrs: cellAttrsSpec,
    tableRole: "header_cell",
    isolating: true,
    disableDropCursor: true,
    parseDOM: [{ tag: "th", getAttrs: parseCellFromDom }],
    toDOM(node) {
        return ["th", buildCommonCellDomAttrs(node), 0];
    },
    parseMarkdown: {
        match: (node) =>
            node.type === "tableCell" &&
            Boolean((node as unknown as MdastNode).isHeader),
        runner: (state, node, type) => {
            const align = normalizeTableAlign(
                (node as unknown as MdastNode).align,
            );
            state
                .openNode(type, buildCellAttrs({ alignment: align }))
                .openNode(state.schema.nodes.paragraph)
                .next(node.children)
                .closeNode()
                .closeNode();
        },
    },
    toMarkdown: {
        match: (node) => node.type.name === "table_header",
        runner: (state, node) => {
            state.openNode("tableCell");
            serializeGfmCellContent(state, node);
            state.closeNode();
        },
    },
}));

export const insertRichTableCommand = $command(
    "InsertRichTable",
    () => (payload?: { rows?: number; cols?: number }) => (state, dispatch) => {
        const table = createRichTableNode(
            state.schema,
            payload?.rows ?? 3,
            payload?.cols ?? 3,
        );
        const from = state.selection.from;
        const tr = state.tr.replaceSelectionWith(table);
        const sel = Selection.findFrom(tr.doc.resolve(from), 1, true);
        if (sel) tr.setSelection(sel);
        closeHistory(tr);
        dispatch?.(tr.scrollIntoView());
        return true;
    },
);

export const exitRichTableCommand = $command(
    "ExitRichTable",
    (ctx) => () => (state, dispatch) => {
        if (!isInTable(state)) return false;
        const { $head } = state.selection;
        let tableDepth = -1;
        for (let d = $head.depth; d > 0; d--) {
            if ($head.node(d).type.name === "table") {
                tableDepth = d;
                break;
            }
        }
        if (tableDepth < 0) return false;
        const to = $head.after(tableDepth);
        const pType: NodeType = paragraphSchema.type(ctx);
        const tr = state.tr.replaceWith(to, to, pType.createAndFill()!);
        tr.setSelection(Selection.near(tr.doc.resolve(to), 1)).scrollIntoView();
        dispatch?.(tr);
        return true;
    },
);

export const richTableInputRule = $inputRule(() =>
    new InputRule(
        /^\|(?<col>\d+)[xX](?<row>\d+)\|\s$/,
        (state, match, start, end) => {
            const $start = state.doc.resolve(start);
            if (
                !$start.node(-1).canReplaceWith(
                    $start.index(-1),
                    $start.indexAfter(-1),
                    state.schema.nodes.table,
                )
            ) {
                return null;
            }
            const tableNode = createRichTableNode(
                state.schema,
                Math.max(Number(match.groups?.row ?? 3), 2),
                Math.max(Number(match.groups?.col ?? 3), 1),
            );
            const tr = state.tr.replaceRangeWith(start, end, tableNode);
            const sel = TextSelection.near(tr.doc.resolve(start + 1), 1);
            return tr.setSelection(sel).scrollIntoView();
        },
    )
);

export const richTableKeymap = $useKeymap("richTableKeymap", {
    NextCell: {
        shortcuts: "Tab",
        command: () => goToNextCell(1),
    },
    PrevCell: {
        shortcuts: "Shift-Tab",
        command: () => goToNextCell(-1),
    },
    ExitTable: {
        shortcuts: "Mod-Enter",
        command: (ctx: Ctx) => () =>
            ctx.get(commandsCtx).call(exitRichTableCommand.key),
    },
});

const richTableColumnResizingPlugin = $prose(() =>
    columnResizing({
        handleWidth: 8,
        cellMinWidth: MIN_TABLE_COL_WIDTH,
        defaultCellMinWidth: 96,
        View: DocumentTableView,
    })
);

const richTableEditingPlugin = $prose(() =>
    tableEditing({ allowTableNodeSelection: true })
);

function resetColumnWidthAtCell(view: EditorView, cellPos: number): boolean {
    const $cell = view.state.doc.resolve(cellPos);
    if (!$cell.nodeAfter) return false;
    const table = $cell.node(-1);
    const tableStart = $cell.start(-1);
    const map = TableMap.get(table);
    const col = map.colCount($cell.pos - tableStart) +
        $cell.nodeAfter.attrs.colspan - 1;
    const tr = view.state.tr;
    const seen = new Set<number>();
    for (let r = 0; r < map.height; r++) {
        const pos = map.map[r * map.width + col];
        if (seen.has(pos)) continue;
        seen.add(pos);
        const node = table.nodeAt(pos);
        if (!node || !Array.isArray(node.attrs.colwidth)) continue;
        const idx = node.attrs.colspan === 1 ? 0 : col - map.colCount(pos);
        const next = node.attrs.colwidth.slice();
        next[idx] = 0;
        const finalWidth = next.some((w: number) => w > 0) ? next : null;
        tr.setNodeMarkup(tableStart + pos, undefined, {
            ...node.attrs,
            colwidth: finalWidth,
        });
    }
    if (!tr.docChanged) return false;
    closeHistory(tr);
    view.dispatch(tr);
    return true;
}

/** Clamps committed colwidth values to [48, 960], handles double-click reset, aria-hidden handles, and live drag width badge. */
const richTableResizeEnhancementsPlugin = $prose(() => {
    let badgeCleanup: (() => void) | null = null;
    const clearBadge = (view: EditorView) => {
        badgeCleanup?.();
        badgeCleanup = null;
        view.dom.querySelectorAll<HTMLElement>(
            ".document-table-wrap[data-resizing]",
        )
            .forEach((el) => el.removeAttribute("data-resizing"));
        view.dom.querySelectorAll<HTMLElement>(".document-table-resize-badge")
            .forEach((el) => {
                el.textContent = "";
                el.hidden = true;
            });
    };

    const syncHandleA11y = (view: EditorView) => {
        view.dom.querySelectorAll<HTMLElement>(".column-resize-handle").forEach(
            (el) => {
                if (el.getAttribute("aria-hidden") !== "true") {
                    el.setAttribute("aria-hidden", "true");
                }
            },
        );
    };

    return new Plugin({
        key: new PluginKey("richTableResizeEnhancements"),
        view(view) {
            syncHandleA11y(view);
            return {
                update(nextView) {
                    syncHandleA11y(nextView);
                },
                destroy() {
                    clearBadge(view);
                },
            };
        },
        appendTransaction(trs, oldState, newState) {
            const prevDragging = Boolean(
                columnResizingPluginKey.getState(oldState)?.dragging,
            );
            const nextDragging = Boolean(
                columnResizingPluginKey.getState(newState)?.dragging,
            );
            const dragJustEnded = prevDragging && !nextDragging;
            const docChanged = trs.some((tr) => tr.docChanged);
            if (!docChanged && !dragJustEnded) return null;

            const tr = newState.tr;
            let changed = false;
            if (docChanged) {
                newState.doc.descendants((node, pos) => {
                    if (
                        node.type.name === "table_cell" ||
                        node.type.name === "table_header"
                    ) {
                        if (Array.isArray(node.attrs.colwidth)) {
                            const clamped = node.attrs.colwidth.map(
                                (w: unknown) => {
                                    if (!w || w === 0) return 0;
                                    const num = Number(w);
                                    if (!Number.isFinite(num) || num <= 0) {
                                        return 0;
                                    }
                                    return Math.max(
                                        MIN_TABLE_COL_WIDTH,
                                        Math.min(
                                            MAX_TABLE_COL_WIDTH,
                                            Math.round(num),
                                        ),
                                    );
                                },
                            );
                            const nextAttr = clamped.some((w: number) => w > 0)
                                ? clamped
                                : null;
                            const same = nextAttr === null
                                ? node.attrs.colwidth === null
                                : clamped.length ===
                                        node.attrs.colwidth.length &&
                                    clamped.every(
                                        (w: number, i: number) =>
                                            w === node.attrs.colwidth[i],
                                    );
                            if (!same) {
                                tr.setNodeMarkup(pos, undefined, {
                                    ...node.attrs,
                                    colwidth: nextAttr,
                                });
                                changed = true;
                            }
                        }
                        return false;
                    }
                    return true;
                });
            }
            if (changed || dragJustEnded) {
                closeHistory(tr);
                return tr;
            }
            return null;
        },
        props: {
            handleDOMEvents: {
                mousedown(view) {
                    const win = view.dom.ownerDocument.defaultView;
                    if (!win) return false;
                    clearBadge(view);
                    queueMicrotask(() => {
                        if (view.isDestroyed) return;
                        const state = columnResizingPluginKey.getState(
                            view.state,
                        );
                        if (!state?.dragging || state.activeHandle < 0) return;
                        const $cell = view.state.doc.resolve(
                            state.activeHandle,
                        );
                        const tableDom = $cell.depth >= 1
                            ? view.nodeDOM($cell.before(-1))
                            : null;
                        if (!(tableDom instanceof HTMLElement)) return;
                        clearBadge(view);
                        tableDom.setAttribute("data-resizing", "true");
                        const startX = state.dragging.startX;
                        const startWidth = state.dragging.startWidth;
                        const badgeEl = tableDom.querySelector<HTMLElement>(
                            ".document-table-resize-badge",
                        );
                        const showWidth = (clientX: number) => {
                            const w = Math.max(
                                MIN_TABLE_COL_WIDTH,
                                Math.min(
                                    MAX_TABLE_COL_WIDTH,
                                    Math.round(startWidth + (clientX - startX)),
                                ),
                            );
                            if (badgeEl) {
                                badgeEl.textContent = `${w}px`;
                                badgeEl.hidden = false;
                            }
                        };
                        showWidth(startX);
                        const onMove = (e: MouseEvent) => showWidth(e.clientX);
                        const onEnd = () => clearBadge(view);
                        win.addEventListener("mousemove", onMove);
                        win.addEventListener("mouseup", onEnd, { once: true });
                        win.addEventListener("blur", onEnd, { once: true });
                        badgeCleanup = () => {
                            win.removeEventListener("mousemove", onMove);
                            win.removeEventListener("mouseup", onEnd);
                            win.removeEventListener("blur", onEnd);
                        };
                    });
                    return false;
                },
                dblclick(view, event) {
                    const target = event.target;
                    if (
                        !(target instanceof HTMLElement) ||
                        !target.classList.contains("column-resize-handle")
                    ) {
                        return false;
                    }
                    const state = columnResizingPluginKey.getState(view.state);
                    const cellPos = state?.activeHandle ?? -1;
                    if (cellPos < 0) return false;
                    event.preventDefault();
                    return resetColumnWidthAtCell(view, cellPos);
                },
            },
        },
    });
});

function insertParagraphAt(view: EditorView, pos: number): boolean {
    const paragraphType = view.state.schema.nodes.paragraph;
    if (!paragraphType) return false;
    const $insert = view.state.doc.resolve(pos);
    if (
        !$insert.parent.canReplaceWith(
            $insert.index(),
            $insert.index(),
            paragraphType,
        )
    ) {
        return false;
    }
    const tr = view.state.tr.insert(pos, paragraphType.create());
    view.dispatch(
        tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1)))
            .scrollIntoView(),
    );
    return true;
}

/**
 * Activates an editable trailing line at the end of the document.
 * Inserts a new paragraph when the last block is a `table` or `code_block`,
 * otherwise moves focus to the end without appending duplicate empty lines.
 */
export function activateEditorTrailingLine(view: EditorView): boolean {
    if (view.isDestroyed) return false;
    const { doc } = view.state;
    const lastChild = doc.lastChild;
    if (
        lastChild &&
        (lastChild.type.name === "table" ||
            lastChild.type.name === "code_block")
    ) {
        const inserted = insertParagraphAt(view, doc.content.size);
        if (inserted) view.focus();
        return inserted;
    }
    const tr = view.state.tr.setSelection(Selection.atEnd(doc))
        .scrollIntoView();
    view.dispatch(tr);
    view.focus();
    return true;
}

function isAtTableCellVerticalEdge(
    view: EditorView,
    dir: "up" | "down",
): boolean {
    const { $from } = view.state.selection;
    if (view.dom.getBoundingClientRect().height > 0) {
        try {
            return view.endOfTextblock(dir);
        } catch {
            // Fall through to offset check when layout coords are unavailable.
        }
    }
    return dir === "down"
        ? $from.parentOffset === $from.parent.content.size
        : $from.parentOffset === 0;
}

/** Lets authors exit tables via click below/above or ArrowDown/ArrowUp at document edges. */
const richTableExitPlugin = $prose(() =>
    new Plugin({
        key: new PluginKey("richTableExit"),
        props: {
            handleKeyDown(view, event) {
                if (
                    view.composing || event.isComposing || event.keyCode === 229
                ) {
                    return false;
                }
                if (
                    event.shiftKey || event.ctrlKey || event.metaKey ||
                    event.altKey ||
                    (event.key !== "ArrowDown" && event.key !== "ArrowUp")
                ) {
                    return false;
                }
                const { state } = view;
                const { selection } = state;
                if (
                    !(selection instanceof TextSelection) ||
                    !selection.empty ||
                    !isInTable(state)
                ) {
                    return false;
                }

                const { $from } = selection;
                let tableDepth = -1;
                let cellDepth = -1;
                for (let d = $from.depth; d > 0; d--) {
                    const name = $from.node(d).type.name;
                    if (
                        cellDepth < 0 &&
                        (name === "table_cell" || name === "table_header")
                    ) {
                        cellDepth = d;
                    } else if (name === "table") {
                        tableDepth = d;
                        break;
                    }
                }
                if (tableDepth !== 1 || cellDepth < 0) return false;

                let rect;
                try {
                    rect = selectedRect(state);
                } catch {
                    return false;
                }

                if (
                    event.key === "ArrowDown" &&
                    $from.index(0) === state.doc.childCount - 1 &&
                    rect.bottom === rect.map.height &&
                    $from.index(cellDepth) ===
                        $from.node(cellDepth).childCount - 1 &&
                    isAtTableCellVerticalEdge(view, "down")
                ) {
                    event.preventDefault();
                    return insertParagraphAt(view, state.doc.content.size);
                }

                if (
                    event.key === "ArrowUp" &&
                    $from.index(0) === 0 &&
                    rect.top === 0 &&
                    $from.index(cellDepth) === 0 &&
                    isAtTableCellVerticalEdge(view, "up")
                ) {
                    event.preventDefault();
                    return insertParagraphAt(view, 0);
                }

                return false;
            },
            handleDOMEvents: {
                mousedown(view, event) {
                    const e = event as MouseEvent;
                    if (
                        e.button !== 0 || e.defaultPrevented ||
                        e.target !== view.dom
                    ) {
                        return false;
                    }
                    const { doc } = view.state;
                    const HtmlElementCtor =
                        view.dom.ownerDocument.defaultView?.HTMLElement;
                    const isHtmlEl = (node: unknown): node is HTMLElement =>
                        Boolean(
                            node &&
                                ((HtmlElementCtor &&
                                    node instanceof HtmlElementCtor) ||
                                    (typeof HTMLElement === "function" &&
                                        node instanceof HTMLElement)),
                        );
                    const lastChild = doc.lastChild;
                    if (lastChild?.type.name === "table") {
                        const lastDom = view.nodeDOM(
                            doc.content.size - lastChild.nodeSize,
                        );
                        if (
                            isHtmlEl(lastDom) &&
                            e.clientY > lastDom.getBoundingClientRect().bottom
                        ) {
                            e.preventDefault();
                            const inserted = insertParagraphAt(
                                view,
                                doc.content.size,
                            );
                            if (inserted) view.focus();
                            return inserted;
                        }
                    }
                    const firstChild = doc.firstChild;
                    if (firstChild?.type.name === "table") {
                        const firstDom = view.nodeDOM(0);
                        if (
                            isHtmlEl(firstDom) &&
                            e.clientY < firstDom.getBoundingClientRect().top
                        ) {
                            e.preventDefault();
                            const inserted = insertParagraphAt(view, 0);
                            if (inserted) view.focus();
                            return inserted;
                        }
                    }
                    return false;
                },
            },
        },
    })
);

export const richTablePlugins: MilkdownPlugin[] = [
    ...remarkRichTablePlugin,
    ...richTableSchema,
    ...richTableRowSchema,
    ...richTableCellSchema,
    ...richTableHeaderSchema,
    insertRichTableCommand,
    exitRichTableCommand,
    richTableInputRule,
    ...richTableKeymap,
    richTableColumnResizingPlugin,
    richTableResizeEnhancementsPlugin,
    richTableExitPlugin,
    richTableEditingPlugin,
].flat();
