import {
    assert,
    assertEquals,
    assertFalse,
    assertStringIncludes,
} from "@std/assert";
import type { Node } from "@milkdown/prose/model";
import { TextSelection } from "@milkdown/prose/state";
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
