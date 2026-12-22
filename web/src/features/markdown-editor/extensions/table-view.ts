import type { Node as ProseNode } from "@milkdown/prose/model";
import { TableMap, updateColumnsOnResize } from "@milkdown/prose/tables";
import type { EditorView, NodeView } from "@milkdown/prose/view";
import { normalizeTableColWidth } from "@shared/rich-table.ts";

import { bindHorizontalOverflowFade } from "../../../lib/horizontal-overflow-fade.ts";

function inspectTableFlags(node: ProseNode): {
    hasSpans: boolean;
    hasColWidth: boolean;
    colWidths: (number | null)[];
} {
    let hasSpans = false;
    let hasColWidth = false;
    let mapWidth = 0;
    try {
        const map = TableMap.get(node);
        mapWidth = map.width;
    } catch {
        mapWidth = node.firstChild?.childCount ?? 0;
    }
    const colWidths: (number | null)[] = Array(mapWidth).fill(null);

    try {
        const map = TableMap.get(node);
        for (let r = 0; r < map.height; r++) {
            for (let c = 0; c < map.width; c++) {
                const pos = map.map[r * map.width + c];
                const cell = node.nodeAt(pos);
                if (!cell) continue;
                const { colspan, rowspan, colwidth } = cell.attrs;
                if (colspan > 1 || rowspan > 1) hasSpans = true;
                if (Array.isArray(colwidth)) {
                    const startCol = map.colCount(pos);
                    const offset = c - startCol;
                    const w = normalizeTableColWidth(colwidth[offset]);
                    if (w !== null) {
                        hasColWidth = true;
                        if (colWidths[c] === null) colWidths[c] = w;
                    }
                }
            }
        }
    } catch {
        node.descendants((child) => {
            if (
                child.type.name === "table_cell" ||
                child.type.name === "table_header"
            ) {
                if (child.attrs.colspan > 1 || child.attrs.rowspan > 1) {
                    hasSpans = true;
                }
                if (
                    Array.isArray(child.attrs.colwidth) &&
                    child.attrs.colwidth.some((w: unknown) =>
                        normalizeTableColWidth(w) !== null
                    )
                ) {
                    hasColWidth = true;
                }
                return false;
            }
            return true;
        });
    }

    return { hasSpans, hasColWidth, colWidths };
}

/**
 * Applies either percentage widths (`page` mode) or pixel total/minWidth (`continuous` mode)
 * from `<col data-col-width>` annotations so switching modes never loses horizontal scroll.
 */
export function applyTableColumnWidthLayout(
    table: HTMLTableElement,
    mode: "continuous" | "page",
    defaultCellMinWidth = 96,
): void {
    const colgroup = Array.from(table.children).find((el) =>
        el.tagName === "COLGROUP"
    );
    const cols = colgroup
        ? Array.from(colgroup.querySelectorAll<HTMLElement>("col"))
        : [];
    if (cols.length === 0) return;

    const widths = cols.map((col) =>
        normalizeTableColWidth(col.getAttribute("data-col-width"))
    );
    if (!widths.some((w) => w !== null)) {
        table.removeAttribute("data-colwidth-mode");
        table.style.width = "";
        table.style.minWidth = "";
        cols.forEach((col) => {
            col.style.width = "";
        });
        return;
    }

    if (mode === "page") {
        const weights = widths.map((w) => w ?? defaultCellMinWidth);
        const total = weights.reduce((sum, w) => sum + w, 0);
        if (total <= 0) return;
        table.removeAttribute("data-colwidth-mode");
        table.style.width = "100%";
        table.style.minWidth = "";
        cols.forEach((col, i) => {
            col.style.width = `${((weights[i] / total) * 100).toFixed(2)}%`;
        });
        return;
    }

    let fixedAll = true;
    let totalWidth = 0;
    cols.forEach((col, i) => {
        const w = widths[i];
        if (w !== null) {
            col.style.width = `${w}px`;
            totalWidth += w;
        } else {
            fixedAll = false;
            col.style.width = "";
            totalWidth += defaultCellMinWidth;
        }
    });
    if (fixedAll) {
        table.setAttribute("data-colwidth-mode", "all");
        table.style.width = `${totalWidth}px`;
        table.style.minWidth = "";
    } else {
        table.setAttribute("data-colwidth-mode", "partial");
        table.style.width = "";
        table.style.minWidth = `max(100%, ${totalWidth}px)`;
    }
}

/**
 * Unified ProseMirror table NodeView combining horizontal scroll overflow fade,
 * persistent `<colgroup>` column resizing, and semantic span/width markers.
 */
export class DocumentTableView implements NodeView {
    readonly dom: HTMLElement;
    readonly contentDOM: HTMLElement;
    readonly table: HTMLTableElement;
    readonly colgroup: HTMLTableColElement;
    readonly resizeBadge: HTMLSpanElement;
    private readonly scrollEl: HTMLElement;
    private readonly defaultCellMinWidth: number;
    private readonly cleanupOverflow: () => void;
    private node: ProseNode;

    constructor(
        node: ProseNode,
        defaultCellMinWidth: number,
        view: EditorView,
    ) {
        const doc = view.dom.ownerDocument;
        this.node = node;
        this.defaultCellMinWidth = defaultCellMinWidth;

        this.dom = doc.createElement("div");
        this.dom.className = "document-table-wrap";

        this.scrollEl = doc.createElement("div");
        this.scrollEl.className = "document-table-scroll";

        this.table = doc.createElement("table");
        this.table.className = "document-table";

        // colgroup MUST be table.firstChild for prosemirror-tables displayColumnWidth().
        this.colgroup = doc.createElement("colgroup");
        const tbody = doc.createElement("tbody");
        this.table.append(this.colgroup, tbody);
        this.scrollEl.appendChild(this.table);

        this.resizeBadge = doc.createElement("span");
        this.resizeBadge.className = "document-table-resize-badge";
        this.resizeBadge.setAttribute("aria-hidden", "true");
        this.resizeBadge.setAttribute("data-editor-chrome", "true");
        this.resizeBadge.hidden = true;

        this.dom.append(this.scrollEl, this.resizeBadge);

        this.contentDOM = tbody;
        this.syncColumns(node);
        this.cleanupOverflow = bindHorizontalOverflowFade(
            this.dom,
            this.scrollEl,
        );
    }

    private syncColumns(node: ProseNode): void {
        updateColumnsOnResize(
            node,
            this.colgroup,
            this.table,
            this.defaultCellMinWidth,
        );
        const { hasSpans, hasColWidth, colWidths } = inspectTableFlags(node);

        if (hasSpans) {
            this.table.setAttribute("data-has-spans", "true");
        } else {
            this.table.removeAttribute("data-has-spans");
        }

        if (hasColWidth) {
            this.table.setAttribute("data-has-colwidth", "true");
        } else {
            this.table.removeAttribute("data-has-colwidth");
            // Keep unresized tables full-width instead of shrinking to minWidth.
            this.table.style.width = "";
            this.table.style.minWidth = "";
        }

        const cols = this.colgroup.children;
        for (let i = 0; i < cols.length; i++) {
            const colEl = cols[i] as HTMLElement;
            const width = colWidths[i] ?? null;
            if (width !== null) {
                colEl.setAttribute("data-col-width", String(width));
            } else {
                colEl.removeAttribute("data-col-width");
            }
        }
        const inPageMode = Boolean(
            this.dom.closest?.('.pagination-viewport[data-mode="page"]'),
        );
        applyTableColumnWidthLayout(
            this.table,
            inPageMode ? "page" : "continuous",
            this.defaultCellMinWidth,
        );
    }

    update(node: ProseNode): boolean {
        if (node.type !== this.node.type) return false;
        this.node = node;
        this.syncColumns(node);
        if (typeof requestAnimationFrame === "function") {
            requestAnimationFrame(() => {
                this.scrollEl.dispatchEvent(new Event("scroll"));
            });
        }
        return true;
    }

    ignoreMutation(mutation: { target: Node; type: string }): boolean {
        if (
            (mutation.target === this.dom ||
                mutation.target === this.scrollEl ||
                mutation.target === this.table) &&
            mutation.type === "attributes"
        ) {
            return true;
        }
        if (
            this.colgroup.contains(mutation.target) ||
            this.resizeBadge.contains(mutation.target)
        ) {
            return true;
        }
        return false;
    }

    destroy(): void {
        this.cleanupOverflow();
    }
}
