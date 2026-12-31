import { expect, it, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { makeAiMessage } from "./test-helpers.ts";
import { useChatTasks } from "./useChatTasks.ts";
import type { ImageResultPart } from "@shared/ai/image-studio.ts";

const result: ImageResultPart = {
    type: "image-result", taskId: "pic", imageId: "saved", assetId: "asset", sourceId: "original",
    prompt: "edit", modelPk: "model", modelId: "m", providerName: "p", size: "1024x1024",
    mimeType: "image/png", position: 1, requestedCount: 2, bytes: 5,
};
const task = {
    taskId: "pic", conversationId: "origin", kind: "image-editing", modelId: "m", seq: 1,
    generation: 1, createdAt: 10, updatedAt: 11, attempts: [], status: "partial", resultId: null,
    progress: { count: 2, saved: 1, failed: [2] },
};
it("stops an inaccessible chat after refreshing without offering any content actions", async () => {
    await withMounted(async ({ render, actFlush, mustQuery, query, document }) => {
        // Load dialog components after withMounted installs the DOM.
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const { TaskTray } = await import("./TaskTray.tsx");
        const control = { taskId: "hidden", status: "running", redacted: true };
        const fetch = vi.spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(Response.json({ status: true, data: [control] }))
            .mockResolvedValueOnce(Response.json({ status: true, data: { ...control, status: "cancel_requested" } }));
        function Tray() {
            const state = useChatTasks({ accountId: "user", conversationId: "origin", epoch: 0,
                onSettled: vi.fn(), onLease: vi.fn() });
            return <EscapeLayerProvider>
                <TaskTray state={state} onOpen={vi.fn()} owner="user" spaceId={null} historyEnabled
                    conversation={null} viewedLeaf={null} />
            </EscapeLayerProvider>;
        }
        try {
            await render(<Tray />);
            await actFlush(() => mustQuery('[data-ask-action="tasks"]').click());
            expect(document.body.textContent).toContain("任务详情不可用");
            expect(query('[data-ask-action="open-task"]')).toBeNull();
            expect(query('[data-ask-action="recover-question"]')).toBeNull();
            await actFlush(() => mustQuery('[data-ask-task="hidden"] [data-ask-action="cancel-task"]').click());
            expect(fetch).toHaveBeenLastCalledWith("/api/ai/tasks/hidden/cancel", expect.objectContaining({ method: "POST" }));
            expect(query('[data-ask-task="hidden"]')).toBeNull();
            expect(document.body.textContent).toContain("暂无任务");
        } finally {
            fetch.mockRestore();
        }
    });
});
it("only restores a failed image from its own saved sibling into an unsent single-image draft", async () => {
    await withMounted(async ({ render, actFlush, mustQuery, query, document }) => {
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const { TaskTray } = await import("./TaskTray.tsx");
        const open = vi.fn(), draft = vi.fn();
        window.addEventListener("searcher:image-part", (event) => draft((event as CustomEvent).detail));
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({
            status: true, data: [task, { ...task, taskId: "running", status: "running" }],
        }));
        function Tray({ conversationId, leaf = "a" }: { conversationId: string; leaf?: string }) {
            const state = useChatTasks({ accountId: "user", conversationId: "origin", epoch: 0,
                onSettled: vi.fn(), onLease: vi.fn() });
            return <EscapeLayerProvider>
                <output>{state.active || state.running || state.recovering ? "busy" : "free"}</output>
                <TaskTray state={state} onOpen={open} owner="user" spaceId={null} historyEnabled viewedLeaf="pic"
                    conversation={{ id: conversationId, userId: "user", activeLeafMessageId: leaf,
                        historyEnabled: true, title: "test", createdAt: 10, updatedAt: 11 }}
                    imageResults={[makeAiMessage({ role: "user", id: "q", conversationId, parentMessageId: "a" }), makeAiMessage({
                    role: "assistant", id: "pic", conversationId, parts: [result], parentMessageId: "q",
                })]} />
            </EscapeLayerProvider>;
        }
        try {
            await render(<Tray conversationId="other" />);
            const click = (selector: string) => actFlush(() => mustQuery(selector).click());
            await click('[data-ask-action="tasks"]');
            expect(mustQuery("output").textContent).toBe("free");
            expect(document.body.textContent).toContain("已保存 1/2 张");
            expect(query('[data-ask-action="recover-image"]')).toBeNull();
            expect(query('[data-ask-action="recover-question"]')).toBeNull();
            await click('[data-ask-task="pic"] [data-ask-action="open-task"]');
            expect(open).toHaveBeenCalledWith("origin", "pic");
            await render(<Tray conversationId="origin" leaf="b" />);
            await click('[data-ask-action="tasks"]');
            expect(query('[data-ask-action="recover-image"]')).toBeNull();
            expect(document.body.textContent).toContain("从这里继续");
            expect(draft).not.toHaveBeenCalled();
            await render(<Tray conversationId="origin" />);
            await click('[data-ask-action="recover-image"]');
            expect(draft).toHaveBeenCalledExactlyOnceWith({ count: 1, prompt: "edit", sourceId: "original",
                edit: true, modelPk: "model", size: "1024x1024" });
            expect(fetch).toHaveBeenCalledTimes(1);
        } finally {
            fetch.mockRestore();
        }
    });
});

it("fetches an unsaved failed request only on selection and discards a late response after switching scope", async () => {
    await withMounted(async ({ render, actFlush, mustQuery }) => {
        const { EscapeLayerProvider } = await import("../../components/ui/escape-layer-stack.tsx");
        const { TaskTray } = await import("./TaskTray.tsx");
        const failed = { ...task, status: "failed", kind: "image-generation", conversationId: null,
            progress: { count: 2, saved: 0, failed: [1, 2] } };
        const detail = { count: 1, prompt: "paint", edit: false, sourceId: null, modelPk: "model", size: "1024x1024" };
        const delayed = Promise.withResolvers<Response>();
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ status: true, data: [failed] }))
            .mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(Response.json({ status: true, data: detail }));
        const draft = vi.fn();
        window.addEventListener("searcher:image-part", draft);
        function Tray({ spaceId }: { spaceId: string | null }) {
            const state = useChatTasks({ accountId: "user", conversationId: null, epoch: 0, onSettled: vi.fn(), onLease: vi.fn() });
            return <EscapeLayerProvider><TaskTray state={state} onOpen={vi.fn()} owner="user" conversation={null}
                historyEnabled spaceId={spaceId} viewedLeaf={null} imageResults={[]} /></EscapeLayerProvider>;
        }
        try {
            const click = (selector: string) => actFlush(() => mustQuery(selector).click());
            await render(<Tray spaceId={null} />);
            await click('[data-ask-action="tasks"]');
            expect(fetch).toHaveBeenCalledTimes(1);
            await click('[data-ask-action="recover-image"]');
            expect(fetch.mock.calls[1]![0]).toBe("/api/ai/tasks/pic/image-draft");
            expect(new Headers(fetch.mock.calls[1]![1]?.headers).get("X-Expected-User-Id")).toBe("user");
            await render(<Tray spaceId="elsewhere" />);
            await actFlush(() => delayed.resolve(Response.json({ status: true, data: detail })));
            expect(draft).not.toHaveBeenCalled();
            await render(<Tray spaceId={null} />);
            await click('[data-ask-action="recover-image"]');
            expect(draft).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail }));
            expect(fetch).toHaveBeenCalledTimes(3);
        } finally {
            window.removeEventListener("searcher:image-part", draft);
            fetch.mockRestore();
        }
    });
});
