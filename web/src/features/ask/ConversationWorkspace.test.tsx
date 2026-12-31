import { useState } from "react";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import type { AskSession } from "./useAskSession.ts";
import { GenerationStatus } from "./GenerationStatus.tsx";
import { Link } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { PageHostProvider } from "../../app/page-host.tsx";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";
import { ConversationWorkspace } from "./ConversationWorkspace.tsx";
import { makeAiMessage } from "./test-helpers.ts";

const question = makeAiMessage({ id: "question", role: "user" });
function workspace(status: "connecting" | "streaming" | "complete" | "failed" | "interrupted", content: string, session?: AskSession) {
    const messages = status === "connecting" ? [question] : [question, makeAiMessage({
        id: "answer", role: "assistant", parentMessageId: question.id, status, content,
    })];
    return (
        <PageHostProvider host={{
            location: { pathname: "/", hash: "", search: "", state: null, key: "test" },
            navigate: () => {}, active: true, narrow: false, Link,
        }}>
            <EscapeLayerProvider>
                <ConversationWorkspace
                    session={session} imageOnlyActions={session && <div>图片工作台</div>}
                    navigation={session && <GenerationStatus state={session.tasks} owner="u" conversationId="c"
                        onRecover={vi.fn()} onResearch={session.setResearchId} />}
                    conversation={session?.conversation ?? null} allMessages={messages} isStreaming={status === "streaming" || status === "connecting"}
                    draftCommand={{ text: "", version: 0 }} draftKey={0} onDraftChange={() => {}}
                    models={[]} modelOptions={[]} selectedModelId={null} capabilities={null}
                    generationConfig={{}} toolsConfig={{}} onChangeGenerationConfig={() => {}}
                    onChangeToolsConfig={() => {}} onSelectModel={() => {}} onSend={async () => true}
                    onStop={() => {}} onRegenerate={async () => {}} onEditAndResend={async () => {}}
                    onOpenDrawer={() => {}} onRenameConversation={async () => {}} onDeleteConversation={async () => {}}
                    onToggleHistory={async () => {}} onSaveSystemInstruction={async () => {}} onSelectLeafMessage={async () => {}}
                />
            </EscapeLayerProvider>
        </PageHostProvider>
    );
}

test("已读回答不播报，流式增量和等待不重复播报，结束及重试按阶段提示", () =>
    withMounted(async ({ render, actFlush, mustQuery }) => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
        try {
            await render(workspace("complete", "历史回答"));
            const live = mustQuery('.ask-thread__live-status[role="status"]');
            expect(live.textContent).toBe("");
            await render(workspace("connecting", ""));
            expect(live.textContent).toBe("正在连接。");
            await render(workspace("streaming", "部分"));
            expect(live.textContent).toBe("正在生成回答。");
            await render(workspace("streaming", "部分回答"));
            await actFlush(() => { vi.advanceTimersByTime(30_000); });
            expect(live.textContent).toBe("正在生成回答。");
            await render(workspace("failed", "部分回答"));
            expect(live.textContent).toContain("回答生成失败");
            await render(workspace("streaming", "再次"));
            expect(live.textContent).toBe("正在生成回答。");
            await render(workspace("complete", "再次回答"));
            expect(live.textContent).toBe("回答生成完成。");
            await render(workspace("streaming", "新回答"));
            await render(workspace("interrupted", "新回答"));
            expect(live.textContent).toContain("回答已中断");
        } finally {
            vi.useRealTimers();
        }
    }));

function ImageOnlyWorkspace() {
    const [researchId, setResearchId] = useState<string>();
    const session = {
        researchId, setResearchId, can: () => true,
        conversation: { id: "c", userId: "u", title: "历史对话", historyEnabled: true, createdAt: 1, updatedAt: 1 },
        spaces: { catalogEpoch: 1 }, spaceId: null, owner: "u", models: [], view: {},
        tasks: { tasks: [{ taskId: "a", kind: "research", conversationId: "c", status: "unknown", attempts: [], updatedAt: 1 }] },
    } as unknown as AskSession;
    return workspace("complete", "历史回答", session);
}

test("纯图片工作区可从未决任务打开历史研究，关闭详情不停止研究", () => {
    const mutations: string[] = [];
    return withMockFetch(async (input, options) => {
        const path = requestPath(input);
        if (options?.method && options.method !== "GET") mutations.push(path);
        if (path.endsWith("/research/a")) return okEnvelopeResponse({
            request: { plan: "核对指定网页", pages: [], sources: [], web: false },
            task: { status: "running", attempts: [], budget: { maxDurationMs: 300000 } },
            evidence: [], gaps: [], finished: false,
        });
        return okEnvelopeResponse([]);
    }, () => withMounted(async ctx => {
        await ctx.render(<ImageOnlyWorkspace />);
        expect(ctx.host.textContent).toContain("图片工作台");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="research-details"]').click());
        expect(ctx.mustQuery(".research-topic").textContent).toBe("核对指定网页");
        expect(ctx.document.body.textContent).toContain("关闭面板不会中止研究");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="research-close"]').click());
        expect(ctx.document.querySelector(".research-panel")).toBeNull();
        expect(mutations).toEqual([]);
    }));
});

test("图片首轮接管完成前不可切换临时对话", () => withMounted(async ctx => {
    const render = (adoptingImage?: string) => ctx.render(workspace("complete", "历史回答", {
        adoptingImage, conversation: null, choice: { saving: false }, tasks: { tasks: [] },
    } as unknown as AskSession));
    await render("pending");
    await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="menu"]').click());
    const action = () => ctx.mustQuery('[data-ask-action="toggle-history"]');
    expect(action().getAttribute("aria-disabled")).toBe("true");
    await render();
    expect(action().getAttribute("aria-disabled")).not.toBe("true");
}));
