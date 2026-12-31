import { Link } from "react-router-dom";
import { expect, test, vi } from "vitest";
import { PageHostProvider } from "../../app/page-host.tsx";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";
import { ConversationWorkspace } from "./ConversationWorkspace.tsx";
import { makeAiMessage } from "./test-helpers.ts";

const question = makeAiMessage({ id: "question", role: "user" });
function workspace(status: "connecting" | "streaming" | "complete" | "failed" | "interrupted", content: string) {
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
                    conversation={null} allMessages={messages} isStreaming={status === "streaming" || status === "connecting"}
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
