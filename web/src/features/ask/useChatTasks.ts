import { useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
    isTaskActive,
    mergeTaskEvent,
    type TaskEvent,
    type TaskCancellation,
    type TaskControl,
    type TaskSnapshot,
} from "@shared/ai/tasks.ts";
import type { MessageContentPart } from "./types.ts";
import { watchAiForeground } from "./useAiEvents.ts";
import { api, ApiError } from "../../lib/api.ts";

type Lease = { id: string; expiresAt: number };
interface Callbacks {
    expectedUserId?: string;
    onLease: (id: string, lease: Lease) => void;
    onSettled: (task: TaskSnapshot) => void;
}
interface Options extends Callbacks {
    accountId: string | null;
    conversationId: string | null;
    historyEnabled?: boolean;
    epoch: number;
}
export type RevokedImageIds = ReadonlySet<string> & { revision?: (id: string) => number };
interface View {
    tasks: TaskSnapshot[];
    controls: TaskControl[];
    cancellingIds: ReadonlySet<string>;
    revokedImageIds: RevokedImageIds;
    recoveringImageIds: ReadonlySet<string>;
    activeConversationIds: ReadonlySet<string>;
    hasActiveWork: boolean;
    recovering: readonly string[];
    error: string | null;
}
const observedKinds = new Set(["chat", "image-generation", "image-editing", "research", "comparison"]);
const root = "/api/ai/tasks";
const route = (id: string) => root + "/" + encodeURIComponent(id);
export interface ChatProgress {
    text?: string;
    parts?: MessageContentPart[];
    meta?: {
        taskId?: string;
        title?: string;
        conversationId: string;
        assistantMessageId: string;
        userMessageId: string;
        temporaryLease?: Lease;
    };
}
export function chatProgress(task: TaskSnapshot) {
    return task.kind === "chat" ? task.progress as ChatProgress | null : null;
}
function imageKind(kind: string | undefined) {
    return kind === "image-generation" || kind === "image-editing";
}
// An empty, task-owned conversation is removed when its first image never starts.
export function isDiscardedImageTask(task: TaskSnapshot) {
    return imageKind(task.kind) &&
        (task.status === "failed" || task.status === "cancelled") &&
        task.conversationId === null && !task.attempts.length;
}
function inaccessible(e: unknown) {
    return e instanceof ApiError && [401, 403, 404].includes(e.code);
}
// One owner per signed-in account, independent of the visible branch.
export function createChatObserver(callbacks: Callbacks) {
    let conversationId: string | null = null;
    let view: View = {
        tasks: [], controls: [], activeConversationIds: new Set(), hasActiveWork: false,
        recovering: [], error: null, cancellingIds: new Set(), revokedImageIds: new Set(), recoveringImageIds: new Set(),
    };
    let publish = () => {};
    let account = new AbortController();
    account.abort();
    let reads = new AbortController();
    const tasks = new Map<string, TaskSnapshot>();
    const controls = new Map<string, TaskControl>();
    // Retain only routing identity during snapshot repair, never stale content.
    type Cursor = Pick<TaskSnapshot, "kind" | "conversationId" | "generation" | "seq">;
    const activeIds = new Map<string, Cursor>();
    const latest = new Map<string, Cursor>();
    const settled = new Map<string, number>();
    const cancellations = new Map<string, { checking: boolean; invalidated: boolean; redacted: boolean }>();
    // A new denial supersedes a gallery recheck even when membership is unchanged.
    const revokedImages = new Map<string, number>();
    let imageRevision = 0;
    let imageSnapshot: RevokedImageIds | undefined = view.revokedImageIds;
    function denyImage(id: string) {
        revokedImages.set(id, ++imageRevision);
        imageSnapshot = undefined;
    }
    function imageDenials(): RevokedImageIds {
        if (!imageSnapshot) {
            const generations = new Map(revokedImages);
            imageSnapshot = Object.assign(new Set(generations.keys()), {
                revision: (id: string) => generations.get(id) ?? 0,
            });
        }
        return imageSnapshot;
    }
    let foreground = false;
    const streams = new Map<string, EventSource>();
    const failures = new Map<string, number>();
    type PendingRead = {
        timer?: ReturnType<typeof setTimeout>;
        result?: Promise<TaskSnapshot>;
        image?: boolean;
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
        const activeConversationIds = new Set<string>();
        const recoveringImageIds = new Set<string>();
        for (const [id, cursor] of activeIds) {
            if (!cursor.conversationId) continue;
            activeConversationIds.add(cursor.conversationId);
            if (!tasks.has(id)) {
                recovering.push(cursor.conversationId);
                if (cursor.conversationId === conversationId && imageKind(cursor.kind)) recoveringImageIds.add(id);
            }
        }
        view = {
            tasks: Array.from(tasks.values()),
            controls: Array.from(controls.values()),
            cancellingIds: new Set(cancellations.keys()),
            revokedImageIds: imageDenials(),
            recoveringImageIds,
            activeConversationIds,
            hasActiveWork: activeIds.size > 0 || controls.size > 0,
            recovering,
            error:
                listError || Array.from(interrupted).some((id) => !imageKind(latest.get(id)?.kind) && !controls.has(id))
                    ? "生成进度暂时中断，请刷新查看最新状态。"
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
    // Once a stop is restricted to the control endpoint, no intervening
    // snapshot or control poll can settle the POST. Account teardown still can.
    function pendingControl(id: string) {
        const operation = cancellations.get(id);
        return operation?.redacted && !operation.checking;
    }
    function remove(id: string, recheck = false) {
        stop(id);
        revoked.add(id);
        clearTimeout(expirations.get(id));
        expirations.delete(id);
        tasks.delete(id);
        controls.delete(id);
        if (!pendingControl(id)) cancellations.delete(id);
        if (recheck) schedule(id, 0, "reauthorize");
        else activeIds.delete(id);
    }
    function retireControl(id: string) {
        const operation = cancellations.get(id);
        if (operation) operation.redacted = true;
        remove(id);
    }
    function restrict(id: string, allowControl = true, image = false) {
        const kind = latest.get(id)?.kind;
        if (imageKind(kind) || (image && !kind)) denyImage(id);
        remove(id);
        if (allowControl && kind === "chat" && !image) schedule(id, 100, "control");
        emit();
        sync();
    }
    function accept(event: TaskEvent, submitted = false, refreshed = false) {
        const id = event.taskId,
            old = tasks.get(id);
        const cursor = latest.get(id);
        if (revoked.has(id) || (submitted && (revokedImages.has(id) || (activeIds.has(id) && !old))) || (cursor && (
            event.generation < cursor.generation ||
            (event.generation === cursor.generation && event.seq < cursor.seq)
        ))) return;
        const task = mergeTaskEvent(old?.generation === event.generation ? old : undefined, event);
        if (cursor && cursor.kind !== task.kind) throw new Error("任务类型不匹配");
        if (!observedKinds.has(task.kind)) {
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
            !active && (submitted || activeIds.has(id)) && settled.get(id) !== task.generation;
        const position = { kind: task.kind, conversationId: task.conversationId, generation: task.generation, seq: task.seq };
        latest.set(id, position);
        if (revokedImages.delete(id)) imageSnapshot = undefined;
        if (active) activeIds.set(id, position);
        else {
            stop(id);
            activeIds.delete(id);
            if (!pendingControl(id)) cancellations.delete(id);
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
            settled.set(id, task.generation);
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
    async function readControl(id: string, read: PendingRead) {
        const signal = reads.signal;
        try {
            const control = await api<TaskControl>(route(id) + "/control", { signal, expectedUserId: callbacks.expectedUserId });
            if (signal.aborted || pending.get(id) !== read) return;
            if (control.taskId !== id || !control.redacted || !["queued", "running"].includes(control.status))
                throw new Error("任务回执不匹配");
            pending.delete(id);
            failures.delete(id);
            const recovered = interrupted.delete(id);
            const old = controls.get(id);
            const checked = cancellations.get(id)?.checking;
            if (checked) cancellations.delete(id);
            controls.set(id, control);
            schedule(id, 10_000, "control");
            if (checked || recovered || old?.status !== control.status) emit();
        } catch (e) {
            if (signal.aborted || pending.get(id) !== read) return;
            pending.delete(id);
            if (inaccessible(e)) {
                retireControl(id);
                emit();
                sync();
            } else reconnect(id, true);
        }
    }
    async function readSnapshot(id: string, read: PendingRead) {
        const signal = reads.signal;
        try {
            const task = await api<TaskSnapshot>(route(id), { signal, expectedUserId: callbacks.expectedUserId });
            signal.throwIfAborted();
            if (pending.get(id) !== read) {
                if (revokedImages.has(id)) throw new ApiError(404, "任务不可访问");
                throw new Error("任务状态已变化，请重新核实。");
            }
            const cursor = latest.get(id);
            if (task.taskId !== id || !Number.isSafeInteger(task.generation) || !Number.isSafeInteger(task.seq) ||
                (read.image && !imageKind(task.kind)) || (cursor && cursor.kind !== task.kind))
                throw new Error("任务快照不匹配");
            if (cursor && (task.generation < cursor.generation ||
                (task.generation === cursor.generation && task.seq < cursor.seq)))
                throw new Error("任务状态已变化，请重新核实。");
            pending.delete(id);
            revoked.delete(id);
            const recovered = interrupted.delete(id);
            if (!isTaskActive(task.status) || typeof EventSource === "undefined") failures.delete(id);
            const old = tasks.get(id);
            const wasActive = activeIds.has(id);
            const checked = cancellations.get(id)?.checking;
            if (checked) cancellations.delete(id);
            accept(task, false, read.mode === "reauthorize");
            if (read.mode === "dirty" && !ignored.has(id) && !revoked.has(id)) schedule(id, 100);
            sync();
            const current = tasks.get(id);
            if (checked || recovered || current !== old || wasActive !== activeIds.has(id)) emit();
            if (!current) throw new ApiError(404, "任务不可访问或已过期");
            return current;
        } catch (e) {
            if (!signal.aborted && pending.get(id) === read) {
                pending.delete(id);
                if (inaccessible(e)) restrict(id, e instanceof ApiError && e.code === 404, read.image);
                else if (!streams.has(id) && (!read.image || activeIds.has(id))) reconnect(id);
            }
            throw e;
        }
    }
    function schedule(id: string, delay: number, mode: PendingRead["mode"] = "refresh") {
        if (pending.has(id) || reads.signal.aborted) return;
        const read: PendingRead = { mode };
        pending.set(id, read);
        read.timer = setTimeout(() => {
            read.timer = undefined;
            if (mode === "control") void readControl(id, read);
            else {
                read.result = readSnapshot(id, read);
                // Scheduled reads report failures through the observer; explicit callers also receive the error.
                void read.result.catch(() => {});
            }
        }, delay);
    }
    async function verify(id: string, kind?: "image") {
        account.signal.throwIfAborted();
        const waiting = pending.get(id);
        if (waiting?.mode === "control" || controls.has(id)) throw new ApiError(404, "任务不可访问");
        const known = latest.get(id);
        if (kind && known && !imageKind(known.kind)) throw new Error("任务类型不匹配");
        const read: PendingRead = waiting ?? { mode: "refresh" };
        if (kind) read.image = true;
        if (!read.result) {
            clearTimeout(read.timer);
            read.timer = undefined;
            failures.delete(id);
            pending.set(id, read);
            read.result = readSnapshot(id, read);
        }
        return read.result;
    }
    function loseSnapshot(id: string) {
        revoked.add(id);
        tasks.delete(id);
        const operation = cancellations.get(id);
        if (operation) operation.invalidated = true;
        clearTimeout(pending.get(id)?.timer);
        pending.delete(id);
        reconnect(id);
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
                loseSnapshot(id);
                return;
            }
            if (old !== tasks.get(id)) {
                failures.delete(id);
                emit();
                if (!streams.has(id) || old?.conversationId !== tasks.get(id)?.conversationId) sync();
            }
        };
        source.onerror = (e) => {
            if (streams.get(id) !== source) return;
            // The route sends an explicit error frame only on lost access.
            if ("data" in e) {
                restrict(id);
            } else {
                // A native EventSource error can also be an HTTP authorization failure.
                loseSnapshot(id);
            }
        };
    }
    function sync() {
        // Keep two HTTP/1 slots at most. A new foreground thread may preempt a
        // poll timer, but never an in-flight read or an authorization check.
        const live = foreground && typeof EventSource !== "undefined";
        if (live && conversationId) {
            for (const [id, cursor] of activeIds) {
                if (cursor.conversationId !== conversationId || streams.has(id) || !tasks.has(id)) continue;
                const waiting = pending.get(id);
                if (waiting && (waiting.mode !== "poll" || waiting.timer === undefined)) continue;
                if ((failures.get(id) ?? 0) > 5) continue;
                if (streams.size >= 2) {
                    const other = Array.from(streams.keys()).find((key) => activeIds.get(key)?.conversationId !== conversationId);
                    if (!other) break;
                    disconnect(other);
                }
                clearTimeout(waiting?.timer);
                pending.delete(id);
                observe(id);
            }
        }
        for (const id of activeIds.keys()) {
            if (!tasks.has(id) || streams.has(id) || pending.has(id) || (failures.get(id) ?? 0) > 5) continue;
            if (live && streams.size < 2) observe(id);
            else schedule(id, 4000, "poll");
        }
    }
    function invalidateTask(id: string, source: "notification" | "manual" = "notification") {
        if (ignored.has(id) || streams.has(id)) return;
        const waiting = pending.get(id);
        if (waiting?.mode === "control" || controls.has(id)) {
            if (source === "manual" && (!waiting || waiting.timer !== undefined)) {
                stop(id);
                schedule(id, 0, "control");
            }
            return;
        }
        if (pendingControl(id)) return;
        if (waiting && waiting.timer === undefined) {
            if (source === "notification") waiting.mode = "dirty";
            return;
        }
        if (source === "notification" && failures.has(id)) return;
        if (source === "manual") failures.delete(id);
        if (waiting?.mode === "poll" || (source === "manual" && waiting?.mode === "refresh")) {
            clearTimeout(waiting.timer);
            pending.delete(id);
        }
        schedule(id, 100);
    }
    function clear() {
        reads.abort();
        for (const operation of cancellations.values()) operation.invalidated = true;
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
                if (!("redacted" in task)) {
                    if (revoked.has(task.taskId) || controls.has(task.taskId)) continue;
                    // After an id-specific denial, a list alone cannot restore access.
                    if (revokedImages.has(task.taskId)) {
                        schedule(task.taskId, 0, "reauthorize");
                        continue;
                    }
                    accept(task);
                    if (tasks.has(task.taskId) && cancellations.get(task.taskId)?.checking && !pending.has(task.taskId))
                        schedule(task.taskId, 0);
                }
                else if (!revoked.has(task.taskId) && !tasks.has(task.taskId) && !revokedImages.has(task.taskId) &&
                    (!latest.has(task.taskId) || latest.get(task.taskId)?.kind === "chat") &&
                    (task.status === "queued" || task.status === "running")) {
                    retireControl(task.taskId);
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
                for (const [id, cursor] of latest) if (imageKind(cursor.kind)) denyImage(id);
                for (const id of revokedImages.keys()) if (!latest.has(id)) denyImage(id);
                activeIds.clear();
                for (const id of cancellations.keys()) if (!pendingControl(id)) cancellations.delete(id);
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
        activeIds.clear();
        latest.clear();
        revokedImages.clear();
        imageSnapshot = undefined;
        cancellations.clear();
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
    function checkCancellation(id: string, restricted: boolean) {
        const operation = cancellations.get(id);
        if (!operation) return;
        operation.checking = true;
        // A read begun before the POST settled cannot authorize another stop.
        const control = restricted || controls.has(id) || pending.get(id)?.mode === "control";
        stop(id);
        schedule(id, 0, control ? "control" : "refresh");
    }
    async function cancel(id: string) {
        const signal = account.signal;
        signal.throwIfAborted();
        const task = tasks.get(id) ?? controls.get(id);
        if (!task || !isTaskActive(task.status) || task.status === "cancel_requested" || cancellations.has(id)) return false;
        const operation = { checking: false, invalidated: false, redacted: "redacted" in task };
        cancellations.set(id, operation);
        emit();
        try {
            const next = await api<TaskCancellation>(route(id) + "/cancel", {
                method: "POST",
                signal,
                expectedUserId: callbacks.expectedUserId,
            });
            if (cancellations.get(id) !== operation) return false;
            if (operation.invalidated && !operation.redacted) {
                checkCancellation(id, false);
                return false;
            }
            if (next.taskId !== id || ("redacted" in next &&
                next.status !== "cancelled" && next.status !== "cancel_requested")) throw new Error("任务回执不匹配");
            if (isTaskActive(next.status) && next.status !== "cancel_requested")
                throw new Error("停止请求尚未确认");
            const kind = "redacted" in task ? "chat" : task.kind;
            if (kind !== ("redacted" in next ? "chat" : next.kind)) throw new Error("任务回执不匹配");
            if (operation.redacted || "redacted" in next) {
                cancellations.delete(id);
                remove(id);
            } else {
                if (!Number.isSafeInteger(next.seq) || !Number.isSafeInteger(next.generation))
                    throw new Error("任务快照不匹配");
                accept(next);
                const current = tasks.get(id);
                if (current && isTaskActive(current.status) && current.status !== "cancel_requested")
                    throw new Error("停止请求尚未确认");
                cancellations.delete(id);
            }
            sync();
            emit();
            return true;
        } catch (e) {
            if (cancellations.get(id) !== operation) return false;
            if (!operation.invalidated && inaccessible(e)) {
                cancellations.delete(id);
                restrict(id, !operation.redacted && e instanceof ApiError && e.code === 404);
                throw e;
            }
            checkCancellation(id, operation.redacted);
            throw new Error("未能确认停止，请核实最新状态。");
        }
    }
    return {
        start,
        refresh,
        focusConversation(id: string | null) {
            if (conversationId === id) return;
            conversationId = id;
            sync();
            if (view.recovering.length) emit();
        },
        track: (task: TaskSnapshot) => {
            if (account.signal.aborted) return;
            accept(task, true);
            sync();
            emit();
        },
        invalidateTask,
        verify,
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
    historyEnabled,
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
    useLayoutEffect(() => observer.focusConversation(conversationId), [observer, conversationId]);
    const lastScope = useRef({ conversationId, historyEnabled, epoch });
    useLayoutEffect(() => {
        const previous = lastScope.current;
        lastScope.current = { conversationId, historyEnabled, epoch };
        // A mode change alters task access even without a task notification.
        if (previous.epoch !== epoch ||
            (conversationId && previous.conversationId === conversationId && previous.historyEnabled !== historyEnabled))
            observer.refresh();
    }, [observer, epoch, conversationId, historyEnabled]);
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
    const { track, cancel, refresh, invalidateTask, verify } = observer;
    return {
        ...view,
        active,
        recovering: !!conversationId && view.recovering.includes(conversationId),
        running,
        track,
        cancel,
        refresh,
        verify,
        invalidateTask,
    };
}
export type ChatTaskState = ReturnType<typeof useChatTasks>;
