import { createRef } from "react";
import { undo, undoDepth } from "@milkdown/prose/history";
import { AllSelection } from "@milkdown/prose/state";
import { createMarkdownEditor } from "../markdown-editor/index.ts";
import type { MarkdownEditorHandle } from "../markdown-editor/types.ts";
import { createDocumentExtensions } from "./editor-extensions.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { expect, test, vi } from "vitest";
import { DOCUMENT_BODY_MAX_LENGTH } from "@shared/documents.ts";
import {
    makeDocumentDto,
    okEnvelopeResponse,
    withMockFetch,
} from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { DocumentLinks } from "./DocumentLinks.tsx";
import { createDocumentSession } from "./document-session.ts";
import {
    handleLinkPaste,
    insertLinkContent,
} from "./document-link-clipboard.ts";

test("键盘预览在点击打开前重新验证目标，锁定时清除预览且不导航", () =>
    withMounted(async ({ host, document, render, actFlush, keyDown }) => {
        const source = createRef<HTMLTextAreaElement>();
        const session = createDocumentSession({ userId: "links-user" });
        const open = vi.fn(() => Promise.resolve(true));
        const target = makeDocumentDto({ id: "abc", body: "预览内容" });
        let locked = false;
        await withMockFetch(
            async () =>
                okEnvelopeResponse(
                    locked
                        ? { ...target, isLocked: true, locked: true, body: "" }
                        : target,
                ),
            async () => {
                await render(
                    <EscapeLayerProvider>
                        <textarea
                            className="document-source-textarea"
                            ref={source}
                            defaultValue="[费用](/documents/abc)"
                        />
                        <DocumentLinks
                            id="source"
                            userId="links-user"
                            host={{ current: host }}
                            source={source}
                            editor={{ current: null }}
                            session={session}
                            readOnly={false}
                            launcher={createRef()}
                            onOpen={open}
                        />
                    </EscapeLayerProvider>,
                );
                source.current!.setSelectionRange(2, 2);
                await actFlush(() => {
                    keyDown(source.current!, "Enter", { ctrlKey: true });
                });
                await actFlush(async () => {
                    await Promise.resolve();
                });
                expect(document.body.textContent).toContain("预览内容");
                locked = true;
                const button = [...document.querySelectorAll("button")].find(
                    (node) => node.textContent === "打开文档",
                );
                await actFlush(() => button!.click());
                expect(document.body.textContent).not.toContain("预览内容");
                expect(document.body.textContent).toContain("目标或章节已变化");
                expect(open).not.toHaveBeenCalled();
            },
        );
        await session.destroy();
    }));

test.each([
    "inbox",
    "tags",
    "events",
    "search",
    "trash",
    "last-opened",
    "home-order",
    "legacy_1",
    "broken",
])("目标 %s 不得请求保留路由、预览错误身份或非文档响应", (id) =>
    withMounted(async ({ host, document, render, actFlush, keyDown }) => {
        const source = createRef<HTMLTextAreaElement>();
        const session = createDocumentSession({ userId: "links-invalid" });
        const open = vi.fn();
        const requested = vi.fn();
        await withMockFetch(
            async (url) => {
                requested(String(url));
                return okEnvelopeResponse(
                    id === "broken"
                        ? { id }
                        : makeDocumentDto({ id: "other", body: "不应展示" }),
                );
            },
            async () => {
                await render(
                    <EscapeLayerProvider>
                        <textarea
                            className="document-source-textarea"
                            ref={source}
                            defaultValue={`[示例](/documents/${id})`}
                        />
                        <DocumentLinks
                            id="source"
                            userId="links-invalid"
                            host={{ current: host }}
                            source={source}
                            editor={{ current: null }}
                            session={session}
                            readOnly={false}
                            launcher={createRef()}
                            onOpen={open}
                        />
                    </EscapeLayerProvider>,
                );
                source.current!.setSelectionRange(2, 2);
                await actFlush(() => {
                    keyDown(source.current!, "Enter", { ctrlKey: true });
                });
                await actFlush(async () => {
                    await Promise.resolve();
                });
                const legacy = id === "legacy_1" || id === "broken";
                expect(requested).toHaveBeenCalledTimes(legacy ? 1 : 0);
                expect(document.body.textContent).toContain(
                    legacy ? "链接目标不匹配" : "链接格式无效",
                );
                expect(document.body.textContent).not.toContain("不应展示");
                expect(document.querySelector("[data-link-action]")).toBeNull();
            },
        );
        await session.destroy();
    }),
);

test.each(["新稿", "已解锁私密文档"])("%s 普通文字仍可原生剪切，附件无法核对时保留原文", (mode) =>
    withMounted(async ({ host, render, actFlush }) => {
        const userId = "cut-plain";
        const body = "文字 ![图](&#97;sset://original)";
        const doc = makeDocumentDto({ id: "private", body, isLocked: true, locked: false });
        const id = mode === "新稿" ? undefined : doc.id;
        const session = createDocumentSession({ userId, documentId: id });
        if (id) {
            await withMockFetch(async () => okEnvelopeResponse(doc), async () => {
                await session.load();
            });
        } else session.edit({ body });
        const source = createRef<HTMLTextAreaElement>();
        try {
            await render(
                <EscapeLayerProvider>
                    <textarea className="document-source-textarea" ref={source} defaultValue={body} />
                    <DocumentLinks
                        id={id ?? ""}
                        userId={userId}
                        host={{ current: host }}
                        source={source}
                        editor={{ current: null }}
                        session={session}
                        readOnly={false}
                        launcher={createRef()}
                    />
                </EscapeLayerProvider>,
            );
            for (const end of [2, body.length]) {
                source.current!.setSelectionRange(0, end);
                const data = new window.DataTransfer();
                const cut = new window.ClipboardEvent("cut", {
                    clipboardData: data,
                    cancelable: true,
                    bubbles: true,
                });
                await actFlush(() => { source.current!.dispatchEvent(cut); });
                expect(cut.defaultPrevented).toBe(end === body.length);
                expect(data.getData("application/x-searcher-document")).toBe("");
                expect(source.current!.value).toBe(body);
            }
        } finally {
            await session.destroy();
        }
    }),
);

test.each(["源码", "富文本"])("%s 剪切保留来源，原生附件粘贴不污染撤销栈", (mode) =>
    withMounted(async ({ document, host, render, actFlush }) => {
        const userId = "cut-asset";
        const body = '[报价.pdf](asset://file "attachment")';
        const doc = makeDocumentDto({ id: "from", body });
        const session = createDocumentSession({ userId, documentId: doc.id });
        const source = createRef<HTMLTextAreaElement>();
        const container = createRef<HTMLDivElement>();
        await withMockFetch(async () => okEnvelopeResponse(doc), async () => {
            await session.load();
        });
        const editor = createRef<MarkdownEditorHandle>();
        await render(
            <EscapeLayerProvider>
                {mode === "源码" ? (
                    <textarea className="document-source-textarea" ref={source} defaultValue={body} />
                ) : (
                    <div ref={container} />
                )}
                <DocumentLinks
                    id={doc.id}
                    userId={userId}
                    host={{ current: host }}
                    source={source}
                    editor={editor}
                    session={session}
                    readOnly={false}
                    launcher={createRef()}
                />
            </EscapeLayerProvider>,
        );
        const command = vi.fn(() => false);
        const previous = Object.getOwnPropertyDescriptor(document, "execCommand");
        Object.defineProperty(document, "execCommand", { configurable: true, value: command });
        try {
            if (container.current) {
                editor.current = await createMarkdownEditor(container.current, body, undefined, {
                    plugins: createDocumentExtensions({
                        documentId: doc.id,
                        onUpload: () => Promise.resolve("image"),
                        onError: (message) => { throw new Error(message); },
                    }),
                });
            }
            const view = editor.current?.view;
            if (view) view.dispatch(view.state.tr.setSelection(new AllSelection(view.state.doc)));
            source.current?.select();
            const node = view?.dom ?? source.current!;
            const data = new window.DataTransfer();
            data.setData("text/html", '<div data-notes-attachment-card data-asset-id="other">其他</div>');
            data.setData("text/plain", "其他");
            const paste = new window.ClipboardEvent("paste", { clipboardData: data, cancelable: true, bubbles: true });
            await actFlush(() => { node.dispatchEvent(paste); });
            expect(paste.defaultPrevented).toBe(true);
            expect(command).not.toHaveBeenCalled();
            if (view) expect(undoDepth(view.state)).toBe(0);
            const copied = new window.DataTransfer();
            const cut = new window.ClipboardEvent("cut", { clipboardData: copied, cancelable: true, bubbles: true });
            await actFlush(() => { node.dispatchEvent(cut); });
            expect(cut.defaultPrevented).toBe(true);
            expect(copied.getData("application/x-searcher-document")).toBe(doc.id);
            expect(copied.getData("text/plain")).toContain("asset://file");
            if (view) {
                expect(editor.current!.getMarkdown()).not.toContain("asset://file");
                expect(undo(view.state, view.dispatch)).toBe(true);
                expect(editor.current!.getMarkdown()).toContain("asset://file");
                expect(undoDepth(view.state)).toBe(0);
            } else {
                expect(command).toHaveBeenCalledWith("delete", false, "");
                expect(source.current!.value).toBe(body);
                expect(source.current!.selectionEnd).toBe(body.length);
            }
        } finally {
            if (previous) Object.defineProperty(document, "execCommand", previous);
            else Reflect.deleteProperty(document, "execCommand");
            await editor.current?.destroy();
            await session.destroy();
        }
    }),
);

test.each([
    ["![图](|)", "asset://original", "source"],
    ["正文|", "![图](asset://original)", "target"],
    ["正文|", "![图](asset://original)", ""],
    ["正文|", "![图](&#97;sset://original)", ""],
    ["正文|", "![图](&#97;sset://original)", "target"],
    ["![图](&#97;sset://|)", "original", ""],
    ["![图](/api/documents/source/assets/|)", "original", ""],
    ["![图](asset://|)", "original", "source"],
    ["![图](asset://|)", "original", ""],
    ["[文件][a]\n\n[a]: |", "asset://original", "source"],
])("拒绝片段在最终正文中拼成外部引用 %s", (template, text, origin) =>
    withMounted(async ({ document, host }) => {
        const source = document.createElement("textarea");
        host.appendChild(source);
        source.value = template.replace("|", "");
        const pos = template.indexOf("|");
        source.setSelectionRange(pos, pos);
        const userId = "paste-partial";
        const doc = makeDocumentDto({ id: "target", body: source.value });
        const session = createDocumentSession({ userId, documentId: doc.id });
        await withMockFetch(
            async (url) =>
                okEnvelopeResponse(
                    String(url).endsWith("/assets") ? { items: [] } : doc,
                ),
            async () => {
                await session.load();
                const { revision, editorEpoch } = session.getSnapshot();
                const range = {
                    source,
                    editor: null,
                    from: pos,
                    to: pos,
                    revision,
                    epoch: editorEpoch,
                };
                const data = new window.DataTransfer();
                if (origin)
                    data.setData("application/x-searcher-document", origin);
                data.setData("text/plain", text);
                const event = new window.ClipboardEvent("paste", {
                    clipboardData: data,
                    cancelable: true,
                });
                const notify = vi.fn();
                await handleLinkPaste(
                    event,
                    userId,
                    session,
                    range,
                    () => true,
                    notify,
                );
                expect(event.defaultPrevented).toBe(true);
                expect(notify).toHaveBeenCalledWith(
                    expect.stringContaining("无法核对附件来源"),
                );
                expect(session.getSnapshot().body).toBe(doc.body);
                expect(source.value).toBe(doc.body);
                expect(source.selectionStart).toBe(pos);
            },
        );
        await session.destroy();
    }),
);

test("浏览器拒绝原生编辑时不绕过撤销栈写入，恢复原始选区", () =>
    withMounted(async ({ document, host }) => {
        const source = document.createElement("textarea");
        host.appendChild(source);
        source.value = "前文[[后文";
        source.setSelectionRange(4, 4);
        const session = createDocumentSession({ userId: "links-history" });
        session.edit({ body: source.value });
        const { revision, editorEpoch, body } = session.getSnapshot();
        const range = {
            source,
            editor: null,
            from: 2,
            to: 4,
            revision,
            epoch: editorEpoch,
        };
        const command = Object.getOwnPropertyDescriptor(
            document,
            "execCommand",
        );
        Object.defineProperty(document, "execCommand", {
            configurable: true,
            value: () => false,
        });
        try {
            expect(() =>
                insertLinkContent(session, range, "[示例](/documents/legacy)"),
            ).toThrow("撤销");
            expect(source.value).toBe("前文[[后文");
            expect([source.selectionStart, source.selectionEnd]).toEqual([
                4, 4,
            ]);
            expect(session.getSnapshot().body).toBe(body);
        } finally {
            if (command)
                Object.defineProperty(document, "execCommand", command);
            else Reflect.deleteProperty(document, "execCommand");
            await session.destroy();
        }
    }));

test("源码跨文档粘贴以最终正文校验上限，失败保留选区和待处理输入", () =>
    withMounted(async ({ document, host }) => {
        const source = document.createElement("textarea");
        host.appendChild(source);
        source.value = "原文";
        source.setSelectionRange(1, 1);
        const session = createDocumentSession({ userId: "links-overflow" });
        session.edit({ body: source.value });
        const { revision, editorEpoch } = session.getSnapshot();
        const range = {
            source,
            editor: null,
            from: 1,
            to: 1,
            revision,
            epoch: editorEpoch,
        };
        const paste = "字".repeat(DOCUMENT_BODY_MAX_LENGTH - 1);
        expect(insertLinkContent(session, range, paste, true)).toBe(false);
        expect(session.getSnapshot().rejectedInput).toBe(`原${paste}文`);
        expect(source.value).toBe("原文");
        expect([source.selectionStart, source.selectionEnd]).toEqual([1, 1]);
        await session.destroy();
    }));

test("重锁后迟到的独立复制不回填，不删除其他页面可能正在使用的暂存附件", () =>
    withMounted(async ({ document, host }) => {
        const source = document.createElement("textarea");
        host.appendChild(source);
        source.value = "未改动";
        const doc = makeDocumentDto({ id: "target", body: source.value });
        const userId = "paste-relock";
        const session = createDocumentSession({ userId, documentId: doc.id });
        const pending = Promise.withResolvers<Response>();
        const released = vi.fn();
        const copy = vi.fn();
        let alive = true;
        await withMockFetch(
            async (url, init) => {
                if (init?.method === "POST") {
                    copy(String(url), JSON.parse(String(init.body)));
                    return pending.promise;
                }
                if (init?.method === "DELETE") {
                    released(String(url));
                    return okEnvelopeResponse({ retained: false });
                }
                return okEnvelopeResponse(doc);
            },
            async () => {
                await session.load();
                const { revision, editorEpoch } = session.getSnapshot();
                const range = {
                    source,
                    editor: null,
                    from: 0,
                    to: 0,
                    revision,
                    epoch: editorEpoch,
                };
                const data = new window.DataTransfer();
                data.setData("application/x-searcher-document", "source");
                data.setData("text/plain", "![图](&#97;sset://original)");
                const event = new window.ClipboardEvent("paste", {
                    clipboardData: data,
                    cancelable: true,
                });
                const completion = handleLinkPaste(
                    event,
                    userId,
                    session,
                    range,
                    () => alive,
                    vi.fn(),
                );
                expect(event.defaultPrevented).toBe(true);
                await vi.waitFor(() => {
                    expect(copy).toHaveBeenCalledWith(
                        expect.stringMatching(/\/target\/copy-assets$/),
                        expect.objectContaining({
                            sourceId: "source",
                            body: "![图](&#97;sset://original)",
                        }),
                    );
                });
                alive = false;
                pending.resolve(
                    okEnvelopeResponse({ body: "![图](asset://copied)" }),
                );
                await completion;
                expect(released).not.toHaveBeenCalled();
                expect(session.getSnapshot().body).toBe("未改动");
                expect(session.getSnapshot().saveStatus).toBe("saved");
            },
        );
        await session.destroy();
    }));
