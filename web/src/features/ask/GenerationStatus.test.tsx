import { expect, it, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { useChatTasks } from "./useChatTasks.ts";
import { useAskFeedback } from "./useAskFeedback.ts";
import { GenerationStatus, RestrictedGenerations } from "./GenerationStatus.tsx";

const failed = {
    taskId: "answer", conversationId: "origin", kind: "chat", modelId: "m", seq: 1,
    generation: 1, createdAt: 10, updatedAt: 11, attempts: [], status: "failed", resultId: null,
    reason: "并发额度为零，已暂停", progress: null,
};
const reply = (data: unknown) => Response.json({ status: true, data });
function Surface({ recover, scope = "origin", draft, research, historyEnabled = true }: {
    historyEnabled?: boolean;
    recover: (text: string) => void; scope?: string; draft?: string; research?: (id: string) => void;
}) {
    const state = useChatTasks({ accountId: "user", conversationId: scope, epoch: 0, historyEnabled,
        onSettled: vi.fn(), onLease: vi.fn() });
    return <>
        <RestrictedGenerations state={state} />
        <GenerationStatus state={state} owner="user" conversationId={scope} draftIdentity={draft} onRecover={recover}
            onResearch={historyEnabled ? research : undefined} />
    </>;
}

it("临时模式立即撤回研究入口，恢复历史等待重新授权后才开放", () =>
    withMounted(async ({ render, actFlush, mustQuery, query, host }) => {
        const task = { ...failed, kind: "research", taskId: "research-14" };
        const pending = Promise.withResolvers<Response>();
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([task]))
            .mockResolvedValueOnce(reply([])).mockReturnValueOnce(pending.promise);
        const research = vi.fn();
        const props = { recover: vi.fn(), research };
        try {
            await render(<Surface {...props} />);
            await actFlush(() => {});
            expect(query('[data-ask-action="research-details"]')).not.toBeNull();
            await render(<Surface {...props} historyEnabled={false} />);
            expect(query('[data-ask-action="research-details"]')).toBeNull();
            expect(host.textContent).not.toContain(task.reason);
            await actFlush(() => {});
            await render(<Surface {...props} />);
            await actFlush(() => {});
            expect(query('[data-ask-action="research-details"]')).toBeNull();
            await actFlush(() => pending.resolve(reply([task])));
            await actFlush(() => mustQuery('[data-ask-action="research-details"]').click());
            expect(research).toHaveBeenCalledExactlyOnceWith(task.taskId);
            expect(fetch.mock.calls.map(([path]) => path)).toEqual(["/api/ai/tasks", "/api/ai/tasks", "/api/ai/tasks"]);
        } finally { fetch.mockRestore(); }
    }));

it("普通停止失败后降级为脱敏控制，仅同一任务的有效回执解除错误", () =>
    withMounted(async ({ render, actFlush, mustQuery, host }) => {
        const task = { ...failed, status: "running" };
        const control = { taskId: task.taskId, status: "running", redacted: true };
        const other = { ...control, taskId: "other" };
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([task]))
            .mockRejectedValueOnce(new Error("offline")).mockImplementation(async path => {
                switch (path) {
                    case "/api/ai/tasks/answer": return reply(task);
                    case "/api/ai/tasks": return reply([other, control]);
                    case "/api/ai/tasks/other/cancel": return reply({ ...other, status: "cancelled" });
                    case "/api/ai/tasks/answer/cancel": return reply({ ...control, status: "cancel_requested" });
                    default: throw new Error(String(path));
                }
            });
        function Panel({ epoch }: { epoch: number }) {
            const state = useChatTasks({ accountId: "user", conversationId: "origin", epoch, onSettled: vi.fn(), onLease: vi.fn() });
            const { channel, messages } = useAskFeedback("user", "origin");
            return <>{messages.stop}
                <button id="stop" onClick={() => void state.cancel(task.taskId).catch(() => channel.stop(task.taskId, "未确认"))} />
                <RestrictedGenerations state={state} onStopped={id => channel.stop(id, null)} />
            </>;
        }
        try {
            await render(<Panel epoch={0} />);
            await actFlush(() => {});
            await actFlush(() => mustQuery("#stop").click());
            expect(host.textContent).toContain("未确认");
            await render(<Panel epoch={1} />);
            await actFlush(() => {});
            await actFlush(() => mustQuery('[data-ask-action="cancel-task"]').click());
            expect(host.textContent).toContain("未确认");
            await actFlush(() => mustQuery('[data-ask-action="cancel-task"]').click());
            expect(host.textContent).not.toContain("未确认");
        } finally { fetch.mockRestore(); }
    }));
it("stops a redacted generation without exposing any content or recovery action", async () => {
    await withMounted(async ({ render, actFlush, mustQuery, query, host }) => {
        const control = { taskId: "hidden", status: "running", redacted: true };
        const fetch = vi.spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(reply([control]))
            .mockResolvedValueOnce(reply({ ...control, status: "cancel_requested" }));
        try {
            await render(<Surface recover={vi.fn()} />);
            await actFlush(() => {});
            expect(host.textContent).not.toContain("hidden");
            expect(query('[data-ask-action="recover-question"]')).toBeNull();
            await actFlush(() => mustQuery('[data-ask-action="cancel-task"]').click());
            expect(fetch).toHaveBeenLastCalledWith("/api/ai/tasks/hidden/cancel", expect.objectContaining({ method: "POST" }));
            expect(query('[data-ask-action="cancel-task"]')).toBeNull();
        } finally { fetch.mockRestore(); }
    });
});
it("restores only the original question on demand and discards late results after switching", async () => {
    await withMounted(async ({ render, actFlush, mustQuery, query, host }) => {
        const delayed = Promise.withResolvers<Response>();
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([failed]))
            .mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(reply({ message: "问题" }));
        const recover = vi.fn();
        try {
            const click = () => actFlush(() => mustQuery('[data-ask-action="recover-question"]').click());
            await render(<Surface recover={recover} />);
            await actFlush(() => {});
            expect(host.textContent).toContain(failed.reason);
            expect(fetch).toHaveBeenCalledTimes(1);
            await click();
            expect(fetch.mock.calls[1]![0]).toBe("/api/ai/tasks/answer/question");
            expect(new Headers(fetch.mock.calls[1]![1]?.headers).get("X-Expected-User-Id")).toBe("user");
            await render(<Surface scope="other" recover={recover} />);
            expect(query('[data-ask-action="recover-question"]')).toBeNull();
            await actFlush(() => delayed.resolve(reply({ message: "旧问题" })));
            expect(recover).not.toHaveBeenCalled();
            await render(<Surface recover={recover} />);
            await click();
            expect(recover).toHaveBeenCalledExactlyOnceWith("问题");
            expect(fetch).toHaveBeenCalledTimes(3);
        } finally { fetch.mockRestore(); }
    });
});
it("找回途中同一对话换分支再返回，旧文字不会插入新草稿", () =>
    withMounted(async ({ render, actFlush, mustQuery }) => {
        const delayed = Promise.withResolvers<Response>();
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([failed]))
            .mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(reply({ message: "当前问题" }));
        const recover = vi.fn();
        try {
            await render(<Surface draft="a" recover={recover} />);
            await actFlush(() => {});
            const click = () => actFlush(() => mustQuery('[data-ask-action="recover-question"]').click());
            await click();
            await render(<Surface draft="b" recover={recover} />);
            await render(<Surface draft="a" recover={recover} />);
            await actFlush(() => delayed.resolve(reply({ message: "过期问题" })));
            await click();
            expect(recover).toHaveBeenCalledExactlyOnceWith("当前问题");
        } finally { fetch.mockRestore(); }
    }));

it("未决研究显示核实与研究详情，不提供聊天找回或重发", () =>
    withMounted(async ({ render, actFlush, mustQuery, query }) => {
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([
            { ...failed, kind: "research", status: "unknown", taskId: "research-14" },
        ]));
        const research = vi.fn();
        try {
            await render(<Surface recover={vi.fn()} research={research} />);
            await actFlush(() => {});
            expect(query('[data-ask-action="recover-question"]')).toBeNull();
            expect(query('[data-ask-action="verify-task"]')).not.toBeNull();
            await actFlush(() => mustQuery('[data-ask-action="research-details"]').click());
            expect(research).toHaveBeenCalledExactlyOnceWith("research-14");
            expect(fetch).toHaveBeenCalledTimes(1);
        } finally { fetch.mockRestore(); }
    }));

it("rechecks interrupted generation progress without resubmitting the question", async () => {
    await withMounted(async ({ render, query, mustQuery, actFlush, host }) => {
        const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValueOnce(reply([failed]));
        try {
            await render(<Surface recover={vi.fn()} />);
            await actFlush(() => {});
            await actFlush(() => mustQuery('[data-ask-action="refresh-progress"]').click());
            await actFlush(() => {});
            expect(query('[data-ask-action="refresh-progress"]')).toBeNull();
            expect(host.textContent).toContain(failed.reason);
            expect(fetch.mock.calls.map(([url, init]) => [url, init?.method ?? "GET"])).toEqual([
                ["/api/ai/tasks", "GET"], ["/api/ai/tasks", "GET"],
            ]);
        } finally { fetch.mockRestore(); }
    });
});
it("keeps uncertain charges read-only even if a failed task contains an unresolved attempt", async () => {
    await withMounted(async ({ render, query, mustQuery, actFlush, host }) => {
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([
            { ...failed, taskId: "newer", updatedAt: 12 },
            { ...failed, attempts: [{ status: "unknown" }] },
        ]));
        try {
            await render(<Surface recover={vi.fn()} />);
            await actFlush(() => {});
            expect(host.textContent).toContain("可能已计费");
            expect(query('[data-ask-action="recover-question"]')).toBeNull();
            expect(query('[data-ask-action="retry"]')).toBeNull();
            await actFlush(() => mustQuery('[data-ask-action="dismiss-generation"]').click());
            expect(host.textContent).not.toContain("可能已计费");
            expect(host.textContent).toContain(failed.reason);
        } finally { fetch.mockRestore(); }
    });
});
it("keeps network error visible alongside unknown task banner, hides staged image failures, and clears stale null-conversation failures after newer success", async () => {
    await withMounted(async ({ render, query, mustQuery, actFlush, host }) => {
        const fetch = vi.spyOn(globalThis, "fetch")
            .mockResolvedValueOnce(reply([{ ...failed, status: "unknown" }]))
            .mockRejectedValueOnce(new Error("offline"));
        try {
            await render(<Surface recover={vi.fn()} />);
            await actFlush(() => {});
            await actFlush(() => mustQuery('[data-ask-action="verify-task"]').click());
            await actFlush(() => {});
            expect(host.textContent).toContain("可能已计费");
            expect(query('[data-ask-action="refresh-progress"]')).not.toBeNull();
        } finally { fetch.mockRestore(); }
    });
    await withMounted(async ({ render, actFlush, host }) => {
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([
            { ...failed, taskId: "img-fail", kind: "image-generation", progress: { saved: 0, failed: [1], count: 1 } },
            { ...failed, taskId: "img-before", kind: "image-editing" },
            { ...failed, taskId: "img-unknown", kind: "image-generation", status: "unknown" },
        ]));
        try {
            await render(<Surface recover={vi.fn()} />);
            await actFlush(() => {});
            expect(host.textContent).not.toContain(failed.reason);
            expect(host.textContent).not.toContain("可能已计费");
        } finally { fetch.mockRestore(); }
    });
    await withMounted(async ({ render, actFlush, host }) => {
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([
            { ...failed, taskId: "null-fail", conversationId: null, updatedAt: 10 },
            { ...failed, taskId: "ok", conversationId: "other", status: "succeeded", updatedAt: 20 },
        ]));
        try {
            await render(<Surface recover={vi.fn()} scope={null as unknown as string} />);
            await actFlush(() => {});
            expect(host.textContent).not.toContain(failed.reason);
        } finally { fetch.mockRestore(); }
    });
});


it("受限停止失败仅核实原控制，不复用聊天快照或重复发送", async () => {
    await withMounted(async ({ render, actFlush, mustQuery, host, query }) => {
        const control = { taskId: "hidden", status: "running", redacted: true };
        const pending = Promise.withResolvers<Response>();
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([control]))
            .mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error("offline"))
            .mockResolvedValueOnce(reply(control));
        try {
            await render(<Surface recover={vi.fn()} />);
            await actFlush(() => {});
            await actFlush(() => {
                const stop = mustQuery('[data-ask-action="cancel-task"]');
                stop.click();
                stop.click();
            });
            expect(host.textContent).toContain("正在停止");
            await actFlush(() => pending.reject(new Error("offline")));
            await actFlush(() => {});
            expect(host.textContent).toContain("未能确认停止");
            expect(query('[data-ask-action="cancel-task"]')).toBeNull();
            await actFlush(() => mustQuery('[data-ask-action="refresh-control"]').click());
            await actFlush(() => {});
            expect(query('[data-ask-action="cancel-task"]')).not.toBeNull();
            expect(host.textContent).not.toContain("未能确认停止");
            expect(host.textContent).not.toContain("hidden");
            expect(fetch.mock.calls.map(([path]) => path)).toEqual([
                "/api/ai/tasks", "/api/ai/tasks/hidden/cancel", "/api/ai/tasks/hidden/control", "/api/ai/tasks/hidden/control",
            ]);
        } finally { fetch.mockRestore(); }
    });
});

it("核实相同版本的未知聊天结果时给出明确反馈", async () => {
    await withMounted(async ({ render, actFlush, mustQuery, host }) => {
        const task = { ...failed, status: "unknown" };
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([task])).mockResolvedValueOnce(reply(task));
        try {
            await render(<Surface recover={vi.fn()} />);
            await actFlush(() => {});
            await actFlush(() => mustQuery('[data-ask-action="verify-task"]').click());
            expect(host.textContent).toContain("已核实，结果仍未知");
            expect(fetch.mock.calls.map(([path]) => path)).toEqual(["/api/ai/tasks", "/api/ai/tasks/answer"]);
        } finally { fetch.mockRestore(); }
    });
});
