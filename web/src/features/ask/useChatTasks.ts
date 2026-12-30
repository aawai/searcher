import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
    isTaskActive,
    mergeTaskEvent,
    type TaskEvent,
    type TaskRequest,
    type TaskSnapshot,
} from "@shared/ai/tasks.ts";
import { watchAiForeground } from "./useAiEvents.ts";
import { api, ApiError, json } from "../../lib/api.ts";

type Lease = { id: string; expiresAt: number };
interface Callbacks {
    expectedUserId?: string;
    onLease: (id: string, lease: Lease) => void;
    onSettled: (task: TaskSnapshot) => void;
}
interface Options extends Callbacks {
    accountId: string | null;
    conversationId: string | null;
    epoch: number;
}
interface View {
    tasks: TaskSnapshot[];
    error: string | null;
}
const root = "/api/ai/tasks";
const route = (id: string) => root + "/" + encodeURIComponent(id);
export function chatProgress(task: TaskSnapshot) {
    return task.progress as {
        text?: string;
        meta?: {
            title?: string;
            conversationId: string;
            assistantMessageId: string;
            userMessageId: string;
            temporaryLease?: Lease;
        };
    } | null;
}
function inaccessible(e: unknown) {
    return e instanceof ApiError && [401, 403, 404].includes(e.code);
}
function submissionError(e: unknown) {
    if (e instanceof ApiError && e.code < 500 && e.code >= 400) {
        const messages: Record<number, string> = {
            401: "请重新登录。",
            403: "无权提交任务。",
            404: "对话或模型已不可用。",
            409: "分支、授权或预算已变化，请核对后再发送。",
            423: "内容已锁定。",
            428: e.message,
            429: "任务过多，请稍后再试。",
        };
        return new ApiError(
            e.code,
            messages[e.code] ?? "提交失败，请检查模型和发送内容。",
        );
    }
    return new Error("未能确认是否已提交，请刷新任务核对，避免重复发送。");
}

// One owner per signed-in account, independent of the visible branch.
export function createChatObserver(callbacks: Callbacks) {
    let view: View = { tasks: [], error: null };
    let publish = () => {};
    let account = new AbortController();
    account.abort();
    let reads = new AbortController();
    const tasks = new Map<string, TaskSnapshot>();
    const activeIds = new Set<string>();
    const settled = new Set<string>();
    let foreground = false;
    const streams = new Map<string, EventSource>();
    const failures = new Map<string, number>();
    type PendingRead = {
        timer?: ReturnType<typeof setTimeout>;
        // A lifecycle event can bring a slow poll forward. Never overlap in-flight reads.
        mode: "poll" | "refresh" | "dirty" | "reauthorize";
    };
    const pending = new Map<string, PendingRead>();
    const leases = new Map<string, Lease>();
    const ignored = new Set<string>();
    let listTimer: ReturnType<typeof setTimeout> | undefined;
    let listFailures = 0;
    let listError = false;
    // Prevent in-flight mutation/list responses from reviving revoked data.
    const revoked = new Set<string>();
    const expirations = new Map<string, ReturnType<typeof setTimeout>>();
    const interrupted = new Set<string>();
    function emit() {
        view = {
            tasks: Array.from(tasks.values()),
            error:
                listError || interrupted.size
                    ? "任务进度暂时中断，请刷新查看最新状态。"
                    : null,
        };
        publish();
    }
    function disconnect(id: string) {
        streams.get(id)?.close();
        streams.delete(id);
    }
    function stop(id: string) {
        disconnect(id);
        clearTimeout(pending.get(id)?.timer);
        pending.delete(id);
        interrupted.delete(id);
        failures.delete(id);
    }
    function remove(id: string, recheck = false) {
        stop(id);
        revoked.add(id);
        clearTimeout(expirations.get(id));
        expirations.delete(id);
        tasks.delete(id);
        if (recheck) schedule(id, 0, "reauthorize");
        else activeIds.delete(id);
    }
    function accept(event: TaskEvent, submitted = false, refreshed = false) {
        const id = event.taskId,
            old = tasks.get(id);
        if (revoked.has(id) || (old && event.generation < old.generation))
            return;
        const task = mergeTaskEvent(old, event);
        if (task.kind !== "chat") {
            ignored.add(id);
            return;
        }
        const meta = chatProgress(task)?.meta,
            lease = meta?.temporaryLease;
        if (task.expiresAt !== undefined && task.expiresAt <= Date.now()) {
            remove(id);
            return;
        }
        if (lease && lease.expiresAt <= Date.now()) {
            // Reauthorize once by ID, never spin on a stale authoritative response.
            remove(id, !refreshed);
            return;
        }
        const active = isTaskActive(task.status);
        const notify =
            !active && (submitted || activeIds.has(id)) && !settled.has(id);
        if (active) activeIds.add(id);
        else {
            stop(id);
            activeIds.delete(id);
        }
        tasks.set(id, task);
        const expiresAt = Math.min(lease?.expiresAt ?? Infinity, task.expiresAt ?? Infinity);
        if (expiresAt !== Infinity && (!expirations.has(id) || old?.expiresAt !== task.expiresAt)) {
            clearTimeout(expirations.get(id));
            // Only leases can be renewed. Do not retain old progress in a timer.
            const recheck = expiresAt < (task.expiresAt ?? Infinity);
            expirations.set(id, setTimeout(() => {
                remove(id, recheck);
                emit();
            }, expiresAt - Date.now()));
        }
        if (meta && lease && meta.conversationId === task.conversationId) {
            const prior = leases.get(meta.conversationId);
            if (!prior || lease.expiresAt > prior.expiresAt) {
                leases.set(meta.conversationId, lease);
                callbacks.onLease(meta.conversationId, lease);
            }
        }
        if (notify) {
            settled.add(id);
            callbacks.onSettled(task);
        }
    }
    function reconnect(id: string) {
        disconnect(id);
        const n = (failures.get(id) ?? 0) + 1;
        failures.set(id, n);
        interrupted.add(id);
        emit();
        if (n <= 5) schedule(id, 1000 * 2 ** (n - 1));
    }
    function schedule(id: string, delay: number, mode: PendingRead["mode"] = "refresh") {
        if (pending.has(id) || reads.signal.aborted) return;
        const signal = reads.signal;
        const read: PendingRead = { mode };
        pending.set(id, read);
        read.timer = setTimeout(async () => {
            read.timer = undefined;
            try {
                const task = await api<TaskSnapshot>(route(id), { signal, expectedUserId: callbacks.expectedUserId });
                if (signal.aborted || pending.get(id) !== read) return;
                pending.delete(id);
                revoked.delete(id);
                const recovered = interrupted.delete(id);
                if (
                    !isTaskActive(task.status) ||
                    task.kind !== "chat" ||
                    typeof EventSource === "undefined"
                )
                    failures.delete(id);
                const old = tasks.get(id);
                accept(task, false, mode === "reauthorize");
                if (
                    read.mode === "dirty" &&
                    task.kind === "chat" &&
                    !revoked.has(id)
                )
                    schedule(id, 100);
                sync();
                if (recovered || tasks.get(id) !== old) emit();
            } catch (e) {
                if (signal.aborted || pending.get(id) !== read) return;
                pending.delete(id);
                if (inaccessible(e)) {
                    remove(id);
                    emit();
                    sync();
                } else reconnect(id);
            }
        }, delay);
    }
    function observe(id: string) {
        const source = new EventSource(route(id) + "/events?delta=1");
        streams.set(id, source);
        source.onmessage = (message) => {
            if (streams.get(id) !== source) return;
            const old = tasks.get(id);
            try {
                const event: TaskEvent = JSON.parse(message.data);
                if (
                    event.taskId !== id ||
                    !Number.isSafeInteger(event.seq) ||
                    !Number.isSafeInteger(event.generation)
                )
                    throw new Error("任务快照无效");
                accept(event);
            } catch {
                reconnect(id);
                return;
            }
            if (old !== tasks.get(id)) {
                failures.delete(id);
                emit();
                if (!streams.has(id)) sync();
            }
        };
        source.onerror = (e) => {
            if (streams.get(id) !== source) return;
            // The route sends an explicit error frame only on lost access.
            if ("data" in e) {
                remove(id);
                emit();
                sync();
            } else {
                // A native EventSource error can also be an HTTP authorization failure.
                revoked.add(id);
                tasks.delete(id);
                reconnect(id);
            }
        };
    }
    function sync() {
        // Reserve HTTP/1 connections for the account channel, mutations and other tools.
        for (const task of tasks.values()) {
            const id = task.taskId;
            if (
                !isTaskActive(task.status) ||
                streams.has(id) ||
                pending.has(id) ||
                (failures.get(id) ?? 0) > 5
            )
                continue;
            if (foreground && typeof EventSource !== "undefined" && streams.size < 2)
                observe(id);
            else schedule(id, 4000, "poll");
        }
    }
    function invalidateTask(id: string) {
        if (ignored.has(id) || streams.has(id)) return;
        const waiting = pending.get(id);
        if (waiting && waiting.timer === undefined) {
            waiting.mode = "dirty";
            return;
        }
        if (failures.has(id)) return;
        if (waiting?.mode === "poll") {
            clearTimeout(waiting.timer);
            pending.delete(id);
        }
        schedule(id, 100);
    }
    function clear() {
        reads.abort();
        clearTimeout(listTimer);
        for (const source of streams.values()) source.close();
        streams.clear();
        for (const read of pending.values()) clearTimeout(read.timer);
        pending.clear();
        failures.clear();
        interrupted.clear();
        revoked.clear();
        for (const timer of expirations.values()) clearTimeout(timer);
        expirations.clear();
        tasks.clear();
        ignored.clear();
        listError = false;
        emit();
    }
    async function load(signal: AbortSignal) {
        try {
            const list = await api<TaskSnapshot[]>(root, { signal, expectedUserId: callbacks.expectedUserId });
            if (signal.aborted) return;
            listFailures = 0;
            listError = false;
            for (const task of list) accept(task);
            // Recent history is capped; recheck missing active tasks by ID.
            for (const id of activeIds) if (!tasks.has(id)) schedule(id, 0);
            sync();
            emit();
        } catch (e) {
            if (signal.aborted) return;
            if (inaccessible(e)) {
                clear();
                return;
            }
            listError = true;
            emit();
            if (++listFailures <= 5)
                listTimer = setTimeout(
                    () => void load(signal),
                    1000 * 2 ** (listFailures - 1),
                );
        }
    }
    function refresh() {
        if (account.signal.aborted) return;
        clear();
        reads = new AbortController();
        listFailures = 0;
        const signal = reads.signal;
        listTimer = setTimeout(() => void load(signal), 0);
    }
    function close() {
        account.abort();
        clear();
        activeIds.clear();
        settled.clear();
        leases.clear();
    }
    function start() {
        account = new AbortController();
        const unwatch = watchAiForeground((active) => {
            foreground = active;
            if (active) refresh();
            else {
                for (const id of streams.keys()) disconnect(id);
                sync();
            }
        });
        if (!foreground) refresh();
        window.addEventListener("searcher:auth-expired", close);
        window.addEventListener("online", refresh);
        return () => {
            window.removeEventListener("searcher:auth-expired", close);
            unwatch();
            window.removeEventListener("online", refresh);
            close();
        };
    }
    async function submit(input: TaskRequest) {
        const signal = account.signal,
            observation = reads.signal;
        signal.throwIfAborted();
        if (input.kind !== "chat") throw new Error("仅支持对话任务");
        const init = {
            ...json("POST", input),
            signal,
            expectedUserId: callbacks.expectedUserId,
        };
        let task: TaskSnapshot;
        try {
            task = await api<TaskSnapshot>(root, init);
        } catch (e) {
            signal.throwIfAborted();
            throw submissionError(e);
        }
        signal.throwIfAborted();
        if (revoked.has(task.taskId) || (task.expiresAt !== undefined && task.expiresAt <= Date.now()))
            throw new Error("任务已不可访问。");
        if (observation.aborted) {
            activeIds.add(task.taskId);
            schedule(task.taskId, 0);
        } else {
            accept(task, true);
            sync();
            emit();
        }
        const lease = chatProgress(task)?.meta?.temporaryLease;
        if (!tasks.has(task.taskId) && lease && lease.expiresAt <= Date.now())
            throw new Error("临时对话已到期，请刷新核对任务。");
        return tasks.get(task.taskId) ?? task;
    }
    async function cancel(id: string) {
        const signal = account.signal,
            observation = reads.signal;
        signal.throwIfAborted();
        const task = tasks.get(id);
        if (
            !task ||
            !isTaskActive(task.status) ||
            task.status === "cancel_requested"
        )
            return;
        try {
            const next = await api<TaskSnapshot>(route(id) + "/cancel", {
                method: "POST",
                signal,
                expectedUserId: callbacks.expectedUserId,
            });
            if (observation.aborted) {
                if (!signal.aborted) schedule(id, 0);
                return;
            }
            if (revoked.has(id)) return;
            accept(next);
            sync();
            emit();
        } catch (e) {
            if (!observation.aborted && inaccessible(e)) {
                remove(id);
                emit();
                sync();
            }
            throw new Error("未能确认停止，请刷新查看任务状态。");
        }
    }
    return {
        start,
        refresh,
        invalidateTask,
        submit,
        cancel,
        getSnapshot: () => view,
        subscribe: (fn: () => void) => {
            publish = fn;
            return () => {
                publish = () => {};
            };
        },
    };
}
export function useChatTasks({
    accountId,
    conversationId,
    epoch,
    onLease,
    onSettled,
}: Options) {
    const callbacks = useRef({ onLease, onSettled });
    useLayoutEffect(() => {
        callbacks.current = { onLease, onSettled };
    });
    const observer = useMemo(
        () =>
            createChatObserver({
                expectedUserId: accountId ?? undefined,
                onLease: (id, lease) => callbacks.current.onLease(id, lease),
                onSettled: (task) => callbacks.current.onSettled(task),
            }),
        [accountId],
    );
    const view = useSyncExternalStore(
        observer.subscribe,
        observer.getSnapshot,
        observer.getSnapshot,
    );
    useLayoutEffect(() => {
        if (accountId) return observer.start();
    }, [accountId, observer]);
    const lastEpoch = useRef(epoch);
    useLayoutEffect(() => {
        if (lastEpoch.current !== epoch) {
            lastEpoch.current = epoch;
            observer.refresh();
        }
    }, [observer, epoch]);
    let active: TaskSnapshot | null = null,
        running: TaskSnapshot | null = null;
    for (const task of view.tasks) {
        if (
            !conversationId ||
            task.conversationId !== conversationId ||
            !isTaskActive(task.status)
        )
            continue;
        if (
            !active ||
            task.createdAt > active.createdAt ||
            (task.createdAt === active.createdAt && task.status === "queued")
        )
            active = task;
        if (task.status !== "queued") running = task;
    }
    const { submit, cancel, refresh, invalidateTask } = observer;
    return {
        ...view,
        active,
        running,
        submit,
        cancel,
        refresh,
        invalidateTask,
    };
}
export type ChatTaskState = ReturnType<typeof useChatTasks>;
