import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
    isTaskActive,
    mergeTaskEvent,
    type TaskEvent,
    type TaskCancellation,
    type TaskControl,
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
    controls: TaskControl[];
    reminders: ReadonlySet<string>;
    recovering: readonly string[];
    error: string | null;
}
const root = "/api/ai/tasks";
const route = (id: string) => root + "/" + encodeURIComponent(id);
export function chatProgress(task: TaskSnapshot) {
    if (task.kind !== "chat") return null;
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
    let reminders = new Set<string>();
    let view: View = { tasks: [], controls: [], reminders, recovering: [], error: null };
    let publish = () => {};
    let account = new AbortController();
    account.abort();
    let reads = new AbortController();
    const tasks = new Map<string, TaskSnapshot>();
    const controls = new Map<string, TaskControl>();
    // Retain only routing identity during snapshot repair, never stale content.
    // Images still need snapshot repair but must never block chat delivery.
    const activeIds = new Map<string, string | null>();
    const settled = new Set<string>();
    let foreground = false;
    const streams = new Map<string, EventSource>();
    const failures = new Map<string, number>();
    type PendingRead = {
        timer?: ReturnType<typeof setTimeout>;
        // A lifecycle event can bring a slow poll forward. Never overlap in-flight reads.
        mode: "poll" | "refresh" | "dirty" | "reauthorize" | "control";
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
        const recovering: string[] = [];
        for (const [id, conversation] of activeIds) {
            if (conversation && !tasks.has(id)) recovering.push(conversation);
        }
        view = {
            tasks: Array.from(tasks.values()),
            controls: Array.from(controls.values()),
            reminders,
            recovering,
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
        controls.delete(id);
        if (recheck) schedule(id, 0, "reauthorize");
        else {
            activeIds.delete(id);
            if (reminders.has(id)) {
                reminders = new Set(reminders);
                reminders.delete(id);
            }
        }
    }
    function restrict(id: string) {
        const chat = activeIds.get(id) != null || tasks.get(id)?.kind === "chat";
        remove(id);
        if (chat) schedule(id, 100, "control");
        emit();
        sync();
    }
    function accept(event: TaskEvent, submitted = false, refreshed = false) {
        const id = event.taskId,
            old = tasks.get(id);
        if (revoked.has(id) || (old && event.generation < old.generation))
            return;
        const task = mergeTaskEvent(old, event);
        if (task.kind !== "chat" && task.kind !== "image-generation" && task.kind !== "image-editing") {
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
        if (active) activeIds.set(id, task.kind === "chat" ? task.conversationId : null);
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
        if (!active && reminders.has(id)) {
            reminders = new Set(reminders);
            reminders.delete(id);
            if (notify && task.status !== "cancelled" &&
                task.updatedAt - task.createdAt >= 30_000 &&
                typeof Notification !== "undefined" && Notification.permission === "granted") {
                try {
                    new Notification(task.kind === "chat" ? "对话任务已结束" : "图片任务已结束", { body: "请到任务列表查看状态。" });
                } catch {
                    // Some browsers only support service worker notifications.
                }
            }
        }
        if (notify && task.kind === "chat") {
            settled.add(id);
            callbacks.onSettled(task);
        }
    }
    function reconnect(id: string, control = false) {
        disconnect(id);
        const n = (failures.get(id) ?? 0) + 1;
        failures.set(id, n);
        interrupted.add(id);
        emit();
        if (n <= 5) schedule(id, 1000 * 2 ** (n - 1), control ? "control" : "refresh");
    }
    function schedule(id: string, delay: number, mode: PendingRead["mode"] = "refresh") {
        if (pending.has(id) || reads.signal.aborted) return;
        const signal = reads.signal;
        const read: PendingRead = { mode };
        pending.set(id, read);
        read.timer = setTimeout(async () => {
            read.timer = undefined;
            try {
                if (mode === "control") {
                    const control = await api<TaskControl>(route(id) + "/control", { signal, expectedUserId: callbacks.expectedUserId });
                    if (signal.aborted || pending.get(id) !== read) return;
                    if (control.taskId !== id || !control.redacted) throw new Error("任务回执不匹配");
                    pending.delete(id);
                    failures.delete(id);
                    const recovered = interrupted.delete(id);
                    const old = controls.get(id);
                    controls.set(id, control);
                    schedule(id, 10_000, "control");
                    if (recovered || old?.status !== control.status) emit();
                    return;
                }
                const task = await api<TaskSnapshot>(route(id), { signal, expectedUserId: callbacks.expectedUserId });
                if (signal.aborted || pending.get(id) !== read) return;
                if (task.taskId !== id) throw new Error("任务快照不匹配");
                pending.delete(id);
                revoked.delete(id);
                const recovered = interrupted.delete(id);
                if (
                    !isTaskActive(task.status) ||
                    typeof EventSource === "undefined"
                )
                    failures.delete(id);
                const old = tasks.get(id);
                accept(task, false, mode === "reauthorize");
                if (
                    read.mode === "dirty" &&
                    !ignored.has(id) &&
                    !revoked.has(id)
                )
                    schedule(id, 100);
                sync();
                if (recovered || tasks.get(id) !== old) emit();
            } catch (e) {
                if (signal.aborted || pending.get(id) !== read) return;
                pending.delete(id);
                if (mode !== "control" && e instanceof ApiError && e.code === 404) restrict(id);
                else if (inaccessible(e)) {
                    remove(id);
                    emit();
                    sync();
                } else reconnect(id, mode === "control");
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
                restrict(id);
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
        if (waiting?.mode === "control" || controls.has(id)) return;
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
        controls.clear();
        ignored.clear();
        listError = false;
        emit();
    }
    async function load(signal: AbortSignal) {
        try {
            const list = await api<(TaskSnapshot | TaskControl)[]>(root, { signal, expectedUserId: callbacks.expectedUserId });
            if (signal.aborted) return;
            listFailures = 0;
            listError = false;
            for (const task of list) {
                if (!("redacted" in task)) accept(task);
                else if (!revoked.has(task.taskId) && !tasks.has(task.taskId)) {
                    remove(task.taskId);
                    controls.set(task.taskId, task);
                    schedule(task.taskId, 10_000, "control");
                }
            }
            // Recent history is capped; recheck missing active tasks by ID.
            for (const id of activeIds.keys()) if (!tasks.has(id)) schedule(id, 0);
            sync();
            emit();
        } catch (e) {
            if (signal.aborted) return;
            if (inaccessible(e)) {
                activeIds.clear();
                reminders = new Set();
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
        reminders = new Set();
        activeIds.clear();
        clear();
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
    async function setReminder(id: string, enabled: boolean) {
        const signal = account.signal;
        if (enabled) {
            if (typeof Notification === "undefined") return false;
            if (Notification.permission === "default") await Notification.requestPermission();
            if (Notification.permission !== "granted") return false;
        }
        if (signal.aborted || !activeIds.has(id)) return false;
        reminders = new Set(reminders);
        if (enabled) reminders.add(id);
        else reminders.delete(id);
        emit();
        return true;
    }
    async function submit(input: TaskRequest, verifyAiPermission?: () => Promise<boolean>) {
        const signal = account.signal,
            observation = reads.signal;
        signal.throwIfAborted();
        if (input.kind !== "chat") throw new Error("仅支持对话任务");
        const init = {
            ...json("POST", input),
            verifyAiPermission,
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
            activeIds.set(task.taskId, task.conversationId);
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
        const task = tasks.get(id) ?? controls.get(id);
        if (
            !task ||
            !isTaskActive(task.status) ||
            task.status === "cancel_requested"
        )
            return;
        try {
            const next = await api<TaskCancellation>(route(id) + "/cancel", {
                method: "POST",
                signal,
                expectedUserId: callbacks.expectedUserId,
            });
            if (observation.aborted) {
                if (!signal.aborted) {
                    if (controls.has(id)) {
                        stop(id);
                        schedule(id, 0, "control");
                    } else schedule(id, 0);
                }
                return;
            }
            if ("redacted" in task || controls.has(id) || pending.get(id)?.mode === "control") {
                if (next.taskId !== id) throw new Error("任务回执不匹配");
                remove(id);
                emit();
                return;
            }
            if (revoked.has(id)) return;
            if ("redacted" in next) {
                if (next.taskId !== id || task.kind !== "chat") throw new Error("任务回执不匹配");
                remove(id);
                emit();
                return;
            }
            if (next.taskId !== id || next.kind !== task.kind) throw new Error("任务快照不匹配");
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
        setReminder,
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
            task.kind !== "chat" ||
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
        recovering: !!conversationId && view.recovering.includes(conversationId),
        setReminder: observer.setReminder,
        running,
        submit,
        cancel,
        refresh,
        invalidateTask,
    };
}
export type ChatTaskState = ReturnType<typeof useChatTasks>;
