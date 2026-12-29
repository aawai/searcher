import { test, vi } from "vitest";
import {
    assert,
    assertEquals,
    assertFalse,
    assertStringIncludes,
} from "@std/assert";
import { TextSelection } from "@milkdown/prose/state";

import {
    createMarkdownEditor,
    type MarkdownEditorHandle,
} from "../markdown-editor/index.ts";
import { flushMicrotasks, withHappyDomRoot } from "../../testing/helpers.ts";
import {
    aiSelectionHighlightKey,
    appendMarkdownToEnd,
    createDocumentExtensions,
    type DocumentExtensionOptions,
    EXACT_PAGEBREAK,
    insertDocumentPageBreak,
    insertMarkdownAfterBlock,
    insertMarkdownAtPosition,
    MAX_DOCUMENT_ASSET_BYTES,
    replaceSelectionWithMarkdown,
    resolveDocumentImageSrc,
    setAiSelectionHighlight,
    updateImageNodeAttrs,
    uploadAndInsertDocumentImage,
} from "./editor-extensions.ts";
import { prepareDocumentPrint } from "./document-print.ts";

function makeOptions(
    overrides: Partial<DocumentExtensionOptions> = {},
): DocumentExtensionOptions {
    return {
        documentId: "doc-1",
        onUpload: () => Promise.resolve("dummy"),
        onError: () => {},
        ...overrides,
    };
}

function withExtensionEditor<T>(
    input: string,
    opts: Partial<DocumentExtensionOptions>,
    fn: (
        editor: MarkdownEditorHandle,
        root: HTMLElement,
        options: DocumentExtensionOptions,
    ) => Promise<T> | T,
): Promise<T> {
    return withHappyDomRoot(async ({ root }) => {
        const options = makeOptions(opts);
        const editor = await createMarkdownEditor(root, input, undefined, {
            plugins: createDocumentExtensions(options),
        });
        try {
            return await fn(editor, root, options);
        } finally {
            await editor.destroy();
        }
    });
}

function pasteFiles(editor: MarkdownEditorHandle, files: File[]): unknown {
    const event = { clipboardData: { files }, preventDefault: () => {} };
    return editor.view.someProp("handlePaste", (f) =>
        f(
            editor.view,
            event as unknown as ClipboardEvent,
            null as unknown as never,
            false,
        ));
}

test("editor-extensions: resolveDocumentImageSrc resolves internal assets safely", () => {
    const docId = "doc-123";
    const cases: ReadonlyArray<[string, string]> = [
        [
            "asset://4a7b-8c9d-ef01",
            "/api/documents/doc-123/assets/4a7b-8c9d-ef01",
        ],
        [
            "asset://photo_2026.png",
            "/api/documents/doc-123/assets/photo_2026.png",
        ],
        ["asset://", ""],
        ["asset://   ", ""],
        ["asset://../../etc/passwd", ""],
        ["asset://subdir/image.png", ""],
        ["asset://subdir\\image.png", ""],
        ["https://example.com/cat.jpg", "https://example.com/cat.jpg"],
        [
            "http://localhost:8080/image.webp",
            "http://localhost:8080/image.webp",
        ],
        [
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
            "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
        ],
        ["", ""],
    ];
    for (const [src, expected] of cases) {
        assertEquals(resolveDocumentImageSrc(src, docId), expected);
    }
});

test("editor-extensions: pagebreak parses exact <!-- pagebreak --> and serializes back", () => {
    const input = "第一页正文。\n\n<!-- pagebreak -->\n\n第二页正文。";
    return withExtensionEditor(
        input,
        { documentId: "doc-pb-1" },
        (editor, root) => {
            const pagebreakEl = root.querySelector("[data-pagebreak='true']");
            assert(
                pagebreakEl,
                "PageBreak DOM element must have data-pagebreak='true'",
            );
            assert(pagebreakEl.classList.contains("milkdown-pagebreak"));
            assertStringIncludes(pagebreakEl.textContent ?? "", "分页符");

            const serialized = editor.getMarkdown();
            assertStringIncludes(serialized, EXACT_PAGEBREAK);
            assertEquals(serialized.trim(), input.trim());
        },
    );
});

test("editor-extensions: pagebreak negative variants remain raw comments", () =>
    withHappyDomRoot(async ({ root }) => {
        const options = makeOptions({ documentId: "doc-pb-2" });
        const variants = [
            "<!-- page-break -->",
            "<!-- PAGEBREAK -->",
            "<!--  pagebreak  -->",
            "<!-- PageBreak -->",
        ];
        for (const variant of variants) {
            const editor = await createMarkdownEditor(
                root,
                `前置文本。\n\n${variant}\n\n后置文本。`,
                undefined,
                { plugins: createDocumentExtensions(options) },
            );
            let hasSemanticPageBreak = false;
            editor.view.state.doc.descendants((node) => {
                if (node.type.name === "pagebreak") hasSemanticPageBreak = true;
            });
            assertFalse(
                hasSemanticPageBreak,
                `Variant '${variant}' must NOT be converted to pagebreak node`,
            );
            await editor.destroy();
        }
    }));

test("editor-extensions: insertDocumentPageBreak inserts node and moves caret", () =>
    withExtensionEditor("初始内容", { documentId: "doc-pb-3" }, (editor) => {
        insertDocumentPageBreak(editor);
        assertStringIncludes(editor.getMarkdown(), EXACT_PAGEBREAK);
        assertEquals(editor.view.state.doc.lastChild?.type.name, "paragraph");
    }));

test("editor-extensions: image NodeView renders authenticated asset URL while preserving canonical schema src", () => {
    const docId = "doc-img-test";
    const input =
        "![示意图](asset://test-asset-789 '图例标题')\n\n![外部图](https://example.com/logo.png)";
    return withExtensionEditor(input, { documentId: docId }, (editor, root) => {
        const contentImgs = Array.from(root.querySelectorAll("img")).filter(
            (img) => !img.classList.contains("ProseMirror-separator"),
        );
        assertEquals(contentImgs.length, 2);

        const [internalImg, externalImg] = contentImgs;
        assertEquals(
            internalImg.getAttribute("src"),
            `/api/documents/${docId}/assets/test-asset-789`,
        );
        assertEquals(internalImg.getAttribute("alt"), "示意图");
        assertEquals(internalImg.getAttribute("title"), "图例标题");
        assertEquals(
            internalImg.getAttribute("data-canonical-src"),
            "asset://test-asset-789",
        );

        assertEquals(
            externalImg.getAttribute("src"),
            "https://example.com/logo.png",
        );
        assertEquals(externalImg.getAttribute("alt"), "外部图");

        const serialized = editor.getMarkdown();
        assertStringIncludes(serialized, "asset://test-asset-789");
        assertStringIncludes(serialized, "https://example.com/logo.png");
    });
});

test("editor-extensions: non-image paste is NOT intercepted", () =>
    withExtensionEditor("普通文本", { documentId: "doc-paste-1" }, (editor) => {
        assertFalse(
            pasteFiles(editor, []),
            "Plain text paste must not be intercepted",
        );
    }));

test("editor-extensions: invalid MIME and oversized images are rejected with onError", () => {
    let lastError = "";
    return withExtensionEditor(
        "文档内容",
        {
            documentId: "doc-paste-2",
            onError: (msg) => {
                lastError = msg;
            },
        },
        (editor) => {
            const gifFile = new File([new Uint8Array(1024)], "animation.gif", {
                type: "image/gif",
            });
            assert(pasteFiles(editor, [gifFile]));
            assertEquals(lastError, "仅支持 PNG、JPEG、WebP 图片");

            lastError = "";
            const hugeFile = new File([new Uint8Array(10)], "huge.png", {
                type: "image/png",
            });
            Object.defineProperty(hugeFile, "size", {
                value: MAX_DOCUMENT_ASSET_BYTES + 1,
            });
            assert(pasteFiles(editor, [hugeFile]));
            assertEquals(lastError, "图片不能超过 10 MB");
        },
    );
});

test("editor-extensions: valid image paste uploads and maps bookmark across typing", () => {
    const uploadedFileBox: { current: File | null } = { current: null };
    const { promise: uploadPromise, resolve: resolveUpload } = Promise
        .withResolvers<string>();

    return withExtensionEditor(
        "Hello world",
        {
            documentId: "doc-paste-3",
            onUpload: (file) => {
                uploadedFileBox.current = file;
                return uploadPromise;
            },
            onError: (msg) => {
                throw new Error("Unexpected error: " + msg);
            },
        },
        async (editor) => {
            const sel = editor.view.state.doc.resolve(6);
            editor.view.dispatch(
                editor.view.state.tr.setSelection(TextSelection.near(sel)),
            );
            const pngFile = new File([new Uint8Array(2048)], "diagram.png", {
                type: "image/png",
            });
            assert(pasteFiles(editor, [pngFile]));

            editor.view.dispatch(editor.view.state.tr.insertText("PRE-", 1));
            resolveUpload("asset-mapped-456");
            await uploadPromise;
            await flushMicrotasks(5);

            assertStringIncludes(
                editor.getMarkdown(),
                "![diagram](asset://asset-mapped-456)",
            );
            assertEquals(uploadedFileBox.current?.name, "diagram.png");
        },
    );
});

test("editor-extensions: destroyed editor during upload handles safely without error", () =>
    withHappyDomRoot(async ({ root }) => {
        const { promise: uploadPromise, resolve: resolveUpload } = Promise
            .withResolvers<string>();
        const uploads: File[] = [];
        const errors: string[] = [];
        const editor = await createMarkdownEditor(root, "内容", undefined, {
            plugins: createDocumentExtensions(
                makeOptions({
                    documentId: "doc-paste-4",
                    onUpload: (file) => {
                        uploads.push(file);
                        return uploadPromise;
                    },
                    onError: (message) => errors.push(message),
                }),
            ),
        });
        const pngFile = new File([new Uint8Array(1024)], "test.png", {
            type: "image/png",
        });
        const view = editor.view;
        assert(pasteFiles(editor, [pngFile]));
        assertEquals(uploads, [pngFile]);
        await editor.destroy();
        const stateAfterDestroy = view.state;

        resolveUpload("asset-after-destroyed");
        await uploadPromise;
        await flushMicrotasks(5);
        assert(view.state === stateAfterDestroy);
        assertEquals(errors, []);
    }));

test("editor-extensions: task checkbox updates canonical Markdown and undo restores completion", () =>
    withExtensionEditor(
        "- [ ] 待办",
        {
            documentId: "task",
            onUpload: () => Promise.reject(new Error("unexpected upload")),
            onError: (message) => {
                throw new Error(message);
            },
        },
        (editor, root) => {
            const checkbox = root.querySelector<HTMLInputElement>(
                "input[type=checkbox]",
            );
            assert(checkbox);
            checkbox.click();
            assertStringIncludes(editor.getMarkdown(), "- [x] 待办");
            editor.undo();
            assertStringIncludes(editor.getMarkdown(), "- [ ] 待办");
            assertFalse(checkbox.checked);
        },
    ));

test("editor-extensions: programmatic uploadAndInsertDocumentImage works cleanly", () =>
    withExtensionEditor(
        "开头正文",
        {
            documentId: "doc-prog-1",
            onUpload: () => Promise.resolve("asset-prog-777"),
            onError: (msg) => {
                throw new Error("Unexpected error: " + msg);
            },
        },
        async (editor, _root, options) => {
            const file = new File(
                [new Uint8Array([1, 2, 3])],
                "toolbar-image.webp",
                { type: "image/webp" },
            );
            assert(await uploadAndInsertDocumentImage(editor, file, options));
            assertStringIncludes(
                editor.getMarkdown(),
                "![toolbar-image](asset://asset-prog-777)",
            );
        },
    ));

test("replaceSelectionWithMarkdown: inline replacement preserves paragraph and Mod+Z undoes in one step", () =>
    withExtensionEditor(
        "前文 原始文本 后文",
        {},
        (editor) => {
            const fullText = editor.view.state.doc.textBetween(
                1,
                editor.view.state.doc.content.size - 1,
            );
            const offset = fullText.indexOf("原始文本");
            assert(offset >= 0);
            const from = 1 + offset;
            const to = from + "原始文本".length;

            assertEquals(
                replaceSelectionWithMarkdown(
                    editor,
                    from,
                    to,
                    "**润色后**的 `代码`",
                ),
                true,
            );
            assertEquals(editor.view.state.doc.childCount, 1);
            assertEquals(
                editor.view.state.doc.firstChild?.type.name,
                "paragraph",
            );
            assertStringIncludes(editor.getMarkdown(), "**润色后**");
            assertStringIncludes(editor.getMarkdown(), "`代码`");
            assertStringIncludes(editor.getMarkdown(), "前文");
            assertStringIncludes(editor.getMarkdown(), "后文");

            assertEquals(editor.undo(), true);
            assertEquals(editor.getMarkdown().trim(), "前文 原始文本 后文");
        },
    ));

test("replaceSelectionWithMarkdown: multi-block replacement builds block nodes and undoes in one step", () =>
    withExtensionEditor(
        "第一段内容\n\n第二段内容",
        {},
        (editor) => {
            const from = 1;
            const to = editor.view.state.doc.content.size - 1;

            assertEquals(
                replaceSelectionWithMarkdown(
                    editor,
                    from,
                    to,
                    "## 新标题\n\n- 要点一\n- 要点二",
                ),
                true,
            );
            assertEquals(
                editor.view.state.doc.firstChild?.type.name,
                "heading",
            );
            assertStringIncludes(editor.getMarkdown(), "## 新标题");
            assertStringIncludes(editor.getMarkdown(), "- 要点一");
            assertStringIncludes(editor.getMarkdown(), "- 要点二");

            assertEquals(editor.undo(), true);
            assertEquals(
                editor.getMarkdown().trim(),
                "第一段内容\n\n第二段内容",
            );
        },
    ));

test("replaceSelectionWithMarkdown: handles unclosed fenced code block and parser error fallback with single-step undo", () =>
    withExtensionEditor(
        "需要替换的代码段",
        {},
        (editor) => {
            const unclosedFence = "```ts\nconst answer = 42;";
            const from = 1;
            const to = editor.view.state.doc.content.size - 1;

            assertEquals(
                replaceSelectionWithMarkdown(editor, from, to, unclosedFence),
                true,
            );
            assertEquals(
                editor.view.state.doc.firstChild?.type.name,
                "code_block",
            );
            assertStringIncludes(editor.getMarkdown(), "const answer = 42;");

            assertEquals(editor.undo(), true);
            assertEquals(editor.getMarkdown().trim(), "需要替换的代码段");

            // Simulate parser exception -> falls back to tr.insertText cleanly in one transaction.
            const throwingHandle: MarkdownEditorHandle = {
                ...editor,
                parseMarkdown: () => {
                    throw new Error("synthetic parser failure");
                },
            };
            const to2 = editor.view.state.doc.content.size - 1;
            assertEquals(
                replaceSelectionWithMarkdown(
                    throwingHandle,
                    1,
                    to2,
                    "回退纯文本内容",
                ),
                true,
            );
            assertEquals(editor.getMarkdown().trim(), "回退纯文本内容");

            assertEquals(editor.undo(), true);
            assertEquals(editor.getMarkdown().trim(), "需要替换的代码段");
        },
    ));

test("insertMarkdownAtPosition, insertMarkdownAfterBlock, and appendMarkdownToEnd support single-step Mod+Z undo", () =>
    withExtensionEditor(
        "第一段内容\n\n第二段内容",
        {},
        (editor) => {
            // Insert at cursor inside first paragraph
            assertEquals(insertMarkdownAtPosition(editor, 4, "【插入】"), true);
            assertStringIncludes(editor.getMarkdown(), "第一段【插入】内容");
            assertEquals(editor.undo(), true);
            assertEquals(
                editor.getMarkdown().trim(),
                "第一段内容\n\n第二段内容",
            );

            // Insert after first block
            assertEquals(
                insertMarkdownAfterBlock(editor, 3, "## 中间小结\n\n补充段落"),
                true,
            );
            const afterBlockMd = editor.getMarkdown();
            assert(
                afterBlockMd.indexOf("第一段内容") <
                        afterBlockMd.indexOf("## 中间小结") &&
                    afterBlockMd.indexOf("补充段落") <
                        afterBlockMd.indexOf("第二段内容"),
                `Expected inserted block between paragraphs, got: ${afterBlockMd}`,
            );
            assertEquals(editor.undo(), true);
            assertEquals(
                editor.getMarkdown().trim(),
                "第一段内容\n\n第二段内容",
            );

            // Append to end
            assertEquals(
                appendMarkdownToEnd(editor, "- [ ] 待办一\n- [ ] 待办二"),
                true,
            );
            assertStringIncludes(editor.getMarkdown(), "待办一");
            assertStringIncludes(editor.getMarkdown(), "待办二");
            assertEquals(editor.undo(), true);
            assertEquals(
                editor.getMarkdown().trim(),
                "第一段内容\n\n第二段内容",
            );
        },
    ));

test("insertMarkdownAfterBlock: safely inserts after top-level code_block and bullet_list without corrupting schema", () =>
    withExtensionEditor(
        "```ts\nconst x = 1;\n```\n\n- 列表一\n- 列表二",
        {},
        (editor) => {
            // Position inside the code block
            assertEquals(
                insertMarkdownAfterBlock(editor, 5, "代码说明段落"),
                true,
            );
            const md = editor.getMarkdown();
            assertStringIncludes(md, "const x = 1;");
            assertStringIncludes(md, "代码说明段落");
            assertStringIncludes(md, "列表一");
            assertEquals(editor.undo(), true);
        },
    ));

test("aiSelectionHighlightPlugin: sets, renders, clears on doc change, and does not pollute undo history", () =>
    withExtensionEditor(
        "这是一段将被高亮的测试文本",
        {},
        (editor) => {
            setAiSelectionHighlight(editor, { from: 1, to: 6 });
            assertEquals(aiSelectionHighlightKey.getState(editor.view.state), {
                from: 1,
                to: 6,
            });
            assert(
                editor.view.dom.querySelector(
                    ".document-ai-locked-selection",
                ) !==
                    null,
                "Expected locked selection decoration in DOM",
            );

            // Undo should have nothing to undo since highlight is addToHistory: false
            assertEquals(editor.undo(), false);

            // Any doc change clears the highlight automatically
            editor.view.dispatch(editor.view.state.tr.insertText("！", 1));
            assertEquals(
                aiSelectionHighlightKey.getState(editor.view.state),
                null,
            );
        },
    ));

test("editor-extensions: DocumentImageView supports width, caption, resize handle, and updateImageNodeAttrs", () =>
    withExtensionEditor(
        '<img src="asset://photo-1" alt="架构图" title="系统总览" width="360">',
        { documentId: "doc-img-width" },
        (editor, root) => {
            const img = root.querySelector<HTMLImageElement>(
                "img.document-image",
            );
            assert(img !== null);
            assertEquals(img.getAttribute("width"), "360");
            assertEquals(img.style.width, "360px");
            assertEquals(
                root.querySelector(".document-image-caption")?.textContent,
                "系统总览",
            );
            assert(
                root.querySelector(
                    '.document-image-resize-handle[data-editor-chrome="true"]',
                ) !== null,
            );

            let imagePos = -1;
            editor.view.state.doc.descendants((node, pos) => {
                if (node.type.name === "image") {
                    imagePos = pos;
                    return false;
                }
            });
            assert(imagePos >= 0);
            assert(
                updateImageNodeAttrs(editor.view, imagePos, {
                    width: "520",
                    title: "更新说明",
                }),
            );
            assertEquals(img.getAttribute("width"), "520");
            assertStringIncludes(editor.getMarkdown(), 'width="520"');
            assertStringIncludes(editor.getMarkdown(), 'title="更新说明"');
        },
    ));

test("editor-extensions: codeBlockView renders header chrome, updates language, and highlights without user dirty", () =>
    withHappyDomRoot(async ({ win, root }) => {
        const events: Array<{ origin: string }> = [];
        const editor = await createMarkdownEditor(
            root,
            "```ts\nconst greeting = 'hello';\n```",
            (event) => events.push({ origin: event.origin }),
            { plugins: createDocumentExtensions(makeOptions()) },
        );
        try {
            const select = root.querySelector<HTMLSelectElement>(
                ".document-code-block__lang-select",
            );
            const copyBtn = root.querySelector<HTMLButtonElement>(
                ".document-code-block__copy-btn",
            );
            assert(select !== null);
            assert(copyBtn !== null);
            assert(
                root.querySelector(
                    '.document-code-block__header[data-editor-chrome="true"]',
                ) !== null,
            );

            await vi.dynamicImportSettled();
            assert(
                root.querySelector(".hljs-keyword") !== null,
                "Expected syntax highlight decoration span",
            );
            assertFalse(
                events.some((e) => e.origin === "user"),
                "Lazy syntax highlight refresh must not emit user change origin",
            );

            // Change language via dropdown
            select.value = "python";
            select.dispatchEvent(
                new win.Event("change", { bubbles: true }) as unknown as Event,
            );
            assertStringIncludes(editor.getMarkdown(), "```python");
        } finally {
            await editor.destroy();
        }
    }));

test("editor-extensions: placeholderPlugin decorates empty doc and prepareDocumentPrint strips editor chrome", () =>
    withExtensionEditor(
        "",
        { documentId: "doc-empty-print" },
        async (editor, root) => {
            assert(
                root.querySelector(".is-editor-empty[data-placeholder]") !==
                    null,
                "Expected empty-document placeholder decoration",
            );

            editor.replaceMarkdown("```ts\nconst a = 1;\n```");
            await flushMicrotasks();
            assert(
                root.querySelector('[data-editor-chrome="true"]') !== null,
            );

            const prepared = await prepareDocumentPrint(
                editor.view.dom,
                "打印测试",
                {
                    paperSize: "a4",
                    orientation: "portrait",
                    marginTopMm: 20,
                    marginRightMm: 20,
                    marginBottomMm: 20,
                    marginLeftMm: 20,
                },
            );
            try {
                const printRoot = root.ownerDocument.querySelector(
                    ".document-print-root",
                );
                assert(printRoot !== null);
                assertEquals(
                    printRoot.querySelector('[data-editor-chrome="true"]'),
                    null,
                    "Print clone must strip all [data-editor-chrome='true'] elements",
                );
            } finally {
                prepared.dispose();
            }
        },
    ));

test("prepareDocumentPrint strips table resize handles, selectedCell classes, and converts col widths to %", () =>
    withHappyDomRoot(async ({ document }) => {
        const container = document.createElement("div");
        container.className = "ProseMirror";
        container.innerHTML =
            '<div class="document-table-wrap" data-resizing="true">' +
            '<div class="document-table-scroll">' +
            '<table data-has-colwidth="true" data-has-spans="true" style="width: 400px; min-width: 400px">' +
            '<colgroup><col data-col-width="100" style="width: 100px" /><col data-col-width="300" style="width: 300px" /></colgroup>' +
            '<tbody><tr><td class="selectedCell">A<div class="column-resize-handle"></div></td><td>B</td></tr></tbody>' +
            "</table></div>" +
            '<span class="document-table-resize-badge" data-editor-chrome="true">100px</span>' +
            "</div>";
        document.body.appendChild(container);

        const prepared = await prepareDocumentPrint(
            container,
            "Table Print",
            {
                paperSize: "a4",
                orientation: "portrait",
                marginTopMm: 20,
                marginRightMm: 20,
                marginBottomMm: 20,
                marginLeftMm: 20,
            },
        );
        try {
            const printRoot = document.querySelector(".document-print-root")!;
            assertEquals(
                printRoot.querySelector(".column-resize-handle"),
                null,
            );
            assertEquals(
                printRoot.querySelector(".document-table-resize-badge"),
                null,
            );
            assertEquals(printRoot.querySelector(".selectedCell"), null);
            assertEquals(
                printRoot.querySelector(".document-table-wrap[data-resizing]"),
                null,
            );
            const table = printRoot.querySelector("table") as HTMLTableElement;
            assertEquals(table.style.width, "100%");
            const cols = printRoot.querySelectorAll("col");
            assertEquals((cols[0] as HTMLElement).style.width, "25.00%");
            assertEquals((cols[1] as HTMLElement).style.width, "75.00%");
        } finally {
            prepared.dispose();
        }
    }));
