import { expect, test } from "vitest";
import { TextSelection } from "@milkdown/prose/state";
import {
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_JSON_MAX_BYTES,
} from "@shared/documents.ts";
import { documentWriteIssue } from "@shared/document-size.ts";
import { withDom } from "../../testing/helpers.ts";
import { createMarkdownEditor } from "../markdown-editor/index.ts";
import { createDocumentSession } from "./document-session.ts";
import {
    findDocumentText,
    replacementHits,
    replaceDocumentText,
} from "./document-find.ts";
import { createDocumentExtensions } from "./editor-extensions.ts";
import { previewReplacement, publishSourceEdit, sourceInputBody, spliceSourceBody } from "./document-replace.ts";
import {
    enterDocumentReadOnly,
    exitDocumentReadOnly,
} from "./document-readonly.ts";

test("literal and separated terms use native offsets; disjoint cell ranges do not span intervening cells", () => {
    const body = "😀[A]+ 第8条 [a]+ 第8条";
    const hits = findDocumentText(body, ["第8条", "[a]+"]);
    expect(hits.map(({ from, to }) => body.slice(from, to))).toEqual([
        "[A]+",
        "第8条",
        "[a]+",
        "第8条",
    ]);
    const selected = replacementHits(hits, 0, "selection", [hits[3], hits[0]]);
    expect(replaceDocumentText(body, selected, "$&")).toBe(
        "😀$& 第8条 [a]+ $&",
    );
    expect(
        replaceDocumentText(body, replacementHits(hits, 2, "current", []), ""),
    ).toBe("😀[A]+ 第8条  第8条");
});

test("protected attachment and caption matches retain visible order and offsets, excluding URLs and alt", () =>
    withDom(async () => {
        const root = document.body.appendChild(document.createElement("div"));
        const editor = await createMarkdownEditor(
            root,
            '甲 ![甲](asset://image "甲图甲") 甲\n\n[甲.pdf](asset://file "attachment")',
            undefined,
            {
                plugins: createDocumentExtensions({
                    documentId: "labels",
                    onUpload: async () => "image",
                    onError: (e) => {
                        throw Error(e);
                    },
                }),
            },
        );
        try {
            const hits = findDocumentText(editor.view.state.doc, [
                "甲",
                "asset",
            ]);
            expect(hits.map((h) => h.label?.from)).toEqual([
                undefined,
                0,
                2,
                undefined,
                0,
            ]);
            expect(replacementHits(hits, 0, "all", [])).toEqual([
                hits[0],
                hits[3],
            ]);
            expect(replacementHits(hits, 1, "current", [])).toEqual([]);
        } finally {
            await editor.destroy();
        }
    }));

test("source preview maps visible offsets to raw Markdown, rejects a pending draft and preserves native undo", () =>
    withDom(async () => {
        const userId = "find-source";
        const documentId = "source";
        const session = createDocumentSession({ userId });
        const body = "😀\r\n甲\r甲\n甲\r\n";
        const target = document.body.appendChild(
            document.createElement("textarea"),
        );
        target.value = body.replace(/\r\n?/g, "\n");
        session.edit({ body });
        const snapshot = session.getSnapshot();
        const input = {
            target,
            userId,
            documentId,
            session,
            snapshot,
            scope: "all" as const,
            replacement: "改动",
            index: 0,
            hits: findDocumentText(target.value, ["甲"]),
        };
        try {
            const draft = {
                userId,
                documentId,
                body: "待恢复",
                title: "",
                version: 1,
                updatedAt: 1,
            };
            expect(
                previewReplacement({
                    ...input,
                    snapshot: { ...snapshot, draft },
                }),
            ).toContain("草稿");
            expect(
                previewReplacement({ ...input, replacement: "甲" }),
            ).toContain("相同");
            const plan = previewReplacement(input);
            if (typeof plan === "string") throw Error(plan);
            expect(plan.body).toBe("😀\r\n改动\r改动\n改动\r\n");
            expect(sourceInputBody(target, plan.body, "historyUndo")).toBe(
                body,
            );
            target.value = plan.body.replace(/\r\n?/g, "\n");
            expect(sourceInputBody(target, body, "historyRedo")).toBe(
                plan.body,
            );
        } finally {
            await session.destroy();
        }
    }));

test("multiline insertion below a visible selection preserves CRLF on both sides through undo", () =>
    withDom(() => {
        const input = document.createElement("textarea");
        const previous = "甲\r\n乙\r\n丙";
        input.value = previous.replaceAll("\r\n", "\n");
        const end = input.value.indexOf("\n", 3);
        const body = spliceSourceBody(previous, end, end, "\n\n补充");
        expect(body).toBe("甲\r\n乙\n\n补充\r\n丙");
        expect(sourceInputBody(input, body, "historyUndo")).toBe(previous);
        input.value = body.replaceAll("\r\n", "\n");
        expect(sourceInputBody(input, previous, "historyRedo")).toBe(body);
    }));

test("cutting all mixed line endings and undoing preserves exact bytes without keeping another body", () =>
    withDom(() => {
        const input = document.createElement("textarea");
        const text = "甲\r\n乙\r丙\n丁";
        input.value = "替换";
        const next = sourceInputBody(input, text, "insertText");
        expect(next).toBe("替换");
        input.value = "甲\n乙\n丙\n丁";
        expect(sourceInputBody(input, next, "historyUndo")).toBe(text);
        input.value = "替换";
        expect(sourceInputBody(input, text, "historyRedo")).toBe("替换");
        input.value = "甲\n乙\n丙\n丁";
        expect(sourceInputBody(input, next, "historyUndo")).toBe(text);
    }));

test("undo and redo of a same-line-count rewrite restore the correct line endings", () =>
    withDom(() => {
        const input = document.createElement("textarea");
        input.value = "丙\n丁";
        expect(sourceInputBody(input, "甲\r\n乙", "insertText")).toBe("丙\n丁");
        input.value = "丙\n丁甲";
        expect(sourceInputBody(input, "丙\n丁", "insertText")).toBe("丙\n丁甲");
        input.value = "丙\n丁";
        expect(sourceInputBody(input, "丙\n丁甲", "historyUndo")).toBe("丙\n丁");
        input.value = "甲\n乙";
        expect(sourceInputBody(input, "丙\n丁", "historyUndo")).toBe("甲\r\n乙");
        input.value = "丙\n丁";
        expect(sourceInputBody(input, "甲\r\n乙", "historyRedo")).toBe("丙\n丁");
    }));

test("undo preserves changed endings inside a shared prefix or suffix of a source rewrite", () =>
    withDom(() => {
        for (const next of ["甲\n丙", "丙\n乙"]) {
            const doc = document.implementation.createHTMLDocument();
            const input = doc.createElement("textarea");
            const previous = "甲\r\n乙";
            let body = previous;
            doc.execCommand = (_command, _show, text) => {
                input.value = text!;
                body = sourceInputBody(input, previous, "insertText");
                return true;
            };
            expect(publishSourceEdit(input, next, next)).toBe(true);
            expect(body).toBe(next);
            input.value = "甲\n乙";
            expect(sourceInputBody(input, body, "historyUndo")).toBe(previous);
            input.value = next;
            expect(sourceInputBody(input, previous, "historyRedo")).toBe(next);
        }
    }));

test("native history can group an Enter over a mixed-ending selection with continued typing", () =>
    withDom(() => {
        const input = document.createElement("textarea");
        const original = "甲\r\n乙";
        input.value = "\n";
        const line = sourceInputBody(input, original, "insertLineBreak", { from: 0, to: 3 });
        expect(line).toBe("\n");
        input.value = "\nX";
        const typed = sourceInputBody(input, line, "insertText", { from: 1, to: 1 });
        input.value = "甲\n乙";
        expect(sourceInputBody(input, typed, "historyUndo")).toBe(original);
        input.value = "\nX";
        expect(sourceInputBody(input, original, "historyRedo")).toBe(typed);
    }));

test("a text-only undo matching an earlier rewrite target does not consume its ending history", () =>
    withDom(() => {
        const doc = document.implementation.createHTMLDocument();
        const input = doc.createElement("textarea");
        let body = "甲\r\n乙";
        function edit(value: string, type: string) {
            input.value = value;
            body = sourceInputBody(input, body, type);
            return body;
        }
        doc.execCommand = (_command, _show, text) => {
            edit(text!, "insertText");
            return true;
        };
        expect(publishSourceEdit(input, "甲\n丙", "甲\n丙")).toBe(true);
        expect(edit("甲\n乙", "insertText")).toBe("甲\n乙");
        expect(edit("X甲\n乙", "insertText")).toBe("X甲\n乙");
        expect(edit("甲\n乙", "historyUndo")).toBe("甲\n乙");
        expect(edit("甲\n丙", "historyUndo")).toBe("甲\n丙");
        expect(edit("甲\n乙", "historyUndo")).toBe("甲\r\n乙");
        expect(edit("甲\n丙", "historyRedo")).toBe("甲\n丙");
    }));

test("independent pastes revisiting both endpoints cannot consume a rewrite's CRLF history", () =>
    withDom(() => {
        const doc = document.implementation.createHTMLDocument();
        const input = doc.createElement("textarea");
        let body = "甲\r\n乙";
        function edit(value: string, type: string) {
            input.value = value;
            body = sourceInputBody(input, body, type);
            return body;
        }
        doc.execCommand = (_command, _show, text) => {
            edit(text!, "insertText");
            return true;
        };
        expect(publishSourceEdit(input, "甲\n丙", "甲\n丙")).toBe(true);
        expect(edit("甲\n乙", "insertFromPaste")).toBe("甲\n乙");
        expect(edit("甲\n丙", "insertFromPaste")).toBe("甲\n丙");
        for (let cycle = 0; cycle < 2; cycle++) {
            expect(edit("甲\n乙", "historyUndo")).toBe("甲\n乙");
            expect(edit("甲\n丙", "historyUndo")).toBe("甲\n丙");
            expect(edit("甲\n乙", "historyUndo")).toBe("甲\r\n乙");
            expect(edit("甲\n丙", "historyRedo")).toBe("甲\n丙");
            expect(edit("甲\n乙", "historyRedo")).toBe("甲\n乙");
            expect(edit("甲\n丙", "historyRedo")).toBe("甲\n丙");
        }
    }));

test("text-only pastes before the first newline rewrite keep independent redo boundaries", () =>
    withDom(() => {
        const input = document.createElement("textarea");
        let body = "甲\r\n乙";
        function edit(text: string, type: string, from = 2) {
            input.value = text;
            body = sourceInputBody(input, body, type, { from, to: 3 });
            return body;
        }
        expect(edit("甲\n丙", "insertFromPaste")).toBe("甲\r\n丙");
        expect(edit("甲\n丁", "insertFromPaste")).toBe("甲\r\n丁");
        expect(edit("甲\n丙", "insertFromPaste", 0)).toBe("甲\n丙");
        expect(edit("甲\n丁", "historyUndo")).toBe("甲\r\n丁");
        expect(edit("甲\n丙", "historyUndo")).toBe("甲\r\n丙");
        expect(edit("甲\n乙", "historyUndo")).toBe("甲\r\n乙");
        expect(edit("甲\n丙", "historyRedo")).toBe("甲\r\n丙");
        expect(edit("甲\n丁", "historyRedo")).toBe("甲\r\n丁");
        expect(edit("甲\n丙", "historyRedo")).toBe("甲\n丙");
    }));

test("grouped typing through the original visible value still restores the raw newline", () =>
    withDom(() => {
        const input = document.createElement("textarea");
        const original = "甲\r\nx";
        input.value = "甲\n";
        const line = sourceInputBody(input, original, "insertLineBreak", { from: 1, to: 3 });
        input.value = "甲\nx";
        const first = sourceInputBody(input, line, "insertText", { from: 2, to: 2 });
        input.value = "甲\nxy";
        const typed = sourceInputBody(input, first, "insertText", { from: 3, to: 3 });
        expect(typed).toBe("甲\nxy");
        input.value = "甲\nx";
        expect(sourceInputBody(input, typed, "historyUndo")).toBe(original);
        input.value = "甲\nxy";
        expect(sourceInputBody(input, original, "historyRedo")).toBe(typed);
    }));

test("same-text native undo restores its own cursor boundary before the previous selection", () =>
    withDom(() => {
        const input = document.createElement("textarea");
        const original = "甲\r\nx";
        input.value = "甲\n";
        const line = sourceInputBody(input, original, "insertLineBreak", { from: 1, to: 3 });
        input.value = "甲\nx";
        const first = sourceInputBody(input, line, "insertText", { from: 2, to: 2 });
        input.value = "甲\nxy";
        const typed = sourceInputBody(input, first, "insertText", { from: 3, to: 3 });
        input.value = "甲\nx";
        input.setSelectionRange(3, 3);
        expect(sourceInputBody(input, typed, "historyUndo", { from: 4, to: 4 })).toBe(first);
        input.setSelectionRange(1, 3);
        expect(sourceInputBody(input, first, "historyUndo", { from: 3, to: 3 })).toBe(original);
        input.setSelectionRange(3, 3);
        expect(sourceInputBody(input, original, "historyRedo", { from: 1, to: 3 })).toBe(first);
    }));

test("native Backspace, Enter and typing preserve CRLF unless a caret move delimits the last edit", () =>
    withDom(() => {
        for (const moved of [true, false]) {
            const input = document.createElement("textarea");
            const original = "甲\r\n乙";
            input.value = "甲乙";
            const joined = sourceInputBody(input, original, "deleteContentBackward", { from: 2, to: 2 });
            input.value = "甲\n乙";
            const line = sourceInputBody(input, joined, "insertLineBreak", { from: 1, to: 1 });
            if (moved) for (const key of ["ArrowLeft", "ArrowRight"])
                input.dispatchEvent(new window.KeyboardEvent("keydown", { key }));
            input.value = "甲\nx乙";
            const typed = sourceInputBody(input, line, "insertText", { from: 2, to: 2 });
            input.value = "甲\n乙";
            input.setSelectionRange(2, 2);
            expect(sourceInputBody(input, typed, "historyUndo", { from: 3, to: 3 }))
                .toBe(moved ? "甲\n乙" : original);
        }
    }));

test("the first Backspace after Enter starts a separate undo group even at the same caret", () =>
    withDom(() => {
        const input = document.createElement("textarea");
        let body = "甲\r\n乙";
        function edit(value: string, type: string, from: number, caret: number) {
            input.value = value;
            input.setSelectionRange(caret, caret);
            body = sourceInputBody(input, body, type, { from, to: from });
            return body;
        }
        expect(edit("甲乙", "deleteContentBackward", 2, 1)).toBe("甲乙");
        expect(edit("甲\n乙", "insertLineBreak", 1, 2)).toBe("甲\n乙");
        expect(edit("甲乙", "deleteContentBackward", 2, 1)).toBe("甲乙");
        expect(edit("乙", "deleteContentBackward", 1, 0)).toBe("乙");
        expect(edit("甲\n乙", "historyUndo", 0, 2)).toBe("甲\n乙");
        expect(edit("甲\n乙", "historyUndo", 2, 2)).toBe("甲\r\n乙");
        expect(edit("甲\n乙", "historyRedo", 2, 2)).toBe("甲\n乙");
        expect(edit("乙", "historyRedo", 2, 0)).toBe("乙");
    }));

test("source deletion keeps independent breaks apart in both native edits and batch replacements", () =>
    withDom(() => {
        const previous = "甲\rX\n乙\rX\n丙";
        const input = document.createElement("textarea");
        input.value = "甲\n\n乙\nX\n丙";
        const next = sourceInputBody(input, previous, "deleteContentBackward", { from: 2, to: 3 });
        expect(next).toBe("甲\r\n\n乙\rX\n丙");
        input.value = "甲\nX\n乙\nX\n丙";
        expect(sourceInputBody(input, next, "historyUndo")).toBe(previous);
        expect(replaceDocumentText(previous, findDocumentText(previous, ["X"]), "")).toBe("甲\r\n\n乙\r\n\n丙");
        expect(spliceSourceBody("甲\r乙", 2, 2, "\n")).toBe("甲\r\n\n乙");
    }));

test("exact replacement limits count UTF-16 and JSON escaping separately", () => {
    const input = "甲甲";
    const hits = findDocumentText(input, ["甲"]);
    const value = "😀".repeat(DOCUMENT_BODY_MAX_LENGTH / 4);
    const body = replaceDocumentText(input, hits, value)!;
    expect(body.length).toBe(DOCUMENT_BODY_MAX_LENGTH);
    expect(documentWriteIssue({ body })).toBeNull();
    expect(documentWriteIssue({ body: body + "甲" })).toContain("正文");
    expect(replaceDocumentText(input, hits, value + "甲")).toBeNull();
    const payload = { body, data: "\n" };
    payload.data += "a".repeat(
        DOCUMENT_JSON_MAX_BYTES -
            new TextEncoder().encode(JSON.stringify(payload)).length,
    );
    expect(documentWriteIssue(payload)).toBeNull();
    payload.data += "a";
    expect(documentWriteIssue(payload)).toContain("请求");
});

test("merged table replacements survive reopening without mutating spans, marks or asset ids", () =>
    withDom(async () => {
        const root = document.body.appendChild(document.createElement("div"));
        const body = [
            "<table><tbody>",
            '<tr><th colspan="2">fine</th><th>note</th></tr>',
            '<tr><th rowspan="2">group</th><td><strong>fine</strong> <code>fine</code></td><td><img src="asset://fine" alt="fine" width="160" /></td></tr>',
            '<tr><td colspan="2"><a href="https://example.com/fine">fine</a></td></tr>',
            "</tbody></table>",
        ].join("\n");
        const editor = await createMarkdownEditor(root, body);
        try {
            const doc = editor.view.state.doc;
            const hits = findDocumentText(doc, ["fine"]);
            const chosen = replacementHits(hits, 0, "all", []);
            expect(chosen).toHaveLength(3);
            const result = replaceDocumentText(doc, chosen, "fee")!;
            const markdown = editor.serializeMarkdown(result);
            expect(markdown).toContain('colspan="2"');
            expect(markdown).toContain('rowspan="2"');
            expect(markdown).toContain("<strong>fee</strong>");
            expect(markdown).toContain("<code>fine</code>");
            expect(markdown).toContain("asset://fine");
            expect(markdown).toContain("https://example.com/fine");
            expect(
                findDocumentText(editor.parseMarkdown(markdown)!, ["fee"]),
            ).toHaveLength(3);
        } finally {
            await editor.destroy();
        }
    }));

test("one undo restores the unsaved edit; code and destinations survive replacement and reparse", () =>
    withDom(async () => {
        const root = document.body.appendChild(document.createElement("div"));
        const userId = "find-transaction";
        const session = createDocumentSession({ userId });
        const body =
            "- 费用\n- [费用](https://example.org/费用)\n\n| 费用 | 金额 |\n| --- | --- |\n| **费用** | `费用` |\n\n```\n费用\n```\n\n费**用**";
        session.edit({ body });
        const target = await createMarkdownEditor(root, body, ({ markdown }) =>
            session.edit({ body: markdown }),
        );
        try {
            const { view } = target;
            view.dispatch(
                view.state.tr.insertText(
                    "未同步",
                    view.state.doc.content.size - 1,
                ),
            );
            const before = session.getSnapshot().body;
            const prepare = () =>
                previewReplacement({
                    target,
                    session,
                    userId,
                    documentId: "find-doc",
                    snapshot: session.getSnapshot(),
                    scope: "all",
                    hits: findDocumentText(view.state.doc, ["费用"]),
                    index: 0,
                    replacement: "价格",
                });
            const stale = prepare();
            if (typeof stale === "string") throw Error(stale);
            session.edit({ title: "版本不变的本机修改" });
            expect(stale.apply()).toBe(false);
            const locked = prepare();
            if (typeof locked === "string") throw Error(locked);
            await enterDocumentReadOnly(userId, "find-doc", async () => true);
            expect(locked.apply()).toBe(false);
            exitDocumentReadOnly(userId, "find-doc");
            expect(locked.apply()).toBe(false);
            const next = prepare();
            if (typeof next === "string") throw Error(next);
            expect(next.count).toBe(5);
            const untouched = findDocumentText(view.state.doc, ["金额"])[0]
                .from;
            let mapped = untouched;
            const dispatch = view.dispatch;
            view.dispatch = (tr) => {
                mapped = tr.mapping.map(mapped);
                dispatch.call(view, tr);
            };
            expect(next.apply()).toBe(true);
            view.dispatch = dispatch;
            expect(mapped).toBe(
                findDocumentText(view.state.doc, ["金额"])[0].from,
            );
            expect(session.getSnapshot().body).toBe(next.body);
            expect(next.body).toContain("[价格](https://example.org/费用)");
            expect(next.body).toContain("`费用`");
            const reopened = target.parseMarkdown(next.body)!;
            expect(findDocumentText(reopened, ["价格"])).toHaveLength(5);
            expect(
                findDocumentText(reopened, ["费用"]).every(
                    (hit) => hit.protected,
                ),
            ).toBe(true);
            expect(target.undo()).toBe(true);
            expect(session.getSnapshot().body).toBe(before);
            const hits = findDocumentText(view.state.doc, ["费用"]);
            view.dispatch(
                view.state.tr.setSelection(
                    TextSelection.create(
                        view.state.doc,
                        hits[0].from,
                        hits[0].to,
                    ),
                ),
            );
            const selected = previewReplacement({
                target,
                session,
                userId,
                documentId: "find-doc",
                snapshot: session.getSnapshot(),
                scope: "selection",
                hits,
                index: 0,
                replacement: "局部",
            });
            if (typeof selected === "string") throw Error(selected);
            expect(selected.count).toBe(1);
            view.dispatch(
                view.state.tr.setSelection(
                    TextSelection.create(
                        view.state.doc,
                        hits[1].from,
                        hits[1].to,
                    ),
                ),
            );
            expect(selected.apply()).toBe(false);
            expect(session.getSnapshot().body).toBe(before);
        } finally {
            exitDocumentReadOnly(userId, "find-doc");
            await target.destroy();
            await session.destroy();
        }
    }));
