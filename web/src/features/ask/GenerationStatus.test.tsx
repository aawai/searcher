import { expect, it, vi } from "vitest";
import { withMounted } from "../../testing/react.ts";
import { useChatTasks } from "./useChatTasks.ts";
import { GenerationStatus, RestrictedGenerations } from "./GenerationStatus.tsx";

const failed = {
    taskId: "answer", conversationId: "origin", kind: "chat", modelId: "m", seq: 1,
    generation: 1, createdAt: 10, updatedAt: 11, attempts: [], status: "failed", resultId: null,
    reason: "并发额度为零，已暂停", progress: null,
};
const reply = (data: unknown) => Response.json({ status: true, data });
function Surface({ recover, scope = "origin" }: { recover: (text: string) => void; scope?: string }) {
    const state = useChatTasks({ accountId: "user", conversationId: scope, epoch: 0,
        onSettled: vi.fn(), onLease: vi.fn() });
    return <>
        <RestrictedGenerations state={state} />
        <GenerationStatus state={state} owner="user" conversationId={scope} onRecover={recover} />
    </>;
}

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
            await new Promise((resolve) => setTimeout(resolve, 150));
            await actFlush(() => {});
            expect(host.textContent).toContain("可能已计费");
            expect(query('[data-ask-action="refresh-progress"]')).not.toBeNull();
        } finally { fetch.mockRestore(); }
    });
    await withMounted(async ({ render, actFlush, host }) => {
        const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(reply([
            { ...failed, taskId: "img-fail", kind: "image-generation", progress: { saved: 0, failed: [1], count: 1 } },
        ]));
        try {
            await render(<Surface recover={vi.fn()} />);
            await actFlush(() => {});
            expect(host.textContent).not.toContain(failed.reason);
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
