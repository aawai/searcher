import type { MilkdownPlugin } from "@milkdown/ctx";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import {
    Decoration,
    DecorationSet,
    type EditorView,
} from "@milkdown/prose/view";
import type { Node as ProseNode } from "@milkdown/prose/model";
import { TableMap } from "@milkdown/prose/tables";
import { $prose } from "@milkdown/utils";
import { applyTableColumnWidthLayout } from "../markdown-editor/extensions/table-view.ts";

import type { MarkdownEditorHandle } from "../markdown-editor/types.ts";
import {
    type PaperMetrics,
    paperMetrics,
    type UpdateDocumentSettingsInput,
} from "./paper.ts";

if (typeof Deno === "undefined") {
    void import("./document-pagination.css");
}

export const PAGE_TYPING_DEBOUNCE_MS = 120;

export type PaginationMode = "continuous" | "page";

export interface PaginationSnapshot {
    readonly mode: PaginationMode;
    readonly pages: number;
    readonly metrics: PaperMetrics;
    readonly measurements: number;
    readonly durationMs?: number;
}

export interface DocumentPaginationOptions {
    readonly paper: UpdateDocumentSettingsInput;
    readonly onLayout?: (snapshot: PaginationSnapshot) => void;
    readonly initialMode?: PaginationMode;
    readonly scrollViewport?: HTMLElement;
}

export interface DocumentPaginationRebindOptions {
    readonly viewport: HTMLElement;
    readonly scrollViewport?: HTMLElement;
    readonly paper?: UpdateDocumentSettingsInput;
    readonly mode?: PaginationMode;
    readonly onLayout?: (snapshot: PaginationSnapshot) => void;
}

export interface DocumentPagination {
    readonly plugin: MilkdownPlugin;
    attach(editor: MarkdownEditorHandle): void;
    setMode(mode: PaginationMode): void;
    setPaper(paper: UpdateDocumentSettingsInput): void;
    flush(): void;
    detachViewport(): void;
    rebind(options: DocumentPaginationRebindOptions): void;
    destroy(): void;
    getSnapshot(): PaginationSnapshot;
    readonly mode: PaginationMode;
}

type FlowEventKind =
    | "line"
    | "block"
    | "empty"
    | "manual"
    | "table-row"
    | "image";

interface FlowEvent {
    readonly kind: FlowEventKind;
    readonly pos: number;
    readonly top: number;
    readonly height: number;
    readonly nodeSize?: number;
    readonly columns?: number;
}

interface TableCellFlow {
    readonly height: number;
    readonly events: FlowEvent[];
}

interface TableRowFlow {
    readonly kind: "table-row-flow";
    readonly pos: number;
    readonly top: number;
    readonly cells: TableCellFlow[];
}

type LayoutItem = FlowEvent | TableRowFlow;

interface ActiveWidget {
    readonly kind: "line" | "table-row";
    readonly height: number;
    readonly columns: number;
}

interface SelectionAnchor {
    readonly position: number;
    readonly top: number;
}

interface StyleValue {
    readonly value: string;
    readonly priority: string;
}

const asHTMLElement = (node: Node | null): HTMLElement | null =>
    node && node.nodeType === 1 ? node as HTMLElement : null;

const paperKey = (paper: UpdateDocumentSettingsInput): string =>
    `${paper.paperSize}:${paper.orientation}:${paper.marginTopMm}:${paper.marginRightMm}:${paper.marginBottomMm}:${paper.marginLeftMm}`;

function captureVisibleSelection(
    view: EditorView,
    scrollContainer: HTMLElement,
): SelectionAnchor | null {
    try {
        const position = view.state.selection.from;
        const coords = view.coordsAtPos(position);
        const rect = scrollContainer.getBoundingClientRect();
        if (coords.bottom < rect.top || coords.top > rect.bottom) return null;
        return { position, top: coords.top };
    } catch {
        return null;
    }
}

function restoreVisibleSelection(
    view: EditorView,
    scrollContainer: HTMLElement,
    anchor: SelectionAnchor | null,
    scale: number,
): void {
    if (!anchor) return;
    try {
        const position = Math.min(anchor.position, view.state.doc.content.size);
        scrollContainer.scrollTop +=
            (view.coordsAtPos(position).top - anchor.top) / scale;
    } catch {
        // Headless DOMs may not expose selection coordinates.
    }
}

export interface TableRowGroup {
    readonly startRow: number;
    readonly endRow: number;
}

/** Groups table rows linked by `rowspan > 1` and keeps an initial header row with the first data group. */
export function computeTableRowGroups(
    tableNode: ProseNode,
): { columns: number; groups: TableRowGroup[] } {
    try {
        const map = TableMap.get(tableNode);
        if (map.height === 0) return { columns: map.width || 1, groups: [] };

        const maxEndByRow = Array.from({ length: map.height }, (_, r) => r);
        const seen = new Set<number>();
        for (let r = 0; r < map.height; r++) {
            for (let c = 0; c < map.width; c++) {
                const pos = map.map[r * map.width + c];
                if (seen.has(pos)) continue;
                seen.add(pos);
                const cell = tableNode.nodeAt(pos);
                if (!cell) continue;
                const rowspan = Math.max(1, Number(cell.attrs.rowspan) || 1);
                const endRow = Math.min(map.height - 1, r + rowspan - 1);
                if (endRow > maxEndByRow[r]) maxEndByRow[r] = endRow;
            }
        }

        const groups: TableRowGroup[] = [];
        let start = 0;
        while (start < map.height) {
            let end = maxEndByRow[start];
            let cursor = start + 1;
            while (cursor <= end) {
                if (maxEndByRow[cursor] > end) end = maxEndByRow[cursor];
                cursor++;
            }
            groups.push({ startRow: start, endRow: end });
            start = end + 1;
        }

        // Prevent a lone header row from staying orphaned at the bottom of a page.
        if (
            groups.length > 1 && groups[0].startRow === 0 &&
            groups[0].endRow === 0
        ) {
            const firstRow = tableNode.firstChild;
            let allHeader = Boolean(firstRow && firstRow.childCount > 0);
            firstRow?.forEach((cell) => {
                if (cell.type.name !== "table_header") allHeader = false;
            });
            if (allHeader) {
                groups[0] = { startRow: 0, endRow: groups[1].endRow };
                groups.splice(1, 1);
            }
        }

        return { columns: map.width || 1, groups };
    } catch {
        const count = tableNode.childCount;
        const groups = Array.from({ length: count }, (_, i) => ({
            startRow: i,
            endRow: i,
        }));
        return {
            columns: tableNode.firstChild?.childCount || 1,
            groups,
        };
    }
}

/** Applies percentage widths in page mode and restores pixel widths in continuous mode. */
function syncPageTableColumnWidths(
    root: HTMLElement,
    mode: PaginationMode,
): void {
    root.querySelectorAll<HTMLTableElement>('table[data-has-colwidth="true"]')
        .forEach((table) => applyTableColumnWidthLayout(table, mode));
}

function createGapWidget(
    document: Document,
    height: number,
    scale: number,
    kind: ActiveWidget["kind"],
    columns: number,
): HTMLElement {
    const cssHeight = `${height / scale}px`;
    const isRow = kind === "table-row";
    const el = document.createElement(isRow ? "tr" : "span");
    el.className = isRow
        ? "pagination-gap pagination-gap-row"
        : "pagination-gap";
    el.setAttribute("aria-hidden", "true");
    el.setAttribute("contenteditable", "false");
    if (isRow) {
        const cell = document.createElement("td");
        cell.colSpan = Math.max(1, columns);
        cell.style.height = cssHeight;
        el.append(cell);
    } else {
        el.style.height = cssHeight;
    }
    return el;
}

/**
 * Creates the single layout owner for the shared editable ProseMirror view.
 * Pagination is represented by ephemeral decorations in ordinary vertical flow.
 */
export function createDocumentPagination(
    root: HTMLElement,
    initialViewport: HTMLElement,
    options: DocumentPaginationOptions,
): DocumentPagination {
    let mode: PaginationMode = options.initialMode ?? "continuous";
    let currentPaper: UpdateDocumentSettingsInput = options.paper;
    let viewport = initialViewport;
    let onLayout = options.onLayout;

    const document = viewport.ownerDocument;
    const window = document.defaultView;
    let hasOuterScrollViewport = Boolean(options.scrollViewport);
    let scrollContainer = options.scrollViewport ?? viewport;
    let widthContainer = options.scrollViewport ?? viewport.parentElement ??
        viewport;
    const decorationKey = new PluginKey<DecorationSet>(
        "documentPaginationLayout",
    );

    const resolveGap = (): number => {
        if (mode !== "page") return 0;
        try {
            const parsed = Number.parseFloat(
                window?.getComputedStyle(viewport)
                    .getPropertyValue("--space-document-page-gap") ?? "",
            );
            return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
        } catch {
            return 0;
        }
    };

    let currentMetrics = paperMetrics(currentPaper, resolveGap());
    let editorHandle: MarkdownEditorHandle | null = null;
    let isComposing = false;
    let pendingPaper: UpdateDocumentSettingsInput | null = null;
    let pendingMode: PaginationMode | null = null;
    let hasPendingReflow = false;
    let rafId: number | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelScheduledFrame: ((id: number) => void) | null = null;
    let destroyed = false;
    let viewportBound = true;
    let resizeObserver: ResizeObserver | null = null;
    let pageScale = 1;
    let activeAppliedMode: PaginationMode | null = null;
    let layoutDoc: unknown = null;
    let layoutGeometry: string | null = null;
    let layoutStackHeight: number | null = null;
    let layoutPaperKey: string | null = null;

    const originalAttributes = new Map<
        HTMLElement,
        Map<string, string | null>
    >();
    const originalStyles = new Map<HTMLElement, Map<string, StyleValue>>();
    const rootHadPaginationClass = root.classList.contains("pagination-root");
    let viewportHadPaginationClass = viewport.classList.contains(
        "pagination-viewport",
    );

    const clearScheduledReflow = (): void => {
        if (debounceTimer !== null) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        if (rafId !== null) {
            cancelScheduledFrame?.(rafId);
            rafId = null;
            cancelScheduledFrame = null;
        }
    };

    const isComposingNow = () =>
        isComposing || Boolean(editorHandle?.view.composing);

    const getOrCreateMap = <V>(
        outer: Map<HTMLElement, Map<string, V>>,
        element: HTMLElement,
    ) => {
        let map = outer.get(element);
        if (!map) {
            map = new Map();
            outer.set(element, map);
        }
        return map;
    };

    function setOwnedAttribute(
        element: HTMLElement,
        name: string,
        value: string,
    ): void {
        const attributes = getOrCreateMap(originalAttributes, element);
        if (!attributes.has(name)) {
            attributes.set(name, element.getAttribute(name));
        }
        if (element.getAttribute(name) !== value) {
            element.setAttribute(name, value);
        }
    }

    function recordOriginalStyle(element: HTMLElement, property: string): void {
        const styles = getOrCreateMap(originalStyles, element);
        if (!styles.has(property)) {
            styles.set(property, {
                value: element.style.getPropertyValue(property),
                priority: element.style.getPropertyPriority(property),
            });
        }
    }

    function setOwnedStyle(
        element: HTMLElement,
        property: string,
        value: string,
    ): void {
        recordOriginalStyle(element, property);
        element.style.setProperty(property, value);
    }

    function clearOwnedStyle(element: HTMLElement, property: string): void {
        recordOriginalStyle(element, property);
        element.style.removeProperty(property);
    }

    function restoreOwnedForElement(element: HTMLElement): void {
        const attributes = originalAttributes.get(element);
        if (attributes) {
            for (const [name, value] of attributes) {
                if (value === null) element.removeAttribute(name);
                else element.setAttribute(name, value);
            }
            originalAttributes.delete(element);
        }
        const styles = originalStyles.get(element);
        if (styles) {
            for (const [property, { value, priority }] of styles) {
                if (value) element.style.setProperty(property, value, priority);
                else element.style.removeProperty(property);
            }
            originalStyles.delete(element);
        }
    }

    function restoreOwnedAttributesAndStyles(): void {
        for (const element of Array.from(originalAttributes.keys())) {
            restoreOwnedForElement(element);
        }
        for (const element of Array.from(originalStyles.keys())) {
            restoreOwnedForElement(element);
        }
    }

    let latestSnapshot: PaginationSnapshot = {
        mode,
        pages: 1,
        metrics: currentMetrics,
        measurements: 0,
        durationMs: 0,
    };

    function applyGeometry(m: PaperMetrics): void {
        const vars: [string, number][] = [
            ["--page-width", m.width],
            ["--page-height", m.height],
            ["--page-content-width", m.contentWidth],
            ["--page-content-height", m.contentHeight],
            ["--page-margin-top", m.top],
            ["--page-margin-left", m.left],
            ["--page-margin-right", m.right],
            ["--page-margin-bottom", m.bottom],
            ["--page-gap", m.gap],
            ["--page-pitch", m.pitch],
        ];
        for (const [property, px] of vars) {
            setOwnedStyle(root, property, `${px}px`);
            setOwnedStyle(viewport, property, `${px}px`);
        }
    }

    function applyModeAttributes(targetMode: PaginationMode): void {
        for (const el of [root, viewport]) {
            setOwnedAttribute(el, "data-mode", targetMode);
            setOwnedAttribute(el, "data-pagination-mode", targetMode);
        }
        root.classList.add("pagination-root");
        setOwnedAttribute(
            viewport,
            "data-scroll-owner",
            hasOuterScrollViewport ? "outer" : "viewport",
        );
        viewport.classList.add("pagination-viewport");
    }

    const makeHiddenDiv = (className: string): HTMLDivElement => {
        const div = document.createElement("div");
        div.className = className;
        div.setAttribute("aria-hidden", "true");
        div.style.pointerEvents = "none";
        return div;
    };

    function setPaperSheets(pages: number, targetMode: PaginationMode): void {
        let sheetsContainer = viewport.querySelector<HTMLElement>(
            ".pagination-sheets",
        );
        if (!sheetsContainer) {
            sheetsContainer = makeHiddenDiv(
                "pagination-sheets pagination-canvas-layer",
            );
            if (root.parentElement === viewport) {
                viewport.insertBefore(sheetsContainer, root);
            } else {
                viewport.insertBefore(sheetsContainer, viewport.firstChild);
            }
        }
        if (targetMode === "continuous") {
            sheetsContainer.style.display = "none";
            layoutStackHeight = null;
            clearOwnedStyle(viewport, "height");
            return;
        }
        sheetsContainer.style.display = "block";
        while (sheetsContainer.children.length < pages) {
            sheetsContainer.appendChild(
                makeHiddenDiv("pagination-sheet pagination-paper-bg"),
            );
        }
        while (sheetsContainer.children.length > pages) {
            sheetsContainer.removeChild(sheetsContainer.lastChild!);
        }
        for (let index = 0; index < pages; index++) {
            const sheet = sheetsContainer.children[index] as HTMLElement;
            const pageNumber = `${index + 1}`;
            sheet.setAttribute("data-pagination-page", pageNumber);
            sheet.setAttribute("data-page-index", pageNumber);
            sheet.style.top = `${index * currentMetrics.pitch}px`;
        }
        layoutStackHeight = Math.max(1, pages) * currentMetrics.pitch -
            currentMetrics.gap;
        setOwnedStyle(viewport, "height", `${layoutStackHeight}px`);
    }

    function isPageGapAtClientY(clientY: number): boolean {
        if (mode !== "page" || pageScale <= 0 || currentMetrics.pitch <= 0) {
            return false;
        }
        const scrollOffset = scrollContainer === viewport
            ? viewport.scrollTop
            : 0;
        const relativeY = (clientY - viewport.getBoundingClientRect().top) /
                pageScale + scrollOffset;
        return relativeY >= 0 &&
            relativeY % currentMetrics.pitch >= currentMetrics.height;
    }

    function activeWidgets(view: EditorView): Map<number, ActiveWidget> {
        const set = decorationKey.getState(view.state);
        const active = new Map<number, ActiveWidget>();
        for (const decoration of set?.find() ?? []) {
            const key = decoration.spec.key;
            if (typeof key !== "string") continue;
            const [kind, heightRaw, columnsRaw] = key.split(":");
            if (kind !== "line" && kind !== "table-row") continue;
            const height = Number(heightRaw);
            const columns = Number(columnsRaw);
            if (!Number.isFinite(height) || height <= 0) continue;
            active.set(decoration.from, {
                kind,
                height,
                columns: Number.isFinite(columns) ? columns : 1,
            });
        }
        return active;
    }

    function collectEvents(
        view: EditorView,
    ): { events: LayoutItem[]; measurements: number } {
        const events: LayoutItem[] = [];
        let measurements = 0;
        const pmDocument = view.state.doc;
        const maxBlockHeight = currentMetrics.contentHeight * pageScale + 0.5;

        const measureNode = (pos: number) => {
            const el = asHTMLElement(view.nodeDOM(pos));
            if (!el) return null;
            measurements++;
            return { el, rect: el.getBoundingClientRect() };
        };

        const appendTextLines = (element: HTMLElement): FlowEvent[] => {
            const lineEvents = new Map<number, FlowEvent>();
            const inlineEvents: FlowEvent[] = [];
            const walker = document.createTreeWalker(
                element,
                (window?.NodeFilter.SHOW_TEXT ?? 4) |
                    (window?.NodeFilter.SHOW_ELEMENT ?? 1),
            );
            while (walker.nextNode()) {
                const inline = asHTMLElement(walker.currentNode);
                if (inline) {
                    const isImage = inline.tagName === "IMG" &&
                        inline.hasAttribute("src");
                    if (isImage || inline.tagName === "BR") {
                        const rect = inline.getBoundingClientRect();
                        measurements++;
                        if (rect.height > 0) {
                            inlineEvents.push({
                                kind: isImage ? "image" : "line",
                                pos: view.posAtDOM(inline, 0),
                                top: rect.top,
                                height: rect.height,
                            });
                        }
                    }
                    continue;
                }
                const textNode = walker.currentNode as Text;
                const range = document.createRange();
                range.selectNodeContents(textNode);
                const fragments = range.getClientRects();
                measurements++;
                for (let i = 0; i < fragments.length; i++) {
                    const fragment = fragments[i];
                    if (fragment.width <= 0 || fragment.height <= 0) continue;
                    let low = 0;
                    let high = Math.max(0, textNode.length - 1);
                    const character = document.createRange();
                    while (low < high) {
                        const middle = Math.floor((low + high) / 2);
                        character.setStart(textNode, middle);
                        character.setEnd(textNode, middle + 1);
                        measurements++;
                        if (
                            character.getBoundingClientRect().top <
                                fragment.top - 0.5
                        ) low = middle + 1;
                        else high = middle;
                    }
                    const lineKey = Math.round(fragment.top * 2);
                    if (!lineEvents.has(lineKey)) {
                        lineEvents.set(lineKey, {
                            kind: "line",
                            pos: view.posAtDOM(textNode, low),
                            top: fragment.top,
                            height: fragment.height,
                        });
                    }
                }
            }
            return [...lineEvents.values(), ...inlineEvents];
        };

        const collectTextBlock = (
            node: typeof pmDocument,
            pos: number,
        ): FlowEvent[] => {
            const measured = measureNode(pos);
            if (!measured) return [];
            if (measured.rect.height > maxBlockHeight) {
                const inlineFlow = appendTextLines(measured.el);
                if (inlineFlow.length > 0) return inlineFlow;
            }
            return [{
                kind: node.textContent.length === 0 ? "empty" : "block",
                pos,
                top: measured.rect.top,
                height: measured.rect.height,
            }];
        };

        const pushMeasured = (
            target: LayoutItem[],
            kind: FlowEventKind,
            pos: number,
            extra?: Pick<FlowEvent, "nodeSize" | "columns">,
        ): void => {
            const measured = measureNode(pos);
            if (measured) {
                target.push({
                    kind,
                    pos,
                    top: measured.rect.top,
                    height: measured.rect.height,
                    ...extra,
                });
            }
        };

        pmDocument.descendants((node, pos) => {
            if (node.type.name === "pagebreak") {
                pushMeasured(events, "manual", pos, {
                    nodeSize: node.nodeSize,
                });
                return false;
            }

            if (node.type.name === "table") {
                const { columns, groups } = computeTableRowGroups(node);
                const rowPositions: number[] = [];
                let offset = 1;
                node.forEach((row) => {
                    rowPositions.push(pos + offset);
                    offset += row.nodeSize;
                });

                const pushRowFlow = (rowNode: ProseNode, rowPos: number) => {
                    const measured = measureNode(rowPos);
                    if (!measured) return;
                    const { rect } = measured;
                    const cells: TableCellFlow[] = [];
                    rowNode.forEach((cellNode, cellOffset) => {
                        const cellPos = rowPos + 1 + cellOffset;
                        const cellMeasured = measureNode(cellPos);
                        if (!cellMeasured) return;
                        const cellEvents: FlowEvent[] = [];
                        cellNode.descendants((child, childOffset) => {
                            const childPos = cellPos + 1 + childOffset;
                            if (child.isTextblock) {
                                cellEvents.push(
                                    ...collectTextBlock(child, childPos),
                                );
                                return false;
                            }
                            if (child.isLeaf && child.isBlock) {
                                pushMeasured(
                                    cellEvents,
                                    child.type.name === "pagebreak"
                                        ? "manual"
                                        : "block",
                                    childPos,
                                    { nodeSize: child.nodeSize },
                                );
                                return false;
                            }
                            return true;
                        });
                        cellEvents.sort((a, b) =>
                            a.pos - b.pos || a.top - b.top
                        );
                        cells.push({
                            height: cellMeasured.rect.height,
                            events: cellEvents,
                        });
                    });
                    events.push({
                        kind: "table-row-flow",
                        pos: rowPos,
                        top: rect.top,
                        cells,
                    });
                };

                groups.forEach((group, groupIdx) => {
                    const firstRowPos = rowPositions[group.startRow];
                    const lastRowPos = rowPositions[group.endRow];
                    const firstMeasured = measureNode(firstRowPos);
                    const lastMeasured = measureNode(lastRowPos);
                    if (!firstMeasured || !lastMeasured) return;
                    const groupTop = firstMeasured.rect.top;
                    const groupBottom = lastMeasured.rect.top +
                        lastMeasured.rect.height;
                    const groupHeight = Math.max(
                        firstMeasured.rect.height,
                        groupBottom - groupTop,
                    );

                    if (groupHeight <= maxBlockHeight) {
                        if (groupIdx === 0) {
                            // Push the entire table before inserting an inside gap to avoid orphaned top borders.
                            events.push({
                                kind: "block",
                                pos,
                                top: groupTop,
                                height: groupHeight,
                            });
                        } else {
                            events.push({
                                kind: "table-row",
                                pos: firstRowPos,
                                top: groupTop,
                                height: groupHeight,
                                columns,
                            });
                        }
                        return;
                    }

                    // Oversized group: fall back to row-level flow without forcing a gap before row 0.
                    for (let r = group.startRow; r <= group.endRow; r++) {
                        const rPos = rowPositions[r];
                        const rNode = node.child(r);
                        const rMeasured = measureNode(rPos);
                        if (!rMeasured) continue;
                        if (rMeasured.rect.height > maxBlockHeight) {
                            pushRowFlow(rNode, rPos);
                        } else if (r === 0) {
                            events.push({
                                kind: "block",
                                pos,
                                top: rMeasured.rect.top,
                                height: rMeasured.rect.height,
                            });
                        } else {
                            events.push({
                                kind: "table-row",
                                pos: rPos,
                                top: rMeasured.rect.top,
                                height: rMeasured.rect.height,
                                columns,
                            });
                        }
                    }
                });
                return false;
            }

            if (node.type.name === "image") {
                pushMeasured(events, "image", pos);
                return false;
            }

            if (node.isTextblock) {
                const element = asHTMLElement(view.nodeDOM(pos));
                if (!element || element.closest("table")) return false;
                events.push(...collectTextBlock(node, pos));
                return false;
            }

            if (node.isLeaf && node.isBlock) {
                pushMeasured(events, "block", pos);
                return false;
            }

            return true;
        });

        events.sort((a, b) => a.pos - b.pos || a.top - b.top);
        return { events, measurements };
    }

    function clearLayoutDecorations(view: EditorView): void {
        const decorations = decorationKey.getState(view.state);
        if (!decorations || decorations.find().length === 0) return;
        view.dispatch(
            view.state.tr
                .setMeta(decorationKey, [])
                .setMeta("addToHistory", false),
        );
    }

    function applyContinuousMode(): void {
        if (destroyed || !editorHandle) return;
        const view = editorHandle.view;
        if (activeAppliedMode !== "continuous") {
            syncPageTableColumnWidths(view.dom, "continuous");
        }
        clearLayoutDecorations(view);
        setOwnedAttribute(viewport, "data-decoration-signature", "");
        applyModeAttributes("continuous");
        clearOwnedStyle(viewport, "zoom");
        clearOwnedStyle(viewport, "width");
        setPaperSheets(1, "continuous");
        setOwnedAttribute(view.dom, "aria-label", "文档正文");
        setOwnedAttribute(view.dom, "role", "textbox");
        setOwnedAttribute(viewport, "data-page-count", "1");
        setOwnedAttribute(viewport, "data-duration-ms", "0.00");
        hasPendingReflow = false;
        pageScale = 1;
        layoutGeometry = null;
        layoutDoc = view.state.doc;
        layoutPaperKey = null;
        activeAppliedMode = "continuous";
        latestSnapshot = {
            mode: "continuous",
            pages: 1,
            metrics: currentMetrics,
            measurements: 0,
            durationMs: 0,
        };
        onLayout?.(latestSnapshot);
    }

    function performReflow(): void {
        if (destroyed || !editorHandle || !viewportBound) return;
        if (mode !== "page") {
            applyContinuousMode();
            return;
        }
        const view = editorHandle.view;
        syncPageTableColumnWidths(view.dom, mode);
        if (isComposing || view.composing) {
            hasPendingReflow = true;
            return;
        }

        const startedAt = window?.performance.now() ?? Date.now();
        const selectionAnchor = captureVisibleSelection(view, scrollContainer);
        const previousPageScale = pageScale;
        currentMetrics = paperMetrics(currentPaper, resolveGap());

        const outerStyle = window?.getComputedStyle(widthContainer);
        const paddingLeft = Number.parseFloat(outerStyle?.paddingLeft ?? "0") ||
            0;
        const paddingRight =
            Number.parseFloat(outerStyle?.paddingRight ?? "0") || 0;
        const availableWidth = Math.max(
            1,
            widthContainer.clientWidth - paddingLeft - paddingRight,
        );
        pageScale = mode === "page"
            ? Math.min(1, availableWidth / currentMetrics.width)
            : 1;

        const targetGeometry = [
            mode,
            currentMetrics.width,
            currentMetrics.height,
            currentMetrics.top,
            currentMetrics.right,
            currentMetrics.bottom,
            currentMetrics.left,
            currentMetrics.gap,
            pageScale,
        ].join(":");
        const nextPaperKey = paperKey(currentPaper);
        const layoutChanged = layoutGeometry !== targetGeometry ||
            layoutDoc !== view.state.doc ||
            layoutPaperKey !== nextPaperKey;
        layoutGeometry = targetGeometry;
        layoutDoc = view.state.doc;

        if (layoutChanged) {
            clearLayoutDecorations(view);
            setOwnedAttribute(viewport, "data-decoration-signature", "");
        }
        if (
            mode === "page" && layoutChanged && layoutStackHeight !== null &&
            pageScale > 0
        ) {
            setOwnedStyle(
                viewport,
                "height",
                `${layoutStackHeight * previousPageScale / pageScale}px`,
            );
        }

        applyModeAttributes(mode);
        applyGeometry(currentMetrics);
        if (mode === "page") {
            setOwnedStyle(viewport, "zoom", `${pageScale}`);
            setOwnedStyle(viewport, "width", `${availableWidth / pageScale}px`);
        } else {
            clearOwnedStyle(viewport, "zoom");
            clearOwnedStyle(viewport, "width");
        }
        hasPendingReflow = false;

        let measurements = 0;
        let pages = 1;
        let signatureChanged = false;

        if (mode === "page") {
            const viewportRect = viewport.getBoundingClientRect();
            const current = activeWidgets(view);
            const collected = collectEvents(view);
            measurements = collected.measurements;

            const decorations: Decoration[] = [];
            const signature: string[] = [];
            const decoratedPositions = new Set<number>();
            let addedOffset = 0;
            const pitch = currentMetrics.pitch * pageScale;
            const pageTopMargin = currentMetrics.top * pageScale;
            const pageBottom = (currentMetrics.height - currentMetrics.bottom) *
                pageScale;
            const ownScrollOffset = scrollContainer === viewport
                ? viewport.scrollTop * pageScale
                : 0;

            const placeFlowEvent = (
                event: FlowEvent,
                flowOffset: number,
                applyDelta: (delta: number) => void,
            ): void => {
                const relativeTop = event.top - viewportRect.top +
                    ownScrollOffset + flowOffset;
                const pageIndex = Math.max(
                    0,
                    Math.floor((relativeTop - pageTopMargin) / pitch),
                );
                const contentBottom = pageIndex * pitch + pageBottom;
                const nextContentTop = (pageIndex + 1) * pitch + pageTopMargin;
                pages = Math.max(pages, pageIndex + 1);

                if (event.kind === "manual") {
                    const targetHeight = Math.max(
                        0,
                        nextContentTop - relativeTop,
                    );
                    const cssHeight = targetHeight / pageScale;
                    decorations.push(
                        Decoration.node(
                            event.pos,
                            event.pos + (event.nodeSize ?? 1),
                            {
                                style:
                                    `display:block;box-sizing:border-box;width:100%;height:${cssHeight}px;min-height:${cssHeight}px;max-height:${cssHeight}px;margin:0;padding:0;border:0;overflow:hidden;visibility:hidden;pointer-events:none;`,
                            },
                        ),
                    );
                    signature.push(
                        `manual:${event.pos}:${cssHeight.toFixed(2)}`,
                    );
                    applyDelta(targetHeight - event.height);
                    pages = Math.max(pages, pageIndex + 2);
                    return;
                }

                const kind: ActiveWidget["kind"] = event.kind === "table-row"
                    ? "table-row"
                    : "line";
                const columns = event.kind === "table-row"
                    ? event.columns ?? 1
                    : 1;
                const existing = current.get(event.pos);
                const needsGap = relativeTop + event.height >
                    contentBottom + 0.5;
                if (
                    !decoratedPositions.has(event.pos) && (existing || needsGap)
                ) {
                    // DOM positions include existing gaps; add only new height.
                    const targetHeight = existing && !needsGap
                        ? existing.height
                        : (existing?.height ?? 0) +
                            Math.max(0, nextContentTop - relativeTop);
                    if (targetHeight > 0.5) {
                        const activeKind = existing?.kind ?? kind;
                        const activeColumns = activeKind === "table-row"
                            ? existing?.columns ?? columns
                            : 1;
                        const key = `${activeKind}:${
                            targetHeight.toFixed(2)
                        }:${activeColumns}`;
                        decorations.push(
                            Decoration.widget(
                                event.pos,
                                () =>
                                    createGapWidget(
                                        document,
                                        targetHeight,
                                        pageScale,
                                        activeKind,
                                        activeColumns,
                                    ),
                                { side: -1, key, ignoreSelection: true },
                            ),
                        );
                        decoratedPositions.add(event.pos);
                        signature.push(`${event.pos}:${key}`);
                        applyDelta(targetHeight - (existing?.height ?? 0));
                    }
                }
                if (needsGap) pages = Math.max(pages, pageIndex + 2);
            };

            for (const item of collected.events) {
                if (item.kind !== "table-row-flow") {
                    placeFlowEvent(item, addedOffset, (d) => {
                        addedOffset += d;
                    });
                    continue;
                }
                const existingRowGap = current.get(item.pos);
                if (existingRowGap?.kind === "table-row") {
                    addedOffset -= existingRowGap.height;
                }
                // Cells flow independently; later rows advance by max height delta.
                let currentCellHeight = 0;
                let nextCellHeight = 0;
                for (const cell of item.cells) {
                    currentCellHeight = Math.max(
                        currentCellHeight,
                        cell.height,
                    );
                    let cellOffset = 0;
                    for (const event of cell.events) {
                        placeFlowEvent(
                            event,
                            addedOffset + cellOffset,
                            (d) => {
                                cellOffset += d;
                            },
                        );
                    }
                    nextCellHeight = Math.max(
                        nextCellHeight,
                        cell.height + cellOffset,
                    );
                }
                addedOffset += nextCellHeight - currentCellHeight;
            }

            const nextSignature = signature.join("|");
            const prevSignature =
                viewport.getAttribute("data-decoration-signature") ?? "";
            signatureChanged = nextSignature !== prevSignature;
            if (signatureChanged) {
                view.dispatch(
                    view.state.tr
                        .setMeta(decorationKey, decorations)
                        .setMeta("addToHistory", false),
                );
                setOwnedAttribute(
                    viewport,
                    "data-decoration-signature",
                    nextSignature,
                );
            }
        }

        setPaperSheets(pages, mode);
        layoutPaperKey = nextPaperKey;
        activeAppliedMode = "page";
        setOwnedAttribute(
            view.dom,
            "aria-label",
            mode === "page" ? "分页正文" : "文档正文",
        );
        setOwnedAttribute(view.dom, "role", "textbox");

        const durationMs = (window?.performance.now() ?? Date.now()) -
            startedAt;
        setOwnedAttribute(viewport, "data-page-count", `${pages}`);
        setOwnedAttribute(viewport, "data-duration-ms", durationMs.toFixed(2));

        latestSnapshot = {
            mode,
            pages,
            metrics: currentMetrics,
            measurements,
            durationMs,
        };
        restoreVisibleSelection(
            view,
            scrollContainer,
            selectionAnchor,
            scrollContainer === viewport ? pageScale : 1,
        );
        onLayout?.(latestSnapshot);
        if (signatureChanged) scheduleReflow();
    }

    function scheduleReflow(opts?: { debounced?: boolean }): void {
        if (destroyed || !editorHandle || !viewportBound || mode !== "page") {
            return;
        }
        if (isComposing) {
            hasPendingReflow = true;
            return;
        }
        if (opts?.debounced) {
            if (rafId !== null) {
                cancelScheduledFrame?.(rafId);
                rafId = null;
                cancelScheduledFrame = null;
            }
            if (debounceTimer !== null) clearTimeout(debounceTimer);
            debounceTimer = setTimeout(() => {
                debounceTimer = null;
                if (
                    !destroyed && editorHandle && viewportBound &&
                    mode === "page"
                ) {
                    performReflow();
                }
            }, PAGE_TYPING_DEBOUNCE_MS);
            return;
        }
        if (rafId !== null || debounceTimer !== null) return;

        const run = () => {
            rafId = null;
            cancelScheduledFrame = null;
            performReflow();
        };
        const requestFrame = window?.requestAnimationFrame?.bind(window) ??
            globalThis.requestAnimationFrame?.bind(globalThis);
        const cancelFrame = window?.cancelAnimationFrame?.bind(window) ??
            globalThis.cancelAnimationFrame?.bind(globalThis);
        if (requestFrame && cancelFrame) {
            cancelScheduledFrame = cancelFrame;
            rafId = requestFrame(run);
        } else {
            cancelScheduledFrame = clearTimeout;
            rafId = setTimeout(run, 0) as unknown as number;
        }
    }

    function flushPendingSettings(): boolean {
        let changed = false;
        if (pendingPaper !== null) {
            currentPaper = pendingPaper;
            pendingPaper = null;
            changed = true;
        }
        if (pendingMode !== null) {
            mode = pendingMode;
            pendingMode = null;
            changed = true;
        }
        return changed;
    }

    const onLoad = (): void => {
        if (mode !== "page") return;
        scheduleReflow();
    };
    const onCompositionStart = (): void => {
        isComposing = true;
    };
    const onCompositionEnd = (): void => {
        isComposing = false;
        const settingsChanged = flushPendingSettings();
        const needsReflow = hasPendingReflow || settingsChanged;
        hasPendingReflow = false;
        if (!needsReflow) return;
        if (settingsChanged) {
            clearScheduledReflow();
            performReflow();
        } else if (mode === "page") {
            scheduleReflow({ debounced: true });
        }
    };
    const onBeforePrint = (): void => {
        if (destroyed || !editorHandle || !viewportBound || mode !== "page") {
            return;
        }
        clearScheduledReflow();
        performReflow();
    };
    const preventGapSelection = (event: PointerEvent): void => {
        if (isPageGapAtClientY(event.clientY)) event.preventDefault();
    };

    const bindViewportObservers = (): void => {
        viewport.addEventListener("pointerdown", preventGapSelection, true);
        if (typeof ResizeObserver === "function") {
            resizeObserver = new ResizeObserver(() => {
                if (mode !== "page") return;
                scheduleReflow();
            });
            resizeObserver.observe(viewport);
            resizeObserver.observe(root);
            if (widthContainer !== viewport && widthContainer !== root) {
                resizeObserver.observe(widthContainer);
            }
        }
        viewportBound = true;
    };

    const unbindViewportObservers = (): void => {
        clearScheduledReflow();
        resizeObserver?.disconnect();
        resizeObserver = null;
        viewport.removeEventListener("pointerdown", preventGapSelection, true);
        viewportBound = false;
    };

    root.addEventListener("load", onLoad, true);
    root.addEventListener("compositionstart", onCompositionStart, true);
    root.addEventListener("compositionend", onCompositionEnd, true);
    window?.addEventListener("beforeprint", onBeforePrint);
    bindViewportObservers();

    document.fonts?.ready?.then(() => {
        if (!destroyed && mode === "page") scheduleReflow();
    }).catch(() => {});

    const plugin = $prose(() =>
        new Plugin<DecorationSet>({
            key: decorationKey,
            state: {
                init: () => DecorationSet.empty,
                apply(transaction, previous, _oldState, newState) {
                    const replacements = transaction.getMeta(decorationKey) as
                        | Decoration[]
                        | undefined;
                    return replacements
                        ? DecorationSet.create(newState.doc, replacements)
                        : previous.map(transaction.mapping, newState.doc);
                },
            },
            props: {
                decorations: (state) =>
                    decorationKey.getState(state) ?? DecorationSet.empty,
                handleDOMEvents: {
                    mousedown(_view, event) {
                        if (!isPageGapAtClientY(event.clientY)) return false;
                        event.preventDefault();
                        return true;
                    },
                },
            },
            view(view) {
                let currentDoc = view.state.doc;
                let wasComposing = view.composing;
                return {
                    update(currentView) {
                        if (currentView.state.doc !== currentDoc) {
                            currentDoc = currentView.state.doc;
                            if (mode !== "page") {
                                wasComposing = currentView.composing;
                                return;
                            }
                            scheduleReflow({ debounced: true });
                        }
                        if (mode !== "page") {
                            wasComposing = currentView.composing;
                            return;
                        }
                        if (
                            (wasComposing && !currentView.composing) ||
                            (!currentView.composing && hasPendingReflow)
                        ) {
                            scheduleReflow({ debounced: true });
                        }
                        wasComposing = currentView.composing;
                    },
                };
            },
        })
    );

    applyModeAttributes(mode);
    if (mode === "page") applyGeometry(currentMetrics);

    const detachViewport = (): void => {
        if (destroyed || !viewportBound) return;
        unbindViewportObservers();
        viewport.querySelector(".pagination-sheets")?.remove();
        if (!viewportHadPaginationClass) {
            viewport.classList.remove("pagination-viewport");
        }
        restoreOwnedForElement(viewport);
        activeAppliedMode = null;
        layoutGeometry = null;
        layoutStackHeight = null;
        layoutPaperKey = null;
    };

    return {
        plugin,
        attach(editor: MarkdownEditorHandle): void {
            if (destroyed) return;
            editorHandle = editor;
            flushPendingSettings();
            currentMetrics = paperMetrics(currentPaper, resolveGap());
            layoutDoc = editor.view.state.doc;
            performReflow();
        },
        setMode(newMode: PaginationMode): void {
            if (
                newMode === mode && pendingMode === null &&
                activeAppliedMode === newMode
            ) {
                return;
            }
            if (isComposingNow()) {
                pendingMode = newMode;
                hasPendingReflow = true;
                return;
            }
            clearScheduledReflow();
            mode = newMode;
            performReflow();
        },
        setPaper(newPaper: UpdateDocumentSettingsInput): void {
            if (
                paperKey(newPaper) === paperKey(currentPaper) &&
                pendingPaper === null
            ) {
                return;
            }
            if (isComposingNow()) {
                pendingPaper = newPaper;
                hasPendingReflow = true;
                return;
            }
            clearScheduledReflow();
            currentPaper = newPaper;
            if (mode !== "page") {
                currentMetrics = paperMetrics(currentPaper, 0);
                return;
            }
            performReflow();
        },
        flush(): void {
            if (
                destroyed || !editorHandle || !viewportBound || mode !== "page"
            ) {
                return;
            }
            clearScheduledReflow();
            performReflow();
        },
        detachViewport,
        rebind(next: DocumentPaginationRebindOptions): void {
            if (destroyed) return;
            detachViewport();
            viewport = next.viewport;
            hasOuterScrollViewport = Boolean(next.scrollViewport);
            scrollContainer = next.scrollViewport ?? viewport;
            widthContainer = next.scrollViewport ?? viewport.parentElement ??
                viewport;
            viewportHadPaginationClass = viewport.classList.contains(
                "pagination-viewport",
            );
            if (next.onLayout) onLayout = next.onLayout;
            if (next.paper) currentPaper = next.paper;
            if (next.mode) mode = next.mode;
            pendingPaper = null;
            pendingMode = null;
            hasPendingReflow = false;
            currentMetrics = paperMetrics(currentPaper, resolveGap());
            bindViewportObservers();
            if (editorHandle) {
                layoutDoc = editorHandle.view.state.doc;
                performReflow();
            } else {
                applyModeAttributes(mode);
                if (mode === "page") applyGeometry(currentMetrics);
            }
        },
        destroy(): void {
            if (destroyed) return;
            destroyed = true;
            clearScheduledReflow();
            resizeObserver?.disconnect();
            resizeObserver = null;
            window?.removeEventListener("beforeprint", onBeforePrint);
            root.removeEventListener("load", onLoad, true);
            root.removeEventListener(
                "compositionstart",
                onCompositionStart,
                true,
            );
            root.removeEventListener("compositionend", onCompositionEnd, true);
            viewport.removeEventListener(
                "pointerdown",
                preventGapSelection,
                true,
            );
            viewportBound = false;
            if (editorHandle) {
                try {
                    clearLayoutDecorations(editorHandle.view);
                } catch { /* editor may already be in teardown */ }
            }
            viewport.querySelector(".pagination-sheets")?.remove();
            if (!rootHadPaginationClass) {
                root.classList.remove("pagination-root");
            }
            if (!viewportHadPaginationClass) {
                viewport.classList.remove("pagination-viewport");
            }
            restoreOwnedAttributesAndStyles();
            editorHandle = null;
        },
        getSnapshot: () => latestSnapshot,
        get mode(): PaginationMode {
            return mode;
        },
    };
}
