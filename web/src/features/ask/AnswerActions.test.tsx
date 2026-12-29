import { Link } from "react-router-dom";
import { PageHostProvider } from "../../app/page-host.tsx";
import { expect, test } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { AnswerActions } from "./AnswerActions.tsx";
import type { AskSession } from "./useAskSession.ts";

test("从同一回答选区返回后保留编辑和请求键，提交携带工具来源", async () => {
    const writes: { requestId: string; body: string }[] = [];
    await withMockFetch(async (_url, init) => {
        writes.push(JSON.parse(String(init?.body)));
        throw new Error("网络不可用");
    }, () => withMounted(async (ctx) => {
        let context: unknown;
        const session = {
            editor: {
                selection: {}, draft: {},
                replace: (_text: string, next: unknown) => { context = next; },
            },
            view: { setNotice: () => {} },
            spaceId: null,
            spaces: { epoch: 1 },
            conversation: { id: "thread" },
            historyEnabled: true,
            messages: [{
                id: "reply", conversationId: "thread", status: "complete", content: "原始回答",
                parts: [{ type: "sources", sources: [
                    { type: "web", title: "网站", url: "https://example.org/source" },
                    { type: "document", title: "材料", documentId: "doc", version: 4, start: 2, end: 6 },
                ] }],
            }, {
                id: "repeat", conversationId: "thread", status: "complete", content: "**a**testtest",
            }, {
                id: "split", conversationId: "thread", status: "complete", content: "**ab**cd abcd",
            }, {
                id: "collision", conversationId: "thread", status: "complete", content: "**X** abc a**b**c",
            }],
        } as unknown as AskSession;
        await ctx.render(
            <PageHostProvider host={{
                location: { pathname: "/", hash: "", search: "", state: null, key: "test" },
                navigate: () => { throw new Error("取消不应导航"); },
                active: true, narrow: false, Link,
            }}>
                <EscapeLayerProvider>
                <section>
                    <AnswerActions session={session}>
                        <p data-answer-id="reply">原始回答</p>
                        <p data-answer-id="repeat"><strong>a</strong>testtest</p>
                        <p data-answer-id="split"><strong>ab</strong>cd abcd</p>
                        <p data-answer-id="collision"><strong>X</strong> abc a<strong>b</strong>c</p>
                    </AnswerActions>
                </section>
                </EscapeLayerProvider>
            </PageHostProvider>,
        );
        const click = (label: string) => ctx.actFlush(() =>
            Array.from(ctx.document.querySelectorAll("button")).find((b) => b.textContent === label)!.click(),
        );
        const open = async (start: number, action = "存文档") => {
            await ctx.actFlush(() => {
                const text = ctx.mustQuery("[data-answer-id]").firstChild!;
                const range = ctx.document.createRange();
                range.setStart(text, start);
                range.setEnd(text, start + 2);
                const selection = ctx.document.getSelection()!;
                selection.removeAllRanges();
                selection.addRange(range);
                ctx.document.dispatchEvent(new window.Event("selectionchange"));
            });
            await click(action);
        };
        await open(2);
        const field = () => ctx.mustQuery<HTMLTextAreaElement>("textarea");
        expect(field().value).toBe("回答");
        await ctx.actFlush(() => {
            Object.getOwnPropertyDescriptor(ctx.env.win.HTMLTextAreaElement.prototype, "value")!
                .set!.call(field(), "编辑过的回答");
            field().dispatchEvent(new window.Event("input", { bubbles: true }));
        });
        await click("创建");
        await click("返回对话");
        await open(2, "提取待办");
        await click("取消");
        await open(2);
        expect(field().value).toBe("编辑过的回答");
        await ctx.actFlush(() => ctx.mustQuery<HTMLButtonElement>('button[type="submit"]').click());
        expect(writes).toHaveLength(2);
        expect(writes[0].requestId).toBeTruthy();
        expect(writes[1]).toEqual(writes[0]);
        expect(writes[0].body).toContain("https://example.org/source");
        expect(writes[0].body).toContain("doc · v4 · 字符 3–6");
        await click("返回对话");
        await open(0);
        expect(field().value).toBe("原始");
        await click("返回对话");
        await ctx.actFlush(() => {
            const text = ctx.mustQuery('[data-answer-id="repeat"]').lastChild!;
            const range = ctx.document.createRange();
            range.setStart(text, 4);
            range.setEnd(text, 8);
            const selection = ctx.document.getSelection()!;
            selection.removeAllRanges();
            selection.addRange(range);
            ctx.document.dispatchEvent(new window.Event("selectionchange"));
        });
        await click("追问");
        expect(context).toEqual({ background: "test" });
        await ctx.actFlush(() => {
            const p = ctx.mustQuery('[data-answer-id="split"]');
            const range = ctx.document.createRange();
            range.setStart(p.firstChild!.firstChild!, 0);
            range.setEnd(p.lastChild!, 2);
            ctx.document.getSelection()!.addRange(range);
            ctx.document.dispatchEvent(new window.Event("selectionchange"));
        });
        await click("追问");
        expect(context).toEqual({ background: "abcd" });
        await ctx.actFlush(() => {
            const p = ctx.mustQuery('[data-answer-id="collision"]');
            const range = ctx.document.createRange();
            range.setStart(p.childNodes[1], 5);
            range.setEnd(p.lastChild!, 1);
            ctx.document.getSelection()!.addRange(range);
            ctx.document.dispatchEvent(new window.Event("selectionchange"));
        });
        await click("追问");
        expect(context).toEqual({ background: "abc" });
        await open(2, "追问");
        expect(context).toEqual({ references: [
            { type: "message", id: "reply", policy: "once", start: 2, end: 4 },
        ] });
    }));
});
