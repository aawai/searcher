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
            }],
        } as unknown as AskSession;
        await ctx.render(
            <EscapeLayerProvider>
                <section>
                    <AnswerActions session={session}>
                        <p data-answer-id="reply">原始回答</p>
                        <p data-answer-id="repeat"><strong>a</strong>testtest</p>
                    </AnswerActions>
                </section>
            </EscapeLayerProvider>,
        );
        const click = (label: string) => ctx.actFlush(() =>
            Array.from(ctx.document.querySelectorAll("button")).find((b) => b.textContent === label)!.click(),
        );
        const open = async (start: number) => {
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
            await click("存文档");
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
        await open(2);
        expect(field().value).toBe("编辑过的回答");
        await click("创建");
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
    }));
});
