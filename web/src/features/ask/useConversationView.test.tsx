import { useState } from "react";
import { expect, test, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { makeAiMessage } from "./test-helpers.ts";
import type { ConversationFullData } from "./types.ts";
import { useConversationView, type ConversationView } from "./useConversationView.ts";

test("刷新与未加载锚点竞争时仍定位到当前阅读路径，不截断或切回活动版本", async () => {
    const conversation = {
        id: "c-1", userId: "u", title: "标题", historyEnabled: true,
        systemInstruction: null, activeLeafMessageId: "active", createdAt: 1, updatedAt: 1,
    };
    const messages = [
        makeAiMessage({ id: "root", role: "user" }),
        makeAiMessage({ id: "active", role: "assistant", parentMessageId: "root" }),
        makeAiMessage({ id: "alt", role: "assistant", parentMessageId: "root" }),
        makeAiMessage({ id: "next", role: "user", parentMessageId: "alt" }),
        makeAiMessage({ id: "leaf", role: "assistant", parentMessageId: "next" }),
    ];
    let view: ConversationView;
    function Harness() {
        const [data, setData] = useState<ConversationFullData | null>({
            conversation,
            messages: messages.map((m) => m.id === "root" ? { ...m, content: "", unloaded: true } : m),
        });
        view = useConversationView({ data, setData, onError: vi.fn(), isStreaming: false, hasUnsent: () => false });
        return <span>{data?.conversation.activeLeafMessageId}</span>;
    }
    await withMounted(async (ctx) => {
        const fetcher = vi.fn(async (url: string) => Response.json({
            status: true, data: { conversation, messages: url.includes("anchor=root") ? messages : messages.slice(1) },
        }));
        vi.stubGlobal("fetch", fetcher);
        try {
            await ctx.render(<Harness />);
            await ctx.actFlush(() => view.readLeaf("leaf"));
            await ctx.actFlush(() => view.locate("next"));
            expect(view!.leaf).toBe("leaf");
            await ctx.actFlush(async () => {
                view.locate("root");
                await view.refresh();
            });
            expect(view!.focus?.messageId).toBe("root");
            expect(view!.reading.messages[0].id).toBe("root");
            expect(view!.leaf).toBe("leaf");
            expect(view!.reviewing).toBe(true);
            expect(ctx.host.textContent).toBe("active");
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

const base = {
    id: "c-1", userId: "u", title: "标题", historyEnabled: true,
    activeLeafMessageId: "a", branchRevision: 1, revision: 1,
    createdAt: 1, updatedAt: 1,
};
const rows = [
    makeAiMessage({ id: "root", role: "user" }),
    makeAiMessage({ id: "a", role: "assistant", parentMessageId: "root" }),
    makeAiMessage({ id: "b", role: "assistant", parentMessageId: "root" }),
    makeAiMessage({ id: "question", role: "user", parentMessageId: "b" }),
    makeAiMessage({ id: "answer", role: "assistant", parentMessageId: "question" }),
    makeAiMessage({ id: "follow-up", role: "user", parentMessageId: "answer" }),
    makeAiMessage({ id: "end", role: "assistant", parentMessageId: "follow-up" }),
    makeAiMessage({ id: "c", role: "assistant", parentMessageId: "root" }),
];
const response = (data: unknown) => Response.json({ status: true, data });
const unloaded = (id: string) => rows.map((m) =>
    m.id === id ? { ...m, content: "", unloaded: true } : m
);

function reader(initial: ConversationFullData, unsent = false, routeId?: string) {
    let view: ConversationView;
    function Reader() {
        const [data, setData] = useState<ConversationFullData | null>(initial);
        view = useConversationView({
            data, setData, routeId, isStreaming: false, hasUnsent: () => unsent,
            onError: (message) => { if (message) throw new Error(message); },
        });
        return <div ref={view.viewport}>{data?.conversation.activeLeafMessageId}</div>;
    }
    return { Reader, current: () => view };
}

test("搜索其他分支的提问保留后续回答，显式选中续写位置才截断路径", () =>
    withMounted(async ({ render, actFlush, host }) => {
        const { Reader, current } = reader({ conversation: base, messages: rows });
        await render(<Reader />);
        await actFlush(() => current().locate("question"));
        expect(current().focus?.messageId).toBe("question");
        expect(current().branch.map((m) => m.id)).toEqual([
            "root", "b", "question", "answer", "follow-up", "end",
        ]);
        expect(host.textContent).toBe("a");
        await actFlush(() => current().readLeaf("question"));
        expect(current().leaf).toBe("question");
    }));

test.each([false, true])("旁支返回恢复早期阅读段和滚动位置，需重新加载=%s", (evict) =>
    withMounted(async ({ render, actFlush }) => {
        const conversation = { ...base, activeLeafMessageId: "end" };
        const messages = unloaded("answer");
        const { Reader, current } = reader({ conversation, messages });
        await render(<Reader />);
        await actFlush(() => current().locate("question"));
        current().viewport.current!.scrollTop = 125;
        await actFlush(() => current().startSide("question"));
        const fetcher = vi.spyOn(globalThis, "fetch");
        try {
            if (evict) {
                fetcher.mockResolvedValueOnce(response({
                    conversation: { ...conversation, revision: 2 },
                    messages: messages.map((m) => ["root", "b", "question"].includes(m.id)
                        ? { ...m, content: "", unloaded: true } : m),
                }));
                await actFlush(() => current().refresh());
                fetcher.mockResolvedValueOnce(response({
                    conversation: { ...conversation, revision: 2 }, messages,
                }));
            }
            current().viewport.current!.scrollTop = 0;
            await actFlush(() => current().back());
            expect(current().side).toBeUndefined();
            expect(current().leaf).toBe("end");
            expect(current().reading.head).toBe("question");
            expect(current().viewport.current!.scrollTop).toBe(125);
            if (evict) expect(fetcher.mock.calls.at(-1)?.[0]).toContain("anchor=question");
        } finally { fetcher.mockRestore(); }
    }));

test("修订号更新但续写位置没变时不提示草稿换枝", () =>
    withMounted(async ({ render, actFlush }) => {
        const { Reader, current } = reader({ conversation: base, messages: rows }, true);
        const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response({
            conversation: { ...base, branchRevision: 2 }, messages: rows,
        }));
        try {
            await render(<Reader />);
            await actFlush(() => current().refresh());
            expect(current().leaf).toBe("a");
            expect(current().notice).toBe("");
        } finally { fetcher.mockRestore(); }
    }));

test("新路由打开期间不让旧会话的关闭广播重新载入旧消息", () =>
    withMounted(async ({ render, actFlush, host }) => {
        const { Reader, current } = reader({ conversation: base, messages: rows }, false, "c-2");
        const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response({
            conversation: { ...base, activeLeafMessageId: "end", branchRevision: 2 }, messages: rows,
        }));
        try {
            await render(<Reader />);
            await actFlush(() => current().refresh());
            expect(fetcher).not.toHaveBeenCalled();
            expect(host.textContent).toBe("a");
        } finally { fetcher.mockRestore(); }
    }));

test("有未发送文字时只跟随自己提交的生图结果，不跟随此后的外部切换", () =>
    withMounted(async ({ render, actFlush }) => {
        const { Reader, current } = reader({ conversation: base, messages: rows }, true);
        const fetcher = vi.spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(response({
                conversation: { ...base, activeLeafMessageId: "end", branchRevision: 2 }, messages: rows,
            }))
            .mockResolvedValueOnce(response({
                conversation: { ...base, activeLeafMessageId: "c", branchRevision: 3 }, messages: rows,
            }));
        try {
            await render(<Reader />);
            await actFlush(() => current().follow("c-1", "end", true));
            expect(current().leaf).toBe("a");
            await actFlush(() => current().refresh());
            expect(current().leaf).toBe("end");
            expect(current().notice).toBe("");
            await actFlush(() => current().refresh());
            expect(current().leaf).toBe("end");
            expect(current().notice).toContain("草稿");
        } finally { fetcher.mockRestore(); }
    }));

test("加载公共祖先时对端更改活动叶，保护本地原分支草稿", () =>
    withMounted(async ({ render, actFlush, host }) => {
        const { Reader, current } = reader({ conversation: base, messages: unloaded("root") }, true);
        const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response({
            conversation: { ...base, activeLeafMessageId: "end", branchRevision: 2 }, messages: rows,
        }));
        try {
            await render(<Reader />);
            await actFlush(() => current().locate("root"));
            expect(current().focus?.messageId).toBe("root");
            expect(current().leaf).toBe("a");
            expect(current().notice).toContain("草稿");
            expect(host.textContent).toBe("end");
            await actFlush(() => current().locate("end"));
            expect(current().reviewing).toBe(false);
            expect(current().notice).toBe("");
            await actFlush(() => current().readLeaf("a"));
            expect(current().reviewing).toBe(true);
            expect(current().notice).toBe("");
        } finally { fetcher.mockRestore(); }
    }));

test.each([
    { target: "a", refresh: false },
    { target: "c", refresh: false },
    { target: "c", refresh: true },
])("迟到的续写响应不覆盖新阅读选择 $target 或较新修订，已刷新=$refresh", ({ target, refresh }) =>
    withMounted(async ({ render, actFlush, host }) => {
        const { Reader, current } = reader({ conversation: base, messages: rows });
        const patch = Promise.withResolvers<Response>();
        const fetcher = vi.spyOn(globalThis, "fetch").mockReturnValueOnce(patch.promise);
        try {
            await render(<Reader />);
            await actFlush(() => current().readLeaf("end"));
            const accepting = current().accept();
            await actFlush(() => current().locate(target));
            if (refresh) {
                fetcher.mockResolvedValueOnce(response({
                    conversation: { ...base, revision: 3, branchRevision: 3 }, messages: rows,
                }));
                await actFlush(() => current().refresh());
            }
            await actFlush(async () => {
                patch.resolve(response({ ...base, activeLeafMessageId: "end", branchRevision: 2, revision: 2 }));
                await accepting;
            });
            expect(current().leaf).toBe(target);
            expect(host.textContent).toBe(refresh ? "a" : "end");
        } finally { fetcher.mockRestore(); }
    }));

test.each([
    { anchor: "c", back: false, expected: "c" },
    { anchor: "a", back: true, expected: "a" },
    { anchor: "root", back: true, expected: "a" },
])("跨段导航与迟到的续写确认竞争时，以新修订重读 $anchor 并保留路径 $expected", ({ anchor, back, expected }) =>
    withMounted(async ({ render, actFlush, host }) => {
        const { Reader, current } = reader({ conversation: base, messages: unloaded(anchor) });
        const patch = Promise.withResolvers<Response>();
        const window = Promise.withResolvers<Response>();
        const accepted = { ...base, activeLeafMessageId: "end", branchRevision: 2, revision: 2 };
        const fetcher = vi.spyOn(globalThis, "fetch")
            .mockReturnValueOnce(patch.promise)
            .mockReturnValueOnce(window.promise)
            .mockResolvedValueOnce(response({ conversation: accepted, messages: rows }));
        try {
            await render(<Reader />);
            await actFlush(() => current().readLeaf("end"));
            const accepting = current().accept();
            if (back) await actFlush(() => current().back());
            if (anchor !== "a") await actFlush(() => current().locate(anchor));
            await actFlush(async () => {
                patch.resolve(response(accepted));
                await accepting;
            });
            await actFlush(() => window.resolve(response({ conversation: base, messages: rows })));
            expect(fetcher.mock.calls.slice(1).map(([path]) => path)).toEqual([
                expect.stringContaining("anchor=" + anchor),
                expect.stringContaining("anchor=" + anchor),
            ]);
            expect(current().focus?.messageId).toBe(anchor);
            expect(current().reading.messages.some((m) => m.id === anchor)).toBe(true);
            expect(current().leaf).toBe(expected);
            expect(current().loading).toBe(false);
            expect(host.textContent).toBe("end");
        } finally { fetcher.mockRestore(); }
    }));


test.each(["已加载", "返回时补载", "续写失败"])("从回看返回当前分支后跟随正常追加的后台回答：%s", (scenario) =>
    withMounted(async ({ render, actFlush, host }) => {
        const reload = scenario === "返回时补载";
        const { Reader, current } = reader({ conversation: base, messages: reload ? unloaded("a") : rows });
        const patch = Promise.withResolvers<Response>();
        const continued = [
            ...rows,
            makeAiMessage({ id: "new-q", role: "user", parentMessageId: "a" }),
            makeAiMessage({ id: "new-a", role: "assistant", parentMessageId: "new-q" }),
        ];
        const fetcher = vi.spyOn(globalThis, "fetch");
        if (scenario === "续写失败") fetcher.mockReturnValueOnce(patch.promise);
        fetcher.mockResolvedValueOnce(response({
            conversation: { ...base, activeLeafMessageId: "new-a", branchRevision: 2 },
            messages: continued,
        }));
        try {
            await render(<Reader />);
            await actFlush(() => current().readLeaf("end"));
            const accepting = scenario === "续写失败" ? current().accept() : undefined;
            await actFlush(() => current().back());
            if (accepting) {
                expect(current().leaf).toBe("a");
                await actFlush(async () => {
                    patch.reject(new Error("网络中断"));
                    await accepting;
                });
            }
            if (reload) {
                expect(fetcher.mock.calls[0][0]).toContain("anchor=a");
                expect(current().focus?.messageId).toBe("a");
                expect(current().loading).toBe(false);
            } else await actFlush(() => current().refresh());
            expect(host.textContent).toBe("new-a");
            expect(current().leaf).toBe("new-a");
            expect(current().reviewing).toBe(false);
        } finally { fetcher.mockRestore(); }
    }));

test("比较选择只在本地查看指定回答，不跳至后代或写入活动分支", () =>
    withMounted(async ({ render, actFlush, host }) => {
        const { Reader, current } = reader({ conversation: base, messages: rows });
        await render(<Reader />);
        const fetcher = vi.spyOn(globalThis, "fetch");
        try {
            await actFlush(() => current().readLeaf("b"));
            expect(fetcher).not.toHaveBeenCalled();
            expect(host.textContent).toBe("a");
            expect(current().leaf).toBe("b");
            expect(current().branch.map((m) => m.id)).toEqual(["root", "b"]);
            expect(current().reviewing).toBe(true);
        } finally { fetcher.mockRestore(); }
    }));

test.each(["切换阅读", "重置会话"])("分支冲突刷新期间%s不遗留旧提示", (action) =>
    withMounted(async ({ render, actFlush }) => {
        const { Reader, current } = reader({ conversation: base, messages: rows });
        const reload = Promise.withResolvers<Response>();
        const fetcher = vi.spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(Response.json({ status: false }, { status: 409 }))
            .mockReturnValueOnce(reload.promise);
        try {
            await render(<Reader />);
            await actFlush(() => current().readLeaf("end"));
            let accepting!: ReturnType<ConversationView["accept"]>;
            await actFlush(() => { accepting = current().accept(); });
            expect(fetcher).toHaveBeenCalledTimes(2);
            await actFlush(() => {
                if (action === "切换阅读") current().locate("c");
                else current().reset();
            });
            await actFlush(async () => {
                reload.resolve(response({ conversation: base, messages: rows }));
                await accepting;
            });
            expect(current().notice).toBe("");
            expect(current().leaf).toBe(action === "切换阅读" ? "c" : "a");
        } finally { fetcher.mockRestore(); }
    }));
