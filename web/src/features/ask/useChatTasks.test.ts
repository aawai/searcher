import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskSnapshot, TaskEvent } from "@shared/ai/tasks.ts";
import { createChatObserver } from "./useChatTasks.ts";
const base: TaskSnapshot = {
    taskId: "t",
    kind: "chat",
    conversationId: "c",
    providerId: "p",
    modelId: "m",
    status: "running",
    seq: 1,
    generation: 1,
    resultId: null,
    progress: { text: "old" },
    reason: null,
    createdAt: 10,
    updatedAt: 10,
    budget: {
        maxCalls: 1,
        maxImages: 0,
        maxDurationMs: 30000,
        maxCostMicros: null,
        currency: "USD",
    },
    attempts: [],
};
const streams: Stream[] = [];
class Stream {
    constructor() {
        streams.push(this);
    }
    close = vi.fn();
    onmessage!: (e: { data: string }) => void;
    onerror!: (e: object) => void;
    send(value: TaskEvent) {
        this.onmessage({ data: JSON.stringify(value) });
    }
}
const request = vi.fn<typeof fetch>();
function reply(data: unknown) {
    return Response.json({ status: true, data });
}
const settled = vi.fn(),
    lease = vi.fn();
let observer: ReturnType<typeof createChatObserver>, close: () => void;
const tick = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("fetch", request);
    vi.stubGlobal("EventSource", Stream);
    observer = createChatObserver({ onSettled: settled, onLease: lease });
    close = observer.start();
});
afterEach(() => {
    close();
    streams.length = 0;
    request.mockReset();
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
});
it("repairs gaps with an authoritative snapshot, never splices generations or accepts late frames", async () => {
    request.mockResolvedValueOnce(
        reply([base, { ...base, taskId: "foreign", kind: "image" }]),
    );
    await tick();
    const old = streams[0]!;
    old.send({
        taskId: "t",
        generation: 1,
        seq: 2,
        changes: {},
        textDelta: "+",
    });
    old.send({
        taskId: "t",
        generation: 1,
        seq: 2,
        changes: {},
        textDelta: "+",
    });
    expect(observer.getSnapshot().tasks.map((t) => t.progress)).toEqual([
        { text: "old+" },
    ]);
    old.send({
        taskId: "t",
        generation: 1,
        seq: 4,
        changes: {},
        textDelta: "gap",
    });
    request.mockResolvedValueOnce(
        reply({ ...base, generation: 2, seq: 5, progress: { text: "new" } }),
    );
    await vi.advanceTimersByTimeAsync(1000);
    old.send({ ...base, seq: 7, status: "failed" });
    streams[1]!.send({
        taskId: "t",
        generation: 2,
        seq: 6,
        changes: { status: "succeeded" },
        textDelta: "!",
    });
    expect(settled).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
            progress: { text: "new!" },
            status: "succeeded",
        }),
    );
    expect(request).toHaveBeenCalledTimes(2);
});
it("rejects stale account reads and closes observation without cancelling", async () => {
    const stale = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(stale.promise);
    await tick();
    request.mockResolvedValueOnce(reply([base]));
    observer.refresh();
    await tick();
    stale.resolve(reply([{ ...base, taskId: "stale" }]));
    await tick();
    expect(observer.getSnapshot().tasks).toEqual([base]);
    window.dispatchEvent(new Event("searcher:auth-expired"));
    streams[0]!.send({ ...base, seq: 2, status: "succeeded" });
    expect(observer.getSnapshot().tasks).toEqual([]);
    expect(settled).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(2);
});
it("a previous account's delayed response cannot repopulate a new account with the same task ID", async () => {
    const former = observer;
    const delayed = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(delayed.promise);
    await tick();
    close();
    observer = createChatObserver({ expectedUserId: "next", onSettled: settled, onLease: lease });
    request.mockResolvedValueOnce(reply([{ ...base, progress: { text: "current" } }]));
    close = observer.start();
    await tick();
    delayed.resolve(reply([{ ...base, seq: 20, status: "failed" }]));
    await tick();
    expect(former.getSnapshot().tasks).toEqual([]);
    expect(observer.getSnapshot().tasks[0]?.progress).toEqual({ text: "current" });
    expect(settled).not.toHaveBeenCalled();
});

it("releases both HTTP/1 slots on blur, polls, and resyncs on focus", async () => {
    request.mockResolvedValueOnce(reply([base, { ...base, taskId: "two" }]));
    await tick();
    expect(streams).toHaveLength(2);
    window.dispatchEvent(new Event("blur"));
    for (const stream of streams) expect(stream.close).toHaveBeenCalledOnce();
    request.mockResolvedValueOnce(reply({ ...base, seq: 2 }))
        .mockResolvedValueOnce(reply({ ...base, taskId: "two", seq: 2 }));
    await vi.advanceTimersByTimeAsync(4000);
    expect(observer.getSnapshot().tasks.map((t) => t.seq)).toEqual([2, 2]);
    expect(streams).toHaveLength(2);
    request.mockResolvedValueOnce(reply([{ ...base, seq: 3 }]));
    window.dispatchEvent(new Event("focus"));
    await tick();
    expect(observer.getSnapshot().tasks[0]?.seq).toBe(3);
    expect(streams).toHaveLength(3);
});
it("quarantines terminal snapshots delayed beyond their lease and rechecks once", async () => {
    const delayed = Promise.withResolvers<Response>();
    const stale = {
        ...base, status: "succeeded",
        progress: { text: "private", meta: {
            conversationId: "c", temporaryLease: { id: "lease", expiresAt: Date.now() + 10 },
        } },
    };
    request.mockReturnValueOnce(delayed.promise).mockResolvedValueOnce(reply(stale));
    await vi.advanceTimersByTimeAsync(11);
    delayed.resolve(reply([stale]));
    await tick();
    expect(observer.getSnapshot().tasks).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1][0]).toContain("/api/ai/tasks/t");
    expect(observer.getSnapshot().tasks).toEqual([]);
    expect(lease).not.toHaveBeenCalled();
    expect(settled).not.toHaveBeenCalled();
});
it("drops recovered question context at the terminal deadline and rejects delayed snapshots", async () => {
    const task = { ...base, status: "unknown" as const, expiresAt: Date.now() + 10 };
    request.mockResolvedValueOnce(reply([task])).mockResolvedValueOnce(reply([task]));
    await tick();
    await vi.advanceTimersByTimeAsync(9);
    expect(observer.getSnapshot().tasks[0]?.progress).toEqual({ text: "old" });
    await vi.advanceTimersByTimeAsync(1);
    expect(observer.getSnapshot().tasks).toEqual([]);
    observer.refresh();
    await tick();
    expect(observer.getSnapshot().tasks).toEqual([]);
    expect(settled).not.toHaveBeenCalled();
});

it("rechecks a stale poll and publishes only the renewed completion", async () => {
    const stale = {
        ...base, status: "succeeded", seq: 2,
        progress: { text: "expired", meta: {
            conversationId: "c", temporaryLease: { id: "lease", expiresAt: Date.now() - 1 },
        } },
    };
    const renewed = { ...stale, progress: { text: "current", meta: {
        conversationId: "c", temporaryLease: { id: "lease", expiresAt: Date.now() + 30000 },
    } } };
    request.mockResolvedValueOnce(reply([base]))
        .mockResolvedValueOnce(reply(stale))
        .mockResolvedValueOnce(reply(renewed));
    await tick();
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(4100);
    expect(observer.getSnapshot().tasks).toEqual([renewed]);
    expect(settled).toHaveBeenCalledExactlyOnceWith(renewed);
});
it("observes another window, deduplicates lease and settlement across focus changes", async () => {
    const temporaryLease = { id: "lease", expiresAt: Date.now() + 30000 };
    const running = {
        ...base,
        progress: { meta: { conversationId: "c", temporaryLease }, text: "" },
    };
    request.mockResolvedValueOnce(reply([]));
    await tick();
    request.mockResolvedValueOnce(reply(running));
    observer.invalidateTask("t");
    await vi.advanceTimersByTimeAsync(100);
    for (let i = 0; i < 10; i++) observer.invalidateTask("t");
    for (let i = 0; i < 2; i++) {
        request.mockResolvedValueOnce(
            reply([{ ...running, status: "partial", seq: 2 }]),
        );
        window.dispatchEvent(new Event("focus"));
        await tick();
    }
    expect(lease).toHaveBeenCalledExactlyOnceWith("c", temporaryLease);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(4);
});
it("never replays a paid submission after transport loss or rejection", async () => {
    request.mockResolvedValueOnce(reply([]));
    await tick();
    const input = {
        kind: "chat",
        requestKey: "fixed",
        payload: { prompt: "test" },
    };
    request.mockRejectedValueOnce(new TypeError("lost"));
    await expect(observer.submit(input)).rejects.toThrow("避免重复发送");
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]![1]?.body).toEqual(JSON.stringify(input));
    request.mockResolvedValueOnce(
        Response.json({ status: false, message: "private" }, { status: 409 }),
    );
    await expect(
        observer.submit({ ...input, requestKey: "next" }),
    ).rejects.toThrow("分支");
    expect(request).toHaveBeenCalledTimes(3);
});
it("recovers a cancellation race once and discards inaccessible task data", async () => {
    request.mockResolvedValueOnce(reply([base]));
    await tick();
    const pending = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(pending.promise);
    const cancelling = observer.cancel("t");
    streams[0]!.send({ ...base, seq: 3, status: "cancelled" });
    pending.resolve(reply({ ...base, seq: 2, status: "cancel_requested" }));
    await cancelling;
    expect(observer.getSnapshot().tasks[0]?.status).toBe("cancelled");
    expect(settled).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(reply([{ ...base, taskId: "u" }]));
    observer.refresh();
    await tick();
    streams[1]!.onerror({ data: "inaccessible" });
    expect(observer.getSnapshot().tasks).toEqual([]);
});

it("keeps late terminal mutations quarantined until native stream errors are reauthorized", async () => {
    request.mockResolvedValueOnce(reply([base]));
    await tick();
    const pending = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(pending.promise);
    const cancelling = observer.cancel("t");
    streams[0]!.onerror({});
    pending.resolve(reply({ ...base, seq: 2, status: "cancelled" }));
    await cancelling;
    expect(observer.getSnapshot().tasks).toEqual([]);
    expect(settled).not.toHaveBeenCalled();
    const current = { ...base, seq: 3, status: "cancelled", progress: null };
    request.mockResolvedValueOnce(reply(current));
    await vi.advanceTimersByTimeAsync(1000);
    expect(observer.getSnapshot().tasks).toEqual([current]);
    expect(settled).toHaveBeenCalledExactlyOnceWith(current);
});

it.each([false, true])("rechecks a cancelled snapshot when a receipt arrives during the read (reconnecting=%s)", async (reconnecting) => {
    const cancelled = {
        ...base, status: "cancelled", seq: 2,
        attempts: [{ attemptId: "a", status: "unknown", costMicros: null }],
    };
    request.mockResolvedValueOnce(reply([reconnecting ? base : cancelled]));
    await tick();
    const pending = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(pending.promise);
    if (reconnecting) streams[0]!.onerror({});
    observer.invalidateTask("t");
    if (reconnecting) {
        await vi.advanceTimersByTimeAsync(900);
        expect(request).toHaveBeenCalledTimes(1);
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledTimes(2);
    observer.invalidateTask("t");
    const current = {
        ...cancelled, seq: 3,
        attempts: [{ attemptId: "a", status: "settled", costMicros: 42 }],
    };
    request.mockResolvedValueOnce(reply(current));
    pending.resolve(reply(cancelled));
    await vi.advanceTimersByTimeAsync(100);
    expect(observer.getSnapshot().tasks).toEqual([current]);
    if (reconnecting) expect(settled).toHaveBeenCalledExactlyOnceWith(cancelled);
    else expect(settled).not.toHaveBeenCalled();
});

it("bounds failing stream retries even when snapshot reads keep succeeding", async () => {
    request
        .mockResolvedValueOnce(reply([base]))
        .mockImplementation(async () => reply(base));
    await tick();
    for (let i = 0; i < 6; i++) {
        streams[i]!.onerror({});
        expect(observer.getSnapshot().tasks).toEqual([]);
        await vi.advanceTimersByTimeAsync(1000 * 2 ** i);
    }
    expect(request).toHaveBeenCalledTimes(6);
    expect(observer.getSnapshot().error).toBeTruthy();
});
it("does not restore a revoked task from a late cancellation", async () => {
    request.mockResolvedValueOnce(reply([base]));
    await tick();
    const pending = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(pending.promise);
    const cancelling = observer.cancel("t");
    streams[0]!.onerror({ data: "revoked" });
    pending.resolve(reply({ ...base, seq: 2, status: "cancel_requested" }));
    await cancelling;
    expect(observer.getSnapshot().tasks).toEqual([]);
});

it("coalesces lifecycle changes behind two live streams without losing a completion during a poll", async () => {
    const overflow = { ...base, taskId: "overflow" };
    request.mockResolvedValueOnce(
        reply([base, { ...base, taskId: "second" }, overflow]),
    );
    await tick();
    expect(streams).toHaveLength(2);
    const stale = Promise.withResolvers<Response>();
    request.mockReturnValueOnce(stale.promise);
    for (let i = 0; i < 5; i++) observer.invalidateTask(overflow.taskId);
    await vi.advanceTimersByTimeAsync(100);
    expect(request).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 5; i++) observer.invalidateTask(overflow.taskId);
    request.mockResolvedValueOnce(
        reply({ ...overflow, seq: 3, status: "succeeded" }),
    );
    stale.resolve(reply({ ...overflow, seq: 2, status: "running" }));
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
            taskId: overflow.taskId,
            status: "succeeded",
        }),
    );
    await vi.advanceTimersByTimeAsync(4000);
    expect(request).toHaveBeenCalledTimes(3);
});
