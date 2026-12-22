import { commandsCtx, editorViewCtx, schemaCtx } from "@milkdown/core";
import type { Ctx } from "@milkdown/ctx";
import {
    insertHrCommand,
    toggleEmphasisCommand,
    toggleInlineCodeCommand,
    toggleLinkCommand,
    toggleStrongCommand,
} from "@milkdown/preset-commonmark";
import { toggleStrikethroughCommand } from "@milkdown/preset-gfm";
import { lift, setBlockType, wrapIn } from "@milkdown/prose/commands";
import { closeHistory } from "@milkdown/prose/history";
import type { Mark, Node, NodeType } from "@milkdown/prose/model";
import { liftListItem, wrapInList } from "@milkdown/prose/schema-list";
import {
    type EditorState,
    TextSelection,
    type Transaction,
} from "@milkdown/prose/state";
import {
    addColumnAfter,
    addColumnBefore,
    addRowAfter,
    addRowBefore,
    CellSelection,
    columnResizingPluginKey,
    deleteCellSelection,
    deleteColumn,
    deleteRow,
    deleteTable,
    isInTable,
    mergeCells,
    moveTableColumn,
    moveTableRow,
    selectedRect,
    splitCell,
    TableMap,
} from "@milkdown/prose/tables";
import type { EditorView } from "@milkdown/prose/view";
import {
    MAX_TABLE_COL_WIDTH,
    MIN_TABLE_COL_WIDTH,
    normalizeTableAlign,
    normalizeTableColWidth,
} from "@shared/rich-table.ts";

import {
    activateEditorTrailingLine,
    insertRichTableCommand,
} from "./extensions/rich-table.ts";

export { activateEditorTrailingLine };

import type {
    MarkdownEditorCommand,
    MarkdownEditorCommandParams,
    TableCommand,
} from "./types.ts";
import { normalizeSafeHexColor } from "../../components/searcher/text-style-remark.ts";

export type { MarkdownEditorCommand, MarkdownEditorCommandParams };

const dispatchClosed =
    (dispatch: EditorView["dispatch"]) => (tr: Transaction) => {
        closeHistory(tr);
        dispatch(tr);
    };

const SIMPLE_COMMANDS = {
    bold: toggleStrongCommand,
    italic: toggleEmphasisCommand,
    strike: toggleStrikethroughCommand,
    inlineCode: toggleInlineCodeCommand,
    horizontalRule: insertHrCommand,
} as const;

/** Formatting must use the visible selection, even before selectionchange delivery. */
export function syncNativeTextSelection(view: EditorView): void {
    if (
        view.composing || !view.hasFocus() ||
        !(view.state.selection instanceof TextSelection)
    ) return;
    const selection = view.dom.ownerDocument.getSelection();
    if (
        !selection?.anchorNode || !selection.focusNode ||
        !view.dom.contains(selection.anchorNode) ||
        !view.dom.contains(selection.focusNode)
    ) return;
    const anchor = view.posAtDOM(selection.anchorNode, selection.anchorOffset);
    const head = view.posAtDOM(selection.focusNode, selection.focusOffset);
    const next = TextSelection.between(
        view.state.doc.resolve(anchor),
        view.state.doc.resolve(head),
    );
    if (!next.eq(view.state.selection)) {
        view.dispatch(view.state.tr.setSelection(next));
    }
}

function toggleHeading(ctx: Ctx, level: 1 | 2 | 3): boolean {
    const view = ctx.get(editorViewCtx);
    const { heading, paragraph } = ctx.get(schemaCtx).nodes;
    if (!heading || !paragraph) return false;

    const { state, dispatch } = view;
    let allMatch = true;
    let count = 0;
    state.doc.nodesBetween(state.selection.from, state.selection.to, (node) => {
        if (!node.isTextblock) return;
        count++;
        if (node.type !== heading || node.attrs.level !== level) {
            allMatch = false;
        }
    });
    const toParagraph = count > 0 && allMatch;
    return setBlockType(
        toParagraph ? paragraph : heading,
        toParagraph ? {} : { level },
    )(state, dispatchClosed(dispatch));
}

function isInsideNodeType(state: EditorState, nodeType: NodeType): boolean {
    let allInside = true;
    let count = 0;
    state.doc.nodesBetween(
        state.selection.from,
        state.selection.to,
        (node, pos) => {
            if (!node.isTextblock) return;
            count++;
            const $pos = state.doc.resolve(pos);
            let found = false;
            for (let d = $pos.depth; d > 0; d--) {
                if ($pos.node(d).type === nodeType) {
                    found = true;
                    break;
                }
            }
            if (!found) allInside = false;
        },
    );
    return count > 0 && allInside;
}

function toggleBlockquote(ctx: Ctx): boolean {
    const view = ctx.get(editorViewCtx);
    const blockquote = ctx.get(schemaCtx).nodes.blockquote;
    if (!blockquote) return false;
    const cmd = isInsideNodeType(view.state, blockquote)
        ? lift
        : wrapIn(blockquote);
    return cmd(view.state, dispatchClosed(view.dispatch));
}

function getSelectedListItems(state: EditorState, listItemType: NodeType) {
    const items: Array<{ node: Node; pos: number }> = [];
    state.doc.nodesBetween(
        state.selection.from,
        state.selection.to,
        (node, pos) => {
            if (node.type === listItemType) items.push({ node, pos });
        },
    );
    if (items.length === 0) {
        const { $from } = state.selection;
        for (let d = $from.depth; d > 0; d--) {
            const ancestor = $from.node(d);
            if (ancestor.type === listItemType) {
                items.push({ node: ancestor, pos: $from.before(d) });
                break;
            }
        }
    }
    return items;
}

function getParentList(
    state: EditorState,
    itemPos: number,
    bulletList: NodeType,
    orderedList: NodeType,
) {
    const $pos = state.doc.resolve(itemPos);
    for (let d = $pos.depth; d > 0; d--) {
        const node = $pos.node(d);
        if (node.type === bulletList || node.type === orderedList) {
            return { node, depth: d, pos: $pos.before(d) };
        }
    }
    return null;
}

function toggleList(
    ctx: Ctx,
    targetKind: "bullet" | "ordered" | "task",
): boolean {
    const view = ctx.get(editorViewCtx);
    const {
        bullet_list: bulletList,
        ordered_list: orderedList,
        list_item: listItem,
    } = ctx.get(schemaCtx).nodes;
    if (!bulletList || !orderedList || !listItem) return false;

    const { state, dispatch } = view;
    const targetListType = targetKind === "ordered" ? orderedList : bulletList;
    const items = getSelectedListItems(state, listItem);

    if (items.length > 0) {
        const allSame = items.every(({ node, pos }) => {
            const parent = getParentList(state, pos, bulletList, orderedList);
            if (!parent || parent.node.type !== targetListType) return false;
            const isTask = node.attrs.checked != null;
            return targetKind === "ordered" ||
                (targetKind === "task" ? isTask : !isTask);
        });
        if (allSame) {
            return liftListItem(listItem)(state, dispatchClosed(dispatch));
        }

        const tr = state.tr;
        const parents = new Map<number, { node: Node; pos: number }>();
        for (const { pos } of items) {
            const p = getParentList(state, pos, bulletList, orderedList);
            if (p) parents.set(p.pos, p);
        }
        for (const [pPos, p] of parents) {
            if (p.node.type !== targetListType) {
                tr.setNodeMarkup(pPos, targetListType);
            }
        }
        for (const { node, pos } of items) {
            tr.setNodeMarkup(pos, undefined, {
                ...node.attrs,
                listType: targetKind === "ordered" ? "ordered" : "bullet",
                checked: targetKind === "task"
                    ? (node.attrs.checked ?? false)
                    : null,
            });
        }
        dispatchClosed(dispatch)(tr);
        return true;
    }

    return wrapInList(targetListType)(state, (tr) => {
        if (targetKind === "task") {
            tr.doc.descendants((node, pos) => {
                if (node.type === listItem && node.attrs.checked == null) {
                    tr.setNodeMarkup(pos, undefined, {
                        ...node.attrs,
                        checked: false,
                    });
                }
            });
        }
        dispatchClosed(dispatch)(tr);
    });
}

function linkRangeAtCursor(
    state: EditorState,
    mark: Mark,
): { from: number; to: number } | null {
    const { $from } = state.selection;
    let offset = $from.start();
    let start = -1;
    let end = offset;
    let result: { from: number; to: number } | null = null;
    const record = () => {
        if (start >= 0 && start <= $from.pos && $from.pos <= end) {
            result = { from: start, to: end };
        }
    };
    $from.parent.forEach((node) => {
        const next = offset + node.nodeSize;
        if (node.marks.some((candidate) => candidate.eq(mark))) {
            if (start < 0) start = offset;
            end = next;
        } else {
            record();
            start = -1;
        }
        offset = next;
    });
    record();
    return result;
}

function toggleLink(
    ctx: Ctx,
    params?: { href?: string; title?: string },
): boolean {
    const view = ctx.get(editorViewCtx);
    const schema = ctx.get(schemaCtx);
    const commands = ctx.get(commandsCtx);
    const linkMark = schema.marks.link;
    if (!linkMark) return false;

    const { state, dispatch } = view;
    const { from, to, empty, $from } = state.selection;
    const existingMark = $from.marks().find((m) => m.type === linkMark);

    if (
        !params && (state.doc.rangeHasMark(from, to, linkMark) || existingMark)
    ) {
        if (existingMark && empty) {
            const range = linkRangeAtCursor(state, existingMark);
            if (!range) return false;
            dispatchClosed(dispatch)(
                state.tr.removeMark(range.from, range.to, linkMark),
            );
            return true;
        }
        return commands.call(toggleLinkCommand.key);
    }

    const href = params?.href ?? "https://";
    const title = params?.title ?? "";
    if (!empty) return commands.call(toggleLinkCommand.key, { href, title });

    const mark = linkMark.create({ href, title });
    if (existingMark) {
        const range = linkRangeAtCursor(state, existingMark);
        if (!range) return false;
        dispatchClosed(dispatch)(
            state.tr.removeMark(range.from, range.to, linkMark)
                .addMark(range.from, range.to, mark),
        );
        return true;
    }
    dispatchClosed(dispatch)(
        state.tr.replaceSelectionWith(
            schema.text(title || href || "链接", [mark]),
            false,
        ),
    );
    return true;
}

function toggleCodeBlock(ctx: Ctx, params?: { language?: string }): boolean {
    const view = ctx.get(editorViewCtx);
    const { code_block: codeBlock, paragraph } = ctx.get(schemaCtx).nodes;
    if (!codeBlock || !paragraph) return false;

    const { state, dispatch } = view;
    const cmd = state.selection.$from.parent.type === codeBlock
        ? setBlockType(paragraph)
        : setBlockType(codeBlock, { language: params?.language ?? "" });
    return cmd(state, dispatchClosed(dispatch));
}

/**
 * Executes a shared markdown editor command within the Milkdown context.
 * Returns `false` during active IME composition to prevent character corruption.
 */
export function executeCommand<
    C extends MarkdownEditorCommand = MarkdownEditorCommand,
>(
    ctx: Ctx,
    command: C,
    params?: MarkdownEditorCommandParams[C],
): boolean {
    const view = ctx.get(editorViewCtx);
    if (view.composing) return false;

    syncNativeTextSelection(view);
    const commands = ctx.get(commandsCtx);

    if (command in SIMPLE_COMMANDS) {
        return commands.call(
            SIMPLE_COMMANDS[command as keyof typeof SIMPLE_COMMANDS].key,
        );
    }
    switch (command) {
        case "heading1":
            return toggleHeading(ctx, 1);
        case "heading2":
            return toggleHeading(ctx, 2);
        case "heading3":
            return toggleHeading(ctx, 3);
        case "bulletList":
            return toggleList(ctx, "bullet");
        case "orderedList":
            return toggleList(ctx, "ordered");
        case "taskList":
            return toggleList(ctx, "task");
        case "blockquote":
            return toggleBlockquote(ctx);
        case "link":
            return toggleLink(
                ctx,
                params as { href?: string; title?: string } | undefined,
            );
        case "codeBlock":
            return toggleCodeBlock(
                ctx,
                params as { language?: string } | undefined,
            );
        case "table":
            return commands.call(
                insertRichTableCommand.key,
                (params as { rows?: number; cols?: number }) ??
                    { rows: 3, cols: 3 },
            );
        case "textColor":
            return applyTextStyle(ctx, {
                color: (params as { color?: string } | undefined)?.color ?? "",
            });
        case "textBackground":
            return applyTextStyle(ctx, {
                backgroundColor:
                    (params as { color?: string } | undefined)?.color ?? "",
            });
        default:
            return false;
    }
}

export interface ActiveTextStyle {
    color: string;
    backgroundColor: string;
}

/** Returns the active text color & background highlight at the current selection. */
export function getActiveTextStyle(state: EditorState): ActiveTextStyle {
    const markType = state.schema.marks.textStyle;
    if (!markType) return { color: "", backgroundColor: "" };

    const { selection, storedMarks } = state;
    if (selection.empty) {
        const mark = markType.isInSet(storedMarks ?? selection.$from.marks());
        return {
            color: mark ? String(mark.attrs.color ?? "") : "",
            backgroundColor: mark
                ? String(mark.attrs.backgroundColor ?? "")
                : "",
        };
    }

    let color: string | null = null;
    let backgroundColor: string | null = null;
    state.doc.nodesBetween(selection.from, selection.to, (node) => {
        if (!node.isText) return;
        const mark = markType.isInSet(node.marks);
        const nodeColor = mark ? String(mark.attrs.color ?? "") : "";
        const nodeBg = mark ? String(mark.attrs.backgroundColor ?? "") : "";
        if (color === null) color = nodeColor;
        else if (color !== nodeColor) color = "";
        if (backgroundColor === null) backgroundColor = nodeBg;
        else if (backgroundColor !== nodeBg) backgroundColor = "";
    });
    return {
        color: color ?? "",
        backgroundColor: backgroundColor ?? "",
    };
}

function applyTextStyle(
    ctx: Ctx,
    patch: { color?: string; backgroundColor?: string },
): boolean {
    const view = ctx.get(editorViewCtx);
    const markType = ctx.get(schemaCtx).marks.textStyle;
    if (!markType) return false;

    const nextColorPatch = patch.color !== undefined
        ? normalizeSafeHexColor(patch.color)
        : undefined;
    const nextBgPatch = patch.backgroundColor !== undefined
        ? normalizeSafeHexColor(patch.backgroundColor)
        : undefined;

    const { state } = view;
    const { from, to, empty } = state.selection;
    const tr = state.tr;

    if (empty) {
        const currentMarks = state.storedMarks ?? state.selection.$from.marks();
        const existing = markType.isInSet(currentMarks);
        const color = nextColorPatch !== undefined
            ? nextColorPatch
            : String(existing?.attrs.color ?? "");
        const backgroundColor = nextBgPatch !== undefined
            ? nextBgPatch
            : String(existing?.attrs.backgroundColor ?? "");
        if (!color && !backgroundColor) {
            tr.removeStoredMark(markType);
        } else {
            tr.addStoredMark(markType.create({ color, backgroundColor }));
        }
        view.dispatch(tr);
        return true;
    }

    // Update each text segment independently so the opposite channel is preserved.
    state.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isText) return;
        const segFrom = Math.max(from, pos);
        const segTo = Math.min(to, pos + node.nodeSize);
        if (segTo <= segFrom) return;
        const existing = markType.isInSet(node.marks);
        const color = nextColorPatch !== undefined
            ? nextColorPatch
            : String(existing?.attrs.color ?? "");
        const backgroundColor = nextBgPatch !== undefined
            ? nextBgPatch
            : String(existing?.attrs.backgroundColor ?? "");
        tr.removeMark(segFrom, segTo, markType);
        if (color || backgroundColor) {
            tr.addMark(
                segFrom,
                segTo,
                markType.create({ color, backgroundColor }),
            );
        }
    });

    dispatchClosed(view.dispatch)(tr);
    return true;
}

const TABLE_COL_WIDTH_STEP = 24;
const DEFAULT_STEP_COL_WIDTH = 140;

export interface ActiveTableInfo {
    tablePos: number;
    align: "left" | "center" | "right" | null;
    rowIndex: number;
    colIndex: number;
    rowCount: number;
    colCount: number;
    canDeleteRow: boolean;
    canDeleteCol: boolean;
    canMergeCells: boolean;
    canSplitCell: boolean;
    canMoveRowUp: boolean;
    canMoveRowDown: boolean;
    canMoveColLeft: boolean;
    canMoveColRight: boolean;
    isHeaderRow: boolean;
    isHeaderCol: boolean;
    hasCustomColWidths: boolean;
    currentColWidth: number | null;
    canWidenCol: boolean;
    canNarrowCol: boolean;
    canClearCells: boolean;
    isCellSelection: boolean;
    isResizing: boolean;
}

/** Returns whether `selection` is a ProseMirror table `CellSelection`. */
export function isCellSelection(
    selection: EditorState["selection"],
): boolean {
    return selection instanceof CellSelection;
}

function getColumnWidth(
    table: Node,
    map: TableMap,
    col: number,
): number | null {
    for (let r = 0; r < map.height; r++) {
        const pos = map.map[r * map.width + col];
        const cell = table.nodeAt(pos);
        if (!cell || !Array.isArray(cell.attrs.colwidth)) continue;
        const startCol = map.colCount(pos);
        const w = normalizeTableColWidth(cell.attrs.colwidth[col - startCol]);
        if (w !== null) return w;
    }
    return null;
}

function hasAnyCustomColWidth(table: Node): boolean {
    let found = false;
    table.descendants((node) => {
        if (found) return false;
        if (
            node.type.name === "table_cell" ||
            node.type.name === "table_header"
        ) {
            if (
                Array.isArray(node.attrs.colwidth) &&
                node.attrs.colwidth.some((w: unknown) =>
                    normalizeTableColWidth(w) !== null
                )
            ) {
                found = true;
            }
            return false;
        }
        return true;
    });
    return found;
}

function setColumnWidthDelta(
    state: EditorState,
    dispatch: (tr: Transaction) => void,
    delta: number,
): boolean {
    const rect = selectedRect(state);
    const { map, table, tableStart } = rect;
    const col = rect.right - 1;
    const current = getColumnWidth(table, map, col) ?? DEFAULT_STEP_COL_WIDTH;
    const nextWidth = Math.max(
        MIN_TABLE_COL_WIDTH,
        Math.min(MAX_TABLE_COL_WIDTH, Math.round(current + delta)),
    );
    if (nextWidth === current && getColumnWidth(table, map, col) !== null) {
        return false;
    }

    const tr = state.tr;
    const seen = new Set<number>();
    for (let r = 0; r < map.height; r++) {
        const pos = map.map[r * map.width + col];
        if (seen.has(pos)) continue;
        seen.add(pos);
        const cell = table.nodeAt(pos);
        if (!cell) continue;
        const attrs = cell.attrs;
        const idx = attrs.colspan === 1 ? 0 : col - map.colCount(pos);
        const colwidth = Array.isArray(attrs.colwidth)
            ? attrs.colwidth.slice()
            : Array(attrs.colspan).fill(0);
        colwidth[idx] = nextWidth;
        tr.setNodeMarkup(tableStart + pos, undefined, { ...attrs, colwidth });
    }
    if (!tr.docChanged) return false;
    dispatch(tr);
    return true;
}

function resetAllColumnWidths(
    state: EditorState,
    dispatch: (tr: Transaction) => void,
): boolean {
    const rect = selectedRect(state);
    const tr = state.tr;
    rect.table.descendants((node, pos) => {
        if (
            node.type.name === "table_cell" ||
            node.type.name === "table_header"
        ) {
            if (node.attrs.colwidth !== null) {
                tr.setNodeMarkup(rect.tableStart + pos, undefined, {
                    ...node.attrs,
                    colwidth: null,
                });
            }
            return false;
        }
        return true;
    });
    if (!tr.docChanged) return false;
    dispatch(tr);
    return true;
}

function isTableLineAllHeader(
    table: Node,
    map: TableMap,
    headerType: NodeType,
    axis: "row" | "col",
    index = 0,
): boolean {
    const seen = new Set<number>();
    const limit = axis === "row" ? map.width : map.height;
    if (limit === 0) return false;
    for (let i = 0; i < limit; i++) {
        const slot = axis === "row"
            ? index * map.width + i
            : i * map.width + index;
        const pos = map.map[slot];
        if (seen.has(pos)) continue;
        seen.add(pos);
        if (table.nodeAt(pos)?.type !== headerType) return false;
    }
    return seen.size > 0;
}

function toggleTableFirstLineHeader(
    state: EditorState,
    dispatch: (tr: Transaction) => void,
    axis: "row" | "col",
): boolean {
    const { table_header: headerType, table_cell: cellType } =
        state.schema.nodes;
    if (!headerType || !cellType) return false;
    const rect = selectedRect(state);
    const { table, map, tableStart } = rect;
    const rowHeaderActive = isTableLineAllHeader(
        table,
        map,
        headerType,
        "row",
        0,
    );
    const colHeaderActive = isTableLineAllHeader(
        table,
        map,
        headerType,
        "col",
        0,
    );
    const turnOn = axis === "row" ? !rowHeaderActive : !colHeaderActive;

    const tr = state.tr;
    const seen = new Set<number>();
    const limit = axis === "row" ? map.width : map.height;
    for (let i = 0; i < limit; i++) {
        const r = axis === "row" ? 0 : i;
        const c = axis === "row" ? i : 0;
        const pos = map.map[r * map.width + c];
        if (seen.has(pos)) continue;
        seen.add(pos);
        const node = table.nodeAt(pos);
        if (!node) continue;
        // Preserve the opposite header axis at the top-left corner cell.
        const preserveCorner = !turnOn && r === 0 && c === 0 &&
            (axis === "row" ? colHeaderActive : rowHeaderActive);
        const targetType = turnOn || preserveCorner ? headerType : cellType;
        if (node.type !== targetType) {
            tr.setNodeMarkup(tableStart + pos, targetType, node.attrs);
        }
    }
    if (!tr.docChanged) return false;
    dispatch(tr);
    return true;
}

/** Returns metadata for the table enclosing the current selection, or `null`. */
export function getActiveTableInfo(state: EditorState): ActiveTableInfo | null {
    if (!isInTable(state)) return null;
    try {
        const rect = selectedRect(state);
        const tablePos = rect.tableStart - 1;
        const cellOffset = rect.map.positionAt(rect.top, rect.left, rect.table);
        const cellNode = rect.table.nodeAt(cellOffset);
        const align = normalizeTableAlign(cellNode?.attrs?.alignment);
        const targetCol = rect.right - 1;
        const currentColWidth = getColumnWidth(rect.table, rect.map, targetCol);
        const headerType = state.schema.nodes.table_header;

        const isHeaderRow = headerType
            ? isTableLineAllHeader(rect.table, rect.map, headerType, "row", 0)
            : false;
        const isHeaderCol = headerType
            ? isTableLineAllHeader(rect.table, rect.map, headerType, "col", 0)
            : false;

        const isResizing = Boolean(
            columnResizingPluginKey.getState(state)?.dragging,
        );
        const canDeleteRow =
            !(rect.top === 0 && rect.bottom === rect.map.height) &&
            rect.map.height > 1;
        const canDeleteCol =
            !(rect.left === 0 && rect.right === rect.map.width) &&
            rect.map.width > 1;
        const canMergeCells = mergeCells(state);
        const canSplitCell = splitCell(state);
        const canMoveRowUp = rect.top > 0 &&
            moveTableRow({
                from: rect.top,
                to: rect.top - 1,
                pos: rect.tableStart,
            })(state);
        const canMoveRowDown = rect.top < rect.map.height - 1 &&
            moveTableRow({
                from: rect.top,
                to: rect.top + 1,
                pos: rect.tableStart,
            })(state);
        const canMoveColLeft = rect.left > 0 &&
            moveTableColumn({
                from: rect.left,
                to: rect.left - 1,
                pos: rect.tableStart,
            })(state);
        const canMoveColRight = rect.left < rect.map.width - 1 &&
            moveTableColumn({
                from: rect.left,
                to: rect.left + 1,
                pos: rect.tableStart,
            })(state);
        const cellSelection = isCellSelection(state.selection);
        const canClearCells = cellSelection
            ? deleteCellSelection(state)
            : Boolean(cellNode && cellNode.textContent.length > 0);
        const effectiveWidth = currentColWidth ?? DEFAULT_STEP_COL_WIDTH;

        return {
            tablePos,
            align,
            rowIndex: rect.top,
            colIndex: rect.left,
            rowCount: rect.map.height,
            colCount: rect.map.width,
            canDeleteRow,
            canDeleteCol,
            canMergeCells,
            canSplitCell,
            canMoveRowUp,
            canMoveRowDown,
            canMoveColLeft,
            canMoveColRight,
            isHeaderRow,
            isHeaderCol,
            hasCustomColWidths: hasAnyCustomColWidth(rect.table),
            currentColWidth,
            canWidenCol: effectiveWidth < MAX_TABLE_COL_WIDTH,
            canNarrowCol: effectiveWidth > MIN_TABLE_COL_WIDTH,
            canClearCells,
            isCellSelection: cellSelection,
            isResizing,
        };
    } catch {
        return null;
    }
}

/** Executes a table editing command within the Milkdown context. */
export function executeTableCommand(ctx: Ctx, command: TableCommand): boolean {
    const view = ctx.get(editorViewCtx);
    if (view.composing || !isInTable(view.state)) return false;

    const dispatch = dispatchClosed(view.dispatch);
    const info = getActiveTableInfo(view.state);

    switch (command) {
        case "addRowBefore":
            return addRowBefore(view.state, dispatch);
        case "addRowAfter":
            return addRowAfter(view.state, dispatch);
        case "deleteRow": {
            if (!info?.canDeleteRow) return false;
            const ok = deleteRow(view.state, dispatch);
            if (ok && !isInTable(view.state)) {
                const tableNode = view.state.doc.nodeAt(info.tablePos);
                if (tableNode && tableNode.type.name === "table") {
                    try {
                        const map = TableMap.get(tableNode);
                        const row = Math.max(
                            0,
                            Math.min(map.height - 1, info.rowIndex - 1),
                        );
                        const col = Math.max(
                            0,
                            Math.min(map.width - 1, info.colIndex),
                        );
                        const cellPos = info.tablePos + 1 +
                            map.positionAt(row, col, tableNode);
                        const $t = view.state.doc.resolve(cellPos + 1);
                        view.dispatch(
                            view.state.tr.setSelection(
                                TextSelection.near($t, 1),
                            ).setMeta("addToHistory", false),
                        );
                    } catch {
                        // Keep default selection if mapping fails.
                    }
                }
            }
            return ok;
        }
        case "addColBefore":
            return addColumnBefore(view.state, dispatch);
        case "addColAfter":
            return addColumnAfter(view.state, dispatch);
        case "deleteCol": {
            if (!info?.canDeleteCol) return false;
            const ok = deleteColumn(view.state, dispatch);
            if (ok && !isInTable(view.state)) {
                const tableNode = view.state.doc.nodeAt(info.tablePos);
                if (tableNode && tableNode.type.name === "table") {
                    try {
                        const map = TableMap.get(tableNode);
                        const row = Math.max(
                            0,
                            Math.min(map.height - 1, info.rowIndex),
                        );
                        const col = Math.max(
                            0,
                            Math.min(map.width - 1, info.colIndex - 1),
                        );
                        const cellPos = info.tablePos + 1 +
                            map.positionAt(row, col, tableNode);
                        const $t = view.state.doc.resolve(cellPos + 1);
                        view.dispatch(
                            view.state.tr.setSelection(
                                TextSelection.near($t, 1),
                            ).setMeta("addToHistory", false),
                        );
                    } catch {
                        // Keep default selection if mapping fails.
                    }
                }
            }
            return ok;
        }
        case "alignLeft":
        case "alignCenter":
        case "alignRight": {
            const alignment = command === "alignLeft"
                ? "left"
                : command === "alignCenter"
                ? "center"
                : "right";
            const rect = selectedRect(view.state);
            const tr = view.state.tr;
            const seen = new Set<number>();
            const isMulti = view.state.selection instanceof CellSelection;
            const rowStart = isMulti ? rect.top : 0;
            const rowEnd = isMulti ? rect.bottom : rect.map.height;
            for (let row = rowStart; row < rowEnd; row++) {
                for (let col = rect.left; col < rect.right; col++) {
                    const cellOffset = rect.map.map[row * rect.map.width + col];
                    if (seen.has(cellOffset)) continue;
                    seen.add(cellOffset);
                    const cellNode = rect.table.nodeAt(cellOffset);
                    if (cellNode) {
                        tr.setNodeMarkup(
                            rect.tableStart + cellOffset,
                            undefined,
                            {
                                ...cellNode.attrs,
                                alignment,
                            },
                        );
                    }
                }
            }
            if (!tr.docChanged) return false;
            dispatch(tr);
            return true;
        }
        case "mergeCells":
            return mergeCells(view.state, dispatch);
        case "splitCell":
            return splitCell(view.state, dispatch);
        case "toggleHeaderRow":
            return toggleTableFirstLineHeader(view.state, dispatch, "row");
        case "toggleHeaderCol":
            return toggleTableFirstLineHeader(view.state, dispatch, "col");
        case "clearSelectedCells": {
            if (view.state.selection instanceof CellSelection) {
                return deleteCellSelection(view.state, dispatch);
            }
            const rect = selectedRect(view.state);
            const cellOffset = rect.map.positionAt(
                rect.top,
                rect.left,
                rect.table,
            );
            const cellNode = rect.table.nodeAt(cellOffset);
            const pType = view.state.schema.nodes.paragraph;
            if (!cellNode || !pType) return false;
            const from = rect.tableStart + cellOffset + 1;
            const to = from + cellNode.content.size;
            const tr = view.state.tr.replaceWith(from, to, pType.create());
            dispatch(tr);
            return true;
        }
        case "widenCol":
            return setColumnWidthDelta(
                view.state,
                dispatch,
                TABLE_COL_WIDTH_STEP,
            );
        case "narrowCol":
            return setColumnWidthDelta(
                view.state,
                dispatch,
                -TABLE_COL_WIDTH_STEP,
            );
        case "resetColWidths":
            return resetAllColumnWidths(view.state, dispatch);
        case "moveRowUp":
            if (!info?.canMoveRowUp) return false;
            return moveTableRow({
                from: info.rowIndex,
                to: info.rowIndex - 1,
                pos: info.tablePos + 1,
            })(view.state, dispatch);
        case "moveRowDown":
            if (!info?.canMoveRowDown) return false;
            return moveTableRow({
                from: info.rowIndex,
                to: info.rowIndex + 1,
                pos: info.tablePos + 1,
            })(view.state, dispatch);
        case "moveColLeft":
            if (!info?.canMoveColLeft) return false;
            return moveTableColumn({
                from: info.colIndex,
                to: info.colIndex - 1,
                pos: info.tablePos + 1,
            })(view.state, dispatch);
        case "moveColRight":
            if (!info?.canMoveColRight) return false;
            return moveTableColumn({
                from: info.colIndex,
                to: info.colIndex + 1,
                pos: info.tablePos + 1,
            })(view.state, dispatch);
        case "deleteTable":
            return deleteTable(view.state, dispatch);
        default:
            return false;
    }
}

export interface ActiveLinkInfo {
    href: string;
    title: string;
    from: number;
    to: number;
}

/**
 * Returns the full contiguous range and attributes of the link mark
 * enclosing the current selection, or `null` if not in a link.
 */
export function getActiveLinkInfo(state: EditorState): ActiveLinkInfo | null {
    const linkType = state.schema.marks.link;
    if (!linkType) return null;

    const { $from, $to } = state.selection;
    if ($from.parent !== $to.parent || !$from.parent.isTextblock) return null;

    const parent = $from.parent;
    const parentStart = $from.start();

    let targetMark: Mark | null = null;
    const caretOffset = $from.parentOffset;

    if (state.selection.empty) {
        const direct = linkType.isInSet($from.marks());
        if (direct) {
            targetMark = direct;
        } else {
            // Check text node right before or right after caret.
            let pos = 0;
            for (let i = 0; i < parent.childCount; i++) {
                const child = parent.child(i);
                const end = pos + child.nodeSize;
                if (caretOffset >= pos && caretOffset <= end) {
                    const found = linkType.isInSet(child.marks);
                    if (found) {
                        targetMark = found;
                        break;
                    }
                }
                pos = end;
            }
        }
    } else {
        let foundHref: string | null = null;
        let uniform = true;
        state.doc.nodesBetween(
            state.selection.from,
            state.selection.to,
            (node) => {
                if (!node.isText) return;
                const found = linkType.isInSet(node.marks);
                if (!found) {
                    uniform = false;
                    return false;
                }
                const href = String(found.attrs.href ?? "");
                if (foundHref === null) {
                    foundHref = href;
                    targetMark = found;
                } else if (foundHref !== href) {
                    uniform = false;
                    return false;
                }
            },
        );
        if (!uniform) targetMark = null;
    }

    if (!targetMark) return null;
    const href = String(targetMark.attrs.href ?? "");
    const title = String(targetMark.attrs.title ?? "");

    // Expand across contiguous children sharing the same link href.
    let runStart = -1;
    let runEnd = -1;
    let offset = 0;
    for (let i = 0; i < parent.childCount; i++) {
        const child = parent.child(i);
        const childStart = offset;
        const childEnd = offset + child.nodeSize;
        const m = linkType.isInSet(child.marks);
        const matches = Boolean(m && String(m.attrs.href ?? "") === href);

        if (matches) {
            if (runStart === -1) runStart = childStart;
            runEnd = childEnd;
        } else if (runStart !== -1) {
            if (caretOffset >= runStart && caretOffset <= runEnd) break;
            runStart = -1;
            runEnd = -1;
        }
        offset = childEnd;
    }

    if (runStart === -1 || runEnd <= runStart) return null;
    return {
        href,
        title,
        from: parentStart + runStart,
        to: parentStart + runEnd,
    };
}

/** Applies or updates a link mark across `[from, to]` (or inserts link text if empty). */
export function applyLinkAtRange(
    view: EditorView,
    from: number,
    to: number,
    href: string,
    title = "",
): boolean {
    const trimmed = href.trim();
    if (!trimmed) return false;
    const linkType = view.state.schema.marks.link;
    if (!linkType) return false;

    const mark = linkType.create({ href: trimmed, title });
    const tr = view.state.tr;
    if (to > from) {
        tr.removeMark(from, to, linkType);
        tr.addMark(from, to, mark);
    } else {
        tr.insert(from, view.state.schema.text(trimmed, [mark]));
    }
    closeHistory(tr);
    view.dispatch(tr.scrollIntoView());
    return true;
}

/** Removes the link mark across `[from, to]`. */
export function removeLinkAtRange(
    view: EditorView,
    from: number,
    to: number,
): boolean {
    const linkType = view.state.schema.marks.link;
    if (!linkType || to <= from) return false;
    const tr = view.state.tr.removeMark(from, to, linkType);
    closeHistory(tr);
    view.dispatch(tr);
    return true;
}
