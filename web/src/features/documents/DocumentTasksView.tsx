import {
    type FormEvent,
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
import {
    captureDocumentWrite,
    READ_ONLY_MESSAGE,
    runDocumentWrite,
} from "./document-readonly.ts";
import {
    listTasks,
    removeTaskAt,
    setTaskChecked,
    taskRowText,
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

interface TaskGroupRow {
    index: number;
    text: string;
    checked: boolean;
}

interface TaskDocumentGroup {
    doc: DocumentDto;
    openCount: number;
    totalCount: number;
    completedCount: number;
    tasks: TaskGroupRow[];
}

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
    const [overview, setOverview] = useState<DocumentTasksOverviewDto | null>(
        null,
    );
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [filter, setFilter] = useState<"open" | "all">("open");
    const [draftText, setDraftText] = useState("");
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
    const pendingTogglesRef = useRef<Map<string, Map<number, boolean>>>(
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
        let nextBody = doc.body;
        for (const [taskIndex, checked] of pending.entries()) {
            const patched = setTaskChecked(nextBody, taskIndex, checked);
            if (patched !== null) nextBody = patched;
        }
        return nextBody === doc.body ? doc : { ...doc, body: nextBody };
    }, []);

    const refresh = useCallback(() => {
        setReloadTick((value) => value + 1);
    }, []);

    useEffect(() => eventSubscriptions?.subscribeAll(refresh), [
        eventSubscriptions,
        refresh,
    ]);
    useEffect(() => refresh(), [revision, refresh]);

    useEffect(() => {
        const controller = new AbortController();
        setError(null);
        if (!overview) setLoading(true);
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
                const inbox = data.inbox ? reconcile(data.inbox) : null;
                const items = (data.items ?? [])
                    .filter((item) =>
                        item.kind !== "inbox" && item.id !== data.inbox?.id
                    )
                    .map(reconcile);
                setOverview({ inbox, items });
                setLoading(false);
            })
            .catch((cause: unknown) => {
                if (
                    controller.signal.aborted ||
                    (cause instanceof DOMException &&
                        cause.name === "AbortError")
                ) return;
                setError(getErrorMessage(cause, "加载待办失败"));
                setLoading(false);
            });
        return () => controller.abort();
    }, [reloadTick, applyPendingToDoc]);

    const applyDocumentUpdate = useCallback((updated: DocumentDto) => {
        const existing = confirmedDocsRef.current.get(updated.id);
        const canonical = !existing || updated.version >= existing.version
            ? updated
            : existing;
        confirmedDocsRef.current.set(updated.id, canonical);
        const displayDoc = applyPendingToDoc(canonical);
        setOverview((cur) => {
            if (!cur) return cur;
            const isInbox = canonical.kind === "inbox" ||
                cur.inbox?.id === canonical.id;
            if (isInbox) {
                return {
                    ...cur,
                    inbox: displayDoc,
                    items: cur.items.filter((item) => item.id !== canonical.id),
                };
            }
            const exists = cur.items.some((item) => item.id === canonical.id);
            const nextItems = exists
                ? cur.items.map((item) =>
                    item.id === canonical.id ? displayDoc : item
                )
                : [...cur.items, displayDoc];
            return { ...cur, items: nextItems };
        });
        onDocumentUpdated?.(canonical);
        onChanged?.();
    }, [applyPendingToDoc, onDocumentUpdated, onChanged]);

    const groups = useMemo<TaskDocumentGroup[]>(() => {
        if (!overview) return [];
        const docs: DocumentDto[] = [];
        const seen = new Set<string>();
        if (overview.inbox) {
            docs.push(overview.inbox);
            seen.add(overview.inbox.id);
        }
        for (const item of overview.items) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            docs.push(item);
        }
        return docs
            .map((doc) => {
                const all = listTasks(doc.body);
                const openCount = all.filter((task) => !task.checked).length;
                const completedCount = all.length - openCount;
                const tasks = filter === "open"
                    ? all.filter((task) => !task.checked)
                    : all;
                return {
                    doc,
                    openCount,
                    totalCount: all.length,
                    completedCount,
                    tasks,
                };
            })
            .filter((group) => group.tasks.length > 0);
    }, [overview, filter]);

    const totals = useMemo(() => {
        if (!overview) return { open: 0, total: 0, inboxCompleted: 0 };
        const docs: DocumentDto[] = [];
        const seen = new Set<string>();
        if (overview.inbox) {
            docs.push(overview.inbox);
            seen.add(overview.inbox.id);
        }
        for (const item of overview.items) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            docs.push(item);
        }
        let open = 0;
        let total = 0;
        for (const doc of docs) {
            const all = listTasks(doc.body);
            total += all.length;
            open += all.filter((task) => !task.checked).length;
        }
        const inboxCompleted = overview.inbox
            ? listTasks(overview.inbox.body).filter((task) => task.checked)
                .length
            : 0;
        return { open, total, inboxCompleted };
    }, [overview]);

    const handleQuickAdd = async (event: FormEvent) => {
        event.preventDefault();
        const text = draftText.trim();
        if (!text || submitting) return;
        if (!overview) return;
        const inboxId = overview.inbox?.id ?? "__inbox__";
        setSubmitting(true);
        setActionError(null);
        try {
            const result = await runDocumentWrite(userId, inboxId, () =>
                api<QuickAddTaskResultDto>(
                    "/api/documents/tasks/quick-add",
                    json("POST", { text }),
                ),
            );
            setDraftText((value) => (value === draftText ? "" : value));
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
        task: TaskGroupRow,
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
        docPending.set(task.index, checked);
        const optimisticDoc = applyPendingToDoc(
            confirmedDocsRef.current.get(doc.id)!,
        );

        setActionError(null);
        setTogglingKeys((cur) => new Set(cur).add(key));
        setOverview((cur) => {
            if (!cur) return cur;
            if (cur.inbox?.id === doc.id || optimisticDoc.kind === "inbox") {
                return { ...cur, inbox: optimisticDoc };
            }
            return {
                ...cur,
                items: cur.items.map((item) =>
                    item.id === doc.id ? optimisticDoc : item
                ),
            };
        });

        const prev = toggleQueueRef.current.get(doc.id) ?? Promise.resolve();
        const run = async () => {
            try {
                const pendingNow = pendingTogglesRef.current.get(doc.id);
                if (pendingNow?.get(task.index) !== checked) return;
                const latest = confirmedDocsRef.current.get(doc.id) ?? doc;
                const nextBody = setTaskChecked(
                    latest.body,
                    task.index,
                    checked,
                );
                if (nextBody === null) {
                    pendingNow.delete(task.index);
                    if (pendingNow.size === 0) {
                        pendingTogglesRef.current.delete(doc.id);
                    }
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
                if (afterPending?.get(task.index) === checked) {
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
                setOverview((cur) => {
                    if (!cur) return cur;
                    if (cur.inbox?.id === doc.id || fallback.kind === "inbox") {
                        return { ...cur, inbox: fallback };
                    }
                    return {
                        ...cur,
                        items: cur.items.map((item) =>
                            item.id === doc.id ? fallback : item
                        ),
                    };
                });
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

    const handleDeleteTask = (doc: DocumentDto, task: TaskGroupRow) => {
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
        setOverview((cur) => {
            if (!cur) return cur;
            if (cur.inbox?.id === doc.id || optimisticDoc.kind === "inbox") {
                return { ...cur, inbox: optimisticDoc };
            }
            return {
                ...cur,
                items: cur.items.map((item) =>
                    item.id === doc.id ? optimisticDoc : item
                ),
            };
        });

        const prev = toggleQueueRef.current.get(doc.id) ?? Promise.resolve();
        const run = async () => {
            const revertOptimistic = (latest: DocumentDto) => {
                const fallback = applyPendingToDoc(latest);
                setOverview((cur) => {
                    if (!cur) return cur;
                    if (cur.inbox?.id === doc.id || fallback.kind === "inbox") {
                        return { ...cur, inbox: fallback };
                    }
                    return {
                        ...cur,
                        items: cur.items.map((item) =>
                            item.id === doc.id ? fallback : item
                        ),
                    };
                });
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
                pendingTogglesRef.current.delete(target.docId);
                applyDocumentUpdate(updated);
            } catch (cause) {
                setActionError(getErrorMessage(cause, "撤销删除失败"));
                refresh();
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
        const inbox = overview?.inbox;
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
                    value={draftText}
                    onChange={(event) => setDraftText(event.target.value)}
                    placeholder="添加待办…"
                    aria-label="添加待办"
                    enterKeyHint="done"
                    disabled={submitting}
                    maxLength={500}
                />
                {draftText.trim().length > 0 && (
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
                                                    onOpenDocument(
                                                        group.doc.id,
                                                    )}
                                                aria-label={`打开文档：${group.doc.displayTitle}`}
                                            >
                                                {group.doc.displayTitle}
                                            </button>
                                            <span className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums opacity-75">
                                                {group.openCount}
                                            </span>
                                        </div>
                                    )}
                                    <ul className="m-0 flex list-none flex-col p-0">
                                        {group.tasks.map((task) => {
                                            const key = `${group.doc.id}:${task.index}`;
                                            const busy = togglingKeys.has(key);
                                            return (
                                                <li
                                                    key={key}
                                                    className="documents-tasks-row flex min-w-0 items-start gap-[var(--space-2-5)] py-[var(--space-2)]"
                                                    data-checked={task.checked
                                                        ? "true"
                                                        : undefined}
                                                >
                                                    <span className="inline-flex shrink-0 items-center justify-center min-h-[var(--font-body-line-height)]">
                                                        <Checkbox
                                                            checked={task
                                                                .checked}
                                                            disabled={busy ||
                                                                deletingDocIds
                                                                    .has(
                                                                        group
                                                                            .doc
                                                                            .id,
                                                                    )}
                                                            aria-label={task
                                                                .text}
                                                            onCheckedChange={(
                                                                next,
                                                            ) =>
                                                                void handleToggleTask(
                                                                    group.doc,
                                                                    task,
                                                                    Boolean(
                                                                        next,
                                                                    ),
                                                                )}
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
                                                        disabled={busy ||
                                                            deletingDocIds.has(
                                                                group.doc.id,
                                                            )}
                                                        onClick={() =>
                                                            handleDeleteTask(
                                                                group.doc,
                                                                task,
                                                            )}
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
                                        })}
                                    </ul>
                                </section>
                            );
                        })}
                    </div>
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
