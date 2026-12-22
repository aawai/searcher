import {
    assert,
    assertEquals,
    assertFalse,
    assertStringIncludes,
} from "@std/assert";
import type { Node } from "@milkdown/prose/model";
import { TextSelection } from "@milkdown/prose/state";
import { CellSelection } from "@milkdown/prose/tables";
import type { EditorView } from "@milkdown/prose/view";

import { withHappyDomRoot } from "../../testing/helpers.ts";
import {
    applyLinkAtRange,
    createMarkdownEditor,
    deleteTopLevelBlock,
    duplicateTopLevelBlock,
    getActiveLinkInfo,
    getActiveTableInfo,
    getActiveTextStyle,
    insertParagraphNearBlock,
    isCellSelection,
    type MarkdownEditorHandle,
    moveTopLevelBlock,
    removeLinkAtRange,
} from "./index.ts";

function findTextRange(
    doc: Node,
    searchText: string,
): { from: number; to: number } {
    let found: { from: number; to: number } | null = null;
    doc.descendants((node: Node, pos: number) => {
        if (found) return false;
        if (node.isText && node.text) {
            const idx = node.text.indexOf(searchText);
            if (idx !== -1) {
                found = {
                    from: pos + idx,
                    to: pos + idx + searchText.length,
                };
                return false;
            }
        }
    });
    if (!found) {
        throw new Error(`Text "${searchText}" not found in document`);
    }
    return found;
}

function setSelection(view: EditorView, from: number, to: number): void {
    view.dispatch(
        view.state.tr.setSelection(
            TextSelection.create(view.state.doc, from, to),
        ),
    );
}

function selectText(handle: MarkdownEditorHandle, text: string): {
    from: number;
    to: number;
} {
    const range = findTextRange(handle.view.state.doc, text);
    setSelection(handle.view, range.from, range.to);
    return range;
}

function withEditor<T>(
    markdown: string,
    fn: (handle: MarkdownEditorHandle) => Promise<T> | T,
): Promise<T> {
    return withHappyDomRoot(async ({ root }) => {
        const handle = await createMarkdownEditor(root, markdown);
        try {
            return await fn(handle);
        } finally {
            await handle.destroy();
        }
    });
}

function assertInlineMarkToggle(
    markdown: string,
    selection: string,
    command: "bold" | "italic" | "strike" | "inlineCode",
    expectedMarked: string,
    checkRedo = false,
): Promise<void> {
    return withEditor(markdown, (handle) => {
        selectText(handle, selection);

        assert(handle.executeCommand(command));
        assertStringIncludes(handle.getMarkdown(), expectedMarked);

        assert(handle.executeCommand(command));
        assertFalse(handle.getMarkdown().includes(expectedMarked));

        assert(handle.undo());
        assertStringIncludes(handle.getMarkdown(), expectedMarked);

        if (checkRedo) {
            assert(handle.redo());
            assertFalse(handle.getMarkdown().includes(expectedMarked));
        }
    });
}

Deno.test("commands - bold toggle on selection and undo/redo", () =>
    assertInlineMarkToggle(
        "The quick brown fox",
        "quick",
        "bold",
        "**quick**",
        true,
    ));

Deno.test("commands - italic toggle on selection and undo/redo", () =>
    assertInlineMarkToggle(
        "Emphasis on this word",
        "Emphasis",
        "italic",
        "*Emphasis*",
    ));

Deno.test("commands - strike toggle on selection and undo/redo", () =>
    assertInlineMarkToggle(
        "Delete this line",
        "Delete",
        "strike",
        "~~Delete~~",
    ));

Deno.test("commands - inlineCode toggle on selection and undo/redo", () =>
    assertInlineMarkToggle(
        "Execute const a = 1",
        "const a = 1",
        "inlineCode",
        "`const a = 1`",
    ));

Deno.test("commands - heading levels 1/2/3 and toggle back to paragraph", () =>
    withEditor("First section header", (handle) => {
        selectText(handle, "section");
        for (
            const [cmd, prefix] of [
                ["heading1", "# "],
                ["heading2", "## "],
                ["heading3", "### "],
            ] as const
        ) {
            assert(handle.executeCommand(cmd));
            assertStringIncludes(
                handle.getMarkdown(),
                `${prefix}First section header`,
            );
        }

        assert(handle.executeCommand("heading3"));
        assertFalse(handle.getMarkdown().startsWith("#"));
        assertStringIncludes(handle.getMarkdown(), "First section header");

        assert(handle.undo());
        assertStringIncludes(handle.getMarkdown(), "### First section header");
    }));

Deno.test("commands - blockquote toggle and lift", () =>
    withEditor("This is a notable quote", (handle) => {
        selectText(handle, "notable");

        assert(handle.executeCommand("blockquote"));
        assertStringIncludes(handle.getMarkdown(), "> This is a notable quote");

        assert(handle.executeCommand("blockquote"));
        assertFalse(handle.getMarkdown().includes(">"));
        assertStringIncludes(handle.getMarkdown(), "This is a notable quote");

        assert(handle.undo());
        assertStringIncludes(handle.getMarkdown(), "> This is a notable quote");
    }));

Deno.test("commands - list matrix: bulletList -> taskList -> orderedList -> lift", () =>
    withEditor("Item alpha", (handle) => {
        selectText(handle, "alpha");

        for (
            const [cmd, expected] of [
                ["bulletList", "- Item alpha"],
                ["taskList", "- [ ] Item alpha"],
                ["orderedList", "1. Item alpha"],
            ] as const
        ) {
            assert(handle.executeCommand(cmd));
            assertStringIncludes(handle.getMarkdown(), expected);
        }

        assert(handle.executeCommand("orderedList"));
        assertFalse(handle.getMarkdown().includes("1."));
        assertStringIncludes(handle.getMarkdown(), "Item alpha");

        assert(handle.undo());
        assertStringIncludes(handle.getMarkdown(), "1. Item alpha");
    }));

Deno.test("commands - task list toggle off when already a task list", () =>
    withEditor("- [ ] Existing task item", (handle) => {
        selectText(handle, "Existing");

        assert(handle.executeCommand("taskList"));
        assertFalse(handle.getMarkdown().includes("[ ]"));
        assertStringIncludes(handle.getMarkdown(), "Existing task item");

        assert(handle.undo());
        assertStringIncludes(handle.getMarkdown(), "- [ ] Existing task item");
    }));

Deno.test("commands - link command with typed object arguments and remove link", () =>
    withEditor("Visit our documentation website today", (handle) => {
        selectText(handle, "documentation");

        assert(
            handle.executeCommand("link", {
                href: "https://docs.searcher.dev",
                title: "Docs",
            }),
        );
        assertStringIncludes(
            handle.getMarkdown(),
            '[documentation](https://docs.searcher.dev "Docs")',
        );

        assert(handle.executeCommand("link"));
        assertFalse(handle.getMarkdown().includes("https://docs.searcher.dev"));

        assert(handle.undo());
        assertStringIncludes(handle.getMarkdown(), "https://docs.searcher.dev");
    }));

Deno.test("commands - link command with href object and collapsed cursor", () =>
    withEditor("See details: ", (handle) => {
        const endPos = handle.view.state.doc.content.size - 1;
        setSelection(handle.view, endPos, endPos);

        assert(handle.executeCommand("link", { href: "https://searcher.dev" }));
        assertStringIncludes(handle.getMarkdown(), "https://searcher.dev");
    }));

Deno.test("commands - cursor updates and removes the whole link across inline marks", () =>
    withEditor(
        '[hello **bold** tail](https://example.com "A") [other](https://example.com "B")',
        (handle) => {
            const linkAt = (text: string) => {
                const range = findTextRange(handle.view.state.doc, text);
                return handle.view.state.doc
                    .resolve(range.from + 1)
                    .marks()
                    .find((mark) => mark.type.name === "link");
            };

            const { from } = findTextRange(handle.view.state.doc, "bold");
            setSelection(handle.view, from + 1, from + 1);
            assert(
                handle.executeCommand("link", {
                    href: "https://new.example",
                    title: "updated",
                }),
            );
            for (const text of ["hello", "bold", "tail"]) {
                const link = linkAt(text);
                assertEquals(link?.attrs.href, "https://new.example");
                assertEquals(link?.attrs.title, "updated");
            }
            assert(handle.executeCommand("link"));
            for (const text of ["hello", "bold", "tail"]) {
                assertEquals(linkAt(text), undefined);
            }
            assertEquals(
                handle.view.state.doc.textContent,
                "hello bold tail other",
            );
            const otherLink = linkAt("other");
            assertEquals(otherLink?.attrs.href, "https://example.com");
            assertEquals(otherLink?.attrs.title, "B");
            const bold = findTextRange(handle.view.state.doc, "bold");
            assert(
                handle.view.state.doc.rangeHasMark(
                    bold.from,
                    bold.to,
                    handle.view.state.schema.marks.strong,
                ),
            );
        },
    ));

Deno.test("commands - codeBlock with language and toggle to paragraph", () =>
    withEditor("console.log('hello')", (handle) => {
        selectText(handle, "console.log");

        assert(handle.executeCommand("codeBlock", { language: "typescript" }));
        assertStringIncludes(handle.getMarkdown(), "```typescript");

        assert(handle.executeCommand("codeBlock"));
        assertFalse(handle.getMarkdown().includes("```"));
        assertStringIncludes(handle.getMarkdown(), "console.log('hello')");

        assert(handle.undo());
        assertStringIncludes(handle.getMarkdown(), "```typescript");
    }));

Deno.test("commands - horizontalRule insertion and undo/redo", () =>
    withEditor("Section 1\n\nSection 2", (handle) => {
        const { to } = findTextRange(handle.view.state.doc, "Section 1");
        setSelection(handle.view, to, to);

        assert(handle.executeCommand("horizontalRule"));
        const md = handle.getMarkdown();
        assert(
            md.includes("---") || md.includes("***"),
            `Expected horizontal rule, got: ${md}`,
        );

        assert(handle.undo());
        const undoneMd = handle.getMarkdown();
        assertFalse(undoneMd.includes("---") || undoneMd.includes("***"));
    }));

Deno.test("commands - table insertion with custom dimensions and undo", () =>
    withEditor("Start content", (handle) => {
        const endPos = handle.view.state.doc.content.size - 1;
        setSelection(handle.view, endPos, endPos);

        assert(handle.executeCommand("table", { rows: 2, cols: 2 }));
        assertStringIncludes(handle.getMarkdown(), "|");

        assert(handle.undo());
        assertFalse(handle.getMarkdown().includes("|"));
    }));

Deno.test("commands - IME composition safety prevents command execution", () =>
    withEditor("Pinyin input testing", (handle) => {
        selectText(handle, "Pinyin");

        Object.defineProperty(handle.view, "composing", {
            value: true,
            configurable: true,
        });
        assertFalse(handle.executeCommand("bold"));
        assertFalse(handle.getMarkdown().includes("**Pinyin**"));

        Object.defineProperty(handle.view, "composing", {
            value: false,
            configurable: true,
        });
        assert(handle.executeCommand("bold"));
        assertStringIncludes(handle.getMarkdown(), "**Pinyin**");
    }));

Deno.test("commands - multi-instance isolation across concurrent editors", () =>
    withHappyDomRoot(async ({ document }) => {
        const rootA = document.createElement("div");
        const rootB = document.createElement("div");
        document.body.appendChild(rootA);
        document.body.appendChild(rootB);

        const handleA = await createMarkdownEditor(rootA, "Editor A content");
        const handleB = await createMarkdownEditor(rootB, "Editor B content");
        try {
            selectText(handleA, "content");
            assert(handleA.executeCommand("bold"));
            assertStringIncludes(handleA.getMarkdown(), "**content**");
            assertFalse(handleB.getMarkdown().includes("**"));

            selectText(handleB, "Editor B");
            assert(handleB.executeCommand("italic"));
            assertStringIncludes(handleB.getMarkdown(), "*Editor B*");
            assertFalse(handleA.getMarkdown().includes("*Editor B*"));
        } finally {
            await handleA.destroy();
            await handleB.destroy();
        }
    }));

Deno.test("commands - table editing commands (rows, cols, align, deleteTable)", () =>
    withEditor("| A | B |\n| - | - |\n| 1 | 2 |", (handle) => {
        // Place caret inside first body cell ("1")
        let targetPos = 0;
        handle.view.state.doc.descendants((node, pos) => {
            if (node.isText && node.text === "1") {
                targetPos = pos;
                return false;
            }
        });
        assert(targetPos > 0);
        setSelection(handle.view, targetPos, targetPos);

        const initial = getActiveTableInfo(handle.view.state);
        assert(initial !== null);
        assertEquals(initial.rowCount, 2);
        assertEquals(initial.colCount, 2);

        assert(handle.executeTableCommand("addRowAfter"));
        assertEquals(getActiveTableInfo(handle.view.state)?.rowCount, 3);

        assert(handle.executeTableCommand("addRowBefore"));
        assertEquals(getActiveTableInfo(handle.view.state)?.rowCount, 4);

        assert(handle.executeTableCommand("deleteRow"));
        assertEquals(getActiveTableInfo(handle.view.state)?.rowCount, 3);

        assert(handle.executeTableCommand("addColAfter"));
        assertEquals(getActiveTableInfo(handle.view.state)?.colCount, 3);

        assert(handle.executeTableCommand("addColBefore"));
        assertEquals(getActiveTableInfo(handle.view.state)?.colCount, 4);

        assert(handle.executeTableCommand("deleteCol"));
        assertEquals(getActiveTableInfo(handle.view.state)?.colCount, 3);

        assert(handle.executeTableCommand("alignCenter"));
        assertEquals(getActiveTableInfo(handle.view.state)?.align, "center");

        assert(handle.executeTableCommand("alignRight"));
        assertEquals(getActiveTableInfo(handle.view.state)?.align, "right");

        assert(handle.executeTableCommand("deleteTable"));
        assertEquals(getActiveTableInfo(handle.view.state), null);
    }));

Deno.test("commands - link info, range update, and unlink", () =>
    withEditor("访问 [示例](https://example.com) 页面", (handle) => {
        let linkPos = 0;
        handle.view.state.doc.descendants((node, pos) => {
            if (node.isText && node.text === "示例") {
                linkPos = pos + 1;
                return false;
            }
        });
        assert(linkPos > 0);
        setSelection(handle.view, linkPos, linkPos);

        const info = getActiveLinkInfo(handle.view.state);
        assert(info !== null);
        assertEquals(info.href, "https://example.com");

        assert(
            applyLinkAtRange(
                handle.view,
                info.from,
                info.to,
                "https://updated.example.org",
            ),
        );
        assertStringIncludes(
            handle.getMarkdown(),
            "[示例](https://updated.example.org)",
        );

        const updated = getActiveLinkInfo(handle.view.state);
        assert(updated !== null);
        assert(removeLinkAtRange(handle.view, updated.from, updated.to));
        assertEquals(getActiveLinkInfo(handle.view.state), null);
        assertFalse(handle.getMarkdown().includes("updated.example.org"));
    }));

Deno.test("block-ops - move, duplicate, insert near, and delete top-level blocks", () =>
    withEditor("第一段\n\n第二段\n\n第三段", (handle) => {
        assert(moveTopLevelBlock(handle.view, 0, 2));
        assertEquals(handle.view.state.doc.child(0).textContent, "第二段");
        assertEquals(handle.view.state.doc.child(2).textContent, "第一段");

        assert(duplicateTopLevelBlock(handle.view, 0));
        assertEquals(handle.view.state.doc.childCount, 4);
        assertEquals(handle.view.state.doc.child(1).textContent, "第二段");

        assert(insertParagraphNearBlock(handle.view, 0, "before"));
        assertEquals(handle.view.state.doc.childCount, 5);
        assertEquals(handle.view.state.doc.child(0).textContent, "");

        assert(deleteTopLevelBlock(handle.view, 0));
        assertEquals(handle.view.state.doc.childCount, 4);
    }));

Deno.test("commands - textColor and textBackground preserve opposite channel, clear cleanly, and undo", () =>
    withEditor("高亮测试文本", (handle) => {
        setSelection(handle.view, 1, 5);

        assert(handle.executeCommand("textColor", { color: "#dc2626" }));
        assertEquals(getActiveTextStyle(handle.view.state), {
            color: "#dc2626",
            backgroundColor: "",
        });
        assertStringIncludes(
            handle.getMarkdown(),
            '<span style="color: #dc2626">高亮测试</span>',
        );

        assert(handle.executeCommand("textBackground", { color: "#fef08a" }));
        assertEquals(getActiveTextStyle(handle.view.state), {
            color: "#dc2626",
            backgroundColor: "#fef08a",
        });
        assertStringIncludes(
            handle.getMarkdown(),
            '<span style="color: #dc2626; background-color: #fef08a">高亮测试</span>',
        );

        // Clearing textColor preserves backgroundColor
        assert(handle.executeCommand("textColor", { color: "" }));
        assertEquals(getActiveTextStyle(handle.view.state), {
            color: "",
            backgroundColor: "#fef08a",
        });
        assertStringIncludes(
            handle.getMarkdown(),
            '<span style="background-color: #fef08a">高亮测试</span>',
        );

        // Clearing backgroundColor removes the span completely
        assert(handle.executeCommand("textBackground", { color: "" }));
        assertEquals(getActiveTextStyle(handle.view.state), {
            color: "",
            backgroundColor: "",
        });
        assertFalse(handle.getMarkdown().includes("<span"));

        // Single-step undo restores backgroundColor
        assert(handle.undo());
        assertStringIncludes(
            handle.getMarkdown(),
            '<span style="background-color: #fef08a">高亮测试</span>',
        );
    }));

Deno.test("rich-table - fresh 3x3 table supports header deleteRow, deleteCol, addRowBefore, and 1-row/1-col guards", () =>
    withEditor("intro", (handle) => {
        setSelection(handle.view, 1, 1);
        assert(handle.executeCommand("table", { rows: 3, cols: 3 }));

        // Newly inserted 3x3 table places cursor in header row (row 0, col 0)
        const inserted = getActiveTableInfo(handle.view.state);
        assert(inserted !== null);
        assertEquals(inserted.rowIndex, 0);
        assertEquals(inserted.rowCount, 3);
        assertEquals(inserted.colCount, 3);
        assertEquals(inserted.isHeaderRow, true);
        assertEquals(inserted.canDeleteRow, true);
        assertEquals(inserted.canDeleteCol, true);

        // addRowBefore on row 0 keeps a single unified table (no split!)
        assert(handle.executeTableCommand("addRowBefore"));
        const afterInsertBefore = getActiveTableInfo(handle.view.state);
        assertEquals(afterInsertBefore?.rowCount, 4);
        assertEquals(afterInsertBefore?.colCount, 3);
        let tableCount = 0;
        handle.view.state.doc.forEach((n) => {
            if (n.type.name === "table") tableCount++;
        });
        assertEquals(tableCount, 1);

        // deleteRow on row 0 actually removes the row (4 -> 3 -> 2 -> 1)
        assert(handle.executeTableCommand("deleteRow"));
        assertEquals(getActiveTableInfo(handle.view.state)?.rowCount, 3);
        assert(handle.executeTableCommand("deleteRow"));
        assertEquals(getActiveTableInfo(handle.view.state)?.rowCount, 2);
        assert(handle.executeTableCommand("deleteRow"));
        assertEquals(getActiveTableInfo(handle.view.state)?.rowCount, 1);
        // 1-row guard refuses deleting the last row
        assertEquals(
            getActiveTableInfo(handle.view.state)?.canDeleteRow,
            false,
        );
        assertFalse(handle.executeTableCommand("deleteRow"));

        // deleteCol removes columns (3 -> 2 -> 1), then refuses deleting last col
        assert(handle.executeTableCommand("deleteCol"));
        assertEquals(getActiveTableInfo(handle.view.state)?.colCount, 2);
        assert(handle.executeTableCommand("deleteCol"));
        assertEquals(getActiveTableInfo(handle.view.state)?.colCount, 1);
        assertEquals(
            getActiveTableInfo(handle.view.state)?.canDeleteCol,
            false,
        );
        assertFalse(handle.executeTableCommand("deleteCol"));
    }));

Deno.test("rich-table - isCellSelection distinguishes TextSelection in cell from multi-cell selection", () =>
    withEditor("| A | B |\n| - | - |\n| hello | world |", (handle) => {
        const range = findTextRange(handle.view.state.doc, "hello");
        // Collapsed cursor inside cell
        setSelection(handle.view, range.from, range.from);
        assertEquals(isCellSelection(handle.view.state.selection), false);
        assertEquals(
            getActiveTableInfo(handle.view.state)?.isCellSelection,
            false,
        );

        // Text selection inside a single cell
        setSelection(handle.view, range.from, range.to);
        assertEquals(isCellSelection(handle.view.state.selection), false);
        assertEquals(
            getActiveTableInfo(handle.view.state)?.isCellSelection,
            false,
        );

        // Multi-cell CellSelection
        let pos1 = -1;
        let pos2 = -1;
        handle.view.state.doc.descendants((node, pos) => {
            if (node.type.name === "table_cell") {
                if (node.textContent === "hello") pos1 = pos;
                if (node.textContent === "world") pos2 = pos;
            }
        });
        assert(pos1 >= 0 && pos2 >= 0);
        handle.view.dispatch(
            handle.view.state.tr.setSelection(
                CellSelection.create(handle.view.state.doc, pos1, pos2),
            ),
        );
        assertEquals(isCellSelection(handle.view.state.selection), true);
        const info = getActiveTableInfo(handle.view.state);
        assertEquals(info?.isCellSelection, true);
        assertEquals(info?.canMergeCells, true);
    }));

Deno.test("rich-table - mergeCells, splitCell, conditional GFM/HTML round-trip, headers, col widths, and clearSelectedCells", () =>
    withEditor("| A | B |\n| - | - |\n| 1 | 2 |\n| 3 | 4 |", (handle) => {
        const findCellPos = (text: string): number => {
            let cellPos = -1;
            handle.view.state.doc.descendants((node, pos) => {
                if (
                    (node.type.name === "table_cell" ||
                        node.type.name === "table_header") &&
                    node.textContent === text
                ) {
                    cellPos = pos;
                    return false;
                }
            });
            assert(cellPos >= 0, `Cell "${text}" not found`);
            return cellPos;
        };

        // Initially standard GFM pipe table (no <table> HTML)
        assertFalse(handle.getMarkdown().includes("<table>"));

        // Merge cells "1" and "2" via CellSelection
        const pos1 = findCellPos("1");
        const pos2 = findCellPos("2");
        handle.view.dispatch(
            handle.view.state.tr.setSelection(
                CellSelection.create(handle.view.state.doc, pos1, pos2),
            ),
        );
        assertEquals(
            getActiveTableInfo(handle.view.state)?.canMergeCells,
            true,
        );
        assertEquals(isCellSelection(handle.view.state.selection), true);
        assertEquals(
            getActiveTableInfo(handle.view.state)?.isCellSelection,
            true,
        );
        assert(handle.executeTableCommand("mergeCells"));

        const mergedMd = handle.getMarkdown();
        assertStringIncludes(mergedMd, "<table>");
        assertStringIncludes(mergedMd, 'colspan="2"');

        // Round-trip through replaceMarkdown preserves colspan & content
        handle.replaceMarkdown(mergedMd);
        const reloadedMerged = getActiveTableInfo(handle.view.state);
        assert(reloadedMerged !== null);
        // Move cursor into merged cell (hardbreak renders between "1" and "2")
        let mergedPos = -1;
        handle.view.state.doc.descendants((node, pos) => {
            if (
                node.type.name === "table_cell" &&
                node.attrs.colspan === 2 &&
                node.textContent.includes("1") &&
                node.textContent.includes("2")
            ) {
                mergedPos = pos;
                return false;
            }
        });
        assert(mergedPos >= 0, "Merged cell with colspan=2 not found");
        setSelection(handle.view, mergedPos + 2, mergedPos + 2);
        assertEquals(isCellSelection(handle.view.state.selection), false);
        assertEquals(
            getActiveTableInfo(handle.view.state)?.isCellSelection,
            false,
        );
        assertEquals(getActiveTableInfo(handle.view.state)?.canSplitCell, true);

        // Split cell restores plain GFM pipe table!
        assert(handle.executeTableCommand("splitCell"));
        assertFalse(handle.getMarkdown().includes("<table>"));
        assertStringIncludes(handle.getMarkdown(), "|");

        // Header column toggle switches to HTML and back
        const pA = findCellPos("A");
        setSelection(handle.view, pA + 2, pA + 2);
        assert(handle.executeTableCommand("toggleHeaderCol"));
        assertEquals(getActiveTableInfo(handle.view.state)?.isHeaderCol, true);
        assertStringIncludes(handle.getMarkdown(), "<table>");
        assert(handle.undo());
        assertFalse(handle.getMarkdown().includes("<table>"));

        // Header row toggle works and undoes cleanly
        assert(handle.executeTableCommand("toggleHeaderRow"));
        assertEquals(getActiveTableInfo(handle.view.state)?.isHeaderRow, false);
        assert(handle.undo());
        assertEquals(getActiveTableInfo(handle.view.state)?.isHeaderRow, true);

        // Column width widen / narrow / reset and persistence round-trip
        assert(handle.executeTableCommand("widenCol"));
        const widened = getActiveTableInfo(handle.view.state);
        assertEquals(widened?.hasCustomColWidths, true);
        assertEquals(widened?.currentColWidth, 164); // 140 + 24
        const widthMd = handle.getMarkdown();
        assertStringIncludes(widthMd, '<col style="width: 164px" />');
        handle.replaceMarkdown(widthMd);
        const reloadedColPos = findCellPos("A");
        setSelection(handle.view, reloadedColPos + 2, reloadedColPos + 2);
        assertEquals(
            getActiveTableInfo(handle.view.state)?.currentColWidth,
            164,
        );
        assert(handle.executeTableCommand("narrowCol"));
        assertEquals(
            getActiveTableInfo(handle.view.state)?.currentColWidth,
            140,
        );
        assert(handle.executeTableCommand("resetColWidths"));
        assertEquals(
            getActiveTableInfo(handle.view.state)?.hasCustomColWidths,
            false,
        );
        assertFalse(handle.getMarkdown().includes("<table>"));

        // Clear selected cell content
        const p3 = findCellPos("3");
        setSelection(handle.view, p3 + 2, p3 + 2);
        assertEquals(
            getActiveTableInfo(handle.view.state)?.canClearCells,
            true,
        );
        assert(handle.executeTableCommand("clearSelectedCells"));
        assertFalse(handle.getMarkdown().includes("| 3 |"));
    }));

Deno.test("rich-table - parses whitelisted HTML table with rowspan, colspan, colgroup widths, inline marks, and asset:// image losslessly", () => {
    const htmlTable = [
        "<table>",
        '<colgroup><col style="width: 180px" /><col /><col style="width: 240px" /></colgroup>',
        "<tbody>",
        '<tr><th scope="colgroup" colspan="2" style="text-align: center">合并标题</th><th scope="col" style="text-align: right">备注</th></tr>',
        '<tr><th scope="rowgroup" rowspan="2">分组</th><td><strong>加粗</strong> <strong><code>code</code></strong> <a href="https://example.com">链接</a></td><td><img src="asset://tbl-img-1" alt="图" width="160" /></td></tr>',
        '<tr><td colspan="2"><span style="color: #dc2626">重点</span></td></tr>',
        "</tbody>",
        "</table>",
    ].join("\n");

    return withEditor(htmlTable, (handle) => {
        const md = handle.getMarkdown();
        assertStringIncludes(md, "<table>");
        assertStringIncludes(
            md,
            '<col style="width: 180px" /><col /><col style="width: 240px" />',
        );
        assertStringIncludes(md, 'colspan="2"');
        assertStringIncludes(md, 'rowspan="2"');
        assertStringIncludes(md, 'scope="rowgroup"');
        assertStringIncludes(md, "<strong>加粗</strong>");
        assertStringIncludes(md, "<strong><code>code</code></strong>");
        assertStringIncludes(md, '<a href="https://example.com">链接</a>');
        assertStringIncludes(md, 'src="asset://tbl-img-1"');
        assertStringIncludes(md, "color: #dc2626");
    });
});
