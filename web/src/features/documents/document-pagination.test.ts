import { assert, assertEquals } from "@std/assert";
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import { TextSelection } from "@milkdown/prose/state";
import type { MilkdownPlugin } from "@milkdown/ctx";
import { test } from "vitest";

async function runStep(
    name: string,
    fn: () => Promise<void> | void,
): Promise<void> {
    try {
        await fn();
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        throw new Error(`[step: ${name}] ${msg}`, { cause: error });
    }
}

import { withFakeTimers, withHappyDomRoot } from "../../testing/helpers.ts";
import type {
    MarkdownEditorEvent,
    MarkdownEditorHandle,
} from "../markdown-editor/index.ts";
import { createMarkdownEditor } from "../markdown-editor/index.ts";
import {
    insertDocumentPageBreak,
    pagebreakNode,
    remarkPageBreakPlugin,
    trailingPageBreakNormalizerPlugin,
} from "./editor-extensions.ts";
import {
    computeTableRowGroups,
    createDocumentPagination,
    PAGE_TYPING_DEBOUNCE_MS,
    type PaginationMode,
    type PaginationSnapshot,
} from "./document-pagination.ts";
import { DEFAULT_PAPER_SETTINGS, paperMetrics, PX_PER_MM } from "./paper.ts";

function createSnapshotWaiter() {
    let nextResolver: ((snapshot: PaginationSnapshot) => void) | null = null;
    return {
        onLayout: (snapshot: PaginationSnapshot) => {
            if (!nextResolver) return;
            const resolve = nextResolver;
            nextResolver = null;
            resolve(snapshot);
        },
        waitForNextSnapshot(): Promise<PaginationSnapshot> {
            const { promise, resolve } = Promise.withResolvers<
                PaginationSnapshot
            >();
            nextResolver = resolve;
            return promise;
        },
    };
}

function stripPositions(node: unknown): unknown {
    if (!node || typeof node !== "object") return node;
    const record = node as Record<string, unknown>;
    const { position: _pos, ...rest } = record;
    return "children" in record && Array.isArray(record.children)
        ? { ...rest, children: record.children.map(stripPositions) }
        : rest;
}

const mdastProcessor = remark().use(remarkGfm);

interface TestPaginationCtx {
    root: HTMLElement;
    viewport: HTMLElement;
    editor: MarkdownEditorHandle;
    setMode(mode: PaginationMode): void;
    insertPageBreak(): boolean;
    destroy(): Promise<void>;
}

function withPaginationEditor<T>(
    initialMarkdown: string,
    fn: (ctx: TestPaginationCtx) => Promise<T> | T,
    opts?: {
        onChange?: (event: MarkdownEditorEvent) => void;
        onLayout?: (snapshot: PaginationSnapshot) => void;
    },
): Promise<T> {
    return withHappyDomRoot(async ({ document }) => {
        const viewport = document.createElement("div");
        const root = document.createElement("div");
        viewport.appendChild(root);
        document.body.appendChild(viewport);

        const pagination = createDocumentPagination(root, viewport, {
            paper: DEFAULT_PAPER_SETTINGS,
            onLayout: opts?.onLayout ?? (() => {}),
            initialMode: "page",
        });
        const plugins: MilkdownPlugin[] = [
            ...remarkPageBreakPlugin,
            pagebreakNode,
            trailingPageBreakNormalizerPlugin,
            pagination.plugin,
        ];
        const editor = await createMarkdownEditor(
            root,
            initialMarkdown,
            opts?.onChange ?? (() => {}),
            { plugins },
        );
        pagination.attach(editor);

        let destroyed = false;
        const destroy = async (): Promise<void> => {
            if (destroyed) return;
            destroyed = true;
            pagination.destroy();
            await editor.destroy();
        };

        try {
            return await fn({
                root,
                viewport,
                editor,
                setMode: (mode) => pagination.setMode(mode),
                insertPageBreak: () => {
                    if (editor.view.composing) return false;
                    insertDocumentPageBreak(editor);
                    return true;
                },
                destroy,
            });
        } finally {
            await destroy();
        }
    }, { url: "https://localhost:3000", raf: true });
}

test("trailing PageBreak normalization yields an editable blank page without synthetic bytes", () => {
    const events: MarkdownEditorEvent[] = [];
    return withPaginationEditor(
        "正文内容结束。\n\n<!-- pagebreak -->",
        ({ editor }) => {
            const doc = editor.view.state.doc;
            assertEquals(doc.childCount, 3);
            assertEquals(
                [0, 1, 2].map((i) => doc.child(i).type.name),
                ["paragraph", "pagebreak", "paragraph"],
            );
            assertEquals(
                events.filter((e) => e.origin === "user").length,
                0,
                "Initial mount and normalization must not emit user-origin change events",
            );
            assertEquals(
                editor.getMarkdown(),
                "正文内容结束。\n\n<!-- pagebreak -->\n",
            );

            editor.view.dispatch(
                editor.view.state.tr.setSelection(
                    TextSelection.create(doc, doc.content.size - 1),
                ),
            );
            editor.view.dispatch(
                editor.view.state.tr.insertText("第二页新段落"),
            );
            assertEquals(
                editor.getMarkdown(),
                "正文内容结束。\n\n<!-- pagebreak -->\n\n第二页新段落\n",
            );

            editor.undo();
            assertEquals(
                editor.getMarkdown(),
                "正文内容结束。\n\n<!-- pagebreak -->\n",
            );
        },
        { onChange: (e) => events.push(e) },
    );
});

test("start, consecutive, and end PageBreaks round-trip to an equal AST", async () => {
    const fixtures = [
        {
            name: "start-pagebreak",
            input: "<!-- pagebreak -->\n\n第一页为空，从第二页开始的内容。",
        },
        {
            name: "consecutive-pagebreaks",
            input:
                "前置页。\n\n<!-- pagebreak -->\n\n<!-- pagebreak -->\n\n跳过一页后的新页内容。",
        },
        {
            name: "end-pagebreak",
            input: "末尾分页测试。\n\n<!-- pagebreak -->",
        },
    ];

    for (const fixture of fixtures) {
        await runStep(
            fixture.name,
            () =>
                withPaginationEditor(fixture.input, ({ editor }) => {
                    assertEquals(
                        stripPositions(
                            mdastProcessor.parse(editor.getMarkdown()),
                        ),
                        stripPositions(mdastProcessor.parse(fixture.input)),
                        `AST equivalence failed for ${fixture.name}`,
                    );
                }),
        );
    }
});

test("setMode toggles page chrome without replacing the editor document", () => {
    const waiter = createSnapshotWaiter();
    return withPaginationEditor(
        "段落 1\n\n<!-- pagebreak -->\n\n段落 2",
        async ({ root, viewport, editor, setMode }) => {
            const initialDoc = editor.view.state.doc;
            assertEquals(root.getAttribute("data-mode"), "page");
            assertEquals(viewport.getAttribute("data-mode"), "page");

            const sheetsContainer = viewport.querySelector(
                ".pagination-sheets",
            ) as HTMLElement | null;
            assert(
                sheetsContainer !== null,
                "Paper sheets container must exist",
            );
            assertEquals(sheetsContainer.style.display, "block");

            const firstSheet = sheetsContainer.children[0] as HTMLElement;
            assertEquals(firstSheet.getAttribute("data-pagination-page"), "1");
            assertEquals(firstSheet.getAttribute("aria-hidden"), "true");

            const continuousSnapshot = waiter.waitForNextSnapshot();
            setMode("continuous");
            assertEquals((await continuousSnapshot).mode, "continuous");
            assertEquals(root.getAttribute("data-mode"), "continuous");
            assertEquals(viewport.getAttribute("data-mode"), "continuous");
            assertEquals(sheetsContainer.style.display, "none");
            assertEquals(editor.view.state.doc, initialDoc);

            const pageSnapshot = waiter.waitForNextSnapshot();
            setMode("page");
            assertEquals((await pageSnapshot).mode, "page");
            assertEquals(root.getAttribute("data-mode"), "page");
            assertEquals(sheetsContainer.style.display, "block");
            assertEquals(editor.view.state.doc, initialDoc);
        },
        { onLayout: waiter.onLayout },
    );
});

test("paperMetrics maps A4 and Letter in both orientations to physical CSS pixels", () => {
    const gap = 32;
    const margins = {
        marginTopMm: 20,
        marginRightMm: 20,
        marginBottomMm: 20,
        marginLeftMm: 20,
    };
    const cases = [
        ["a4", "portrait", 210, 297],
        ["a4", "landscape", 297, 210],
        ["letter", "portrait", 215.9, 279.4],
        ["letter", "landscape", 279.4, 215.9],
    ] as const;
    for (const [paperSize, orientation, wMm, hMm] of cases) {
        const m = paperMetrics({ paperSize, orientation, ...margins }, gap);
        assertEquals(Math.round(m.width), Math.round(wMm * PX_PER_MM));
        assertEquals(Math.round(m.height), Math.round(hMm * PX_PER_MM));
        assertEquals(m.pitch, m.height + gap);
    }
});

test("paperMetrics keeps content area positive at 5mm and 50mm margins", () => {
    for (const mm of [5, 50]) {
        const metrics = paperMetrics({
            paperSize: "a4",
            orientation: "portrait",
            marginTopMm: mm,
            marginRightMm: mm,
            marginBottomMm: mm,
            marginLeftMm: mm,
        });
        assert(metrics.contentWidth > 0);
        assert(metrics.contentHeight > 0);
    }
});

test("insertPageBreak writes a pagebreak marker and destroy removes the sheets", () =>
    withPaginationEditor(
        "第一部分内容",
        async ({ editor, viewport, insertPageBreak, destroy }) => {
            assertEquals(insertPageBreak(), true);
            assert(editor.getMarkdown().includes("<!-- pagebreak -->"));

            await destroy();
            assertEquals(viewport.querySelector(".pagination-sheets"), null);
        },
    ));

test("computeTableRowGroups counts colspan width, merges rowspan groups, and keeps header row with first data group", () =>
    withPaginationEditor(
        [
            "<table>",
            "<tbody>",
            '<tr><th colspan="2">H1</th><th>H2</th></tr>',
            '<tr><td rowspan="2">Span</td><td>A</td><td>B</td></tr>',
            "<tr><td>C</td><td>D</td></tr>",
            "<tr><td>E</td><td>F</td><td>G</td></tr>",
            "</tbody>",
            "</table>",
        ].join("\n"),
        ({ editor }) => {
            const tableNode = editor.view.state.doc.firstChild;
            assert(tableNode !== null && tableNode.type.name === "table");
            const result = computeTableRowGroups(tableNode);
            assertEquals(result.columns, 3);
            // Row 0 (header) kept with rows 1-2 (rowspan=2 group); row 3 is separate.
            assertEquals(result.groups, [
                { startRow: 0, endRow: 2 },
                { startRow: 3, endRow: 3 },
            ]);
        },
    ));

test("applyTableColumnWidthLayout restores pixel total width when switching back to continuous mode", () => {
    const waiter = createSnapshotWaiter();
    return withPaginationEditor(
        [
            "<table>",
            '<colgroup><col style="width: 300px" /><col style="width: 500px" /></colgroup>',
            "<tbody>",
            "<tr><th>A</th><th>B</th></tr>",
            "<tr><td>1</td><td>2</td></tr>",
            "</tbody>",
            "</table>",
        ].join("\n"),
        async ({ root, setMode }) => {
            const table = root.querySelector("table") as HTMLTableElement;
            const cols = table.querySelectorAll("col");
            assertEquals(table.getAttribute("data-colwidth-mode"), null);
            assertEquals(table.style.width, "100%");
            assertEquals((cols[0] as HTMLElement).style.width, "37.50%");
            assertEquals((cols[1] as HTMLElement).style.width, "62.50%");

            const continuousSnapshot = waiter.waitForNextSnapshot();
            setMode("continuous");
            assertEquals((await continuousSnapshot).mode, "continuous");
            assertEquals(table.getAttribute("data-colwidth-mode"), "all");
            assertEquals(table.style.width, "800px");
            assertEquals((cols[0] as HTMLElement).style.width, "300px");
            assertEquals((cols[1] as HTMLElement).style.width, "500px");
        },
        { onLayout: waiter.onLayout },
    );
});

test("applyTableColumnWidthLayout distinguishes partial colwidth and clears mode when reset", () => {
    const waiter = createSnapshotWaiter();
    return withPaginationEditor(
        [
            "<table>",
            '<colgroup><col style="width: 320px" /><col /><col /></colgroup>',
            "<tbody>",
            "<tr><th>A</th><th>B</th><th>C</th></tr>",
            "<tr><td>1</td><td>2</td><td>3</td></tr>",
            "</tbody>",
            "</table>",
        ].join("\n"),
        async ({ root, setMode }) => {
            const table = root.querySelector("table") as HTMLTableElement;
            const cols = table.querySelectorAll("col");
            assertEquals(table.getAttribute("data-colwidth-mode"), null);
            assertEquals(table.style.width, "100%");

            const continuousSnapshot = waiter.waitForNextSnapshot();
            setMode("continuous");
            assertEquals((await continuousSnapshot).mode, "continuous");
            assertEquals(table.getAttribute("data-colwidth-mode"), "partial");
            assertEquals(table.style.width, "");
            assertEquals(table.style.minWidth, "max(100%, 512px)");
            assertEquals((cols[0] as HTMLElement).style.width, "320px");
            assertEquals((cols[1] as HTMLElement).style.width, "");

            const pageSnapshot = waiter.waitForNextSnapshot();
            setMode("page");
            assertEquals((await pageSnapshot).mode, "page");
            assertEquals(table.getAttribute("data-colwidth-mode"), null);
            assertEquals(table.style.width, "100%");
            assertEquals(table.style.minWidth, "");

            // Clearing colwidth annotations removes data-colwidth-mode and inline widths.
            cols.forEach((col) => col.removeAttribute("data-col-width"));
            const resetSnapshot = waiter.waitForNextSnapshot();
            setMode("continuous");
            assertEquals((await resetSnapshot).mode, "continuous");
            assertEquals(table.getAttribute("data-colwidth-mode"), null);
            assertEquals(table.style.width, "");
            assertEquals(table.style.minWidth, "");
            cols.forEach((col) =>
                assertEquals((col as HTMLElement).style.width, "")
            );
        },
        { onLayout: waiter.onLayout },
    );
});

test("continuous mode short-circuits attach, typing, and setPaper with zero layout measurements or timers", () =>
    withHappyDomRoot(async ({ document }) => {
        const viewport = document.createElement("div");
        const root = document.createElement("div");
        viewport.appendChild(root);
        document.body.appendChild(viewport);

        const win = document.defaultView!;
        let computedStyleCalls = 0;
        let rectCalls = 0;
        let coordsCalls = 0;
        const origGetComputedStyle = win.getComputedStyle.bind(win);
        win.getComputedStyle = ((el: Element, pseudo?: string | null) => {
            computedStyleCalls++;
            return origGetComputedStyle(el, pseudo);
        }) as typeof win.getComputedStyle;
        const origGetRect = viewport.getBoundingClientRect.bind(viewport);
        viewport.getBoundingClientRect = () => {
            rectCalls++;
            return origGetRect();
        };

        const layouts: PaginationSnapshot[] = [];
        const pagination = createDocumentPagination(root, viewport, {
            paper: DEFAULT_PAPER_SETTINGS,
            initialMode: "continuous",
            onLayout: (snapshot) => layouts.push(snapshot),
        });
        const editor = await createMarkdownEditor(root, "初始内容", () => {}, {
            plugins: [pagination.plugin],
        });
        const origCoordsAtPos = editor.view.coordsAtPos.bind(editor.view);
        editor.view.coordsAtPos = (pos, side) => {
            coordsCalls++;
            return origCoordsAtPos(pos, side);
        };

        pagination.attach(editor);
        const layoutCountAfterAttach = layouts.length;
        const origRootRect = editor.view.dom.getBoundingClientRect.bind(
            editor.view.dom,
        );
        editor.view.dom.getBoundingClientRect = () => {
            rectCalls++;
            return origRootRect();
        };

        // Typing multiple characters in continuous mode must not trigger reflows or timers.
        for (const ch of ["A", "B", "C", "D"]) {
            editor.view.dispatch(
                editor.view.state.tr.insertText(
                    ch,
                    editor.view.state.doc.content.size - 1,
                ),
            );
        }
        pagination.setPaper({
            ...DEFAULT_PAPER_SETTINGS,
            paperSize: "letter",
        });

        assertEquals(computedStyleCalls, 0);
        assertEquals(rectCalls, 0);
        assertEquals(coordsCalls, 0);
        assertEquals(layouts.length, layoutCountAfterAttach);

        // Switching to page mode triggers synchronous immediate reflow.
        pagination.setMode("page");
        assertEquals(layouts.length, layoutCountAfterAttach + 1);
        assertEquals(layouts.at(-1)?.mode, "page");
        assert(computedStyleCalls > 0);

        pagination.destroy();
        await editor.destroy();
    }, { url: "https://localhost:3000", raf: true }));

test("page mode debounces typing reflow by 120ms and keeps setMode/setPaper/flush immediate", () =>
    withHappyDomRoot(async ({ document }) => {
        const viewport = document.createElement("div");
        const root = document.createElement("div");
        viewport.appendChild(root);
        document.body.appendChild(viewport);

        const layouts: PaginationSnapshot[] = [];
        const pagination = createDocumentPagination(root, viewport, {
            paper: DEFAULT_PAPER_SETTINGS,
            initialMode: "page",
            onLayout: (snapshot) => layouts.push(snapshot),
        });
        const editor = await createMarkdownEditor(root, "分页防抖测试", () => {}, {
            plugins: [pagination.plugin],
        });
        pagination.attach(editor);
        const baseline = layouts.length;

        await withFakeTimers(async (time) => {
            // 3 rapid typing updates inside 120ms produce zero intermediate reflows.
            editor.view.dispatch(editor.view.state.tr.insertText("1"));
            await time.tick(50);
            editor.view.dispatch(editor.view.state.tr.insertText("2"));
            await time.tick(50);
            editor.view.dispatch(editor.view.state.tr.insertText("3"));
            await time.tick(PAGE_TYPING_DEBOUNCE_MS - 1);
            assertEquals(layouts.length, baseline);

            // Firing at 120ms executes a single debounced reflow.
            await time.tick(1);
            assertEquals(layouts.length, baseline + 1);

            // setPaper executes immediately and synchronously without waiting 120ms.
            pagination.setPaper({
                ...DEFAULT_PAPER_SETTINGS,
                marginLeftMm: 25,
            });
            assertEquals(layouts.length, baseline + 2);

            // flush executes immediately when a debounced typing reflow is pending.
            editor.view.dispatch(editor.view.state.tr.insertText("4"));
            assertEquals(layouts.length, baseline + 2);
            pagination.flush();
            assertEquals(layouts.length, baseline + 3);
            await time.tick(PAGE_TYPING_DEBOUNCE_MS + 50);
            assertEquals(layouts.length, baseline + 3);
        });

        pagination.destroy();
        await editor.destroy();
    }, { url: "https://localhost:3000", raf: true }));
