import { Link } from "react-router-dom";
import { ThreadPrimitive } from "@assistant-ui/react";
import { SearcherAssistantRuntimeProvider } from "./assistant-runtime.tsx";
import { SearcherAssistantMessage } from "./SearcherAssistantMessage.tsx";
import { PageHostProvider } from "../../app/page-host.tsx";
import { expect, test } from "vitest";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { makeAiMessage } from "./test-helpers.ts";
import { AnswerActions, AnswerEvidence, SaveAnswerMenu, MessageActions } from "./AnswerActions.tsx";
import type { AskSession } from "./useAskSession.ts";

test.each(["interrupted", "failed", "complete", "report", "image"] as const)("无任务列表时回答栏与详情保持持久状态：%s", (kind) =>
    withMounted(async ({ render, actFlush, document, mustQuery }) => {
        const message = makeAiMessage({
            id: "reply", role: "assistant",
            ...(kind === "report" ? { content: "报告正文已保存在历史中，缺少附件 B" } : {}),
            status: kind === "report" ? "interrupted" : kind === "image" ? "complete" : kind,
            uncertainOutcome: kind !== "image" && kind !== "report",
            excluded: kind === "image",
            parts: kind === "image" ? [{ type: "image-deleted" }] : kind === "report"
                ? [{ type: "research-report", taskId: "research", title: "研究", evidenceCount: 2 }] : [],
        });
        const session = { messages: [message], view: {}, historyEnabled: true, spaceId: null, spaces: { epoch: 1 },
            conversation: { id: message.conversationId } } as unknown as AskSession;
        await render(<PageHostProvider host={{
            location: { pathname: "/", hash: "", search: "", state: null, key: "test" },
            navigate: () => {}, active: true, narrow: false, Link,
        }}><EscapeLayerProvider><AnswerActions session={session}>
            <SearcherAssistantRuntimeProvider isRunning={false} messages={[message]} activeLeafMessageId={message.id}
                draftCommand={{ text: "", version: 0 }} draftKey={0} onDraftChange={() => {}}
                onNewMessage={async () => true} onEditMessage={async () => {}}>
                <ThreadPrimitive.Root><ThreadPrimitive.Messages components={{
                    UserMessage: () => null, AssistantMessage: SearcherAssistantMessage,
                }} /></ThreadPrimitive.Root>
            </SearcherAssistantRuntimeProvider>
        </AnswerActions></EscapeLayerProvider></PageHostProvider>);
        expect(document.querySelector('[data-ask-action="retry"], [data-ask-action="regenerate"]')).toBeNull();
        if (kind === "image") {
            await actFlush(() => mustQuery('[data-ask-action="message-menu"]').click());
            expect(mustQuery('[role="menu"]').textContent).toContain("恢复用于后续回答");
            expect(mustQuery('[role="menu"]').textContent).toContain("收藏消息");
            return;
        }
        if (kind === "report") {
            await actFlush(() => mustQuery('[data-ask-report="research"] > summary').click());
            expect(mustQuery('[data-ask-report="research"][open]').textContent).toContain("缺少附件 B");
            expect(mustQuery('[data-ask-report="research"]').textContent).toContain("默认不发送报告全文");
        }
        const label = kind === "report" ? "部分研究报告" : "结果未知，可能已计费";
        expect(mustQuery('[role="alert"]').textContent).toContain(label);
        await actFlush(() => mustQuery('[aria-label="消息详情"]').click());
        expect(document.body.textContent?.split(label)).toHaveLength(3);
    }));

function SaveTrigger({ session }: { session: AskSession }) {
    return (
        <>
            <SaveAnswerMenu message={session.messages[0]} trigger={<button>保存整条回答</button>} />
            <SaveAnswerMenu message={session.messages[1]} trigger={<button>保存另一条回答</button>} />
            <MessageActions message={session.messages[0]} />
        </>
    );
}

test("从同一回答选区返回后保留编辑和请求键，提交携带工具来源", async () => {
    const writes: { requestId: string; body?: string }[] = [];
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
                id: "reply", role: "assistant", conversationId: "thread", status: "complete", content: "原始回答",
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
        const render = () => ctx.render(
            <PageHostProvider host={{
                location: { pathname: "/", hash: "", search: "", state: null, key: "test" },
                navigate: () => { throw new Error("取消不应导航"); },
                active: true, narrow: false, Link,
            }}>
                <EscapeLayerProvider>
                <section>
                    <AnswerActions session={session}>
                        <SaveTrigger session={session} />
                        <p data-answer-id="reply">原始回答</p>
                        <p data-answer-id="repeat"><strong>a</strong>testtest</p>
                        <p data-answer-id="split"><strong>ab</strong>cd abcd</p>
                        <p data-answer-id="collision"><strong>X</strong> abc a<strong>b</strong>c</p>
                    </AnswerActions>
                </section>
                </EscapeLayerProvider>
            </PageHostProvider>,
        );
        await render();
        const click = (label: string) => ctx.actFlush(() =>
            Array.from(ctx.document.querySelectorAll<HTMLElement>('button, [role="menuitem"]')).find((b) => b.textContent === label)!.click(),
        );
        const open = async (start: number, action = "存为文档") => {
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
            if (action !== "追问" && action !== "复制") {
                await click("更多");
                await click("保存到");
            }
            await click(action);
        };
        const field = () => ctx.mustQuery<HTMLTextAreaElement>("textarea");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="message-menu"]').click());
        expect(ctx.mustQuery('[role="menu"]').textContent).toContain("单独讨论");
        expect(ctx.document.querySelector('[role="dialog"]')).toBeNull();
        await ctx.actFlush(() => { ctx.keyDown(ctx.mustQuery('[role="menuitem"]'), "Escape"); });
        expect(ctx.document.querySelector('[role="menu"]')).toBeNull();
        await click("保存整条回答");
        expect(ctx.mustQuery('[role="menu"]').textContent).toContain("存为文档");
        expect(ctx.document.querySelector('[role="dialog"]')).toBeNull();
        await click("存为文档");
        expect(field().value).toBe("原始回答");
        await click("返回对话");
        const copied: string[] = [];
        Object.defineProperty(ctx.env.win.navigator, "clipboard", {
            configurable: true,
            value: { writeText: async (text: string) => { copied.push(text); } },
        });
        await open(2, "复制");
        expect(copied).toEqual(["回答"]);
        expect(context).toBeUndefined();
        expect(writes).toEqual([]);
        await open(2);
        expect(field().value).toBe("回答");
        await ctx.actFlush(() => {
            Object.getOwnPropertyDescriptor(ctx.env.win.HTMLTextAreaElement.prototype, "value")!
                .set!.call(field(), "编辑过的回答");
            field().dispatchEvent(new window.Event("input", { bubbles: true }));
        });
        await click("创建");
        await click("返回对话");
        const latest = session.messages[0];
        session.messages[0] = { ...latest, unloaded: true, content: "" };
        await render();
        await click("保存另一条回答");
        await click("存为文档");
        expect(field().value).toBe("**a**testtest");
        await ctx.actFlush(() => {
            Object.getOwnPropertyDescriptor(ctx.env.win.HTMLTextAreaElement.prototype, "value")!
                .set!.call(field(), "另一份草稿");
            field().dispatchEvent(new window.Event("input", { bubbles: true }));
        });
        await click("返回对话");
        session.messages[0] = latest;
        await render();
        await open(2, "提取待办");
        expect(field().value).toBe("回答");
        await click("取消");
        await open(2, "存为片段");
        expect(field().value).toBe("回答");
        await click("取消");
        expect(writes).toHaveLength(1);
        await open(2);
        expect(field().value).toBe("编辑过的回答");
        expect(ctx.document.querySelector('[data-ask-action="submit-document"]')).toBeNull();
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="check-document-receipt"]').click());
        expect(writes).toHaveLength(2);
        expect(writes[0].requestId).toBeTruthy();
        expect(writes[1]).toEqual({ requestId: writes[0].requestId });
        expect(writes[0].body).toContain("https://example.org/source");
        expect(writes[0].body).toContain("doc · v4 · 字符 3–6");
        await click("返回对话");
        await click("保存另一条回答");
        await click("存为文档");
        expect(field().value).toBe("另一份草稿");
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
        expect(context).toEqual({ excerptBackground: "test", excerptMessageIds: ["repeat"] });
        session.editor.selection.background = "仅本次 PRIVATE-484";
        await ctx.actFlush(() => {
            const p = ctx.mustQuery('[data-answer-id="split"]');
            const range = ctx.document.createRange();
            range.setStart(p.firstChild!.firstChild!, 0);
            range.setEnd(p.lastChild!, 2);
            ctx.document.getSelection()!.addRange(range);
            ctx.document.dispatchEvent(new window.Event("selectionchange"));
        });
        await click("追问");
        expect(context).toEqual({ background: "仅本次 PRIVATE-484", excerptBackground: "abcd", excerptMessageIds: ["split"] });
        delete session.editor.selection.background;
        await ctx.actFlush(() => {
            const p = ctx.mustQuery('[data-answer-id="collision"]');
            const range = ctx.document.createRange();
            range.setStart(p.childNodes[1], 5);
            range.setEnd(p.lastChild!, 1);
            ctx.document.getSelection()!.addRange(range);
            ctx.document.dispatchEvent(new window.Event("selectionchange"));
        });
        await click("追问");
        expect(context).toEqual({ excerptBackground: "abc", excerptMessageIds: ["collision"] });
        await open(2, "追问");
        expect(context).toEqual({ references: [
            { type: "message", id: "reply", policy: "once", start: 2, end: 4 },
        ] });
    }));
});


test("同一批图片保留已删除槽位，逐格完成时仍按原顺序展示", () =>
    withMounted(async ({ render, mustQuery, document }) => {
        const base = { taskId: "task", size: "1:1", prompt: "湖面" };
        const result = {
            ...base, type: "image-result" as const, imageId: "image", assetId: "asset", sourceId: null,
            modelPk: "model", modelId: "m", providerName: "provider", mimeType: "image/png", bytes: 100,
        };
        const message = makeAiMessage({ id: "task", role: "assistant", content: "", status: "streaming", parts: [
            { ...base, type: "image-pending", position: 1 },
            { type: "image-deleted", position: 2 },
            { ...result, position: 3 },
            { ...base, type: "image-failed", position: 4, uncertain: true },
        ] });
        const show = () => render(<EscapeLayerProvider><AnswerEvidence message={message} /></EscapeLayerProvider>);
        await show();
        const grid = mustQuery(".image-message-grid");
        expect(grid.children).toHaveLength(4);
        expect(grid.children[1].textContent).toContain("图片已删除");
        expect(grid.children[2].querySelector("img")?.alt).toBe("湖面");
        expect(document.body.textContent).not.toContain("重试");
        message.parts![0] = { ...result, position: 1, imageId: "second", prompt: "山间" };
        await show();
        expect(grid.children[0].querySelector("img")?.alt).toBe("山间");
        expect(grid.children[1].textContent).toContain("图片已删除");
        expect(grid.children[2].querySelector("img")?.alt).toBe("湖面");
    }));
