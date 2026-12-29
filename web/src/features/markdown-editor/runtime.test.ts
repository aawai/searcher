import {
    assert,
    assertEquals,
    assertNotEquals,
    assertStringIncludes,
} from "@std/assert";
import { TextSelection } from "@milkdown/prose/state";
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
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

import { withHappyDomRoot } from "../../testing/helpers.ts";
import { markdownFixtures } from "./fixtures/markdown-fixtures.ts";
import {
    activateEditorTrailingLine,
    createMarkdownEditor,
    getActiveTableInfo,
    type MarkdownEditorEvent,
    type MarkdownEditorHandle,
    originMetaKey,
} from "./index.ts";
import {
    highlightCodeToSpans,
    parseHljsHtmlToSpans,
} from "../../lib/code-highlight/code-highlight-loader.ts";
import {
    detectSlashQuery,
    filterSlashMenuItems,
} from "../documents/slash-menu.ts";
import { codeBlockViewPlugin } from "./extensions/code-block-view.ts";

function stripPositions(node: unknown): unknown {
    if (typeof node !== "object" || node === null) return node;
    const { position: _pos, ...rest } = node as Record<string, unknown>;
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(rest)) {
        if (Array.isArray(value)) {
            cleaned[key] = value.map(stripPositions);
        } else if (typeof value === "object" && value !== null) {
            cleaned[key] = stripPositions(value);
        } else {
            cleaned[key] = value;
        }
    }
    return cleaned;
}

const mdastProcessor = remark().use(remarkGfm);

function insertAtEnd(
    editor: MarkdownEditorHandle,
    text: string,
    meta?: [typeof originMetaKey, string],
): void {
    const tr = editor.view.state.tr.insertText(
        text,
        editor.view.state.doc.content.size - 1,
    );
    if (meta) tr.setMeta(meta[0], meta[1]);
    editor.view.dispatch(tr);
}

test("Notes-compatible foundation preserves soft/hard breaks and supported Markdown", () =>
    withHappyDomRoot(async ({ root }) => {
        const processor = remark().use(remarkGfm).use(remarkBreaks);
        const fixtures = [
            ...markdownFixtures,
            { name: "soft-newlines", category: "breaks", input: "A\nB\nC" },
            {
                name: "notes-9500-characters",
                category: "stress",
                input: "中文 😀\n".repeat(1600).slice(0, 9500),
            },
        ];
        for (const fixture of fixtures) {
            await runStep(fixture.name, async () => {
                const events: MarkdownEditorEvent[] = [];
                const editor = await createMarkdownEditor(
                    root,
                    fixture.input,
                    (event) => events.push(event),
                    { preserveSoftBreaks: true },
                );
                try {
                    const expected = fixture.expectedCanonical ?? fixture.input;
                    if (fixture.name === "soft-newlines") {
                        assertEquals(
                            root.querySelectorAll(
                                "br:not(.ProseMirror-trailingBreak)",
                            ).length,
                            2,
                        );
                    }
                    assertEquals(
                        stripPositions(
                            processor.runSync(
                                processor.parse(editor.getMarkdown()),
                            ),
                        ),
                        stripPositions(
                            processor.runSync(processor.parse(expected)),
                        ),
                    );
                    assertEquals(events, []);
                    insertAtEnd(editor, "追加");
                    assertEquals(events.at(-1)?.origin, "user");
                    assertStringIncludes(events.at(-1)?.markdown ?? "", "追加");
                } finally {
                    await editor.destroy();
                }
            });
        }
    }));

test("Phase 1: Event origins, no user dirty on init, and replace appended origin preserved", () =>
    withHappyDomRoot(async ({ root }) => {
        const events: MarkdownEditorEvent[] = [];
        const editor = await createMarkdownEditor(
            root,
            "初始文档正文",
            (event) => events.push(event),
        );
        try {
            await Promise.resolve();
            assertEquals(events.length, 0);
            assertEquals(editor.getMarkdown().trim(), "初始文档正文");

            editor.replaceMarkdown("程序替换内容");
            assertEquals(events.filter((e) => e.origin === "user").length, 0);
            assertEquals(events.length, 1);
            assertEquals(events[0].origin, "programmatic");
            assertEquals(editor.getMarkdown().trim(), "程序替换内容");

            insertAtEnd(editor, " 用户编辑追加");
            assertEquals(events.filter((e) => e.origin === "user").length, 1);
            assertEquals(events.length, 2);
            assertEquals(events[1].origin, "user");
            assertStringIncludes(
                events[1].markdown,
                "程序替换内容 用户编辑追加",
            );

            editor.replaceMarkdown("| A | B |\n| :--- | :--- |\n| 1 | 2 |");
            assertEquals(events.filter((e) => e.origin === "user").length, 1);
            const tableEvents = events.slice(2);
            assert(tableEvents.length >= 1);
            for (const te of tableEvents) {
                assertEquals(te.origin, "programmatic");
            }

            insertAtEnd(editor, " 规范化文本", [
                originMetaKey,
                "normalization",
            ]);
            assertEquals(events.filter((e) => e.origin === "user").length, 1);
            assertEquals(events.at(-1)?.origin, "normalization");
        } finally {
            await editor.destroy();
        }
    }));

test("Phase 1: Undo and Redo operations", () =>
    withHappyDomRoot(async ({ root }) => {
        const editor = await createMarkdownEditor(root, "初始版本内容");
        try {
            insertAtEnd(editor, " 第二段变更");
            assertStringIncludes(editor.getMarkdown(), "第二段变更");

            assert(editor.undo());
            assertEquals(editor.getMarkdown().trim(), "初始版本内容");

            assert(editor.redo());
            assertStringIncludes(editor.getMarkdown(), "第二段变更");
        } finally {
            await editor.destroy();
        }
    }));

test("Remote and restored content reset history; rejected edits preserve redo", () =>
    withHappyDomRoot(async ({ root }) => {
        const changes: MarkdownEditorEvent[] = [];
        const editor = await createMarkdownEditor(
            root,
            "旧文",
            (event) => changes.push(event),
            { beforeChange: (body) => !body.includes("拒绝") },
        );
        try {
            insertAtEnd(editor, "本地");
            editor.replaceMarkdown("远端");
            assertEquals(editor.undo(), false);
            insertAtEnd(editor, "输入");
            assert(editor.undo());
            assertEquals(changes.at(-1)?.markdown, "远端");
            const selection = editor.view.state.selection;
            const accepted = changes.length;
            insertAtEnd(editor, "拒绝");
            assertEquals(changes.length, accepted);
            assert(editor.view.state.selection.eq(selection));
            assert(editor.redo());
            assertStringIncludes(editor.view.state.doc.textContent, "输入");
            assert(editor.undo());
            editor.replaceMarkdown("历史\n");
            assertEquals(editor.redo(), false);
            assertEquals(editor.undo(), false);
            insertAtEnd(editor, "输入");
            assert(editor.undo());
            assertEquals(changes.at(-1)?.markdown, "历史\n");
        } finally {
            await editor.destroy();
        }
    }));

test("Phase 1: Multi-instance independence", () =>
    withHappyDomRoot(async ({ document }) => {
        const rootA = document.createElement("div");
        const rootB = document.createElement("div");
        document.body.appendChild(rootA);
        document.body.appendChild(rootB);

        const eventsA: MarkdownEditorEvent[] = [];
        const eventsB: MarkdownEditorEvent[] = [];
        const editorA = await createMarkdownEditor(
            rootA,
            "文档 A 初始正文",
            (e) => eventsA.push(e),
        );
        const editorB = await createMarkdownEditor(
            rootB,
            "文档 B 初始正文",
            (e) => eventsB.push(e),
        );
        try {
            assertNotEquals(editorA.view, editorB.view);

            insertAtEnd(editorA, "（已修改）");
            assertEquals(eventsA.length, 1);
            assertEquals(eventsB.length, 0);
            assertEquals(editorB.getMarkdown().trim(), "文档 B 初始正文");
            assertEquals(
                editorA.getMarkdown().trim(),
                "文档 A 初始正文（已修改）",
            );

            insertAtEnd(editorB, "（已修改 B）");
            assertEquals(eventsB.length, 1);
            assertEquals(eventsA.length, 1);

            editorB.replaceMarkdown("文档 B 替换内容");
            assertEquals(
                editorA.getMarkdown().trim(),
                "文档 A 初始正文（已修改）",
            );
            assertEquals(editorB.getMarkdown().trim(), "文档 B 替换内容");

            await editorA.destroy();
            assertEquals(editorB.getMarkdown().trim(), "文档 B 替换内容");
        } finally {
            await editorB.destroy();
        }
    }));

test("Phase 2: Semantic roundtrip across shared fixtures via AST equality", () =>
    withHappyDomRoot(async ({ root }) => {
        for (const fixture of markdownFixtures) {
            await runStep(
                `roundtrip: ${fixture.name} (${fixture.category})`,
                async () => {
                    const editor = await createMarkdownEditor(
                        root,
                        fixture.input,
                    );
                    try {
                        const serialized = editor.getMarkdown();
                        if (fixture.input === "") {
                            assertEquals(serialized.trim(), "");
                            return;
                        }
                        const target = fixture.expectedCanonical ??
                            fixture.input;
                        assertEquals(
                            stripPositions(mdastProcessor.parse(serialized)),
                            stripPositions(mdastProcessor.parse(target)),
                            `Roundtrip AST mismatch in fixture: ${fixture.name}`,
                        );
                    } finally {
                        await editor.destroy();
                    }
                },
            );
        }
    }));

test("Code block exit: double Enter, Shift+Enter, ArrowDown, ArrowUp, Mod+Enter, and click below", () =>
    withHappyDomRoot(async ({ root }) => {
        const dispatchKey = (
            view: MarkdownEditorHandle["view"],
            key: string,
            init?: KeyboardEventInit,
        ) => {
            const EventCtor = view.dom.ownerDocument.defaultView!.KeyboardEvent;
            const event = new EventCtor("keydown", {
                key,
                bubbles: true,
                cancelable: true,
                ...init,
            });
            view.someProp("handleKeyDown", (fn) => fn(view, event));
        };

        const runCase = async (
            md: string,
            pos: "end" | number,
            fn: (editor: MarkdownEditorHandle) => void,
        ) => {
            const editor = await createMarkdownEditor(root, md);
            try {
                const target = pos === "end"
                    ? editor.view.state.doc.content.size - 1
                    : pos;
                editor.view.dispatch(
                    editor.view.state.tr.setSelection(
                        TextSelection.create(editor.view.state.doc, target),
                    ),
                );
                fn(editor);
            } finally {
                await editor.destroy();
            }
        };

        await runCase("```sh\necho one\n```", "end", (editor) => {
            dispatchKey(editor.view, "Enter");
            assertEquals(
                editor.view.state.selection.$from.parent.type.name,
                "code_block",
            );
            assertEquals(
                editor.view.state.selection.$from.parent.textContent,
                "echo one\n",
            );
            dispatchKey(editor.view, "Enter");
            assertEquals(
                editor.view.state.selection.$from.parent.type.name,
                "paragraph",
            );
            assertEquals(editor.view.state.doc.childCount, 2);
            assertEquals(
                editor.view.state.doc.child(0).textContent,
                "echo one",
            );
        });

        await runCase("```sh\necho one\n```", "end", (editor) => {
            dispatchKey(editor.view, "Enter");
            dispatchKey(editor.view, "Enter", { shiftKey: true });
            assertEquals(
                editor.view.state.selection.$from.parent.type.name,
                "code_block",
            );
            assertEquals(
                editor.view.state.selection.$from.parent.textContent,
                "echo one\n\n",
            );
        });

        await runCase("```sh\nline 1\nline 2\n```", "end", (editor) => {
            dispatchKey(editor.view, "ArrowDown");
            assertEquals(
                editor.view.state.selection.$from.parent.type.name,
                "paragraph",
            );
            assertEquals(editor.view.state.doc.childCount, 2);
        });

        await runCase("```sh\nline 1\nline 2\n```", 1, (editor) => {
            dispatchKey(editor.view, "ArrowUp");
            assertEquals(
                editor.view.state.selection.$from.parent.type.name,
                "paragraph",
            );
            assertEquals(editor.view.state.doc.childCount, 2);
            assertEquals(editor.view.state.doc.child(0).type.name, "paragraph");
            assertEquals(
                editor.view.state.doc.child(1).type.name,
                "code_block",
            );
        });

        await runCase("```sh\nline 1\nline 2\n```", 3, (editor) => {
            dispatchKey(editor.view, "Enter", { ctrlKey: true });
            assertEquals(
                editor.view.state.selection.$from.parent.type.name,
                "paragraph",
            );
            assertEquals(editor.view.state.doc.childCount, 2);
        });
    }));

test("Table exit: click below/above, ArrowDown on last row, ArrowUp on first row, Mod+Enter, and activateEditorTrailingLine", () =>
    withHappyDomRoot(async ({ root }) => {
        const tableMd = "| A | B |\n| - | - |\n| 1 | 2 |";

        const dispatchKey = (
            view: MarkdownEditorHandle["view"],
            key: string,
            init?: KeyboardEventInit,
        ) => {
            const EventCtor = view.dom.ownerDocument.defaultView!.KeyboardEvent;
            const event = new EventCtor("keydown", {
                key,
                bubbles: true,
                cancelable: true,
                ...init,
            });
            view.someProp("handleKeyDown", (fn) => fn(view, event));
        };

        const dispatchMouseDownOnEditor = (
            view: MarkdownEditorHandle["view"],
            clientY: number,
        ) => {
            const EventCtor = view.dom.ownerDocument.defaultView!.MouseEvent;
            const event = new EventCtor("mousedown", {
                button: 0,
                clientY,
                bubbles: true,
                cancelable: true,
            });
            Object.defineProperty(event, "target", { value: view.dom });
            let handled = false;
            view.someProp("handleDOMEvents", (handlers) => {
                if (handlers.mousedown?.(view, event)) {
                    handled = true;
                    return true;
                }
                return false;
            });
            return { event, handled };
        };

        const mockTableRect = (
            view: MarkdownEditorHandle["view"],
            pos: number,
            top: number,
            bottom: number,
        ) => {
            const dom = view.nodeDOM(pos);
            const HtmlEl = view.dom.ownerDocument.defaultView!.HTMLElement;
            assert(dom instanceof HtmlEl);
            Object.defineProperty(dom, "getBoundingClientRect", {
                configurable: true,
                value: () => ({
                    top,
                    bottom,
                    left: 0,
                    right: 400,
                    width: 400,
                    height: bottom - top,
                    x: 0,
                    y: top,
                    toJSON: () => ({}),
                }),
            });
        };

        const findCellTextPos = (
            view: MarkdownEditorHandle["view"],
            text: string,
            edge: "start" | "end",
        ): number => {
            let found = -1;
            view.state.doc.descendants((node, pos) => {
                if (node.isText && node.text === text) {
                    found = edge === "start" ? pos : pos + node.text.length;
                    return false;
                }
            });
            assert(found >= 0, `Cell text "${text}" not found`);
            return found;
        };

        // 1. Click below table inserts trailing paragraph and leaves table
        {
            const editor = await createMarkdownEditor(root, tableMd);
            try {
                mockTableRect(editor.view, 0, 100, 220);

                // Click inside table Y range -> ignored
                const inside = dispatchMouseDownOnEditor(editor.view, 160);
                assertEquals(inside.handled, false);
                assertEquals(editor.view.state.doc.childCount, 1);

                // Click below table -> inserts paragraph after table
                const below = dispatchMouseDownOnEditor(editor.view, 260);
                assertEquals(below.handled, true);
                assertEquals(below.event.defaultPrevented, true);
                assertEquals(editor.view.state.doc.childCount, 2);
                assertEquals(
                    editor.view.state.doc.lastChild?.type.name,
                    "paragraph",
                );
                assertEquals(getActiveTableInfo(editor.view.state), null);
                assertEquals(
                    editor.view.state.selection.$from.parent.type.name,
                    "paragraph",
                );
            } finally {
                await editor.destroy();
            }
        }

        // 2. Click above table inserts leading paragraph and leaves table
        {
            const editor = await createMarkdownEditor(root, tableMd);
            try {
                mockTableRect(editor.view, 0, 100, 220);

                const above = dispatchMouseDownOnEditor(editor.view, 40);
                assertEquals(above.handled, true);
                assertEquals(editor.view.state.doc.childCount, 2);
                assertEquals(
                    editor.view.state.doc.firstChild?.type.name,
                    "paragraph",
                );
                assertEquals(getActiveTableInfo(editor.view.state), null);
            } finally {
                await editor.destroy();
            }
        }

        // 3. ArrowDown on last row and ArrowUp on first row exit table
        {
            const editor = await createMarkdownEditor(root, tableMd);
            try {
                const bottomPos = findCellTextPos(editor.view, "2", "end");
                editor.view.dispatch(
                    editor.view.state.tr.setSelection(
                        TextSelection.create(editor.view.state.doc, bottomPos),
                    ),
                );
                dispatchKey(editor.view, "ArrowDown");
                assertEquals(editor.view.state.doc.childCount, 2);
                assertEquals(
                    editor.view.state.doc.lastChild?.type.name,
                    "paragraph",
                );
                assertEquals(getActiveTableInfo(editor.view.state), null);
            } finally {
                await editor.destroy();
            }
        }

        {
            const editor = await createMarkdownEditor(root, tableMd);
            try {
                const topPos = findCellTextPos(editor.view, "A", "start");
                editor.view.dispatch(
                    editor.view.state.tr.setSelection(
                        TextSelection.create(editor.view.state.doc, topPos),
                    ),
                );
                dispatchKey(editor.view, "ArrowUp");
                assertEquals(editor.view.state.doc.childCount, 2);
                assertEquals(
                    editor.view.state.doc.firstChild?.type.name,
                    "paragraph",
                );
                assertEquals(getActiveTableInfo(editor.view.state), null);
            } finally {
                await editor.destroy();
            }
        }

        // 4. activateEditorTrailingLine inserts once after table, never duplicates empty paragraphs
        {
            const editor = await createMarkdownEditor(root, tableMd);
            try {
                assertEquals(editor.view.state.doc.childCount, 1);
                assertEquals(activateEditorTrailingLine(editor.view), true);
                assertEquals(editor.view.state.doc.childCount, 2);
                assertEquals(
                    editor.view.state.doc.lastChild?.type.name,
                    "paragraph",
                );
                assertEquals(getActiveTableInfo(editor.view.state), null);

                // Calling again keeps childCount at 2
                assertEquals(activateEditorTrailingLine(editor.view), true);
                assertEquals(editor.view.state.doc.childCount, 2);
                assertEquals(
                    editor.view.state.selection.$from.parent.type.name,
                    "paragraph",
                );
            } finally {
                await editor.destroy();
            }
        }

        // 5. Mod+Enter (ExitRichTable) inserts paragraph below table
        {
            const editor = await createMarkdownEditor(root, tableMd);
            try {
                const pos = findCellTextPos(editor.view, "1", "start");
                editor.view.dispatch(
                    editor.view.state.tr.setSelection(
                        TextSelection.create(editor.view.state.doc, pos),
                    ),
                );
                dispatchKey(editor.view, "Enter", { ctrlKey: true });
                assertEquals(editor.view.state.doc.childCount, 2);
                assertEquals(
                    editor.view.state.doc.lastChild?.type.name,
                    "paragraph",
                );
                assertEquals(getActiveTableInfo(editor.view.state), null);
            } finally {
                await editor.destroy();
            }
        }
    }));

test("Spellcheck: disabled on code blocks and inline code, preserved on paragraphs and root", () =>
    withHappyDomRoot(async ({ root }) => {
        const md = "普通文本 `deno task dev:api`\n\n```sh\ndeno task check:ui\n```";

        for (const useCodeBlockView of [false, true]) {
            const editor = await createMarkdownEditor(
                root,
                md,
                undefined,
                useCodeBlockView
                    ? { plugins: [codeBlockViewPlugin] }
                    : undefined,
            );
            try {
                const pm = editor.view.dom;
                assertEquals(pm.getAttribute("spellcheck"), null);

                const p = pm.querySelector("p");
                assert(p);
                assertEquals(p.getAttribute("spellcheck"), null);

                const inlineCode = pm.querySelector("p code");
                assert(inlineCode);
                assertEquals(inlineCode.getAttribute("spellcheck"), "false");

                const pre = pm.querySelector("pre");
                assert(pre);
                assertEquals(pre.getAttribute("spellcheck"), "false");

                const blockCode = pm.querySelector("pre code");
                assert(blockCode);
                assertEquals(blockCode.getAttribute("spellcheck"), "false");
                assertEquals(blockCode.getAttribute("autocorrect"), "off");
                assertEquals(blockCode.getAttribute("autocapitalize"), "off");
            } finally {
                await editor.destroy();
            }
        }
    }));

test("Resizable image schema: unresized stays standard Markdown; resized round-trips via safe HTML width", () =>
    withHappyDomRoot(async ({ root }) => {
        const input =
            '![普通图](asset://img-1)\n\n<img src="asset://img-2" alt="缩放图" title="说明" width="420">';
        const editor = await createMarkdownEditor(root, input);
        try {
            const md = editor.getMarkdown();
            assertStringIncludes(md, "![普通图](asset://img-1)");
            assertStringIncludes(
                md,
                '<img src="asset://img-2" alt="缩放图" title="说明" width="420">',
            );

            // Re-parse serialized Markdown to confirm lossless round-trip
            const editor2 = await createMarkdownEditor(root, md);
            try {
                const widths: string[] = [];
                editor2.view.state.doc.descendants((node) => {
                    if (node.type.name === "image") {
                        widths.push(String(node.attrs.width ?? ""));
                    }
                });
                assertEquals(widths, ["", "420"]);
            } finally {
                await editor2.destroy();
            }
        } finally {
            await editor.destroy();
        }
    }));

test("Code highlight loader: parses hljs HTML and highlights TypeScript without DOM", () => {
    const manual = parseHljsHtmlToSpans(
        '<span class="hljs-keyword">const</span> x = <span class="hljs-string">&quot;a&lt;b&quot;</span>;',
    );
    assertEquals(manual[0], { from: 0, to: 5, className: "hljs-keyword" });
    assertEquals(manual[1], { from: 10, to: 15, className: "hljs-string" });

    const tsSpans = highlightCodeToSpans('const answer = 42;\n', "ts");
    assert(tsSpans.length > 0);
    assert(tsSpans.some((s) => s.className.includes("hljs-keyword")));
    assert(tsSpans.some((s) => s.className.includes("hljs-number")));
});

test("Slash menu: detects /query at line start or after space, ignores URLs and code blocks", () =>
    withHappyDomRoot(async ({ root }) => {
        const editor = await createMarkdownEditor(root, "/code");
        try {
            const endPos = editor.view.state.doc.content.size - 1;
            editor.view.dispatch(
                editor.view.state.tr.setSelection(
                    TextSelection.create(editor.view.state.doc, endPos),
                ),
            );
            const match = detectSlashQuery(editor.view.state);
            assert(match !== null);
            assertEquals(match.query, "code");
            const filtered = filterSlashMenuItems(match.query);
            assert(filtered.some((item) => item.id === "codeBlock"));

            // URL with slash must NOT trigger
            editor.replaceMarkdown("https://example.com/path");
            const urlEnd = editor.view.state.doc.content.size - 1;
            editor.view.dispatch(
                editor.view.state.tr.setSelection(
                    TextSelection.create(editor.view.state.doc, urlEnd),
                ),
            );
            assertEquals(detectSlashQuery(editor.view.state), null);

            // Code block must NOT trigger
            editor.replaceMarkdown("```ts\n/code\n```");
            const codeEnd = editor.view.state.doc.content.size - 1;
            editor.view.dispatch(
                editor.view.state.tr.setSelection(
                    TextSelection.create(editor.view.state.doc, codeEnd),
                ),
            );
            assertEquals(detectSlashQuery(editor.view.state), null);
        } finally {
            await editor.destroy();
        }
    }));

test("TextStyle mark: round-trips whitelisted color, background-color, nested bold, and custom hex", () =>
    withHappyDomRoot(async ({ root }) => {
        const input =
            '<span style="color: #dc2626">红字</span> 与 <span style="background-color: #fef08a">黄底</span> 以及 <span style="color: #336699; background-color: #dbeafe">**加粗复合**</span>';
        const editor = await createMarkdownEditor(root, input);
        try {
            const md = editor.getMarkdown();
            assertStringIncludes(md, '<span style="color: #dc2626">红字</span>');
            assertStringIncludes(
                md,
                '<span style="background-color: #fef08a">黄底</span>',
            );
            assertStringIncludes(
                md,
                '**<span style="color: #336699; background-color: #dbeafe">加粗复合</span>**',
            );

            const editor2 = await createMarkdownEditor(root, md);
            try {
                assertEquals(editor2.getMarkdown(), md);
            } finally {
                await editor2.destroy();
            }
        } finally {
            await editor.destroy();
        }
    }));
