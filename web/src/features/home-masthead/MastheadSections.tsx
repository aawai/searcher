import {
    closestCenter,
    DndContext,
    type DragEndEvent,
    MouseSensor,
    TouchSensor,
    useSensor,
    useSensors,
} from "@dnd-kit/core";
import {
    arrayMove,
    SortableContext,
    useSortable,
    verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
    ArrowDown,
    ArrowUp,
    Check,
    ChevronDown,
    ChevronUp,
    Copy,
    ExternalLink,
    MoreHorizontal,
    PinOff,
    Plus,
    Trash2,
} from "lucide-react";
import {
    type KeyboardEvent as ReactKeyboardEvent,
    type MouseEvent as ReactMouseEvent,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import type { DocumentDto } from "@shared/documents.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import { HighlightedCode } from "../../components/searcher/HighlightedCode.tsx";
import { pointerDragAccessibility } from "../../components/searcher/drag-accessibility.ts";
import { getSortableTransition } from "../../components/searcher/drag-motion.ts";
import { Button } from "../../components/ui/button.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { focusContainer } from "../../components/ui/focus-recovery.ts";
import { emitBotanicalResonance } from "../../components/wallpaper/botanical-resonance.ts";
import type { HomeNoteItem } from "../home-layouts/home-notes.ts";
import { formatRelativeNoteTime } from "./masthead-layout.ts";
import {
    aggregateMastheadTasks,
    groupMastheadTasks,
    type MastheadEntrySummary,
    type MastheadTaskRow,
    partitionMastheadTasks,
    summarizeMastheadEntry,
} from "./masthead-notes.ts";
import {
    applyOptimisticQuickTodos,
    normalizeQuickTodoText,
    type OptimisticQuickTodoEntry,
    pruneReconciledQuickTodos,
} from "./masthead-quick-todo.ts";

import {
    isDocumentReadOnly,
    READ_ONLY_MESSAGE,
} from "../documents/document-readonly.ts";

const INTERACTIVE_SELECTOR =
    "a, button, input, label, [role='menuitem'], [data-slot='dropdown-menu-trigger']";

export type QuickAddTaskResult =
    | { ok: true; document?: DocumentDto }
    | { ok: false; conflict?: boolean; message: string };

export interface MastheadSectionsProps {
    userId?: string | null;
    notes: readonly HomeNoteItem[];
    inboxNote?: HomeNoteItem | null;
    taskSources?: readonly HomeNoteItem[];
    defaultTodoTarget?: "inbox" | "first-note";
    now: Date;
    onOpenNote: (note: HomeNoteItem, origin?: HTMLElement | null) => void;
    onToggleTask: (note: HomeNoteItem, index: number, checked: boolean) => void;
    onQuickAddTask?: (
        targetNoteId: string,
        text: string,
    ) => Promise<QuickAddTaskResult>;
    onUnpin: (note: HomeNoteItem) => void;
    onDelete: (note: HomeNoteItem) => Promise<void>;
    onReorder: (ids: string[]) => Promise<void>;
    onOpenTaskCountChange?: (openCount: number) => void;
    onTasksCleared?: () => void;
}

const SYNTHETIC_INBOX_ID = "__inbox__";
const TASKS_CLEARED_NOTICE_MS = 2800;

function makeSyntheticInbox(now: Date): HomeNoteItem {
    const ts = now.getTime();
    return {
        id: SYNTHETIC_INBOX_ID,
        title: "待办",
        displayTitle: "待办",
        snippet: "",
        kind: "inbox",
        openTaskCount: 0,
        totalTaskCount: 0,
        primaryCommand: null,
        primaryCommandLang: null,
        notebookId: null,
        isFavorite: false,
        isHomeFixed: false,
        positionRevision: 1,
        homeSortOrder: -1,
        createdAt: ts,
        updatedAt: ts,
        body: "",
        version: 0,
    };
}

export function MastheadSections({
    userId,
    notes,
    inboxNote = null,
    taskSources,
    defaultTodoTarget = "first-note",
    now,
    onOpenNote,
    onToggleTask,
    onQuickAddTask,
    onUnpin,
    onDelete,
    onReorder,
    onOpenTaskCountChange,
    onTasksCleared,
}: MastheadSectionsProps) {
    const [copyTick, setCopyTick] = useState(0);
    const [copiedNoteId, setCopiedNoteId] = useState<string | null>(null);
    const [tasksClearedPulse, setTasksClearedPulse] = useState(false);
    const clearedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [justCompletedKeys, setJustCompletedKeys] = useState<Set<string>>(
        () => new Set(),
    );
    const [completedExpanded, setCompletedExpanded] = useState(false);
    const [todoSweepKey, setTodoSweepKey] = useState(0);
    const todoSweepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [quickTodoText, setQuickTodoText] = useState("");
    const [rejectedTodos, setRejectedTodos] = useState<string[]>([]);
    const [todoInputFocused, setTodoInputFocused] = useState(false);
    const [todoTargetMenuOpen, setTodoTargetMenuOpen] = useState(false);
    const [selectedTodoTargetId, setSelectedTodoTargetId] = useState<
        string | null
    >(null);
    const todoInputRef = useRef<HTMLInputElement>(null);
    const [quickTodoError, setQuickTodoError] = useState<
        { message: string; conflict?: boolean } | null
    >(null);
    const [optimisticTodos, setOptimisticTodos] = useState<
        OptimisticQuickTodoEntry[]
    >([]);
    const quickTodoSeqRef = useRef(0);
    const rawSources = taskSources ?? notes;
    const sourcesRef = useCommittedRef(rawSources);
    const mountedRef = useRef(true);
    useLayoutEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (clearedTimerRef.current !== null) {
                globalThis.clearTimeout(clearedTimerRef.current);
                clearedTimerRef.current = null;
            }
            if (todoSweepTimerRef.current !== null) {
                globalThis.clearTimeout(todoSweepTimerRef.current);
                todoSweepTimerRef.current = null;
            }
        };
    }, []);
    useEffect(() => {
        setOptimisticTodos((prev) => pruneReconciledQuickTodos(rawSources, prev));
    }, [rawSources]);

    const normalizedOptimisticTodos = useMemo(
        () =>
            inboxNote
                ? optimisticTodos.map((entry) =>
                    entry.noteId === SYNTHETIC_INBOX_ID
                        ? { ...entry, noteId: inboxNote.id }
                        : entry
                )
                : optimisticTodos,
        [inboxNote, optimisticTodos],
    );
    const hasSyntheticPending = !inboxNote &&
        normalizedOptimisticTodos.some(
            (entry) => entry.noteId === SYNTHETIC_INBOX_ID,
        );
    const optimisticInputSources = useMemo(
        () =>
            hasSyntheticPending
                ? [makeSyntheticInbox(now), ...rawSources]
                : rawSources,
        [hasSyntheticPending, now, rawSources],
    );
    const { notes: effectiveSources, pendingCountsByNoteId } = useMemo(
        () =>
            applyOptimisticQuickTodos(
                optimisticInputSources,
                normalizedOptimisticTodos,
            ),
        [optimisticInputSources, normalizedOptimisticTodos],
    );
    const useInboxByDefault = defaultTodoTarget === "inbox";
    const resolvedPinnedTarget = selectedTodoTargetId
        ? notes.find((n) => n.id === selectedTodoTargetId) ?? null
        : null;
    const targetTodoNote = useInboxByDefault
        ? (resolvedPinnedTarget ?? inboxNote ?? null)
        : (resolvedPinnedTarget ?? effectiveSources[0] ?? null);
    const targetTodoLabel = useInboxByDefault
        ? (resolvedPinnedTarget?.displayTitle ?? "待办")
        : (targetTodoNote?.displayTitle ?? "待办");

    const handleQuickTodoSubmit = async () => {
        if (!onQuickAddTask) return;
        if (!useInboxByDefault && !targetTodoNote) return;
        const clean = normalizeQuickTodoText(quickTodoText);
        if (!clean) return;
        if (
            userId &&
            targetTodoNote &&
            isDocumentReadOnly(userId, targetTodoNote.id)
        ) {
            setQuickTodoError({ message: READ_ONLY_MESSAGE });
            return;
        }
        const entryId = `quick-todo-${++quickTodoSeqRef.current}`;
        const optimisticNoteId = useInboxByDefault && !resolvedPinnedTarget
            ? (inboxNote?.id ?? SYNTHETIC_INBOX_ID)
            : targetTodoNote!.id;
        const entry: OptimisticQuickTodoEntry = {
            id: entryId,
            noteId: optimisticNoteId,
            text: clean,
            baseVersion: targetTodoNote?.version ?? 0,
            baseBody: targetTodoNote?.body ?? "",
            status: "pending",
        };
        setQuickTodoText("");
        setQuickTodoError(null);
        setOptimisticTodos((prev) => [...prev, entry]);
        if (todoSweepTimerRef.current !== null) {
            globalThis.clearTimeout(todoSweepTimerRef.current);
        }
        setTodoSweepKey((prev) => prev + 1);
        todoSweepTimerRef.current = globalThis.setTimeout(() => {
            todoSweepTimerRef.current = null;
            if (mountedRef.current) setTodoSweepKey(0);
        }, 380);

        const apiTargetId = useInboxByDefault && !resolvedPinnedTarget
            ? ""
            : targetTodoNote!.id;
        let result: QuickAddTaskResult;
        try {
            result = await onQuickAddTask(apiTargetId, clean);
        } catch (cause: unknown) {
            result = {
                ok: false,
                message: cause instanceof Error
                    ? cause.message
                    : "添加待办失败",
            };
        }
        if (!mountedRef.current) return;
        if (result.ok) {
            if (optimisticNoteId === SYNTHETIC_INBOX_ID && !result.document) {
                setOptimisticTodos((prev) =>
                    prev.filter((item) => item.id !== entryId)
                );
            } else {
                const settledDoc = result.document;
                const sources = sourcesRef.current;
                setOptimisticTodos((prev) =>
                    pruneReconciledQuickTodos(
                        sources,
                        prev.map((item) =>
                            item.id === entryId
                                ? {
                                    ...item,
                                    noteId: settledDoc?.id ?? item.noteId,
                                    status: "settled",
                                    savedDocument: settledDoc,
                                }
                                : item
                        ),
                    )
                );
            }
        } else {
            setOptimisticTodos((prev) =>
                prev.filter((item) => item.id !== entryId)
            );
            if (todoInputRef.current?.value.trim()) {
                setRejectedTodos((items) => [...items, quickTodoText]);
            } else {
                setQuickTodoText(quickTodoText);
            }
            setQuickTodoError({
                message: result.message,
                conflict: result.conflict,
            });
        }
    };

    useEffect(() => {
        if (copyTick === 0) return;
        const timer = globalThis.setTimeout(() => {
            setCopyTick(0);
            setCopiedNoteId(null);
        }, 2200);
        return () => globalThis.clearTimeout(timer);
    }, [copyTick]);

    // Derive summaries first so the task list can reuse the same Markdown parse.
    const summaries = useMemo(
        () =>
            new Map<string, MastheadEntrySummary>(
                notes.map((note) => [
                    note.id,
                    summarizeMastheadEntry(note),
                ]),
            ),
        [notes],
    );

    const tasksModel = useMemo(
        () => aggregateMastheadTasks(effectiveSources),
        [effectiveSources],
    );

    const pendingTaskKeys = useMemo(() => {
        const keys = new Set<string>();
        if (pendingCountsByNoteId.size === 0) return keys;
        const totalsByNote = new Map<string, number>();
        for (const item of tasksModel.items) {
            totalsByNote.set(
                item.noteId,
                (totalsByNote.get(item.noteId) ?? 0) + 1,
            );
        }
        for (const item of tasksModel.items) {
            const pendingCount = pendingCountsByNoteId.get(item.noteId) ?? 0;
            const total = totalsByNote.get(item.noteId) ?? 0;
            if (pendingCount > 0 && item.index >= total - pendingCount) {
                keys.add(item.key);
            }
        }
        return keys;
    }, [tasksModel.items, pendingCountsByNoteId]);

    const prevOpenCountRef = useRef(tasksModel.open);
    useEffect(() => {
        onOpenTaskCountChange?.(tasksModel.open);
        const increased = tasksModel.open > prevOpenCountRef.current;
        prevOpenCountRef.current = tasksModel.open;
        if (increased && tasksClearedPulse) {
            if (clearedTimerRef.current !== null) {
                globalThis.clearTimeout(clearedTimerRef.current);
                clearedTimerRef.current = null;
            }
            setTasksClearedPulse(false);
        }
    }, [onOpenTaskCountChange, tasksModel.open, tasksClearedPulse]);

    const triggerTasksClearedPulse = () => {
        if (clearedTimerRef.current !== null) {
            globalThis.clearTimeout(clearedTimerRef.current);
        }
        setTasksClearedPulse(true);
        onTasksCleared?.();
        clearedTimerRef.current = globalThis.setTimeout(() => {
            clearedTimerRef.current = null;
            if (mountedRef.current) setTasksClearedPulse(false);
        }, TASKS_CLEARED_NOTICE_MS);
    };

    const sensors = useSensors(
        useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
        useSensor(TouchSensor, {
            activationConstraint: { delay: 250, tolerance: 8 },
        }),
    );

    const handleCopyCode = async (noteId: string, code: string) => {
        try {
            await navigator.clipboard?.writeText(code);
            setCopiedNoteId(noteId);
            setCopyTick((n) => n + 1);
        } catch {
            // Ignore clipboard permission denial quietly.
        }
    };

    const noteIds = useMemo(() => notes.map((note) => note.id), [notes]);

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        if (!over || active.id === over.id) return;
        const oldIndex = noteIds.indexOf(String(active.id));
        const newIndex = noteIds.indexOf(String(over.id));
        if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;
        void onReorder(arrayMove(noteIds, oldIndex, newIndex));
    };

    const handleMoveByOffset = (index: number, delta: -1 | 1) => {
        const target = index + delta;
        if (target < 0 || target >= noteIds.length) return;
        void onReorder(arrayMove(noteIds, index, target));
    };

    const { activeItems, completedItems } = useMemo(
        () => partitionMastheadTasks(tasksModel.items, justCompletedKeys),
        [tasksModel.items, justCompletedKeys],
    );
    const activeGroups = useMemo(
        () => groupMastheadTasks(activeItems),
        [activeItems],
    );
    const completedGroups = useMemo(
        () => groupMastheadTasks(completedItems),
        [completedItems],
    );
    const distinctTaskNoteCount = useMemo(
        () => new Set(tasksModel.items.map((task) => task.noteId)).size,
        [tasksModel.items],
    );
    const showGroupHeaders = distinctTaskNoteCount > 1;

    const renderTaskRow = (task: MastheadTaskRow) => {
        const isOptimistic = pendingTaskKeys.has(task.key);
        return (
            <li
                key={task.key}
                className="home-masthead__task flex items-center gap-[var(--space-3)] py-[var(--space-half)]"
                data-note-id={task.noteId}
                data-task-index={task.index}
                data-checked={task.checked ? "true" : undefined}
                data-optimistic={isOptimistic ? "true" : undefined}
            >
                <span className="home-masthead__task-check-hit inline-flex items-center justify-center shrink-0 min-h-[var(--font-body-line-height)]">
                    <Checkbox
                        checked={task.checked}
                        disabled={isOptimistic}
                        aria-label={task.text}
                        onCheckedChange={(nextChecked) => {
                            if (
                                userId &&
                                isDocumentReadOnly(userId, task.noteId)
                            ) {
                                setQuickTodoError({
                                    message: READ_ONLY_MESSAGE,
                                });
                                return;
                            }
                            const checked = Boolean(nextChecked);
                            if (!task.checked && checked) {
                                setJustCompletedKeys((prev) => {
                                    const next = new Set(prev);
                                    next.add(task.key);
                                    return next;
                                });
                                const clearingLast = tasksModel.open === 1;
                                emitBotanicalResonance(
                                    clearingLast
                                        ? "tasks-cleared"
                                        : "task-completed",
                                );
                                if (clearingLast) {
                                    triggerTasksClearedPulse();
                                }
                            } else if (task.checked && !checked) {
                                setJustCompletedKeys((prev) => {
                                    if (!prev.has(task.key)) return prev;
                                    const next = new Set(prev);
                                    next.delete(task.key);
                                    return next;
                                });
                            }
                            onToggleTask(task.note, task.index, checked);
                        }}
                    />
                </span>
                <span className="home-masthead__task-text min-w-0 flex-1 truncate">
                    <span className="home-masthead__task-label relative inline-block max-w-full overflow-hidden text-ellipsis align-bottom">
                        {task.text}
                    </span>
                </span>
                <span className="home-masthead__task-source sr-only">
                    {task.note.kind === "inbox" ? "待办" : task.noteTitle}
                </span>
            </li>
        );
    };

    const renderTaskGroups = (
        groups: ReturnType<typeof groupMastheadTasks>,
    ) => (
        <ul
            className="home-masthead__tasks m-0 mt-[var(--space-2)] p-0 list-none"
            data-masthead-tasks=""
            aria-label="待办"
        >
            {groups.map((group) => (
                <li
                    key={group.noteId}
                    className="home-masthead__task-group list-none"
                    data-task-group-note={group.noteId}
                >
                    {showGroupHeaders && group.note.kind !== "inbox" && (
                        <button
                            type="button"
                            className="home-masthead__task-group-head ui-focus-ring"
                            onClick={(event) =>
                                onOpenNote(group.note, event.currentTarget)}
                        >
                            {group.noteTitle}
                        </button>
                    )}
                    <ul className="m-0 p-0 list-none">
                        {group.items.map(renderTaskRow)}
                    </ul>
                </li>
            ))}
        </ul>
    );

    const tasksSection = (tasksModel.total > 0 ||
        (Boolean(onQuickAddTask) && (useInboxByDefault || notes.length > 0))) && (
        <section className="home-masthead__section mt-[var(--space-6)]" aria-label="待办">
            <div className="home-masthead__section-head flex items-center gap-[var(--space-2)] font-semibold tracking-[0.16em] text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                <span className="home-masthead__section-title">待办</span>
                {tasksModel.total > 0 && (
                    <span
                        className="home-masthead__section-count tracking-normal text-[var(--muted)] font-medium tabular-nums"
                        data-cleared-pulse={tasksClearedPulse
                            ? "true"
                            : undefined}
                        role={tasksClearedPulse ? "status" : undefined}
                        aria-live={tasksClearedPulse ? "polite" : undefined}
                    >
                        <span
                            key={tasksClearedPulse ? "cleared" : "ratio"}
                            className="home-masthead__section-count-value inline-block"
                        >
                            {tasksClearedPulse
                                ? `今日已清零 · ${tasksModel.done} / ${tasksModel.total}`
                                : `${tasksModel.done} / ${tasksModel.total}`}
                        </span>
                    </span>
                )}
            </div>
            {activeItems.length > 0 && renderTaskGroups(activeGroups)}
            {completedItems.length > 0 && (
                <div className="home-masthead__completed mt-[var(--space-1)]">
                    <button
                        type="button"
                        className="home-masthead__completed-toggle ui-focus-ring"
                        data-masthead-action="toggle-completed"
                        aria-expanded={completedExpanded}
                        onClick={() =>
                            setCompletedExpanded((prev) => !prev)}
                    >
                        <span>已完成 {completedItems.length} 项</span>
                        {completedExpanded
                            ? (
                                <ChromeIcon
                                    name="chevron-up"
                                    fallback={ChevronUp}
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                            )
                            : (
                                <ChromeIcon
                                    name="chevron-down"
                                    fallback={ChevronDown}
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                            )}
                    </button>
                    {completedExpanded && (
                        <div
                            className="home-masthead__completed-list"
                            data-masthead-completed=""
                        >
                            {completedGroups.map((group) => (
                                <div
                                    key={group.noteId}
                                    className="home-masthead__task-group"
                                    data-task-group-note={group.noteId}
                                >
                                    {showGroupHeaders &&
                                        group.note.kind !== "inbox" && (
                                        <button
                                            type="button"
                                            className="home-masthead__task-group-head ui-focus-ring"
                                            onClick={(event) =>
                                                onOpenNote(
                                                    group.note,
                                                    event.currentTarget,
                                                )}
                                        >
                                            {group.noteTitle}
                                        </button>
                                    )}
                                    <ul className="m-0 p-0 list-none">
                                        {group.items.map(renderTaskRow)}
                                    </ul>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
            {onQuickAddTask && (useInboxByDefault || targetTodoNote) && (
                <form
                    className="home-masthead__quick-todo relative flex items-center gap-[var(--space-2)] mt-[var(--space-2)] pb-[var(--space-1)]"
                    data-active={todoInputFocused || todoTargetMenuOpen ||
                            quickTodoText.length > 0 ||
                            resolvedPinnedTarget !== null
                        ? "true"
                        : undefined}
                    onSubmit={(event) => {
                        event.preventDefault();
                        void handleQuickTodoSubmit();
                    }}
                    onFocusCapture={() => setTodoInputFocused(true)}
                    onBlurCapture={(event) => {
                        if (
                            !event.currentTarget.contains(
                                event.relatedTarget as Node | null,
                            )
                        ) {
                            setTodoInputFocused(false);
                        }
                    }}
                >
                    <ChromeIcon
                        name="plus"
                        fallback={Plus}
                        size="1em"
                        className="icon-sm home-masthead__quick-todo-icon shrink-0 text-[var(--muted)] opacity-[0.72]"
                        aria-hidden="true"
                    />
                    <input
                        ref={todoInputRef}
                        type="text"
                        enterKeyHint="done"
                        className="home-masthead__quick-todo-input flex-1 min-w-0 p-0 border-0 bg-transparent text-[var(--foreground)] font-[inherit] outline-none"
                        value={quickTodoText}
                        placeholder="添加待办…"
                        aria-label="快速添加待办"
                        onChange={(event) => {
                            setQuickTodoText(event.target.value);
                            if (quickTodoError) {
                                setQuickTodoError(null);
                            }
                        }}
                        onKeyDown={(event) => {
                            if (
                                event.nativeEvent.isComposing ||
                                event.keyCode === 229
                            ) {
                                return;
                            }
                            if (event.key === "Enter") {
                                event.preventDefault();
                                void handleQuickTodoSubmit();
                            }
                        }}
                    />
                    {quickTodoText.trim().length > 0 && (
                        <Button
                            type="submit"
                            variant="ghost"
                            size="sm"
                            className="home-masthead__quick-todo-submit shrink-0"
                            data-masthead-action="submit-todo"
                        >
                            添加
                        </Button>
                    )}
                    {useInboxByDefault && notes.length > 0 && (
                        <DropdownMenu
                            open={todoTargetMenuOpen}
                            onOpenChange={setTodoTargetMenuOpen}
                        >
                            <DropdownMenuTrigger
                                type="button"
                                className="home-masthead__todo-target ui-focus-ring"
                                data-masthead-todo-target=""
                                data-non-default={resolvedPinnedTarget
                                    ? "true"
                                    : undefined}
                                aria-label={`目标文档：${targetTodoLabel}`}
                            >
                                <span className="truncate max-w-[76px]">
                                    {targetTodoLabel}
                                </span>
                                <ChromeIcon
                                    name="chevron-down"
                                    fallback={ChevronDown}
                                    size="1em"
                                    className="icon-sm shrink-0 opacity-70"
                                    aria-hidden="true"
                                />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent
                                sideOffset={6}
                                align="end"
                                finalFocus={todoInputRef}
                                onKeyDown={(event) => {
                                    if (event.key === "Escape") {
                                        event.stopPropagation();
                                    }
                                }}
                            >
                                <DropdownMenuRadioGroup
                                    value={resolvedPinnedTarget?.id ??
                                        SYNTHETIC_INBOX_ID}
                                    onValueChange={(value) => {
                                        setSelectedTodoTargetId(
                                            value === SYNTHETIC_INBOX_ID
                                                ? null
                                                : value,
                                        );
                                    }}
                                >
                                    <DropdownMenuRadioItem
                                        value={SYNTHETIC_INBOX_ID}
                                        closeOnClick
                                    >
                                        <span>待办</span>
                                    </DropdownMenuRadioItem>
                                    <DropdownMenuSeparator />
                                    {notes.map((note) => (
                                        <DropdownMenuRadioItem
                                            key={note.id}
                                            value={note.id}
                                            closeOnClick
                                        >
                                            <span className="truncate max-w-[180px]">
                                                {note.displayTitle}
                                            </span>
                                        </DropdownMenuRadioItem>
                                    ))}
                                </DropdownMenuRadioGroup>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    {todoSweepKey > 0 && (
                        <span
                            key={todoSweepKey}
                            className="home-masthead__quick-todo-sweep"
                            aria-hidden="true"
                            onAnimationEnd={() => {
                                if (todoSweepTimerRef.current !== null) {
                                    globalThis.clearTimeout(
                                        todoSweepTimerRef.current,
                                    );
                                    todoSweepTimerRef.current = null;
                                }
                                setTodoSweepKey(0);
                            }}
                        />
                    )}
                </form>
            )}
            {rejectedTodos.map((text, index) => (
                <div key={index} className="flex min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 break-words">
                        未添加：{text}
                    </span>
                    <Button
                        variant="ghost"
                        size="sm"
                        disabled={!!quickTodoText.trim()}
                        onClick={() => {
                            setQuickTodoText(text);
                            setRejectedTodos((items) =>
                                items.filter((_, i) => i !== index),
                            );
                            todoInputRef.current?.focus();
                        }}
                    >
                        放回输入框
                    </Button>
                </div>
            ))}
            {quickTodoError && (
                <div className="home-masthead__quick-todo-error flex items-center gap-[var(--space-2)] mt-[var(--space-1)] text-[var(--danger)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]" role="alert">
                    <span>{quickTodoError.message}</span>
                    {quickTodoError.conflict && targetTodoNote && (
                        <Button
                            type="button"
                            variant="link"
                            size="sm"
                            className="home-masthead__quick-todo-open"
                            onClick={(event) =>
                                onOpenNote(targetTodoNote, event.currentTarget)}
                        >
                            打开文档
                        </Button>
                    )}
                </div>
            )}
        </section>
    );

    const notesSection = notes.length > 0 && (
        <section
            className="home-masthead__section mt-[var(--space-6)]"
            aria-label="固定文档"
            {...focusContainer}
        >
            <div className="home-masthead__section-head flex items-center gap-[var(--space-2)] font-semibold tracking-[0.16em] text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                <span className="home-masthead__section-title">固定文档</span>
            </div>
            <DndContext
                accessibility={pointerDragAccessibility}
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEnd}
            >
                <SortableContext
                    items={noteIds}
                    strategy={verticalListSortingStrategy}
                >
                    <ol
                        className="home-masthead__entries m-0 mt-[var(--space-1)] p-0 list-none"
                        aria-label="固定文档"
                    >
                        {notes.map((note, index) => (
                            <SortableMastheadEntry
                                key={note.id}
                                note={note}
                                index={index}
                                now={now}
                                summary={summaries.get(note.id) ??
                                    { kind: "text", segments: [] }}
                                onOpen={(origin) => onOpenNote(note, origin)}
                                onMoveUp={index > 0
                                    ? () => handleMoveByOffset(index, -1)
                                    : undefined}
                                onMoveDown={index < notes.length - 1
                                    ? () => handleMoveByOffset(index, 1)
                                    : undefined}
                                onUnpin={() => onUnpin(note)}
                                onDelete={() => void onDelete(note)}
                                copied={copiedNoteId === note.id &&
                                    copyTick > 0}
                                onCopyCode={(code) =>
                                    handleCopyCode(note.id, code)}
                            />
                        ))}
                    </ol>
                </SortableContext>
            </DndContext>
        </section>
    );

    return (
        <>
            {tasksSection}
            {notesSection}
            <StatusBanner
                presentation="floating"
                open={copyTick > 0}
                className="home-masthead__copy-toast"
            >
                已复制
            </StatusBanner>
        </>
    );
}

function SortableMastheadEntry({
    note,
    index,
    now,
    summary,
    onOpen,
    onMoveUp,
    onMoveDown,
    onUnpin,
    onDelete,
    copied,
    onCopyCode,
}: {
    note: HomeNoteItem;
    index: number;
    now: Date;
    summary: MastheadEntrySummary;
    onOpen: (origin?: HTMLElement | null) => void;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
    onUnpin: () => void;
    onDelete: () => void;
    copied: boolean;
    onCopyCode: (code: string) => Promise<void>;
}) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id: note.id, transition: getSortableTransition() });

    const isUntitled = !note.title?.trim();
    const orderNumber = String(index + 1).padStart(2, "0");
    const relativeTime = formatRelativeNoteTime(note.updatedAt, now);

    const handleClick = (event: ReactMouseEvent<HTMLElement>) => {
        if (event.defaultPrevented) return;
        const target = event.target;
        if (
            !(target instanceof Element) ||
            !event.currentTarget.contains(target) ||
            target.closest(INTERACTIVE_SELECTOR)
        ) {
            return;
        }
        onOpen(event.currentTarget);
    };

    const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter") {
            event.preventDefault();
            onOpen(event.currentTarget);
            return;
        }
        if (event.key === " ") {
            event.preventDefault();
            return;
        }
        listeners?.onKeyDown?.(event);
    };

    const handleKeyUp = (event: ReactKeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === " ") {
            event.preventDefault();
            onOpen(event.currentTarget);
        }
    };

    const secondaryMenuActions = [
        {
            id: "move-up",
            label: "上移",
            icon: ArrowUp,
            action: onMoveUp,
            disabled: !onMoveUp,
        },
        {
            id: "move-down",
            label: "下移",
            icon: ArrowDown,
            action: onMoveDown,
            disabled: !onMoveDown,
        },
        { id: "unpin", label: "取消固定", icon: PinOff, action: onUnpin },
    ];
    const summaryContent = summary.kind === "tasks-only"
        ? summary.text
        : summary.kind === "text" && summary.segments.length > 0
        ? summary.segments.map((segment, i) =>
            segment.code ? <code key={i}>{segment.text}</code> : segment.text
        )
        : null;

    const codeBand = summary.kind === "code" && summary.text.length > 0 && (() => {
        const band = (
            <div className="home-masthead__code-band flex items-center gap-[var(--space-1-5)] mt-[6px] min-w-0">
                {summary.lang && (
                    <span className="home-masthead__code-lang shrink-0 font-mono" aria-hidden="true">
                        {summary.lang}
                    </span>
                )}
                <p className="home-masthead__entry-summary m-0 min-w-0 flex-1 truncate">
                    {summary.lang
                        ? (
                            <HighlightedCode
                                lang={summary.lang}
                                code={summary.text}
                            />
                        )
                        : <code>{summary.text}</code>}
                </p>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="home-masthead__copy-btn ui-focus-ring touch-target shrink-0"
                    data-copied={copied ? "true" : undefined}
                    aria-label={copied ? "已复制命令" : "复制命令"}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                        e.stopPropagation();
                        void onCopyCode(summary.code);
                    }}
                >
                    {copied
                        ? (
                            <ChromeIcon
                                name="check"
                                fallback={Check}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        )
                        : (
                            <ChromeIcon
                                name="copy"
                                fallback={Copy}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        )}
                </Button>
            </div>
        );
        const needsPreview = summary.code.includes("\n") ||
            summary.code.length > 34;
        if (!needsPreview) return band;
        return (
            <Tooltip>
                <TooltipTrigger render={band} />
                <TooltipContent
                    side="top"
                    align="start"
                    className="home-masthead__code-tooltip"
                >
                    <pre className="m-0 max-w-[320px] whitespace-pre-wrap break-all font-mono text-[length:var(--font-metadata-size)] leading-[1.45]">
                        {summary.code}
                    </pre>
                </TooltipContent>
            </Tooltip>
        );
    })();

    const entryMenu = (
        <DropdownMenu>
            <DropdownMenuTrigger
                className="home-masthead__entry-menu-btn ui-focus-ring inline-flex items-center justify-center p-0 border-0 rounded-[var(--control-radius)] bg-transparent text-[var(--muted)] cursor-pointer"
                data-masthead-action="menu"
                aria-label="更多操作"
            >
                <ChromeIcon
                    name="more-horizontal"
                    fallback={MoreHorizontal}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
            </DropdownMenuTrigger>
            <DropdownMenuContent
                sideOffset={6}
                onKeyDown={(event) => {
                    if (event.key === "Escape") event.stopPropagation();
                }}
            >
                <DropdownMenuItem
                    onClick={(e) => {
                        e?.stopPropagation();
                        onOpen();
                    }}
                >
                    <ChromeIcon
                        name="external-link"
                        fallback={ExternalLink}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                    <span>打开</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {secondaryMenuActions.map((
                    { id, label, icon: Icon, action, disabled },
                ) => (
                    <DropdownMenuItem
                        key={id}
                        data-masthead-action={id}
                        disabled={disabled}
                        onClick={(e) => {
                            e?.stopPropagation();
                            action?.();
                        }}
                    >
                        <Icon
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>{label}</span>
                    </DropdownMenuItem>
                ))}
                {note.kind !== "inbox" && (
                    <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                            variant="destructive"
                            data-masthead-action="trash"
                            onClick={(e) => {
                                e?.stopPropagation();
                                onDelete();
                            }}
                        >
                            <ChromeIcon
                                name="trash"
                                fallback={Trash2}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>移至回收站</span>
                        </DropdownMenuItem>
                    </>
                )}
            </DropdownMenuContent>
        </DropdownMenu>
    );

    return (
        <li
            ref={setNodeRef}
            className="home-masthead__entry-item"
            data-note-id={note.id}
            data-dragging={isDragging ? "true" : undefined}
            style={{
                transform: CSS.Transform.toString(transform),
                transition,
            }}
        >
            <article
                {...attributes}
                {...listeners}
                role="button"
                tabIndex={0}
                className="home-masthead__entry ui-focus-ring relative grid grid-cols-[30px_1fr] -mx-3 rounded-[var(--control-radius)] cursor-pointer"
                data-note-id={note.id}
                data-kind={summary.kind}
                data-untitled={isUntitled ? "true" : undefined}
                aria-label={note.displayTitle}
                onClick={handleClick}
                onKeyDown={handleKeyDown}
                onKeyUp={handleKeyUp}
            >
                <span className="home-masthead__entry-no pt-[var(--space-1)] text-[length:var(--font-metadata-size)] leading-5 font-medium tabular-nums" aria-hidden="true">
                    {orderNumber}
                </span>
                <div className="home-masthead__entry-body min-w-0">
                    <div className="home-masthead__entry-head relative pr-[var(--control-compact-height)]">
                        <h4 className="home-masthead__entry-title m-0 min-w-0 flex-1 grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-[var(--space-1)] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]">
                            {note.displayTitle}
                        </h4>
                        <div
                            className="home-masthead__entry-actions absolute end-0"
                            onPointerDown={(e) => e.stopPropagation()}
                        >
                            {entryMenu}
                        </div>
                    </div>

                    {codeBand}
                    {summaryContent && (
                        <p className="home-masthead__entry-summary m-0 mt-[5px] text-[length:var(--font-body-size)] leading-[1.56] line-clamp-2">
                            {summaryContent}
                        </p>
                    )}

                    <div className="home-masthead__entry-meta mt-1.5 flex items-center gap-[var(--space-3)] text-[var(--muted)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]">
                        {relativeTime && (
                            <time
                                className="home-masthead__entry-time"
                                dateTime={new Date(note.updatedAt)
                                    .toISOString()}
                            >
                                {relativeTime}
                            </time>
                        )}
                    </div>
                </div>
            </article>
        </li>
    );
}
