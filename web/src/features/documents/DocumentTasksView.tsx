import {
    type FormEvent,
    memo,
    type ReactNode,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { Plus, Trash2 } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import type {
    DocumentDto,
    DocumentTasksOverviewDto,
    QuickAddTaskResultDto,
} from "@shared/documents.ts";
import { api, json } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    captureDocumentWrite,
    READ_ONLY_MESSAGE,
    runDocumentWrite,
} from "./document-readonly.ts";
import {
    listTasks,
    removeTaskAt,
    replayTaskToggles,
    taskRowText,
    type TaskToggle,
} from "../home-layouts/note-tasks.ts";
import {
    EmptyState,
    LoadingState,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import {
    AlertDialog,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "../../components/ui/alert-dialog.tsx";
import type { DocumentEventSubscriptions } from "./document-event-subscriptions.ts";

export interface DocumentTasksViewProps {
    userId: string;
    leading?: ReactNode;
    revision: number;
    eventSubscriptions?: DocumentEventSubscriptions;
    onOpenDocument: (id: string) => void;
    onChanged?: () => void;
    onDocumentUpdated?: (document: DocumentDto) => void;
}

interface TaskDocumentGroup {
    doc: DocumentDto;
    tasks: TaskToggle[];
    openTasks: TaskToggle[];
}

function taskGroup(
    doc: DocumentDto,
    previous?: TaskDocumentGroup,
): TaskDocumentGroup {
    if (previous?.doc.body === doc.body) {
        // Keep rows stable on a refresh; write handlers use the confirmed DTO.
        const old = previous.doc;
        if (old.version === doc.version && old.kind === doc.kind &&
            old.displayTitle === doc.displayTitle && old.isLocked === doc.isLocked) {
            return previous;
        }
        return { ...previous, doc };
    }
    const tasks = listTasks(doc.body);
    return { doc, tasks, openTasks: tasks.filter((task) => !task.checked) };
}

function replaceGroup(
    groups: TaskDocumentGroup[] | null,
    doc: DocumentDto,
    insert = false,
) {
    if (!groups) return groups;
    const index = groups.findIndex((group) => group.doc.id === doc.id);
    if (index >= 0) return groups.with(index, taskGroup(doc, groups[index]));
    if (doc.kind === "inbox") return [taskGroup(doc), ...groups];
    return insert ? [...groups, taskGroup(doc)] : groups;
}

interface TaskActions {
    open: (id: string) => void;
    toggle: (doc: DocumentDto, task: TaskToggle, checked: boolean) => void;
    remove: (doc: DocumentDto, task: TaskToggle) => void;
}

const TaskRow = memo(function TaskRow({ doc, task, disabled, actions }: {
    doc: DocumentDto;
    task: TaskToggle;
    disabled: boolean;
    actions: { readonly current: TaskActions };
}) {
    return (
        <li
            className="documents-tasks-row flex min-w-0 items-start gap-[var(--space-2-5)] py-[var(--space-2)]"
            data-checked={task.checked
                ? "true"
                : undefined}
        >
            <span className="inline-flex shrink-0 items-center justify-center min-h-[var(--font-body-line-height)]">
                <Checkbox
                    checked={task.checked}
                    disabled={disabled}
                    aria-label={task.text}
                    onCheckedChange={(next) => actions.current.toggle(doc, task, next)}
                />
            </span>
            <span className="documents-tasks-label relative min-w-0 flex-1 text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] text-[var(--foreground)] [overflow-wrap:anywhere]">
                <span className="documents-tasks-text">
                    {task.text}
                </span>
            </span>
            <Button
                type="button"
                variant="ghost"
                size="icon"
                className="documents-tasks-delete ms-auto flex-none"
                data-tasks-action="delete-task"
                aria-label={`删除待办：${task.text}`}
                disabled={disabled}
                onClick={() => actions.current.remove(doc, task)}
            >
                <ChromeIcon
                    name="trash"
                    fallback={Trash2}
                    className="icon-sm"
                    aria-hidden="true"
                />
            </Button>
        </li>
    );
});

const TaskGroups = memo(function TaskGroups({
    groups, showAll, togglingKeys, deletingDocIds, actions,
}: {
    groups: TaskDocumentGroup[];
    showAll: boolean;
    togglingKeys: ReadonlySet<string>;
    deletingDocIds: ReadonlySet<string>;
    actions: { readonly current: TaskActions };
}) {
    return (
        <div className="documents-tasks-groups flex flex-col gap-[var(--space-5)]">
            {groups.map((group, groupIndex) => {
                const isInbox = group.doc.kind === "inbox";
                const divided = !isInbox && groupIndex > 0 &&
                    groups[groupIndex - 1].doc.kind === "inbox";
                return (
                    <section
                        key={group.doc.id}
                        className={`documents-tasks-group flex min-w-0 flex-col${
                            divided
                                ? " documents-tasks-group--divided"
                                : ""
                        }`}
                        data-task-group-id={group.doc.id}
                        data-task-group-kind={isInbox
                            ? "inbox"
                            : "doc"}
                    >
                        {!isInbox && (
                            <div className="documents-tasks-group__head flex items-center gap-[var(--space-2)] pb-[var(--space-1-5)]">
                                <button
                                    type="button"
                                    className="documents-tasks-group__title min-w-0 truncate border-0 bg-transparent p-0 text-start text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--muted)] cursor-pointer hover:text-[var(--foreground)]"
                                    onClick={() =>
                                        actions.current.open(group.doc.id)}
                                    aria-label={`打开文档：${group.doc.displayTitle}`}
                                >
                                    {group.doc.displayTitle}
                                </button>
                                <span className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums opacity-75">
                                    {group.openTasks.length}
                                </span>
                            </div>
                        )}
                        <ul className="m-0 flex list-none flex-col p-0">
                            {(showAll ? group.tasks : group.openTasks).map((task) => {
                                const key = `${group.doc.id}:${task.index}`;
                                const busy = togglingKeys.has(key);
                                return (
                                    <TaskRow
                                        key={key}
                                        task={task}
                                        doc={group.doc}
                                        actions={actions}
                                        disabled={busy || deletingDocIds.has(group.doc.id)}
                                    />
                                );
                            })}
                        </ul>
                    </section>
                );
            })}
        </div>
    );
});

const getErrorMessage = (cause: unknown, fallback: string) =>
    cause instanceof Error && cause.message.trim() ? cause.message : fallback;

export default function DocumentTasksView({
    userId,
    leading,
    revision,
    eventSubscriptions,
    onOpenDocument,
    onChanged,
    onDocumentUpdated,
}: DocumentTasksViewProps) {
    const [overview, setOverview] = useState<TaskDocumentGroup[] | null>(null);
    const inbox = overview?.[0]?.doc.kind === "inbox" ? overview[0].doc : null;
    const [error, setError] = useState<string | null>(null);
    const loading = !overview && !error;
    const [actionError, setActionError] = useState<string | null>(null);
    const [filter, setFilter] = useState<"open" | "all">("open");
    // Let the input own the draft (including IME composition). The surrounding
    // view only needs to render when the submit button changes visibility.
    const [hasDraft, setHasDraft] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [sweepKey, setSweepKey] = useState(0);
    const [pendingClear, setPendingClear] = useState(false);
    const [clearOpen, setClearOpen] = useState(false);
    const [clearError, setClearError] = useState<string | null>(null);
    const [togglingKeys, setTogglingKeys] = useState<ReadonlySet<string>>(
        () => new Set(),
    );
    const [deletingDocIds, setDeletingDocIds] = useState<ReadonlySet<string>>(
        () => new Set(),
    );
    const [undoDelete, setUndoDelete] = useState<
        { docId: string; deletedVersion: number; previousBody: string } | null
    >(null);
    const [reloadTick, setReloadTick] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const mountedRef = useRef(true);
    const confirmedDocsRef = useRef<Map<string, DocumentDto>>(new Map());
    const pendingTogglesRef = useRef<Map<string, Map<number, TaskToggle>>>(
        new Map(),
    );
    const toggleQueueRef = useRef<Map<string, Promise<void>>>(new Map());

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        if (!undoDelete) return;
        const timer = globalThis.setTimeout(() => {
            if (mountedRef.current) setUndoDelete(null);
        }, 5000);
        return () => globalThis.clearTimeout(timer);
    }, [undoDelete]);

    const clearUndoForDoc = useCallback((docId: string) => {
        setUndoDelete((cur) => (cur && cur.docId === docId ? null : cur));
    }, []);

    const applyPendingToDoc = useCallback((doc: DocumentDto): DocumentDto => {
        const pending = pendingTogglesRef.current.get(doc.id);
        if (!pending || pending.size === 0) return doc;
        const nextBody = replayTaskToggles(doc.body, pending.values(), "skip");
        return nextBody === null || nextBody === doc.body
            ? doc
            : { ...doc, body: nextBody };
    }, []);

    const refresh = useCallback(() => {
        setReloadTick((value) => value + 1);
    }, []);

    useEffect(() => eventSubscriptions?.subscribeAll(refresh), [
        eventSubscriptions,
        refresh,
    ]);

    useEffect(() => {
        const controller = new AbortController();
        setError(null);
        api<DocumentTasksOverviewDto>("/api/documents/tasks/overview", {
            signal: controller.signal,
        })
            .then((data) => {
                if (controller.signal.aborted) return;
                const reconcile = (doc: DocumentDto): DocumentDto => {
                    const existing = confirmedDocsRef.current.get(doc.id);
                    const canonical = !existing ||
                            doc.version >= existing.version
                        ? doc
                        : existing;
                    confirmedDocsRef.current.set(doc.id, canonical);
                    return applyPendingToDoc(canonical);
                };
                const seen = new Set<string>();
                const docs: DocumentDto[] = [];
                if (data.inbox) {
                    seen.add(data.inbox.id);
                    docs.push(reconcile(data.inbox));
                }
                for (const doc of data.items) {
                    if (doc.kind === "inbox" || seen.has(doc.id)) continue;
                    seen.add(doc.id);
                    docs.push(reconcile(doc));
                }
                setOverview((previous) => {
                    const byId = new Map<string, TaskDocumentGroup>();
                    if (previous) {
                        for (const group of previous) byId.set(group.doc.id, group);
                    }
                    return docs.map((doc) => taskGroup(doc, byId.get(doc.id)));
                });
            })
            .catch((cause: unknown) => {
                if (
                    controller.signal.aborted ||
                    (cause instanceof DOMException &&
                        cause.name === "AbortError")
                ) return;
                setError(getErrorMessage(cause, "加载待办失败"));
            });
        return () => controller.abort();
    }, [revision, reloadTick, applyPendingToDoc]);

    const applyDocumentUpdate = useCallback((updated: DocumentDto) => {
        const existing = confirmedDocsRef.current.get(updated.id);
        const canonical = !existing || updated.version >= existing.version
            ? updated
            : existing;
        confirmedDocsRef.current.set(updated.id, canonical);
        const displayDoc = applyPendingToDoc(canonical);
        setOverview((current) => replaceGroup(current, displayDoc, true));
        onDocumentUpdated?.(canonical);
        onChanged?.();
    }, [applyPendingToDoc, onDocumentUpdated, onChanged]);

    const { groups, totals } = useMemo(() => {
        let open = 0;
        let total = 0;
        let inboxCompleted = 0;
        const groups: TaskDocumentGroup[] = [];
        for (const group of overview ?? []) {
            total += group.tasks.length;
            open += group.openTasks.length;
            if (group.doc.kind === "inbox") {
                inboxCompleted = group.tasks.length - group.openTasks.length;
            }
            if (filter === "all" ? group.tasks.length : group.openTasks.length) {
                groups.push(group);
            }
        }
        return { groups, totals: { open, total, inboxCompleted } };
    }, [overview, filter]);

    const handleQuickAdd = async (event: FormEvent) => {
        event.preventDefault();
        const input = inputRef.current;
        if (!input || submitting || !overview) return;
        const draft = input.value;
        const text = draft.trim();
        if (!text) return;
        const inboxId = inbox?.id ?? "__inbox__";
        setSubmitting(true);
        setActionError(null);
        try {
            const result = await runDocumentWrite(userId, inboxId, () =>
                api<QuickAddTaskResultDto>(
                    "/api/documents/tasks/quick-add",
                    json("POST", { text }),
                ),
            );
            if (input.value === draft) {
                input.value = "";
                setHasDraft(false);
            }
            setSweepKey((value) => value + 1);
            clearUndoForDoc(result.document.id);
            applyDocumentUpdate(result.document);
            inputRef.current?.focus();
        } catch (cause) {
            setActionError(getErrorMessage(cause, "添加待办失败"));
        } finally {
            setSubmitting(false);
        }
    };

    const handleToggleTask = (
        doc: DocumentDto,
        task: TaskToggle,
        checked: boolean,
    ) => {
        const canWrite = captureDocumentWrite(userId, doc.id);
        if (!canWrite()) return setActionError(READ_ONLY_MESSAGE);
        const key = `${doc.id}:${task.index}`;
        if (togglingKeys.has(key) || deletingDocIds.has(doc.id)) return;
        clearUndoForDoc(doc.id);
        if (!confirmedDocsRef.current.has(doc.id)) {
            confirmedDocsRef.current.set(doc.id, doc);
        }
        let docPending = pendingTogglesRef.current.get(doc.id);
        if (!docPending) {
            docPending = new Map();
            pendingTogglesRef.current.set(doc.id, docPending);
        }
        const toggle = { ...task, checked };
        docPending.set(task.index, toggle);
        const optimisticDoc = applyPendingToDoc(
            confirmedDocsRef.current.get(doc.id)!,
        );

        setActionError(null);
        setTogglingKeys((cur) => new Set(cur).add(key));
        setOverview((current) => replaceGroup(current, optimisticDoc));

        const prev = toggleQueueRef.current.get(doc.id) ?? Promise.resolve();
        const run = async () => {
            try {
                const pendingNow = pendingTogglesRef.current.get(doc.id);
                if (pendingNow?.get(task.index) !== toggle) return;
                const latest = confirmedDocsRef.current.get(doc.id) ?? doc;
                const nextBody = replayTaskToggles(latest.body, [toggle]);
                if (nextBody === null) {
                    // A refresh can invalidate one row without invalidating later clicks.
                    pendingNow.delete(task.index);
                    if (!pendingNow.size) pendingTogglesRef.current.delete(doc.id);
                    const display = applyPendingToDoc(latest);
                    setOverview((current) => replaceGroup(current, display));
                    setActionError("待办列表已更新，请重试");
                    return;
                }
                if (!canWrite()) throw new Error(READ_ONLY_MESSAGE);
                const updated = await runDocumentWrite(userId, doc.id, () =>
                    api<DocumentDto>(
                        `/api/documents/${encodeURIComponent(doc.id)}`,
                        json("PATCH", {
                            version: latest.version,
                            body: nextBody,
                        }),
                    ),
                );
                const afterPending = pendingTogglesRef.current.get(doc.id);
                if (afterPending?.get(task.index) === toggle) {
                    afterPending.delete(task.index);
                    if (afterPending.size === 0) {
                        pendingTogglesRef.current.delete(doc.id);
                    }
                }
                applyDocumentUpdate(updated);
            } catch (cause) {
                // Drop queued mutations for this doc, revert to last confirmed state, and re-sync.
                pendingTogglesRef.current.delete(doc.id);
                const fallback = confirmedDocsRef.current.get(doc.id) ?? doc;
                setOverview((current) => replaceGroup(current, fallback));
                setActionError(getErrorMessage(cause, "更新待办失败"));
                refresh();
            } finally {
                setTogglingKeys((cur) => {
                    const next = new Set(cur);
                    next.delete(key);
                    return next;
                });
            }
        };
        const nextPromise = prev.catch(() => {}).then(run);
        toggleQueueRef.current.set(doc.id, nextPromise);
        void nextPromise.finally(() => {
            if (toggleQueueRef.current.get(doc.id) === nextPromise) {
                toggleQueueRef.current.delete(doc.id);
            }
        });
    };

    const handleDeleteTask = (doc: DocumentDto, task: TaskToggle) => {
        const canWrite = captureDocumentWrite(userId, doc.id);
        if (!canWrite()) return setActionError(READ_ONLY_MESSAGE);
        const key = `${doc.id}:${task.index}`;
        if (deletingDocIds.has(doc.id) || togglingKeys.has(key)) return;
        if (!confirmedDocsRef.current.has(doc.id)) {
            confirmedDocsRef.current.set(doc.id, doc);
        }
        const optimisticBase = applyPendingToDoc(
            confirmedDocsRef.current.get(doc.id)!,
        );
        const optimisticBody = removeTaskAt(optimisticBase.body, task.index);
        if (optimisticBody === null) return;
        const optimisticDoc = { ...optimisticBase, body: optimisticBody };

        clearUndoForDoc(doc.id);
        setActionError(null);
        setDeletingDocIds((cur) => new Set(cur).add(doc.id));
        setOverview((current) => replaceGroup(current, optimisticDoc));

        const prev = toggleQueueRef.current.get(doc.id) ?? Promise.resolve();
        const run = async () => {
            const revertOptimistic = (latest: DocumentDto) => {
                const fallback = applyPendingToDoc(latest);
                setOverview((current) => replaceGroup(current, fallback));
            };
            try {
                const latest = confirmedDocsRef.current.get(doc.id) ?? doc;
                const previousBody = latest.body;
                if (taskRowText(previousBody, task.index) !== task.text) {
                    revertOptimistic(latest);
                    setActionError("待办列表已更新，请重试");
                    refresh();
                    return;
                }
                const nextBody = removeTaskAt(previousBody, task.index);
                if (nextBody === null) {
                    revertOptimistic(latest);
                    return;
                }
                if (!canWrite()) throw new Error(READ_ONLY_MESSAGE);
                const updated = await runDocumentWrite(userId, doc.id, () =>
                    api<DocumentDto>(
                        `/api/documents/${encodeURIComponent(doc.id)}`,
                        json("PATCH", {
                            version: latest.version,
                            body: nextBody,
                        }),
                    ),
                );
                // Indices after the deleted item shifted; drop stale pending toggles.
                pendingTogglesRef.current.delete(doc.id);
                applyDocumentUpdate(updated);
                if (mountedRef.current) {
                    setUndoDelete({
                        docId: updated.id,
                        deletedVersion: updated.version,
                        previousBody,
                    });
                }
            } catch (cause) {
                pendingTogglesRef.current.delete(doc.id);
                revertOptimistic(confirmedDocsRef.current.get(doc.id) ?? doc);
                setActionError(getErrorMessage(cause, "删除待办失败"));
                refresh();
            } finally {
                if (mountedRef.current) {
                    setDeletingDocIds((cur) => {
                        const next = new Set(cur);
                        next.delete(doc.id);
                        return next;
                    });
                }
            }
        };
        const nextPromise = prev.catch(() => {}).then(run);
        toggleQueueRef.current.set(doc.id, nextPromise);
        void nextPromise.finally(() => {
            if (toggleQueueRef.current.get(doc.id) === nextPromise) {
                toggleQueueRef.current.delete(doc.id);
            }
        });
    };

    const handleUndoDelete = () => {
        if (!undoDelete) return;
        const target = undoDelete;
        const canWrite = captureDocumentWrite(userId, target.docId);
        if (!canWrite()) return setActionError(READ_ONLY_MESSAGE);
        setUndoDelete(null);
        setActionError(null);
        // Restoring a deleted task shifts row indices just like deleting it.
        setDeletingDocIds((cur) => new Set(cur).add(target.docId));

        const prev = toggleQueueRef.current.get(target.docId) ??
            Promise.resolve();
        const run = async () => {
            try {
                // Guard against silently overwriting newer edits by using the deleted version.
                if (!canWrite()) throw new Error(READ_ONLY_MESSAGE);
                const updated = await runDocumentWrite(
                    userId,
                    target.docId,
                    () =>
                        api<DocumentDto>(
                            `/api/documents/${encodeURIComponent(target.docId)}`,
                            json("PATCH", {
                                version: target.deletedVersion,
                                body: target.previousBody,
                            }),
                        ),
                );
                applyDocumentUpdate(updated);
            } catch (cause) {
                setActionError(getErrorMessage(cause, "撤销删除失败"));
                refresh();
            } finally {
                setDeletingDocIds((cur) => {
                    const next = new Set(cur);
                    next.delete(target.docId);
                    return next;
                });
            }
        };
        const nextPromise = prev.catch(() => {}).then(run);
        toggleQueueRef.current.set(target.docId, nextPromise);
        void nextPromise.finally(() => {
            if (toggleQueueRef.current.get(target.docId) === nextPromise) {
                toggleQueueRef.current.delete(target.docId);
            }
        });
    };

    const handleClearCompleted = async () => {
        if (!inbox || pendingClear) return;
        clearUndoForDoc(inbox.id);
        setPendingClear(true);
        setClearError(null);
        try {
            const updated = await runDocumentWrite(userId, inbox.id, () =>
                api<DocumentDto>(
                    "/api/documents/inbox/clear-completed",
                    json("POST", { version: inbox.version }),
                ),
            );
            setClearOpen(false);
            applyDocumentUpdate(updated);
        } catch (cause) {
            setClearError(getErrorMessage(cause, "清理已完成待办失败"));
        } finally {
            setPendingClear(false);
        }
    };

    const actions = useCommittedRef<TaskActions>({
        open: onOpenDocument,
        toggle: handleToggleTask,
        remove: handleDeleteTask,
    });

    return (
        <section
            className="documents-overview flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            data-documents-overview="tasks"
            aria-label="待办总览"
        >
            <header className="documents-overview__header flex flex-none items-center gap-[var(--space-2)] px-[var(--space-5)] pb-[var(--space-3)]">
                {leading && <div className="flex-none">{leading}</div>}
                <div className="flex min-w-0 flex-1 items-baseline gap-[var(--space-2)]">
                    <h2 className="m-0 text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold text-[var(--foreground)]">
                        待办
                    </h2>
                    {!loading && totals.total > 0 && (
                        <span className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums">
                            {totals.open} 未完成
                        </span>
                    )}
                </div>
                <div
                    className="flex flex-none items-center gap-[var(--space-1)]"
                    role="group"
                    aria-label="筛选待办"
                >
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="documents-tag-chip"
                        aria-pressed={filter === "open"}
                        onClick={() => setFilter("open")}
                    >
                        未完成
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="documents-tag-chip"
                        aria-pressed={filter === "all"}
                        onClick={() => setFilter("all")}
                    >
                        全部
                    </Button>
                </div>
                {totals.inboxCompleted > 0 && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                            setClearError(null);
                            setClearOpen(true);
                        }}
                        data-tasks-action="clear-completed"
                    >
                        <ChromeIcon
                            name="trash"
                            fallback={Trash2}
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>清理已完成</span>
                    </Button>
                )}
            </header>

            <form
                className="documents-tasks-quick-add relative mx-[var(--space-5)] mb-[var(--space-4)] flex flex-none items-center gap-[var(--space-2)]"
                onSubmit={(event) => void handleQuickAdd(event)}
            >
                <ChromeIcon
                    name="plus"
                    fallback={Plus}
                    className="icon-sm flex-none text-[var(--muted)]"
                    aria-hidden="true"
                />
                <input
                    ref={inputRef}
                    type="text"
                    className="documents-tasks-quick-add__input min-w-0 flex-1 border-0 bg-transparent py-[var(--space-1-5)] text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] text-[var(--foreground)] placeholder:text-[var(--muted)] focus:outline-none"
                    onChange={(event) => {
                        const filled = event.currentTarget.value.trim().length > 0;
                        if (filled !== hasDraft) setHasDraft(filled);
                    }}
                    placeholder="添加待办…"
                    aria-label="添加待办"
                    enterKeyHint="done"
                    disabled={submitting}
                    maxLength={500}
                />
                {hasDraft && (
                    <Button
                        type="submit"
                        variant="ghost"
                        size="sm"
                        disabled={submitting}
                    >
                        添加
                    </Button>
                )}
                {sweepKey > 0 && (
                    <span
                        key={sweepKey}
                        className="documents-tasks-quick-add__sweep"
                        aria-hidden="true"
                    />
                )}
            </form>

            {actionError && (
                <div className="flex-none px-[var(--space-5)] pb-[var(--space-3)]">
                    <StatusBanner tone="error" density="compact">
                        <div className="flex w-full min-w-0 items-center justify-between gap-2">
                            <span>{actionError}</span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => setActionError(null)}
                            >
                                关闭
                            </Button>
                        </div>
                    </StatusBanner>
                </div>
            )}

            <div className="documents-overview__scroll min-h-0 flex-1 overflow-y-auto overscroll-contain px-[var(--space-5)] pb-[var(--space-6)]">
                {loading && (
                    <LoadingState density="compact">加载中…</LoadingState>
                )}
                {error && (
                    <StatusBanner tone="error" density="compact">
                        <div className="flex w-full min-w-0 items-center justify-between gap-2">
                            <span>{error}</span>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={refresh}
                            >
                                重试
                            </Button>
                        </div>
                    </StatusBanner>
                )}
                {!loading && !error && groups.length === 0 && (
                    <EmptyState
                        illustration="empty-documents"
                        illustrationSize="sm"
                        title={totals.total === 0
                            ? "暂无待办"
                            : "所有待办已完成"}
                        description={totals.total === 0
                            ? "在上方输入一条待办，或在任意文档中使用 - [ ] 创建任务。"
                            : "切换到“全部”可查看已完成项。"}
                        headingLevel={3}
                        density="compact"
                    />
                )}
                {!error && groups.length > 0 && (
                    <TaskGroups
                        groups={groups}
                        showAll={filter === "all"}
                        togglingKeys={togglingKeys}
                        deletingDocIds={deletingDocIds}
                        actions={actions}
                    />
                )}
            </div>

            <AlertDialog
                open={clearOpen}
                onOpenChange={(open) => {
                    if (!open && !pendingClear) setClearOpen(false);
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>清理已完成待办</AlertDialogTitle>
                        <AlertDialogDescription>
                            将移除 {totals.inboxCompleted}{" "}
                            条已完成待办。可通过版本历史恢复。
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    {clearError && (
                        <StatusBanner tone="error" density="compact">
                            {clearError}
                        </StatusBanner>
                    )}
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={pendingClear}>
                            取消
                        </AlertDialogCancel>
                        <Button
                            type="button"
                            variant="destructive"
                            disabled={pendingClear}
                            onClick={() => void handleClearCompleted()}
                        >
                            {pendingClear ? "清理中…" : "清理"}
                        </Button>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            <StatusBanner
                presentation="floating"
                open={Boolean(undoDelete)}
                density="compact"
            >
                <div className="flex items-center gap-[var(--space-2)]">
                    <span>已删除待办</span>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-tasks-action="undo-delete"
                        onClick={() => handleUndoDelete()}
                    >
                        撤销
                    </Button>
                </div>
            </StatusBanner>
        </section>
    );
}
