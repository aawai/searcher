import { useState } from "react";
import { latestChatReply, resolveConversationModelFallback } from "../../app/ask-model-fallback.ts";
import { afterEach, expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import * as access from "./ai-access.tsx";
import { DraftStore, scopeKey } from "./draft-store.ts";
import { deviceKey, ownerPrefix, epochKey } from "../../app/session-drafts.ts";
import * as network from "../../lib/api.ts";
import * as appState from "../../app/state.tsx";
import type { DocumentUpdatedEvent } from "@shared/documents.ts";
import * as chat from "./useChatTasks.ts";
import * as spaces from "./SpaceNavigator.tsx";
import { useAskCapabilities } from "./useAskCapabilities.ts";
import { notifyAiCapabilitiesChanged } from "../omnibox/useAiModels.ts";
import type { SendChatRequestOptions } from "./useAskStream.ts";
import { useAskSession, type AskSession } from "./useAskSession.ts";
import { useConversationHistory } from "./useConversationHistory.ts";
import { useAskFeedback } from "./useAskFeedback.ts";
import { makeAiMessage } from "./test-helpers.ts";
import type { ConversationFullData } from "./types.ts";
import type { ContextPreview, ContextSelection } from "@shared/ai/context.ts";

const task = {
    taskId: "pending",
    kind: "chat" as const,
    conversationId: "old",
    progress: { meta: { conversationId: "old", assistantMessageId: "answer" } },
};
const imageInputs = [{ id: "img", name: "sample.png", type: "image" as const, mimeType: "image/png", data: "data:image/png;base64,YQ==" }];
const message = makeAiMessage({ id: "user", role: "user" });
const answer = makeAiMessage({
    id: "answer",
    role: "assistant",
    parentMessageId: "user",
    context: {
        references: [{ type: "document", id: "original", version: 1 }],
        mode: "strict",
        reading: "full",
    } as unknown as ContextPreview,
});
afterEach(() => vi.restoreAllMocks());
function fixture(existing = false, routeId?: string, queued = false, spaceId?: string, original = answer,
    messages = [message, original], pinnedReferences?: ConversationFullData["conversation"]["pinnedReferences"]) {
    const read = vi.spyOn(network, "api").mockResolvedValue([]);
    vi.spyOn(spaces, "useSpaces").mockReturnValue({
        spaces: [{ id: "space", name: "Work" }],
        epoch: 0,
    } as unknown as ReturnType<typeof spaces.useSpaces>);
    vi.spyOn(chat, "useChatTasks").mockReturnValue({
        tasks: [task], active: queued ? task : null, running: queued ? task : null,
    } as unknown as chat.ChatTaskState);
    const inputRef = { current: "" };
    const epoch = { current: 0 };
    const retryOpen = vi.fn();
    const adopt = vi.fn();
    const sendImmediate = vi.fn(async () => true);
    const isCurrent = () => true;
    let session!: AskSession;
    let sidebar!: ReturnType<typeof useConversationHistory>;
    const models = ["model", "special", "space-model"].map((id, i) => ({
        id, modelId: id, providerId: "p-" + id, enabled: true, visibleToUsers: true,
        supportsStreaming: true, supportsText: true, supportsVision: i > 0,
        fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
        supportsTools: i > 0, supportsReasoning: i > 0, reasoningEfforts: i ? ["high"] : [],
        nativeWebSearchMode: i ? "gemini_native" : "disabled",
    }));
    function Editor({ owner = "owner", pinned = false, tools = {}, effort, ready = true, handoff, runtime }: {
        runtime?: ReturnType<typeof useAskCapabilities>;
        owner?: string; pinned?: boolean; tools?: object; effort?: string; ready?: boolean;
        handoff?: { takeDraft: () => unknown };
    }) {
        const [selected, select] = useState("model");
        const [manual, setManual] = useState(false);
        const [cleared, setCleared] = useState(false);
        const [instruction, setInstruction] = useState<string | null>("private");
        const [data, setData] = useState<ConversationFullData | null>(
            existing ? {
                conversation: { id: "c-1", activeLeafMessageId: "answer", historyEnabled: true, spaceId, pinnedReferences, title: "chat", updatedAt: 1 },
                messages,
            } as ConversationFullData : null,
        );
        const feedback = useAskFeedback(owner, routeId);
        sidebar = useConversationHistory(owner, () => feedback.channel.history(null));
        const { loadHistory } = sidebar;
        session = useAskSession({
            loadHistory, data, setData, routeId, inputRef, epoch, instruction, retryOpen,
            sendImmediate, feedback,
            host: { location: { search: "" } },
            leaseOwner: { forget: vi.fn() },
            ready, aiHandoff: handoff,
            historyEnabled: true,
            accountId: owner,
            recipient: () => ({ model: models.find(m => m.id === selected), modelPinned: pinned || manual }),
            choice: {
                value: { modelPk: pinned || manual ? selected : null }, tools, adopt,
                change: ({ modelPk }: { modelPk: string }) => { setManual(true); select(modelPk); },
            },
            tools, generation: { reasoningEffort: cleared ? undefined : effort }, models,
            clearReasoning: () => setCleared(true),
            runtime: runtime ?? { status: "ready", isCurrent, data: { defaults: { chat: "model", vision: "special", tools: "special",
                reasoning: "special", nativeWebSearch: "special" }, tools: {} } },
            attachments: { current: 0 },
            requestDraftSwitch: (proceed: () => void) => proceed(),
            onDraftSwitch: () => {
                setInstruction(null);
                epoch.current++;
            },
            replaceDraft: (text: string) => { inputRef.current = text; },
            closeDrawer: () => {},
            setHistoryEnabled: () => {},
            onDefault: select,
        } as unknown as Parameters<typeof useAskSession>[0]);
        return null;
    }
    return {
        Editor, models, read, sendImmediate, retryOpen, epoch, adopt,
        get session() { return session; },
        get history() { return sidebar.history; },
        get loadHistory() { return sidebar.loadHistory; },
    };
}

test("a superseded history failure does not leave a banner after the latest refresh succeeds", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        const first = Promise.withResolvers<unknown>();
        const latest = Promise.withResolvers<unknown>();
        f.read.mockReturnValueOnce(first.promise).mockReturnValueOnce(latest.promise);
        f.session.refreshHistory();
        f.session.refreshHistory();
        await actFlush(() => first.reject(new Error("obsolete failure")));
        const rows = [{ id: "c-2", title: "latest" }];
        await actFlush(() => latest.resolve(rows));
        expect(f.history).toEqual(rows);
        expect(f.session.feedback.messages.history).toBeUndefined();
        f.read.mockRejectedValueOnce(new Error("offline"));
        await actFlush(() => f.session.refreshHistory());
        expect(f.session.feedback.messages.history).toBe("网络异常，请重试");
        await actFlush(() => f.session.feedback.channel.report("lease", "续租失败"));
        f.read.mockResolvedValueOnce(rows);
        await actFlush(() => f.loadHistory("silent"));
        expect(f.session.feedback.messages).toEqual({ lease: "续租失败" });
    });
});

test("找回问题保留未解决的历史错误，重新读取对话才清除读取错误", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        const conversation = f.session.conversation;
        f.read.mockRejectedValueOnce(new TypeError("offline"));
        await actFlush(() => f.session.view.refresh());
        expect(f.session.feedback.messages.read).toBeTruthy();
        f.read.mockRejectedValueOnce(new TypeError("offline"));
        await actFlush(() => f.session.refreshHistory());
        await actFlush(() => {
            f.session.editor.onDraftChange("  ");
            f.session.editor.draft.attachments(1);
            f.session.feedback.channel.send("发送中断");
        });
        await actFlush(() => f.session.recoverQuestion("queued-question"));
        expect(f.session.editor.draft.current).toMatchObject({ text: "  \nqueued-question", attachments: true });
        expect(f.session.feedback.messages.send).toBeUndefined();
        expect(f.session.feedback.messages).toMatchObject({
            read: expect.any(String), history: expect.any(String), recovered: expect.any(String),
        });
        f.read.mockResolvedValueOnce({ conversation, messages: [message, answer] });
        await actFlush(() => f.session.view.refresh());
        expect(f.session.feedback.messages.read).toBeUndefined();
        expect(f.session.feedback.messages.history).toBeTruthy();
        expect(f.session.feedback.messages.recovered).toBeTruthy();
        expect(f.sendImmediate).not.toHaveBeenCalled();
    }));

test("恢复文字不会清除未核对的发送风险；重新核对不抹去附件提示，换稿后提示失效", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        await actFlush(() => f.session.delivery.requireReview("资料已变更"));
        await actFlush(() => f.session.recoverQuestion("queued-question"));
        expect(f.session.feedback.messages).toMatchObject({ send: "资料已变更", recovered: expect.any(String) });
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(() => f.session.delivery.preview({ previewId: "ok", problems: [] } as unknown as ContextPreview, "queued-question"));
        expect(f.session.feedback.messages.send).toBeUndefined();
        expect(f.session.feedback.messages.recovered).toContain("附件");
        await actFlush(() => f.session.editor.draft.clear());
        expect(f.session.feedback.messages.recovered).toBeUndefined();
        expect(f.sendImmediate).not.toHaveBeenCalled();
    }));

test("moving a conversation uses the instruction belonging to the accepted revision", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        const saved = {
            id: "c-1", userId: "owner", historyEnabled: true, title: "chat",
            revision: 1, createdAt: 1, updatedAt: 2, systemInstruction: "old",
        };
        await actFlush(() => f.session.moved(saved));
        expect(f.session.delivery.build("first").systemInstruction).toBe("old");
        const moved = {
            ...saved, revision: 3, updatedAt: 4, spaceId: "space", systemInstruction: null,
            title: "Renamed before moving", titleManual: true,
        };
        f.read.mockResolvedValueOnce([moved]);
        await actFlush(() => f.session.moved(moved));
        expect(f.history).toEqual([moved]);
        expect(f.session.delivery.build("next").systemInstruction).toBeUndefined();
        await actFlush(() => f.session.moved(saved));
        expect(f.session.delivery.build("again").systemInstruction).toBeUndefined();
        expect(f.session.conversation?.title).toBe(moved.title);
    });
});

test("移出空间后立即恢复文档检索，不沿用已清除的固定材料", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture(true, undefined, false, "space", answer, [message, answer], [{ type: "document", id: "old" }]);
        await render(<f.Editor tools={{ documents: true }} />);
        expect(f.session.delivery.build("移动前")).toMatchObject({ modelId: "model", tools: { documents: false } });
        await actFlush(() => f.session.moved({
            id: "c-1", userId: "owner", historyEnabled: true, title: "chat", spaceId: null,
            revision: 2, createdAt: 1, updatedAt: 2,
        }));
        expect(f.session.delivery.build("移动后")).toMatchObject({ modelId: "special", tools: { documents: true } });
    }));

test("only a successful silent refresh supersedes a user refresh failure", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        for (const success of [true, false]) {
            const pin = Promise.withResolvers<unknown>();
            const stream = Promise.withResolvers<unknown>();
            f.read.mockReturnValueOnce(pin.promise).mockReturnValueOnce(stream.promise);
            f.session.refreshHistory();
            const silent = f.loadHistory("silent").catch(() => {});
            await actFlush(async () => {
                if (success) stream.resolve([{ id: "c-1", pinnedAt: 100 }]);
                else stream.reject(new Error("offline"));
                await silent;
                pin.reject(new Error("offline"));
            });
            expect(f.session.feedback.messages.history).toBe(success ? undefined : "网络异常，请重试");
            expect(f.history).toEqual([{ id: "c-1", pinnedAt: 100 }]);
        }
    });
});
test("analysis rechecks changed rollout before submitting", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const permission = vi.spyOn(access, "useAiAccess").mockReturnValue(() => true);
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => {
            f.session.editor.update({ reading: "analyze" });
        });
        const pending = Promise.withResolvers<{ problems: string[]; previewId: string }>();
        f.read.mockReturnValueOnce(pending.promise);
        let sent!: Promise<boolean>;
        await actFlush(() => { sent = f.session.delivery.send("question"); });
        permission.mockReturnValue((name) => name !== "chat");
        await render(<f.Editor />);
        await actFlush(() => { pending.resolve({ problems: [], previewId: "review" }); });
        expect(await sent).toBe(false);
        expect(f.sendImmediate).not.toHaveBeenCalled();
    });
});

test("首发未绑定期间不允许更改接收方或授权，发送失败后可重新选择", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        const pending = Promise.withResolvers<boolean>();
        f.sendImmediate.mockReturnValueOnce(pending.promise);
        await render(<f.Editor />);
        expect(f.session.enableWebSearch).toBeDefined();
        let sent!: Promise<boolean>;
        await actFlush(() => { sent = f.session.delivery.send("初次发送"); });
        expect(f.session.choice.saving).toBe(true);
        expect(f.session.enableWebSearch).toBeUndefined();
        await actFlush(() => {
            expect(f.session.apply({ draft: "保留在工作台", notes: [], tool: "webSearch" })).toBe(false);
        });
        await actFlush(async () => { pending.resolve(false); expect(await sent).toBe(false); });
        expect(f.session.choice.saving).toBeFalsy();
        expect(f.session.enableWebSearch).toBeDefined();
    });
});

test("late acceptance after unmount removes only the submitted revision", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        const pending = Promise.withResolvers<boolean>();
        f.sendImmediate.mockImplementationOnce(async (...args: unknown[]) => {
            const accepted = await pending.promise;
            if (accepted) (args[2] as SendChatRequestOptions).onMeta?.({
                type: "meta", conversationId: "accepted", userMessageId: "q", assistantMessageId: "a",
            });
            return accepted;
        });
        await render(<f.Editor />);
        await actFlush(() => {
            f.session.editor.onDraftChange("sent");
        });
        let sent!: Promise<boolean>;
        await actFlush(() => { sent = f.session.delivery.send("sent"); });
        expect(f.sendImmediate).toHaveBeenCalledOnce();
        await actFlush(() => f.session.editor.onDraftChange("next"));
        await render(null);
        pending.resolve(true);
        expect(await sent).toBe(true);
        await render(<f.Editor />);
        expect(f.session.editor.draft.alternatives.map((r) => r.text)).toEqual(["next"]);
    });
});

test("restoring a rendered excerpt rechecks only its origin and never restores the unselected answer", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.replace("explain", {
            excerptBackground: "selected-457", excerptMessageIds: ["answer"],
        }));
        await render(null);
        f.read.mockClear();
        await render(<f.Editor />);
        expect(f.session.editor.missingBackground).toBe(true);
        expect(f.session.delivery.disabled).toBe(true);
        expect(f.session.editor.selection.background).toBeUndefined();
        expect(f.session.editor.selection.excerptBackground).toBeUndefined();
        const check = f.read.mock.calls.find(([path]) => path === "/api/ai/context/references");
        expect(JSON.parse(String(check?.[1]?.body)).context).toEqual({ references: [], excerptMessageIds: ["answer"] });
        await actFlush(f.session.editor.dismissBackground);
        expect(f.session.delivery.build("explain").context?.excerptMessageIds).toEqual(["answer"]);
        await render(null);
        await render(<f.Editor />);
        expect(f.session.editor.missingBackground).toBe(false);
        expect(f.session.editor.selection.excerptMessageIds).toEqual(["answer"]);
    });
});

test("bringing back a conclusion keeps the missing main background restriction", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.replace("main", { background: "private" }));
        await actFlush(() => f.session.view.startSide("answer"));
        expect(f.session.editor.missingBackground).toBe(false);
        await actFlush(() => {
            f.session.view.back();
            f.session.setBring(["conclusion"]);
        });
        expect(f.session.editor.draft.current?.limits?.hadBackground).toBe(true);
        expect(f.session.editor.selection.references?.[0].id).toBe("conclusion");
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(f.session.editor.dismissBackground);
        expect(f.session.editor.missingBackground).toBe(false);
        expect(f.session.delivery.disabled).toBe(false);
    });
});

for (const quota of [false, true]) test("a remote edit preserves the local background but requires a choice before sending, quota recovery: " + quota, async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.replace("question", { background: "private" }));
        const local = f.session.editor.draft.current!;
        const writer = new DraftStore("owner");
        const close = writer.connect(() => {});
        let previous = local;
        if (quota) {
            const blocked = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
            previous = writer.save(local.scope, false, previous, { ...local, text: "offline" })!;
            blocked.mockRestore();
        }
        const other = writer.save(local.scope, false, previous, { ...local, text: "edited" })!;
        close();
        const prefix = ownerPrefix("owner") + "data:" + localStorage.getItem(deviceKey) + ":" + scopeKey(local.scope);
        await actFlush(() => {
            for (const [key, value] of [[prefix + other.revision, JSON.stringify(other)], [prefix + local.revision, null]])
                window.dispatchEvent(Object.assign(new window.Event("storage"), { key, newValue: value }));
        });
        expect(f.session.editor.selection.background).toBe("private");
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(async () => {
            await actFlush(async () => { expect(await f.session.delivery.send("question")).toBe(false); });
        });
        expect(f.sendImmediate).not.toHaveBeenCalled();
        await actFlush(() => f.session.editor.draft.choose(local));
        expect(f.session.delivery.disabled).toBe(false);
        expect(f.session.editor.selection.background).toBe("private");
        const reopened = new DraftStore("owner");
        const disconnect = reopened.connect(() => {});
        expect(reopened.list().map(r => r.text)).toEqual(["question"]);
        disconnect();
    });
});

for (const quota of [false, true]) test("a remote space move forks local-only content, quota recovery: " + quota, async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.session.setNewSpace("gone"));
        await actFlush(() => {
            f.session.editor.replace("local", quota ? { background: "private" } : {});
            if (!quota) f.session.editor.draft.attachments(1);
        });
        const local = f.session.editor.draft.current!;
        const identity = f.session.editor.draft.identity;
        const writer = new DraftStore("owner");
        const close = writer.connect(() => {});
        const target = { conversationId: null, branchId: null, newId: "moved" };
        let previous = local;
        if (quota) {
            const blocked = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
            previous = writer.save(target, false, local, local)!;
            blocked.mockRestore();
        }
        const moved = writer.save(target, false, previous, { ...local, text: "remote" })!;
        close();
        const prefix = ownerPrefix("owner") + "data:" + localStorage.getItem(deviceKey) + ":";
        const notify = (record: typeof local, newValue: string | null) => {
            const key = prefix + scopeKey(record.scope) + record.revision;
            window.dispatchEvent(Object.assign(new window.Event("storage"), { key, newValue }));
        };
        await actFlush(() => {
            notify(moved, JSON.stringify(moved));
            notify(local, null);
        });
        expect(f.session.editor.draft.identity).toBe(identity);
        expect(f.session.editor.draft.current).toBe(local);
        expect(f.session.editor.draft.missing).toBe(false);
        expect(f.session.delivery.disabled).toBe(true);
        expect(f.session.editor.draft.versions).toEqual([local]);
        await actFlush(() => {
            if (quota) f.session.editor.draft.choose(local);
            else f.session.editor.onDraftChange("edited");
        });
        if (quota) expect(f.session.editor.selection.background).toBe("private");
        const reopened = new DraftStore("owner");
        const disconnect = reopened.connect(() => {});
        expect(reopened.list()).toHaveLength(2);
        expect(reopened.get(moved.revision)).toMatchObject({ scope: target, text: "remote" });
        expect(reopened.get(f.session.editor.draft.current!.revision)).toMatchObject({
            scope: local.scope, text: quota ? "local" : "edited", attachments: !quota,
        });
        expect(JSON.stringify(reopened.list())).not.toContain("private");
        disconnect();
    });
});

test("an unopened orphan space draft can be moved explicitly without replacing the independent draft", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.session.setNewSpace("space"));
        await actFlush(() => f.session.editor.replace("recover", { mode: "strict" }));
        await render(null);
        await render(<f.Editor />);
        expect(f.session.editor.draft.alternatives).toEqual([]);
        await render(null);
        vi.mocked(spaces.useSpaces).mockReturnValue({ spaces: [], epoch: 1 } as unknown as ReturnType<typeof spaces.useSpaces>);
        await render(<f.Editor />);
        const failure = vi.spyOn(window.localStorage, "setItem").mockImplementationOnce(() => {
            throw new Error("quota");
        });
        await actFlush(() => f.session.editor.onDraftChange("failed"));
        failure.mockRestore();
        await actFlush(() => f.session.editor.onDraftChange("independent"));
        const draft = f.session.editor.draft;
        expect(draft.alternatives[0]?.text).toBe("recover");
        await actFlush(() => draft.choose(draft.alternatives[0]));
        expect(f.session.editor.draft.current?.scope.branchId).toBeNull();
        expect(f.session.editor.draft.current?.text).toBe("recover");
        expect(f.session.editor.selection.mode).toBe("strict");
        expect(f.session.editor.draft.alternatives.map((r) => r.text)).toEqual(["independent"]);
        await actFlush(() => f.session.editor.draft.capture()());
        await render(null);
        await render(<f.Editor />);
        expect(f.session.editor.draft.alternatives.map((r) => r.text)).toEqual(["independent"]);
    });
});

test("failed submission keeps the sent revision and edits; restoring requires the actual file", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => {
            f.session.editor.onDraftChange("A");
            f.session.editor.draft.attachments(1);
            f.session.setVision(true);
        });
        const pending = Promise.withResolvers<boolean>();
        f.sendImmediate.mockReturnValueOnce(pending.promise);
        let sent!: Promise<boolean>;
        await actFlush(async () => {
            expect(await f.session.delivery.send("A")).toBe(false);
        });
        await actFlush(() => {
            sent = f.session.delivery.send("A", [{
                id: "image", name: "image.png", type: "image", mimeType: "image/png", data: "data:image/png;base64,YQ==",
            }]);
        });
        expect(f.sendImmediate).toHaveBeenCalledOnce();
        await actFlush(() => {
            f.session.editor.onDraftChange("B");
            f.session.editor.draft.attachments(0);
        });
        await actFlush(async () => {
            pending.reject(new Error("rejected"));
            expect(await sent).toBe(false);
        });
        const d = f.session.editor.draft;
        expect(d.current?.text).toBe("B");
        expect(d.current?.attachments).toBe(false);
        const saved = d.versions.find((r) => r.text === "A")!;
        expect(saved.attachments).toBe(true);
        await actFlush(() => d.choose(saved));
        expect(f.session.editor.draft.missing).toBe(true);
        expect(f.session.delivery.disabled).toBe(true);
    });
});

test("failed space migration keeps its disk recovery until the independent edit is durable", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.session.setNewSpace("gone"));
        await actFlush(() => f.session.editor.onDraftChange("original"));
        const persisted = () => {
            const store = new DraftStore("owner");
            const close = store.connect(() => {});
            const texts = store.list().map(r => r.text);
            close();
            return texts;
        };
        const blocked = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => { throw new Error("quota"); });
        try {
            await actFlush(() => f.session.makeIndependent());
            expect(f.session.editor.draft.current?.text).toBe("original");
            expect(persisted()).toEqual(["original"]);
        } finally {
            blocked.mockRestore();
        }
        await actFlush(() => f.session.editor.onDraftChange("independent"));
        expect(persisted()).toEqual(["independent"]);
    });
});

test("moving protected text out of an unavailable space leaves no recoverable duplicate", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.session.setNewSpace("gone"));
        await actFlush(() => f.session.editor.onDraftChange("password=example"));
        await actFlush(() => f.session.makeIndependent());
        expect(f.session.editor.draft.current?.text).toBe("password=example");
        expect(f.session.editor.draft.alternatives).toEqual([]);
        await actFlush(f.session.editor.draft.clear);
        expect(f.session.editor.draft.hasDrafts()).toBe(false);
        expect(f.session.editor.draft.hasMemoryDrafts).toBe(false);
    });
});

test("moving an unavailable space draft preserves limits and revalidates references without overwriting an independent draft", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.onDraftChange("independent"));
        await actFlush(() => f.session.setNewSpace("gone"));
        const refs = [{ type: "document" as const, id: "doc", version: 1 }];
        await actFlush(() => {
            f.session.editor.replace("question", { references: refs, mode: "strict", skipSummary: true });
            f.session.editor.draft.attachments(1);
        });
        f.read.mockClear();
        await actFlush(() => f.session.makeIndependent());
        expect(f.session.spaceId).toBeNull();
        expect(f.session.editor.selection).toMatchObject({ references: refs, mode: "strict", skipSummary: true });
        expect(f.session.editor.draft.current?.text).toBe("question");
        expect(f.session.editor.draft.missing).toBe(true);
        expect(f.session.editor.draft.alternatives.map((r) => r.text)).toContain("independent");
        expect(f.read).toHaveBeenCalledWith("/api/ai/context/references", expect.objectContaining({ body: expect.stringContaining('"spaceId":null') }));
    });
});

for (const feature of ["spaces", "knowledge", "chat"]) {
    test("history cannot bypass restricted " + feature, async () => {
        await withMounted(async ({ render, actFlush }) => {
            vi.spyOn(access, "useAiAccess").mockReturnValue((name) => name !== feature);
            const original = { ...answer, context: { ...answer.context!, references: [{
                type: feature === "knowledge" ? "source" as const : "conversation" as const,
                id: "restricted", title: "restricted", versionId: "version", revision: 1,
            }] } };
            const f = fixture(true, undefined, false, feature === "spaces" ? "space" : undefined, original);
            await render(<f.Editor pinned />);
            f.read.mockClear();
            await actFlush(async () => {
                for (const edit of [{ regenerateMessageId: "answer" }, { editMessageId: "answer" }])
                    expect(await f.session.delivery.send("again", undefined, edit)).toBe(false);
            });
            expect(f.read).not.toHaveBeenCalled();
            expect(f.sendImmediate).not.toHaveBeenCalled();
            });
    });
}

test("revocation during preview cancels submission without sending stale request", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.update({ reading: "analyze" }));
        const pending = Promise.withResolvers<{ problems: string[]; previewId: string }>();
        f.read.mockReturnValueOnce(pending.promise);
        let sent!: Promise<boolean>;
        await actFlush(() => { sent = f.session.delivery.send("question"); });
        await actFlush(() => {
            window.dispatchEvent(Object.assign(new window.Event("storage"), { key: epochKey("owner") }));
        });
        await actFlush(() => {
            pending.resolve({ problems: [], previewId: "p" });
        });
        expect(await sent).toBe(false);
        expect(f.session.delivery.disabled).toBe(true);
        expect(f.sendImmediate).not.toHaveBeenCalled();
    });
});

test("regeneration reviews the saved rendered excerpt without borrowing draft background", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const original = makeAiMessage({ ...answer, context: {
            ...answer.context!, mode: "normal", references: [], excerptMessageIds: ["source"], excerptBackground: "selected",
        } });
        const f = fixture(true, undefined, false, undefined, original);
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.update({ background: "PRIVATE-2945" }));
        f.read.mockClear();
        await actFlush(async () => {
            await f.session.delivery.send("again", undefined, { regenerateMessageId: "answer" });
        });
        expect(f.read).not.toHaveBeenCalled();
        const proposal = (f.sendImmediate.mock.calls[0] as unknown as [string, undefined, { request: { context: ContextSelection } }])[2].request;
        expect(proposal.context).toMatchObject({ excerptMessageIds: ["source"], excerptBackground: "selected" });
        expect(proposal.context.background).toBeUndefined();
    });
});

test("editing ignores unsent context, regeneration reviews only the original references", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.update({
            background: "private background",
            references: [{ type: "document", id: "private", version: 2 }],
            sources: [{ sourceId: "secret", versionId: "version", revision: 1 }],
        }));
        await actFlush(async () => {
            await f.session.delivery.send("edit", undefined, { editMessageId: "user" });
        });
        expect(f.sendImmediate).toHaveBeenCalledWith("edit", undefined,
            expect.objectContaining({ request: expect.objectContaining({ context: {} }) }));
        f.read.mockClear();
        await actFlush(async () => {
            await f.session.delivery.send("again", undefined, { regenerateMessageId: "answer" });
        });
        expect(f.read).not.toHaveBeenCalled();
        expect(f.sendImmediate).toHaveBeenLastCalledWith("again", undefined, expect.objectContaining({
            request: expect.objectContaining({ context: expect.objectContaining({
                mode: "strict", reading: "full", sources: [], references: answer.context?.references,
            }) }),
        }));
        expect(f.session.editor.selection.background).toBe("private background");
    });
});

test("review identifies a changed scope separately from a network failure", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.update({ reading: "analyze" }));
        f.session.delivery.preview({ previewId: "approved", problems: [] } as unknown as ContextPreview, "question");
        f.read.mockResolvedValueOnce({ problems: [], previewId: "changed" });
        await actFlush(async () => {
            await f.session.delivery.send("question");
        });
        expect(f.session.feedback.messages.send).toBe("发送范围已变化。");
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(() => f.session.delivery.preview({ previewId: "changed", problems: [] } as unknown as ContextPreview, "question"));
        f.read.mockRejectedValueOnce(new Error("internal network detail"));
        await actFlush(async () => {
            await f.session.delivery.send("question");
        });
        expect(f.session.feedback.messages.send).toBe("网络异常，请重试");
        expect(f.sendImmediate).not.toHaveBeenCalled();
    });
});

test("space handoff honors an empty document list and resets instruction and draft identity", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.update({
            references: [{ type: "document", id: "removed", version: 1 }],
        }));
        const before = f.session.editor.draft.identity;
        f.read.mockResolvedValue({ defaults: {} });
        await actFlush(() => { expect(f.session.apply({ draft: "next", notes: [], spaceId: "space" })).toBe(true); });
        expect(f.session.editor.selection.references).toEqual([]);
        expect(f.session.delivery.build("next").systemInstruction).toBeUndefined();
        expect(f.session.editor.draft.identity).not.toBe(before);
        expect(f.session.editor.draft.current?.text).toBe("next");
    });
});

test("switching drafts detaches a late stream without overwriting the new text", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        const submitted = Promise.withResolvers<boolean>();
        f.sendImmediate.mockReturnValueOnce(submitted.promise);
        await render(<f.Editor />);
        let sent!: Promise<boolean>;
        await actFlush(() => { sent = f.session.delivery.send("old"); });
        expect(f.session.choice.saving).toBe(true);
        const before = f.session.editor.draft.identity;
        await actFlush(() => f.session.create({ draft: "next", notes: [] }));
        await actFlush(async () => { submitted.resolve(true); await sent; });
        expect(f.session.conversation).toBeNull();
        expect(f.session.editor.draft.identity).not.toBe(before);
        expect(f.session.editor.draft.current?.text).toBe("next");
    });
});

test("reselecting an unloaded current route retries the read", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture(false, "retry");
        await render(<f.Editor />);
        await actFlush(() => f.session.open("retry"));
        expect(f.retryOpen).toHaveBeenCalledWith("retry");
    });
});

test("正在生成时不预检也不排队，空闲时只有全文分析要求预检", () =>
    withMounted(async ({ render, actFlush }) => {
        const busy = fixture(true, undefined, true);
        await render(<busy.Editor />);
        await actFlush(() => busy.session.editor.update({ reading: "analyze" }));
        expect(busy.session.delivery.disabled).toBe(true);
        await actFlush(async () => { expect(await busy.session.delivery.send("next")).toBe(false); });
        expect(busy.sendImmediate).not.toHaveBeenCalled();
        expect(busy.read).not.toHaveBeenCalled();
        await render(null);
        const f = fixture(true);
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.update({ reading: "analyze" }));
        f.read.mockResolvedValueOnce({ problems: [], previewId: "batch", batchInputTokens: 42 });
        await actFlush(async () => { expect(await f.session.delivery.send("next")).toBe(true); });
        expect(f.sendImmediate).toHaveBeenCalledWith("next", undefined,
            expect.objectContaining({ request: expect.objectContaining({ previewId: "batch" }) }));
    }));

test("改问后普通文档聊天既不预检也不复用原问题的 previewId", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.update({ references: [{ type: "document", id: "doc", version: 2 }] }));
        f.session.delivery.preview({ previewId: "stale", problems: [] } as unknown as ContextPreview, "旧问题");
        f.read.mockClear();
        await actFlush(async () => { expect(await f.session.delivery.send("新问题")).toBe(true); });
        expect(f.read).not.toHaveBeenCalled();
        expect(f.sendImmediate).toHaveBeenCalledWith("新问题", undefined, expect.objectContaining({
            request: expect.not.objectContaining({ previewId: expect.anything() }),
        }));
    }));

test.each(["直接发送", "已核对", "预演失败", "并发切换", "已切换冲突", "清单变化", "改问", "换候选", "换账户"])(
    "非活动分支锁定预演、复核与实际发送：%s", (scenario) =>
    withMounted(async ({ render, actFlush }) => {
        const alternate = makeAiMessage({ ...answer, id: "alternate" });
        const messages = [message, answer, alternate];
        const f = fixture(true, undefined, false, undefined, answer, messages);
        await render(<f.Editor />);
        await actFlush(() => f.session.view.readComparison("alternate"));
        await actFlush(() => f.session.editor.onDraftChange("继续"));
        expect(f.read).not.toHaveBeenCalled();
        expect(f.session.delivery.disabled).toBe(false);
        const before = f.session.conversation!;
        const switched = { ...before, activeLeafMessageId: "alternate", branchRevision: 1 };
        const plan = { problems: [], previewId: "planned", recipient: "北岸" };
        const preflight = Promise.withResolvers<unknown>();
        const actual = Promise.withResolvers<unknown>();
        if (scenario === "已核对") f.session.delivery.preview(plan as unknown as ContextPreview, "继续");
        else f.read.mockReturnValueOnce(preflight.promise);
        if (scenario === "并发切换") {
            f.read.mockRejectedValueOnce(new network.ApiError(409, "分支已更新"))
                .mockResolvedValueOnce({ conversation: { ...before, branchRevision: 3 }, messages });
        } else {
            f.read.mockResolvedValueOnce(switched).mockReturnValueOnce(actual.promise)
                .mockResolvedValue({ conversation: switched, messages });
        }
        let result!: Promise<boolean>;
        await actFlush(() => { result = f.session.delivery.send("继续"); });
        if (scenario !== "已核对") {
            expect(f.read).toHaveBeenCalledTimes(1);
            expect(f.read.mock.calls[0][0]).toBe("/api/ai/context/preview");
            expect(JSON.parse(String(f.read.mock.calls[0][1]?.body))).toMatchObject({
                parentMessageId: "alternate", expectedActiveLeafMessageId: "answer", message: "继续",
            });
            if (scenario === "改问") await actFlush(() => f.session.editor.onDraftChange("重写的问题"));
            if (scenario === "换候选") await actFlush(() => f.session.view.back());
            if (scenario === "换账户") {
                await render(<f.Editor key="other" owner="other" />);
                await actFlush(() => f.session.editor.onDraftChange("新问题"));
            }
            await actFlush(() => preflight.resolve(scenario === "预演失败" ? { problems: ["资料已失效"] } : plan));
            if (["预演失败", "改问", "换候选", "换账户"].includes(scenario)) {
                expect(await result).toBe(false);
                expect(f.read.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
                expect(f.sendImmediate).not.toHaveBeenCalled();
                if (scenario === "预演失败") expect(f.session.feedback.messages.send).toContain("资料已失效");
                if (scenario === "改问") expect(f.session.editor.draft.current?.text).toBe("重写的问题");
                if (scenario === "换账户") expect(f.session.editor.draft.current?.text).toBe("新问题");
                return;
            }
        }
        expect(f.read.mock.calls.filter(([, init]) => init?.method === "PATCH")).toEqual([[
            "/api/ai/conversations/c-1", expect.objectContaining({
                body: JSON.stringify({ activeLeafMessageId: "alternate", expectedBranchRevision: 0 }),
            }),
        ]]);
        if (scenario !== "并发切换") {
            // Force a real React commit of the PATCH receipt while the second preview is pending.
            expect(f.session.conversation).toMatchObject(switched);
            expect(f.read.mock.lastCall?.[0]).toBe("/api/ai/context/preview");
            expect(JSON.parse(String(f.read.mock.lastCall?.[1]?.body))).toMatchObject({
                expectedActiveLeafMessageId: "alternate", expectedBranchRevision: 1,
            });
            await actFlush(async () => {
                if (scenario === "已切换冲突") actual.reject(new network.ApiError(409, "资料已更新"));
                else actual.resolve(scenario === "清单变化" ? { ...plan, recipient: "海岬" } : plan);
                await result;
            });
        }
        if (["并发切换", "已切换冲突", "清单变化"].includes(scenario)) {
            expect(await result).toBe(false);
            expect(f.sendImmediate).not.toHaveBeenCalled();
            expect(f.session.delivery.disabled).toBe(true);
            expect(f.session.editor.draft.current?.text).toBe("继续");
            expect(f.session.feedback.messages.send).toContain(scenario === "并发切换" ? "分支已更新" : "已切换分支，未发送");
            if (scenario === "清单变化") expect(f.session.feedback.messages.send).toContain("接收方");
        } else {
            expect(await result).toBe(true);
            expect(f.sendImmediate).toHaveBeenCalledExactlyOnceWith("继续", undefined, expect.objectContaining({
                request: expect.objectContaining({ parentMessageId: "alternate", expectedActiveLeafMessageId: "alternate",
                    expectedBranchRevision: 1, previewId: "planned" }),
            }));
        }
    }));

test("附件同名同长但内容不同，不复用旧核对结果", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        await actFlush(() => f.session.setVision(true));
        const changed = [{ ...imageInputs[0], data: "data:image/png;base64,Yg==" }];
        f.session.delivery.preview({ previewId: "old", problems: [] } as unknown as ContextPreview,
            f.session.delivery.build("读图", imageInputs));
        await actFlush(async () => { expect(await f.session.delivery.send("读图", changed)).toBe(true); });
        expect(f.sendImmediate).toHaveBeenCalledWith("读图", changed, expect.objectContaining({
            request: expect.not.objectContaining({ previewId: expect.anything() }),
        }));
    }));

test("空间首页直接发送等待空间接收方解析，且只发送一次", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        const policy = Promise.withResolvers<unknown>();
        f.read.mockReturnValueOnce(policy.promise);
        await render(<f.Editor />);
        await actFlush(() => f.session.create({ draft: "空间问题", spaceId: "space", notes: [], autoSend: true }));
        expect(f.sendImmediate).not.toHaveBeenCalled();
        await actFlush(() => policy.resolve({ defaults: { chat: "space-model" } }));
        expect(f.sendImmediate).toHaveBeenCalledExactlyOnceWith("空间问题", undefined, expect.objectContaining({
            request: expect.objectContaining({ spaceId: "space", modelId: "space-model" }),
        }));
    }));

test.each(["背景", "引用", "附件", "改回原文"])("空间自动发送等待期间编辑%s，保留新草稿而不外发", (edit) =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        const policy = Promise.withResolvers<unknown>();
        f.read.mockReturnValueOnce(policy.promise);
        await render(<f.Editor />);
        await actFlush(() => f.session.create({ draft: "空间问题", spaceId: "space", notes: [], autoSend: true }));
        await actFlush(() => {
            const { editor } = f.session;
            if (edit === "背景") editor.update({ background: "尚未确认的材料" });
            else if (edit === "引用") editor.update({ references: [{ type: "document", id: "new", version: 1 }] });
            else if (edit === "附件") editor.draft.attachments(1);
            else {
                editor.onDraftChange("临时编辑");
                editor.onDraftChange("空间问题");
            }
        });
        await actFlush(() => policy.resolve({ defaults: { chat: "space-model" } }));
        expect(f.session.model?.id).toBe("space-model");
        expect(f.sendImmediate).not.toHaveBeenCalled();
        expect(f.session.editor.draft.current?.text).toBe("空间问题");
        if (edit === "背景") expect(f.session.editor.selection.background).toBe("尚未确认的材料");
        if (edit === "引用") expect(f.session.editor.selection.references?.[0].id).toBe("new");
        if (edit === "附件") expect(f.session.editor.draft.current?.attachments).toBe(true);
    }));


test("a hidden specialist default never falls through to chat", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        f.read.mockResolvedValue({ defaults: { vision: "", tools: "" } });
        await render(<f.Editor />);
        await actFlush(() => f.session.setNewSpace("space"));
        expect(f.session.supportsVision).toBe(false);
        await actFlush(() => f.session.setVision(true));
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(() => f.session.setVision(false));
        await render(<f.Editor tools={{ apps: true }} />);
        await actFlush(async () => { expect(await f.session.delivery.send("question")).toBe(false); });
        expect(f.sendImmediate).not.toHaveBeenCalled();
    });
});

test("a failed refresh blocks the old recipient and a late response cannot undo retry", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        let runtime!: ReturnType<typeof useAskCapabilities>;
        function Live() {
            runtime = useAskCapabilities("owner");
            return <f.Editor runtime={runtime} />;
        }
        const initial = { defaults: { chat: "model" }, tools: {} };
        f.read.mockResolvedValue(initial);
        await render(<Live />);
        const stale = f.session.delivery.send;
        const slow = Promise.withResolvers<unknown>();
        f.read.mockReturnValueOnce(slow.promise).mockRejectedValueOnce(new Error("offline"));
        await actFlush(notifyAiCapabilitiesChanged);
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(notifyAiCapabilitiesChanged);
        await actFlush(async () => { expect(await f.session.delivery.send("blocked")).toBe(false); });
        f.read.mockResolvedValueOnce({ defaults: { chat: "special" }, tools: {} });
        await actFlush(runtime.retry);
        await actFlush(() => slow.resolve(initial));
        await actFlush(async () => { expect(await stale("obsolete")).toBe(false); });
        expect(f.sendImmediate).not.toHaveBeenCalled();
        await actFlush(async () => { expect(await f.session.delivery.send("new")).toBe(true); });
        expect(f.sendImmediate).toHaveBeenCalledWith("new", undefined, expect.objectContaining({
            request: expect.objectContaining({ modelId: "special" }),
        }));
    });
});

test("explicit none can be cleared after reasoning is disabled on the pinned model", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        f.models[0] = { ...f.models[0]!, supportsReasoning: true, reasoningEfforts: ["none", "high"] };
        await render(<f.Editor pinned effort="none" />);
        expect(f.session.delivery.disabled).toBe(false);
        f.models[0] = { ...f.models[0]!, supportsReasoning: false, reasoningEfforts: [] };
        await render(<f.Editor pinned effort="none" />);
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(f.session.clearReasoning!);
        await actFlush(async () => { expect(await f.session.delivery.send("plain")).toBe(true); });
        expect(f.sendImmediate).toHaveBeenCalledWith("plain", undefined, expect.objectContaining({
            request: expect.objectContaining({ modelId: "model", reasoningEffort: undefined }),
        }));
    });
});

test.each([false, true])("unsupported effort can be cleared without changing pinned model (reasoning: %s)", async enabled => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor effort="high" />);
        f.models[1] = { ...f.models[1]!, supportsReasoning: enabled, reasoningEfforts: enabled ? ["low"] : [] };
        await render(<f.Editor effort="high" pinned />);
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(f.session.clearReasoning!);
        await actFlush(async () => { expect(await f.session.delivery.send("plain")).toBe(true); });
        expect(f.sendImmediate).toHaveBeenCalledWith("plain", undefined, expect.objectContaining({
            request: expect.objectContaining({ modelId: "special", reasoningEffort: undefined }),
        }));
    });
});

test("unclassified vision recipients require an explicit switch even within the same provider", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        Object.assign(f.models[1]!, {
            providerId: "p-model",
            fields: { chat: { source: "unknown", value: null } },
        });
        const runtime = {
            status: "ready", isCurrent: () => true, data: { defaults: { chat: "model" }, tools: {} },
        } as unknown as ReturnType<typeof useAskCapabilities>;
        await render(<f.Editor runtime={runtime} />);
        await actFlush(() => f.session.setVision(true));
        expect(f.session.model?.id).toBe("model");
        expect(f.session.capabilityGap?.suggestedModel?.id).toBe("special");
        await actFlush(async () => { await f.session.delivery.send("image", imageInputs); });
        expect(f.sendImmediate).not.toHaveBeenCalled();
        await actFlush(() => f.session.capabilityGap?.switchToSuggested?.());
        await actFlush(async () => { await f.session.delivery.send("image", imageInputs); });
        expect(f.sendImmediate).toHaveBeenCalledWith("image", imageInputs, expect.objectContaining({
            request: expect.objectContaining({ modelId: "special" }),
        }));
    });
});

test("automatic recipients use specialist defaults and invalidate the former preview", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        expect(f.session.supportsVision).toBe(true);
        expect(f.session.model?.id).toBe("model");
        f.session.delivery.preview({ previewId: "old", problems: [] } as unknown as ContextPreview, "image");
        await actFlush(() => f.session.setVision(true));
        expect(f.session.model?.id).toBe("special");
        const inputs = [{ id: "img", name: "sample.png", type: "image" as const, mimeType: "image/png", data: "data:image/png;base64,YQ==" }];
        await actFlush(async () => { await f.session.delivery.send("image", inputs); });
        expect(f.sendImmediate).toHaveBeenCalledWith("image", inputs, expect.objectContaining({
            request: expect.objectContaining({ providerId: "p-special", modelId: "special" }),
        }));
        expect(f.sendImmediate.mock.calls[0]).not.toEqual(expect.arrayContaining([
            expect.objectContaining({ request: expect.objectContaining({ previewId: "old" }) }),
        ]));
        await actFlush(() => f.session.setVision(false));
        for (const props of [{ tools: { apps: true } }, { tools: { webSearch: true } }, { effort: "high" }]) {
            await render(<f.Editor {...props} />);
            expect(f.session.delivery.build("x").modelId).toBe("special");
            await render(<f.Editor />);
            expect(f.session.model?.id).toBe("model");
        }
        f.read.mockResolvedValue({ defaults: { chat: "model", vision: "space-model" } });
        await actFlush(() => f.session.setNewSpace("space"));
        await actFlush(() => f.session.setVision(true));
        expect(f.session.model?.id).toBe("space-model");
    });
});

test("原生联网专项失效时阻止自动外置，允许手选同一工具模型或未配置专项", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        const tools = { webSearch: true };
        const runtime = (nativeWebSearch?: string) => ({ status: "ready", isCurrent: () => true,
            data: { defaults: { chat: "special", nativeWebSearch }, tools: { webSearch: true } },
        }) as unknown as ReturnType<typeof useAskCapabilities>;
        const configured = runtime("special");
        f.models[1]!.nativeWebSearchMode = "disabled";
        await render(<f.Editor tools={tools} runtime={configured} />);
        expect(f.session.guard).toContain("原生联网");
        await actFlush(async () => { expect(await f.session.delivery.send("search")).toBe(false); });
        expect(f.sendImmediate).not.toHaveBeenCalled();
        await render(<f.Editor pinned tools={tools} runtime={configured} />);
        expect(f.session.delivery.disabled).toBe(false);
        expect(f.session.delivery.build("manual").automaticModel).toBeUndefined();
        await render(<f.Editor tools={tools} runtime={runtime()} />);
        expect(f.session.delivery.disabled).toBe(false);
        expect(f.session.delivery.build("automatic")).toMatchObject({ automaticModel: true, modelId: "special" });
        Object.assign(f.models[1]!, { nativeWebSearchMode: "gemini_native",
            capabilityStates: { nativeWebSearch: { status: "failed", effective: false } } });
        await render(<f.Editor tools={tools} runtime={configured} />);
        expect(f.session.guard).toContain("重新选择");
    }));

test.each([false, true])("历史图片按实际分支和范围选模（窗口外 %s）", unloaded =>
    withMounted(async ({ render, actFlush }) => {
        const picture = makeAiMessage({ ...message, ...(unloaded ? { unloaded, hasImageInput: true, parts: undefined } : {
            parts: [{ type: "attachment" as const, id: "pic", name: "x.png", mimeType: "image/png" }],
        }) });
        const f = fixture(true, undefined, false, undefined, answer, [picture, answer]);
        await render(<f.Editor />);
        expect(f.session.model?.id).toBe("special");
        await actFlush(async () => { expect(await f.session.delivery.send("再解释一次")).toBe(true); });
        expect(f.sendImmediate).toHaveBeenCalledWith("再解释一次", undefined, expect.objectContaining({
            request: expect.objectContaining({ automaticModel: true, providerId: "p-special", modelId: "special" }),
        }));
        await actFlush(() => f.session.editor.update({ excludeHistoricalImages: true }));
        expect(f.session.model?.id).toBe("model");
        expect(f.session.delivery.build("文字")).toMatchObject({ modelId: "model", automaticModel: true });
        await actFlush(() => f.session.editor.update({ mode: "strict", excludeHistoricalImages: false }));
        expect(f.session.model?.id).toBe("model");
        expect(f.session.delivery.build("编辑", undefined, { editMessageId: "user" }).modelId).toBe("model");
    }));

test.each([undefined, 0])("固定消息仅取选段或本轮排除后，不重放整张图片（起点 %s）", start =>
    withMounted(async ({ render, actFlush }) => {
        const picture = makeAiMessage({ ...message, hasImageInput: true });
        const previous = makeAiMessage({ ...answer, context: {
            ...answer.context!, mode: "normal", references: [], omittedIds: ["user"], excludeMemoryIds: ["memory"],
        } });
        const f = fixture(true, undefined, false, undefined, previous, [picture, previous],
            [{ type: "message", id: "user", start }]);
        await render(<f.Editor />);
        expect(f.session.model?.id).toBe(start === undefined ? "special" : "model");
        const replay = f.session.delivery.build("重答", undefined, { regenerateMessageId: "answer" });
        expect(replay).toMatchObject({ modelId: "model", context: { omittedIds: ["user"], excludeMemoryIds: ["memory"] } });
        await actFlush(() => f.session.editor.update({ omittedIds: ["user"] }));
        expect(f.session.delivery.build("仅发文字")).toMatchObject({ automaticModel: true, modelId: "model" });
    }));

test("明确材料暂停广泛检索，重答使用原材料而非工具返回或当前草稿", () =>
    withMounted(async ({ render, actFlush }) => {
        const picture = makeAiMessage({ ...message, hasImageInput: true });
        const ref = { type: "document" as const, id: "selected", version: 1, title: "Doc" };
        const previous = makeAiMessage({ ...answer, context: { ...answer.context!, mode: "normal", references: [ref] } });
        const f = fixture(true, undefined, false, "space", previous, [picture, previous]);
        f.read.mockImplementation(async url => String(url).includes("model-defaults") ? { defaults: { tools: "space-model" } } : []);
        await render(<f.Editor tools={{ documents: true }} />);
        expect(f.session.model?.id).toBe("space-model");
        const replay = f.session.delivery.build("重答", undefined, { regenerateMessageId: "answer" });
        expect(replay).toMatchObject({ modelId: "special", tools: { documents: false }, context: { references: [{ id: "selected" }] } });
        expect(replay.inheritedTools).toBeUndefined();
        await actFlush(() => f.session.editor.update({ references: [ref] }));
        expect(f.session.delivery.build("追问")).toMatchObject({ modelId: "special", tools: { documents: false } });
        expect(f.session.tools.documents).toBe(true);
        await actFlush(() => f.session.editor.update({ references: [] }));
        expect(f.session.delivery.build("恢复检索")).toMatchObject({ modelId: "space-model", tools: { documents: true } });
    }));

test("仅有工具返回的文档不会冒充显式选材", () =>
    withMounted(async ({ render }) => {
        const previous = makeAiMessage({ ...answer, context: {
            ...answer.context!, mode: "normal", references: [{ type: "document", id: "tool-doc", title: "Doc", origin: "tool" }],
        } });
        const f = fixture(true, undefined, false, undefined, previous);
        await render(<f.Editor tools={{ documents: true }} />);
        const replay = f.session.delivery.build("重答", undefined, { regenerateMessageId: "answer" });
        expect(replay).toMatchObject({ modelId: "special", tools: { documents: true }, context: { references: [] } });
    }));

test("重答从原问题重放图片，不继承草稿的排除条件；编辑原问题不重放该问题附件", () =>
    withMounted(async ({ render, actFlush }) => {
        const picture = makeAiMessage({ ...message, parts: [
            { type: "attachment", id: "pic", name: "x.png", mimeType: "image/png" },
        ] });
        const normal = makeAiMessage({ ...answer, context: undefined });
        const f = fixture(true, undefined, false, undefined, normal, [picture, normal]);
        await render(<f.Editor />);
        expect(f.session.delivery.build("编辑", undefined, { editMessageId: "user" }).modelId).toBe("model");
        await actFlush(() => f.session.editor.update({ excludeHistoricalImages: true }));
        expect(f.session.model?.id).toBe("model");
        const replay = f.session.delivery.build("重答", undefined, { regenerateMessageId: "answer" });
        expect(replay).toMatchObject({ providerId: "p-special", modelId: "special", automaticModel: true });
        expect(replay.context?.excludeHistoricalImages).toBeUndefined();
    }));

test("其他分支及未发送草稿中的图片不会改变文字重答接收方，无需额外预检", () =>
    withMounted(async ({ render, actFlush }) => {
        const other = makeAiMessage({ ...message, id: "other", parts: [
            { type: "attachment", id: "pic", name: "x.png", mimeType: "image/png" },
        ] });
        const plain = makeAiMessage({ ...answer, context: undefined });
        const f = fixture(true, undefined, false, undefined, plain, [message, plain, other]);
        await render(<f.Editor />);
        expect(f.session.model?.id).toBe("model");
        await actFlush(() => f.session.setVision(true));
        expect(f.session.model?.id).toBe("special");
        f.read.mockClear();
        await actFlush(async () => {
            expect(await f.session.delivery.send("文字", undefined, { regenerateMessageId: "answer" })).toBe(true);
        });
        expect(f.sendImmediate).toHaveBeenCalledWith("文字", undefined, expect.objectContaining({
            request: expect.objectContaining({ automaticModel: true, modelId: "model", providerId: "p-model" }),
        }));
        expect(f.session.model?.id).toBe("special");
    }));

test("editing text ignores an incompatible image in the unsent draft", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor pinned />);
        await actFlush(() => f.session.setVision(true));
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(async () => {
            expect(await f.session.delivery.send("text", undefined, { editMessageId: "user" })).toBe(true);
        });
        expect(f.sendImmediate).toHaveBeenCalledOnce();
    });
});

test("an explicit or restored recipient is never switched to accept an image", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor pinned />);
        expect(f.session.supportsVision).toBe(false);
        await actFlush(() => f.session.setVision(true));
        expect(f.session.model?.id).toBe("model");
        expect(f.session.delivery.disabled).toBe(true);
    });
});

test("editor handoff waits for an explicit send and sends only the versioned range, including retries", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        const note = { id: "doc", version: 5, start: 0, end: 7100,
            displayTitle: "private title", snippet: "outside the selection" };
        const handoff = { takeDraft: vi.fn().mockReturnValueOnce({ draft: "explain", notes: [note] }) };
        const ref = { type: "document", id: "doc", version: 5, start: 0, end: 7100 };
        f.read.mockImplementation(async (path: string) =>
            path === "/api/ai/context/preview"
                ? { problems: [], previewId: "handoff-preview" }
                : [{ ...ref, title: note.displayTitle }],
        );
        await render(<f.Editor handoff={handoff} />);
        expect(f.sendImmediate).not.toHaveBeenCalled();
        expect(f.session.editor.draft.current?.refs).toEqual([ref]);
        expect(f.read).toHaveBeenCalledWith("/api/ai/context/references", expect.objectContaining({
            expectedUserId: "owner",
            body: expect.not.stringContaining("private title"),
        }));
        f.sendImmediate.mockResolvedValueOnce(false);
        for (const result of [false, true]) {
            await actFlush(async () => {
                expect(await f.session.delivery.send("explain")).toBe(result);
            });
            expect(f.sendImmediate).toHaveBeenLastCalledWith("explain", undefined,
                expect.objectContaining({ request: expect.objectContaining({
                    message: "explain", context: expect.objectContaining({ references: [ref] }),
                }) }));
        }
    });
});

test("revocation discards late reference labels and stops a retained send callback", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        let current = true;
        let notify!: (event: DocumentUpdatedEvent) => void;
        const authSession = {
            isCurrent: () => current,
            documentEvents: {
                subscribeAll(fn: typeof notify) {
                    notify = fn;
                    return () => {};
                },
                subscribeLock: () => () => {},
            },
        };
        vi.spyOn(appState, "useOptionalAppState").mockReturnValue({
            authSession,
        } as unknown as ReturnType<typeof appState.useOptionalAppState>);
        await render(<f.Editor />);
        const pending = Promise.withResolvers<unknown>();
        f.read.mockReturnValueOnce(pending.promise);
        const note = { id: "doc", version: 2, start: 4, end: 7, displayTitle: "secret" };
        await actFlush(() => f.session.editor.changeMentions([note]));
        await actFlush(() => {
            notify({ documentId: "doc", version: 2, updatedAt: 1, restricted: true });
            pending.resolve([{ ...note, type: "document", title: "secret" }]);
        });
        expect(f.session.editor.mentions[0].displayTitle).toBe("引用不可用");
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(() => f.session.editor.changeMentions([]));
        const send = f.session.delivery.send;
        current = false;
        await actFlush(async () => {
            expect(await send("explain")).toBe(false);
        });
        expect(f.sendImmediate).not.toHaveBeenCalled();
    });
});

test("an unversioned selection cannot bind itself to a newer body or be sent", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.changeMentions([
            { id: "doc", displayTitle: "old", start: 1, end: 4 },
        ]));
        expect(f.session.delivery.disabled).toBe(true);
        await actFlush(async () => {
            expect(await f.session.delivery.send("explain")).toBe(false);
        });
        expect(f.sendImmediate).not.toHaveBeenCalled();
        expect(f.read).not.toHaveBeenCalledWith("/api/ai/context/references", expect.anything());
    });
});

test("leaving an unloaded route waits for reset before claiming the next ticket", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        const handoff = { takeDraft: vi.fn().mockReturnValueOnce({ draft: "next", notes: [] }) };
        await render(<f.Editor ready={false} handoff={handoff} />);
        await actFlush(() => f.session.reset());
        expect(handoff.takeDraft).not.toHaveBeenCalled();
        await render(<f.Editor handoff={handoff} />);
        expect(f.session.editor.draft.current?.text).toBe("next");
    });
});

test("a late temporary PATCH forgets the original conversation without touching a new account", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        await render(<f.Editor />);
        await actFlush(() => f.session.editor.onDraftChange("original"));
        expect(f.session.editor.draft.current?.text).toBe("original");
        const patch = Promise.withResolvers<object>();
        f.read.mockReturnValueOnce(patch.promise);
        const row = f.session.conversation!;
        const completion = f.session.applyHistoryMode(row, false);
        f.epoch.current++;
        await render(<f.Editor owner="second" />);
        await actFlush(() => f.session.editor.onDraftChange("new account"));
        await actFlush(async () => {
            patch.resolve({ ...row, historyEnabled: false });
            await completion;
        });
        expect(f.session.editor.draft.current?.text).toBe("new account");
        expect(f.session.conversation?.historyEnabled).toBe(true);
        await render(<f.Editor />);
        expect(f.session.editor.draft.current).toBeUndefined();
    });
});

test("explicit none excludes vision candidates that cannot disable reasoning", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        f.models[0] = { ...f.models[0]!, supportsReasoning: true, reasoningEfforts: ["none"] };
        f.models[2] = { ...f.models[2]!, reasoningEfforts: ["none"] };
        await render(<f.Editor pinned effort="none" />);
        await actFlush(() => f.session.setVision(true));
        expect(f.session.capabilityGap?.suggestedModel?.id).toBe("space-model");
    });
});

test("Gemini search with tools blocks both draft and history unless external search is configured", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture(true);
        const tools = { apps: true, webSearch: true };
        await render(<f.Editor tools={tools} />);
        await actFlush(() => f.session.setVision(true));
        expect(f.session.delivery.disabled).toBe(true);
        expect(f.session.capabilityGap?.reason).toContain("联网搜索");
        await actFlush(async () => {
            expect(await f.session.delivery.send("text", undefined, { editMessageId: "user" })).toBe(false);
        });
        expect(f.sendImmediate).not.toHaveBeenCalled();
        const runtime = { status: "ready", isCurrent: () => true, data: {
            defaults: { tools: "special" }, tools: { webSearch: true }, webSearch: { externalConfigured: true },
        } } as unknown as ReturnType<typeof useAskCapabilities>;
        await render(<f.Editor pinned tools={tools} runtime={runtime} />);
        expect(f.session.delivery.disabled).toBe(false);
        await actFlush(async () => {
            expect(await f.session.delivery.send("text", undefined, { editMessageId: "user" })).toBe(true);
        });
        expect(f.sendImmediate).toHaveBeenCalledOnce();
    });
});

test.each(["prov-personal", null])("history with provider %s never defaults to a shared recipient", async (providerId) => {
    await withMounted(async ({ render, actFlush }) => {
        let session!: AskSession;
        const onDefault = vi.fn();
        const sameProvModels = [
            {
                id: "text-a", modelId: "text-a", displayName: "TextA", providerId: "prov-personal",
                enabled: true, visibleToUsers: true, isDefault: true, supportsStreaming: true,
                fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
                supportsText: true, supportsVision: false, supportsTools: false, supportsReasoning: false,
                reasoningEfforts: [], nativeWebSearchMode: "disabled",
            },
            {
                id: "vis-b", modelId: "vis-b", displayName: "VisB", providerId: "prov-personal",
                enabled: true, visibleToUsers: true, isDefault: false, supportsStreaming: true,
                fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
                supportsText: true, supportsVision: true, supportsTools: false, supportsReasoning: false,
                reasoningEfforts: [], nativeWebSearchMode: "disabled",
            },
            {
                id: "shared-c", modelId: "shared-c", displayName: "SharedC", providerId: "prov-shared",
                enabled: true, visibleToUsers: true, isDefault: false, supportsStreaming: true,
                fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
                supportsText: true, supportsVision: true, supportsTools: true, supportsReasoning: false,
                reasoningEfforts: [], nativeWebSearchMode: "disabled",
            },
        ];
        const epoch = { current: 1 };
        const inputRef = { current: "" };
        const reply = { ...answer, providerId, modelId: "text-a" };
        const messages = [message, reply];
        const activeMessage = await latestChatReply(messages, reply.id, async () => []);
        const resolution = resolveConversationModelFallback({ models: sameProvModels, activeMessage });
        const sendImmediate = vi.fn(async () => true);
        function Harness() {
            const [selected, setSelected] = useState(resolution.modelId);
            const [data, setData] = useState<ConversationFullData | null>({
                conversation: { id: "c-1", activeLeafMessageId: reply.id, historyEnabled: true, title: "chat", updatedAt: 1 },
                messages,
            } as ConversationFullData);
            const sidebar = useConversationHistory("owner");
            session = useAskSession({
                loadHistory: sidebar.loadHistory, data, setData, routeId: undefined, inputRef, epoch,
                instruction: null, retryOpen: vi.fn(), sendImmediate, feedback: useAskFeedback("owner"),
                host: { location: { search: "" } }, leaseOwner: { forget: vi.fn() },
                ready: true, aiHandoff: null, historyEnabled: true, accountId: "owner",
                recipient: () => ({
                    model: sameProvModels.find((m) => m.id === selected) ?? null,
                    modelPinned: resolution.modelPinned, lockedProviderId: resolution.lockedProviderId,
                }),
                choice: { value: {}, tools: {}, adopt: vi.fn() },
                tools: {}, generation: {}, models: sameProvModels,
                clearReasoning: vi.fn(),
                runtime: { status: "ready", isCurrent: () => true, data: { defaults: { chat: "shared-c", vision: "shared-c" }, tools: {} } },
                attachments: { current: 0 }, onDraftSwitch: vi.fn(), replaceDraft: vi.fn(),
                closeDrawer: vi.fn(), setHistoryEnabled: vi.fn(),
                onDefault: (id: string | null) => { onDefault(id); if (id) setSelected(id); },
            } as unknown as Parameters<typeof useAskSession>[0]);
            return null;
        }
        await render(<Harness />);
        expect(onDefault).not.toHaveBeenCalled();
        expect(session.model?.id ?? null).toBe(providerId ? "text-a" : null);
        await actFlush(() => session.setVision(true));
        if (!providerId) {
            expect(onDefault).not.toHaveBeenCalled();
            expect(session.delivery.disabled).toBe(true);
            await actFlush(async () => {
                expect(await session.delivery.send("text", undefined, { editMessageId: "user" })).toBe(false);
            });
            expect(sendImmediate).not.toHaveBeenCalled();
            return;
        }
        expect(onDefault.mock.calls).toEqual([["vis-b"]]);
        expect(session.model?.id).toBe("vis-b");
        expect(session.guard).toBeNull();
        await actFlush(async () => { await session.delivery.send("image", imageInputs); });
        expect(sendImmediate).toHaveBeenCalledWith("image", imageInputs, expect.objectContaining({
            request: expect.objectContaining({ providerId, modelId: "vis-b" }),
        }));
    });
});

test("只读即时首发不写对话覆盖，检索只标记实际启用的继承项", () =>
    withMounted(async ({ render }) => {
        vi.spyOn(access, "useAiAccess").mockReturnValue((name, stage) => name !== "chat" || stage === "read");
        const f = fixture();
        await render(<f.Editor tools={{ documents: true, webSearch: false, apps: false }} />);
        const request = f.session.delivery.build("query");
        expect(request.interaction).toBeUndefined();
        expect(request.inheritedTools).toEqual(["documents"]);
        expect(request.tools?.documents).toBe(true);
    }));

test("视觉请求提交期间输入框清空不改投，提交结束才重新按下一份草稿选模", () =>
    withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        const accepted = Promise.withResolvers<boolean>();
        f.sendImmediate.mockImplementationOnce(() => {
            f.epoch.current++;
            return accepted.promise;
        });
        await render(<f.Editor />);
        await actFlush(() => f.session.setVision(true));
        let sent!: Promise<boolean>;
        await actFlush(() => { sent = f.session.delivery.send("看图", [{ id: "img", name: "sample.png", type: "image", mimeType: "image/png", data: "data:image/png;base64,YQ==" }]); });
        await actFlush(() => f.session.setVision(false));
        const [,, submission] = f.sendImmediate.mock.calls[0] as unknown as [string, unknown, {
            request: { modelId: string };
        }];
        expect(submission.request.modelId).toBe("special");
        expect(f.session.model?.id).toBe("special");
        await actFlush(async () => { accepted.resolve(true); await sent; });
        expect(f.session.model?.id).toBe("model");
    }));

test("已保存对话默认指向不可自动选用的模型时提示重选，不改投其他模型", () =>
    withMounted(async ({ render }) => {
        const f = fixture();
        Object.assign(f.models[0], {
            capabilityStates: {
                chat: { declared: true, effective: true, automatic: false, status: "unverified", availability: "tentative" },
            },
        });
        await render(<f.Editor />);
        expect(f.session.model?.id).toBe("model");
        expect(f.session.guard).toBe("请选择可用的对话模型。");
        expect(f.session.delivery.disabled).toBe(true);
    }));

test("预览后未改问题正文但修改引用或分支时清空过期 previewId，普通发送不透传旧 ID", async () => {
    await withMounted(async ({ render, actFlush }) => {
        const f = fixture();
        await render(<f.Editor />);
        await actFlush(() => {
            f.session.delivery.preview(
                { previewId: "old-preview", problems: [] } as unknown as ContextPreview,
                f.session.delivery.build("总结一下"),
            );
        });
        await actFlush(() => {
            f.session.editor.update({ references: [{ type: "document", id: "doc-2", version: 1, policy: "once" }] });
        });
        await actFlush(async () => { await f.session.delivery.send("总结一下"); });
        expect(f.sendImmediate).toHaveBeenCalledOnce();
        const [,, options] = f.sendImmediate.mock.calls[0] as unknown as [string, unknown, { request: { previewId?: string } }];
        expect(options.request.previewId).toBeUndefined();
    });
});

test("新建会话继承个人默认联网搜索但默认模型不支持时自动降级，显式开启后给出就地关闭动作", () =>
    withMounted(async ({ render, actFlush }) => {
        const deepseek = {
            id: "ds", modelId: "deepseek-v4.1-flash", displayName: "DeepSeek-V4.1-Flash",
            providerId: "p-ds", enabled: true, visibleToUsers: true, isDefault: true,
            supportsStreaming: true, supportsText: true, supportsVision: false,
            supportsTools: true, supportsReasoning: false, reasoningEfforts: [],
            nativeWebSearchMode: "disabled" as const,
            fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
        };
        const astra = {
            id: "astra", modelId: "gpt-6.3-astra", displayName: "gpt-6.3-astra",
            providerId: "p-openai", enabled: true, visibleToUsers: true, isDefault: false,
            supportsStreaming: true, supportsText: true, supportsVision: true,
            supportsTools: true, supportsReasoning: true, reasoningEfforts: ["high"],
            nativeWebSearchMode: "openai_responses" as const,
            fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
        };
        const models = [deepseek, astra];
        vi.spyOn(network, "api").mockResolvedValue([]);
        vi.spyOn(spaces, "useSpaces").mockReturnValue({
            spaces: [], epoch: 0,
        } as unknown as ReturnType<typeof spaces.useSpaces>);
        vi.spyOn(chat, "useChatTasks").mockReturnValue({
            tasks: [], active: null, running: null, activeConversationIds: new Set(),
        } as unknown as chat.ChatTaskState);
        const sendImmediate = vi.fn(async () => true);
        let session!: AskSession;
        const userToolDefaults = { documents: true, webSearch: true };
        function Harness({ runtime }: { runtime?: ReturnType<typeof useAskCapabilities> }) {
            const [selected, setSelected] = useState("ds");
            const [overrides, setOverrides] = useState<Record<string, boolean> | undefined>();
            const [data, setData] = useState<ConversationFullData | null>(null);
            const sidebar = useConversationHistory("owner");
            const mergedTools = { ...userToolDefaults, ...overrides };
            session = useAskSession({
                loadHistory: sidebar.loadHistory, data, setData, routeId: undefined,
                inputRef: { current: "" }, epoch: { current: 0 }, instruction: null,
                retryOpen: vi.fn(), sendImmediate, onError: vi.fn(),
                host: { location: { search: "" } }, leaseOwner: { forget: vi.fn() },
                ready: true, aiHandoff: null, historyEnabled: true, accountId: "owner",
                recipient: () => ({
                    model: models.find((m) => m.id === selected) ?? null,
                    modelPinned: false,
                }),
                choice: {
                    value: { modelPk: null, ...(overrides ? { tools: overrides } : {}) },
                    tools: mergedTools,
                    adopt: vi.fn(),
                    change: ({ modelPk }: { modelPk: string }) => setSelected(modelPk),
                    changeTools: (next: Record<string, boolean>, shown: Record<string, boolean> = mergedTools) => {
                        const updated = { ...overrides };
                        for (const key of ["documents", "apps", "webSearch", "images"] as const) {
                            if (Boolean(next[key]) !== Boolean(shown[key])) updated[key] = Boolean(next[key]);
                        }
                        setOverrides(updated);
                    },
                },
                tools: mergedTools,
                userToolDefaults,
                generation: {},
                models,
                clearReasoning: vi.fn(),
                runtime: runtime ?? {
                    status: "ready",
                    isCurrent: () => true,
                    data: { defaults: { chat: "ds" }, tools: { documents: true, webSearch: false } },
                },
                attachments: { current: 0 },
                requestDraftSwitch: (proceed: () => void) => proceed(),
                onDraftSwitch: vi.fn(),
                replaceDraft: vi.fn(),
                closeDrawer: vi.fn(),
                setHistoryEnabled: vi.fn(),
                onDefault: (id: string | null) => { if (id) setSelected(id); },
            } as unknown as Parameters<typeof useAskSession>[0]);
            return null;
        }
        await render(<Harness />);
        expect(session.tools).toEqual({ documents: true, webSearch: false });
        expect(session.capabilityGap).toBeNull();
        expect(session.guard).toBeNull();
        expect(session.delivery.disabled).toBe(false);
        await actFlush(async () => { expect(await session.delivery.send("你好")).toBe(true); });
        expect(sendImmediate).toHaveBeenCalledWith("你好", undefined, expect.objectContaining({
            request: expect.objectContaining({
                modelId: "deepseek-v4.1-flash",
                tools: { documents: true, webSearch: false },
                inheritedTools: ["documents"],
            }),
        }));

        // User explicitly enables webSearch from the adapted-off state -> triggers capabilityGap with one-click disable.
        await actFlush(() => session.choice.changeTools({ ...session.tools, webSearch: true }, session.tools));
        expect(session.tools.webSearch).toBe(true);
        expect(session.capabilityGap?.reason).toContain("联网搜索");
        expect(session.capabilityGap?.disableToolsLabel).toBe("关闭联网搜索");
        expect(session.guardIsCapabilityGap).toBe(true);
        expect(session.delivery.disabled).toBe(true);
        expect(session.capabilityGap?.suggestedModel?.id).toBe("astra");

        await actFlush(() => session.capabilityGap?.disableIncompatibleTools?.());
        expect(session.tools.webSearch).toBe(false);
        expect(session.capabilityGap).toBeNull();
        expect(session.guard).toBeNull();
        expect(session.delivery.disabled).toBe(false);
    }));

test("配置了有效原生联网专项模型时，继承默认联网搜索会路由到专项模型并保持开启", () =>
    withMounted(async ({ render }) => {
        const deepseek = {
            id: "ds", modelId: "deepseek-v4.1-flash", displayName: "DeepSeek-V4.1-Flash",
            providerId: "p-ds", enabled: true, visibleToUsers: true, isDefault: true,
            supportsStreaming: true, supportsText: true, supportsVision: false,
            supportsTools: true, supportsReasoning: false, reasoningEfforts: [],
            nativeWebSearchMode: "disabled" as const,
            fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
        };
        const astra = {
            id: "astra", modelId: "gpt-6.3-astra", displayName: "gpt-6.3-astra",
            providerId: "p-openai", enabled: true, visibleToUsers: true, isDefault: false,
            supportsStreaming: true, supportsText: true, supportsVision: true,
            supportsTools: true, supportsReasoning: true, reasoningEfforts: ["high"],
            nativeWebSearchMode: "openai_responses" as const,
            fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
        };
        const models = [deepseek, astra];
        vi.spyOn(network, "api").mockResolvedValue([]);
        vi.spyOn(spaces, "useSpaces").mockReturnValue({ spaces: [], epoch: 0 } as unknown as ReturnType<typeof spaces.useSpaces>);
        vi.spyOn(chat, "useChatTasks").mockReturnValue({ tasks: [], active: null, running: null, activeConversationIds: new Set() } as unknown as chat.ChatTaskState);
        let session!: AskSession;
        const userToolDefaults = { webSearch: true };
        function Harness() {
            const [selected, setSelected] = useState("ds");
            const [data, setData] = useState<ConversationFullData | null>(null);
            const sidebar = useConversationHistory("owner");
            session = useAskSession({
                loadHistory: sidebar.loadHistory, data, setData, routeId: undefined,
                inputRef: { current: "" }, epoch: { current: 0 }, instruction: null,
                retryOpen: vi.fn(), sendImmediate: vi.fn(async () => true), onError: vi.fn(),
                host: { location: { search: "" } }, leaseOwner: { forget: vi.fn() },
                ready: true, aiHandoff: null, historyEnabled: true, accountId: "owner",
                recipient: () => ({ model: models.find((m) => m.id === selected) ?? null, modelPinned: false }),
                choice: { value: { modelPk: null }, tools: userToolDefaults, adopt: vi.fn(), change: vi.fn(), changeTools: vi.fn() },
                tools: userToolDefaults,
                userToolDefaults,
                generation: {},
                models,
                clearReasoning: vi.fn(),
                runtime: {
                    status: "ready",
                    isCurrent: () => true,
                    data: { defaults: { chat: "ds", nativeWebSearch: "astra" }, tools: { webSearch: false } },
                },
                attachments: { current: 0 },
                requestDraftSwitch: (proceed: () => void) => proceed(),
                onDraftSwitch: vi.fn(),
                replaceDraft: vi.fn(),
                closeDrawer: vi.fn(),
                setHistoryEnabled: vi.fn(),
                onDefault: (id: string | null) => { if (id) setSelected(id); },
            } as unknown as Parameters<typeof useAskSession>[0]);
            return null;
        }
        await render(<Harness />);
        expect(session.model?.id).toBe("astra");
        expect(session.tools.webSearch).toBe(true);
        expect(session.capabilityGap).toBeNull();
        expect(session.guard).toBeNull();
    }));

test("历史图片缺口提供忽略历史图片动作，且模型下拉区分阻断与切换可调整项", () =>
    withMounted(async ({ render, actFlush }) => {
        const picture = makeAiMessage({
            ...message,
            parts: [{ type: "attachment" as const, id: "pic", name: "x.png", mimeType: "image/png" }],
        });
        const f = fixture(true, undefined, false, undefined, answer, [picture, answer]);
        await render(<f.Editor pinned tools={{ apps: true }} effort="high" />);
        expect(f.session.capabilityGap?.reason).toContain("历史图片");
        expect(f.session.capabilityGap?.excludeHistoricalImages).toBeDefined();
        expect(f.session.guardIsCapabilityGap).toBe(true);
        expect(f.session.incompatibility(f.models[0]! as never)).toBe("不支持历史图片 · 切换后关闭调用工具、推理");
        // Candidate supports reasoning but not the current "high" level -> uses "切换后调整".
        const otherEffort = { ...f.models[1]!, supportsVision: false, reasoningEfforts: ["low"] };
        expect(f.session.incompatibility(otherEffort as never)).toBe("不支持历史图片 · 切换后调整推理");
        await actFlush(() => f.session.capabilityGap?.excludeHistoricalImages?.());
        expect(f.session.capabilityGap?.reason).not.toContain("历史图片");
        await render(<f.Editor pinned tools={{}} effort={undefined} />);
        expect(f.session.capabilityGap).toBeNull();
        expect(f.session.guard).toBeNull();
    }));

test("方案 A: 无工具且无原生联网模型在系统配置外置搜索时保持联网开启并可直接发送，仅关闭不兼容的文档检索", () =>
    withMounted(async ({ render, actFlush }) => {
        const plain = {
            id: "plain", modelId: "plain-chat", displayName: "Plain",
            providerId: "p-plain", enabled: true, visibleToUsers: true, isDefault: true,
            supportsStreaming: true, supportsText: true, supportsVision: false,
            supportsTools: false, supportsReasoning: false, reasoningEfforts: [],
            nativeWebSearchMode: "disabled" as const,
            fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
        };
        const models = [plain];
        vi.spyOn(network, "api").mockResolvedValue([]);
        vi.spyOn(spaces, "useSpaces").mockReturnValue({ spaces: [], epoch: 0 } as unknown as ReturnType<typeof spaces.useSpaces>);
        vi.spyOn(chat, "useChatTasks").mockReturnValue({ tasks: [], active: null, running: null, activeConversationIds: new Set() } as unknown as chat.ChatTaskState);
        const sendImmediate = vi.fn(async () => true);
        let session!: AskSession;
        const userToolDefaults = { documents: true, webSearch: true };
        function Harness() {
            const [data, setData] = useState<ConversationFullData | null>(null);
            const sidebar = useConversationHistory("owner");
            session = useAskSession({
                loadHistory: sidebar.loadHistory, data, setData, routeId: undefined,
                inputRef: { current: "" }, epoch: { current: 0 }, instruction: null,
                retryOpen: vi.fn(), sendImmediate, onError: vi.fn(),
                host: { location: { search: "" } }, leaseOwner: { forget: vi.fn() },
                ready: true, aiHandoff: null, historyEnabled: true, accountId: "owner",
                recipient: () => ({ model: plain, modelPinned: false }),
                choice: { value: { modelPk: null }, tools: userToolDefaults, adopt: vi.fn(), change: vi.fn(), changeTools: vi.fn() },
                tools: userToolDefaults,
                userToolDefaults,
                generation: {},
                models,
                clearReasoning: vi.fn(),
                runtime: {
                    status: "ready",
                    isCurrent: () => true,
                    data: {
                        defaults: { chat: "plain" },
                        tools: { documents: true, webSearch: true },
                        webSearch: { externalConfigured: true, externalProvider: "searxng", preferNative: true },
                    },
                },
                attachments: { current: 0 },
                requestDraftSwitch: (proceed: () => void) => proceed(),
                onDraftSwitch: vi.fn(),
                replaceDraft: vi.fn(),
                closeDrawer: vi.fn(),
                setHistoryEnabled: vi.fn(),
                onDefault: vi.fn(),
            } as unknown as Parameters<typeof useAskSession>[0]);
            return null;
        }
        await render(<Harness />);
        expect(session.tools).toEqual({ documents: false, webSearch: true });
        expect(session.capabilityGap).toBeNull();
        expect(session.guard).toBeNull();
        expect(session.delivery.disabled).toBe(false);
        expect(session.enableWebSearch).toBeDefined();
        await actFlush(async () => { expect(await session.delivery.send("查天气")).toBe(true); });
        expect(sendImmediate).toHaveBeenCalledWith("查天气", undefined, expect.objectContaining({
            request: expect.objectContaining({
                modelId: "plain-chat",
                tools: { documents: false, webSearch: true },
                inheritedTools: ["webSearch"],
            }),
        }));
    }));

test("tentative 模型声明了能力但因待核实对话能力被阻断时，如实提示验证并提供管理模型动作", () =>
    withMounted(async ({ render }) => {
        const manageModels = vi.fn();
        const tentative = {
            id: "ds", modelId: "deepseek-flash", displayName: "DeepSeek-V4.1-Flash",
            providerId: "p-ds", enabled: true, visibleToUsers: true, isDefault: true,
            supportsStreaming: true, supportsText: true, supportsVision: false,
            supportsTools: true, supportsReasoning: false, reasoningEfforts: [],
            nativeWebSearchMode: "disabled" as const,
            capabilityStates: {
                chat: { declared: true, effective: true, automatic: false, status: "expired", availability: "tentative" },
                tools: { declared: true, effective: false, automatic: false, status: "unverified", availability: "unavailable", reason: "请先核实流式对话能力" },
            },
        };
        vi.spyOn(network, "api").mockResolvedValue([]);
        vi.spyOn(spaces, "useSpaces").mockReturnValue({ spaces: [], epoch: 0 } as unknown as ReturnType<typeof spaces.useSpaces>);
        vi.spyOn(chat, "useChatTasks").mockReturnValue({ tasks: [], active: null, running: null, activeConversationIds: new Set() } as unknown as chat.ChatTaskState);
        let session!: AskSession;
        function Harness() {
            const [data, setData] = useState<ConversationFullData | null>(null);
            const sidebar = useConversationHistory("owner");
            session = useAskSession({
                loadHistory: sidebar.loadHistory, data, setData, routeId: undefined,
                inputRef: { current: "" }, epoch: { current: 0 }, instruction: null,
                retryOpen: vi.fn(), sendImmediate: vi.fn(async () => true), onError: vi.fn(),
                host: { location: { search: "" } }, leaseOwner: { forget: vi.fn() },
                ready: true, aiHandoff: null, historyEnabled: true, accountId: "owner",
                recipient: () => ({ model: tentative, modelPinned: true }),
                choice: { value: { modelPk: "ds", tools: { apps: true } }, tools: { apps: true }, adopt: vi.fn(), change: vi.fn(), changeTools: vi.fn() },
                tools: { apps: true },
                generation: {},
                models: [tentative],
                manageModels,
                clearReasoning: vi.fn(),
                runtime: { status: "ready", isCurrent: () => true, data: { defaults: {}, tools: { apps: true } } },
                attachments: { current: 0 },
                requestDraftSwitch: (proceed: () => void) => proceed(),
                onDraftSwitch: vi.fn(),
                replaceDraft: vi.fn(),
                closeDrawer: vi.fn(),
                setHistoryEnabled: vi.fn(),
                onDefault: vi.fn(),
            } as unknown as Parameters<typeof useAskSession>[0]);
            return null;
        }
        await render(<Harness />);
        expect(session.capabilityGap?.reason).toContain("尚未核实对话能力");
        expect(session.capabilityGap?.openModelSettings).toBe(manageModels);
    }));

test("gemini_native 无外置搜索时选定显式文档引用不误关继承的 webSearch", () =>
    withMounted(async ({ render, actFlush }) => {
        const gemini = {
            id: "gem", modelId: "gemini-2.5-pro", displayName: "Gemini",
            providerId: "p-gem", enabled: true, visibleToUsers: true, isDefault: true,
            supportsStreaming: true, supportsText: true, supportsVision: true,
            supportsTools: true, supportsReasoning: false, reasoningEfforts: [],
            nativeWebSearchMode: "gemini_native" as const,
            fields: {
                chat: { value: true, source: "provider", version: "1", updatedAt: 1 },
                nativeWebSearch: { value: "gemini_native", source: "provider", version: "1", updatedAt: 1 },
            },
        };
        vi.spyOn(network, "api").mockResolvedValue([]);
        vi.spyOn(spaces, "useSpaces").mockReturnValue({ spaces: [], epoch: 0 } as unknown as ReturnType<typeof spaces.useSpaces>);
        vi.spyOn(chat, "useChatTasks").mockReturnValue({ tasks: [], active: null, running: null, activeConversationIds: new Set() } as unknown as chat.ChatTaskState);
        const sendImmediate = vi.fn(async () => true);
        let session!: AskSession;
        const userToolDefaults = { documents: true, webSearch: true };
        const models = [gemini];
        const inputRef = { current: "" };
        const epoch = { current: 0 };
        const attachments = { current: 0 };
        const host = { location: { search: "" } };
        const leaseOwner = { forget: vi.fn() };
        const choice = { value: { modelPk: "gem" }, tools: userToolDefaults, adopt: vi.fn(), change: vi.fn(), changeTools: vi.fn() };
        const runtime = {
            status: "ready",
            isCurrent: () => true,
            data: {
                defaults: {},
                tools: { documents: true, webSearch: false },
                webSearch: { externalConfigured: false, externalProvider: null, preferNative: true },
            },
        };
        const retryOpen = vi.fn();
        const onDraftSwitch = vi.fn();
        const replaceDraft = vi.fn();
        const closeDrawer = vi.fn();
        const setHistoryEnabled = vi.fn();
        const onDefault = vi.fn();
        const clearReasoning = vi.fn();
        function Harness() {
            const [data, setData] = useState<ConversationFullData | null>(null);
            const sidebar = useConversationHistory("owner");
            session = useAskSession({
                loadHistory: sidebar.loadHistory, data, setData, routeId: undefined,
                inputRef, epoch, instruction: null,
                retryOpen, sendImmediate, onError: vi.fn(),
                host, leaseOwner,
                ready: true, aiHandoff: null, historyEnabled: true, accountId: "owner",
                recipient: () => ({ model: gemini, modelPinned: true }),
                choice,
                tools: userToolDefaults,
                userToolDefaults,
                generation: {},
                models,
                clearReasoning,
                runtime,
                attachments,
                requestDraftSwitch: (proceed: () => void) => proceed(),
                onDraftSwitch,
                replaceDraft,
                closeDrawer,
                setHistoryEnabled,
                onDefault,
            } as unknown as Parameters<typeof useAskSession>[0]);
            return null;
        }
        await render(<Harness />);
        await actFlush(() => {
            session.editor.update({
                references: [{ type: "document", id: "doc-1", version: 1, policy: "once" }],
            });
        });
        expect(session.tools.webSearch).toBe(true);
        expect(session.capabilityGap).toBeNull();
        expect(session.guard).toBeNull();
        await actFlush(async () => { expect(await session.delivery.send("总结文档并联网")).toBe(true); });
        expect(sendImmediate).toHaveBeenCalledWith("总结文档并联网", undefined, expect.objectContaining({
            request: expect.objectContaining({
                tools: { documents: false, webSearch: true },
                inheritedTools: ["webSearch"],
            }),
        }));
    }));

test("routeHistory 在自动模式下按历史目标模型重新适配继承工具", () =>
    withMounted(async ({ render, actFlush }) => {
        const plain = {
            id: "plain", modelId: "plain-chat", displayName: "Plain",
            providerId: "p-1", enabled: true, visibleToUsers: true, isDefault: true,
            supportsStreaming: true, supportsText: true, supportsVision: false,
            supportsTools: false, supportsReasoning: false, reasoningEfforts: [],
            nativeWebSearchMode: "disabled" as const,
            fields: { chat: { value: true, source: "provider", version: "1", updatedAt: 1 } },
        };
        const toolModel = {
            ...plain,
            id: "tool", modelId: "tool-model", displayName: "Tool",
            isDefault: false, supportsTools: true,
            fields: {
                chat: { value: true, source: "provider", version: "1", updatedAt: 1 },
                tools: { value: true, source: "provider", version: "1", updatedAt: 1 },
            },
        };
        const conv: ConversationFullData = {
            conversation: {
                id: "c1", title: "历史", userId: "owner", revision: 1, branchRevision: 1,
                activeLeafMessageId: "a1", historyEnabled: true, systemInstruction: null,
                createdAt: 1, updatedAt: 2,
            },
            messages: [
                { id: "u1", conversationId: "c1", parentMessageId: null, role: "user", content: "搜文档", createdAt: 1, status: "complete" },
                { id: "a1", conversationId: "c1", parentMessageId: "u1", role: "assistant", content: "旧答", createdAt: 2, status: "complete", providerId: "p-1", modelId: "tool-model" },
            ] as ConversationFullData["messages"],
        };
        vi.spyOn(network, "api").mockResolvedValue([]);
        vi.spyOn(spaces, "useSpaces").mockReturnValue({ spaces: [], epoch: 0 } as unknown as ReturnType<typeof spaces.useSpaces>);
        vi.spyOn(chat, "useChatTasks").mockReturnValue({ tasks: [], active: null, running: null, activeConversationIds: new Set() } as unknown as chat.ChatTaskState);
        const sendImmediate = vi.fn(async () => true);
        let session!: AskSession;
        const userToolDefaults = { documents: true, webSearch: false };
        const models = [plain, toolModel];
        const inputRef = { current: "" };
        const epoch = { current: 0 };
        const attachments = { current: 0 };
        const host = { location: { search: "" } };
        const leaseOwner = { forget: vi.fn() };
        const choice = { value: { modelPk: null }, tools: userToolDefaults, adopt: vi.fn(), change: vi.fn(), changeTools: vi.fn() };
        const runtime = {
            status: "ready",
            isCurrent: () => true,
            data: {
                defaults: { chat: "plain", tools: "tool" },
                tools: { documents: true, webSearch: false },
            },
        };
        const retryOpen = vi.fn();
        const onDraftSwitch = vi.fn();
        const replaceDraft = vi.fn();
        const closeDrawer = vi.fn();
        const setHistoryEnabled = vi.fn();
        const onDefault = vi.fn();
        const clearReasoning = vi.fn();
        function Harness() {
            const [data, setData] = useState<ConversationFullData | null>(conv);
            const sidebar = useConversationHistory("owner");
            session = useAskSession({
                loadHistory: sidebar.loadHistory, data, setData, routeId: "c1",
                inputRef, epoch, instruction: null,
                retryOpen, sendImmediate, onError: vi.fn(),
                host, leaseOwner,
                ready: true, aiHandoff: null, historyEnabled: true, accountId: "owner",
                // Draft carries an explicit document ref (so turnScope disables broad search and picks plain).
                // Historical message a1 has no explicit ref, so routeHistory restores documents and routes to toolModel.
                recipient: () => ({ model: plain, modelPinned: false }),
                choice,
                tools: userToolDefaults,
                userToolDefaults,
                generation: {},
                models,
                clearReasoning,
                runtime,
                attachments,
                requestDraftSwitch: (proceed: () => void) => proceed(),
                onDraftSwitch,
                replaceDraft,
                closeDrawer,
                setHistoryEnabled,
                onDefault,
            } as unknown as Parameters<typeof useAskSession>[0]);
            return null;
        }
        await render(<Harness />);
        await actFlush(() => {
            session.editor.update({
                references: [{ type: "document", id: "draft-doc", version: 1 }],
            });
        });
        await actFlush(async () => {
            expect(await session.delivery.send("搜文档", undefined, { regenerateMessageId: "a1" })).toBe(true);
        });
        expect(sendImmediate).toHaveBeenCalledWith("搜文档", undefined, expect.objectContaining({
            request: expect.objectContaining({
                modelId: "tool-model",
                tools: { documents: true, webSearch: false },
                inheritedTools: ["documents"],
            }),
        }));
    }));
