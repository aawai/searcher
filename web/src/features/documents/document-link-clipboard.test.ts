import { expect, test } from "vitest";
import { AllSelection, TextSelection } from "@milkdown/prose/state";
import {
    documentBindings,
    documentLinkMarkdown,
    isLinkText,
} from "@shared/document-links.ts";
import { createMarkdownEditor } from "../markdown-editor/index.ts";
import { withHappyDomRoot } from "../../testing/helpers.ts";
import { copySelection } from "./document-link-clipboard.ts";
import { createDocumentExtensions } from "./editor-extensions.ts";
import { sectionAnchors, resolveSection } from "./document-section.ts";

test("同名别名和章节在富文本选区复制、源码往返后仍指向各自 ID", () =>
    withHappyDomRoot(async ({ root }) => {
        const key = sectionAnchors("## 汇总\n\n说明")[0].key;
        const markdown = `${documentLinkMarkdown("first", "预算", key)} 与 ${documentLinkMarkdown("second", "预算")}`;
        const editor = await createMarkdownEditor(root, markdown);
        try {
            const { view } = editor;
            const select = TextSelection.create(
                view.state.doc,
                1,
                view.state.doc.firstChild!.nodeSize - 1,
            );
            view.dispatch(view.state.tr.setSelection(select));
            const data = new window.DataTransfer();
            expect(
                copySelection(
                    data,
                    {
                        editor,
                        source: null,
                        from: select.from,
                        to: select.to,
                        revision: 0,
                        epoch: 0,
                    },
                    { id: "from" },
                ),
            ).toBe(true);
            const copied = data.getData("text/plain");
            editor.replaceMarkdown(copied);
            expect(
                documentBindings(editor.getMarkdown()).map(
                    ({ id, section }) => [id, section],
                ),
            ).toEqual([
                ["first", key],
                ["second", null],
            ]);
            expect(
                resolveSection("## 汇总\n\n说明\n\n## 汇总\n\n说明", key),
            ).toBeNull();
            expect(resolveSection("## 已改名\n\n说明", key)).toBeNull();
            expect(isLinkText("`[[预算]]`", 1)).toBe(false);
            expect(isLinkText("```\n[[预算]]\n```", 4)).toBe(false);
        } finally {
            await editor.destroy();
        }
    }));

test("富文本跨文档复制保留表格和图片、附件的稳定来源", () =>
    withHappyDomRoot(async ({ root }) => {
        const body =
            "|名称|价格|\n|---|---|\n|预算|十元|\n\n![图](asset://image)\n\n[附件.txt](asset://file)";
        const editor = await createMarkdownEditor(root, body, undefined, {
            plugins: createDocumentExtensions({
                documentId: "from",
                onUpload: () => Promise.resolve("image"),
                onError: (message) => {
                    throw new Error(message);
                },
            }),
        });
        try {
            const { view } = editor;
            const select = new AllSelection(view.state.doc);
            view.dispatch(view.state.tr.setSelection(select));
            const data = new window.DataTransfer();
            copySelection(
                data,
                {
                    editor,
                    source: null,
                    from: select.from,
                    to: select.to,
                    revision: 0,
                    epoch: 0,
                },
                { id: "from" },
            );
            const copied = data.getData("text/plain");
            expect(copied).toContain("asset://image");
            expect(copied).toContain("asset://file");
            expect(editor.parseMarkdown(copied)?.firstChild?.type.name).toBe(
                "table",
            );
        } finally {
            await editor.destroy();
        }
    }));
