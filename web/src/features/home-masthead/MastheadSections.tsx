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
    useMemo,
    useRef,
    useState,
} from "react";
import type { DocumentDto } from "@shared/documents.ts";
import { StatusBanner } from "../../components/searcher/semantic.tsx";
import { pointerDragAccessibility } from "../../components/searcher/drag-accessibility.ts";
import { getSortableTransition } from "../../components/searcher/drag-motion.ts";
import { Button } from "../../components/ui/button.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { focusContainer } from "../../components/ui/focus-recovery.ts";
import { emitBotanicalResonance } from "../../components/wallpaper/botanical-resonance.ts";
import type { HomeNoteItem } from "../home-layouts/home-notes.ts";
import { formatRelativeNoteTime } from "./masthead-layout.ts";
import {
    aggregateMastheadTasks,
    type MastheadEntrySummary,
    summarizeMastheadEntry,
} from "./masthead-notes.ts";
import {
    applyOptimisticQuickTodos,
    normalizeQuickTodoText,
    type OptimisticQuickTodoEntry,
    pruneReconciledQuickTodos,
} from "./masthead-quick-todo.ts";

const INTERACTIVE_SELECTOR =
    "a, button, input, label, [role='menuitem'], [data-slot='dropdown-menu-trigger']";

export type QuickAddTaskResult =
    | { ok: true; document?: DocumentDto }
    | { ok: false; conflict?: boolean; message: string };

export interface MastheadSectionsProps {
    notes: readonly HomeNoteItem[];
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

const TASKS_CLEARED_NOTICE_MS = 2800;

export function MastheadSections({
    notes,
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
    const [tasksClearedPulse, setTasksClearedPulse] = useState(false);
    const clearedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [quickTodoText, setQuickTodoText] = useState("");
    const [quickTodoError, setQuickTodoError] = useState<
        { message: string; conflict?: boolean } | null
    >(null);
    const [optimisticTodos, setOptimisticTodos] = useState<
        OptimisticQuickTodoEntry[]
    >([]);
    const quickTodoSeqRef = useRef(0);
    const notesRef = useRef(notes);
    notesRef.current = notes;
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            if (clearedTimerRef.current !== null) {
                globalThis.clearTimeout(clearedTimerRef.current);
                clearedTimerRef.current = null;
            }
        };
    }, []);
    useEffect(() => {
        setOptimisticTodos((prev) => pruneReconciledQuickTodos(notes, prev));
    }, [notes]);

    const { notes: effectiveNotes, pendingCountsByNoteId } = useMemo(
        () => applyOptimisticQuickTodos(notes, optimisticTodos),
        [notes, optimisticTodos],
    );
    const targetTodoNote = effectiveNotes[0] ?? null;

    const handleQuickTodoSubmit = async () => {
        if (!onQuickAddTask || !targetTodoNote) return;
        const clean = normalizeQuickTodoText(quickTodoText);
        if (!clean) return;
        const entryId = `quick-todo-${++quickTodoSeqRef.current}`;
        const entry: OptimisticQuickTodoEntry = {
            id: entryId,
            noteId: targetTodoNote.id,
            text: clean,
            baseVersion: targetTodoNote.version,
            baseBody: targetTodoNote.body,
            status: "pending",
        };
        setQuickTodoText("");
        setQuickTodoError(null);
        setOptimisticTodos((prev) => [...prev, entry]);

        let result: QuickAddTaskResult;
        try {
            result = await onQuickAddTask(targetTodoNote.id, clean);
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
            setOptimisticTodos((prev) =>
                pruneReconciledQuickTodos(
                    notesRef.current,
                    prev.map((item) =>
                        item.id === entryId
                            ? {
                                ...item,
                                status: "settled",
                                savedDocument: result.document,
                            }
                            : item
                    ),
                )
            );
        } else {
            setOptimisticTodos((prev) =>
                prev.filter((item) => item.id !== entryId)
            );
            setQuickTodoText((current) => current.trim() ? current : clean);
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
        }, 2200);
        return () => globalThis.clearTimeout(timer);
    }, [copyTick]);

    const tasksModel = useMemo(
        () => aggregateMastheadTasks(effectiveNotes),
        [effectiveNotes],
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

    const summaries = useMemo(
        () =>
            new Map<string, MastheadEntrySummary>(
                effectiveNotes.map((note) => [
                    note.id,
                    summarizeMastheadEntry(note),
                ]),
            ),
        [effectiveNotes],
    );

    const sensors = useSensors(
        useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
        useSensor(TouchSensor, {
            activationConstraint: { delay: 250, tolerance: 8 },
        }),
    );

    const handleCopyCode = async (code: string) => {
        try {
            await navigator.clipboard?.writeText(code);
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

    const distinctTaskNoteCount = useMemo(
        () => new Set(tasksModel.items.map((task) => task.noteId)).size,
        [tasksModel.items],
    );
    const hideTaskSourceVisually = distinctTaskNoteCount <= 1;

    const tasksSection = (tasksModel.total > 0 ||
        (notes.length > 0 && onQuickAddTask)) && (
        <section className="home-masthead__section" aria-label="待办">
            <div className="home-masthead__section-head">
                <span className="home-masthead__section-title">待办</span>
                {tasksModel.total > 0 && (
                    <span
                        className="home-masthead__section-count"
                        data-cleared-pulse={tasksClearedPulse
                            ? "true"
                            : undefined}
                        role={tasksClearedPulse ? "status" : undefined}
                        aria-live={tasksClearedPulse ? "polite" : undefined}
                    >
                        <span
                            key={tasksClearedPulse ? "cleared" : "ratio"}
                            className="home-masthead__section-count-value"
                        >
                            {tasksClearedPulse
                                ? `今日已清零 · ${tasksModel.done} / ${tasksModel.total}`
                                : `${tasksModel.done} / ${tasksModel.total}`}
                        </span>
                    </span>
                )}
            </div>
            {tasksModel.total > 0 && (
                <ul
                    className="home-masthead__tasks"
                    data-masthead-tasks=""
                    aria-label="待办"
                >
                    {tasksModel.items.map((task) => {
                        const isOptimistic = pendingTaskKeys.has(task.key);
                        return (
                            <li
                                key={task.key}
                                className="home-masthead__task"
                                data-note-id={task.noteId}
                                data-task-index={task.index}
                                data-checked={task.checked ? "true" : undefined}
                                data-optimistic={isOptimistic
                                    ? "true"
                                    : undefined}
                            >
                                <span className="home-masthead__task-check-hit">
                                    <Checkbox
                                        checked={task.checked}
                                        disabled={isOptimistic}
                                        aria-label={task.text}
                                        onCheckedChange={(nextChecked) => {
                                            const checked = Boolean(
                                                nextChecked,
                                            );
                                            if (!task.checked && checked) {
                                                const clearingLast =
                                                    tasksModel.open === 1;
                                                emitBotanicalResonance(
                                                    clearingLast
                                                        ? "tasks-cleared"
                                                        : "task-completed",
                                                );
                                                if (clearingLast) {
                                                    triggerTasksClearedPulse();
                                                }
                                            }
                                            onToggleTask(
                                                task.note,
                                                task.index,
                                                checked,
                                            );
                                        }}
                                    />
                                </span>
                                <span className="home-masthead__task-body">
                                    <span className="home-masthead__task-text">
                                        <span className="home-masthead__task-label">
                                            {task.text}
                                        </span>
                                    </span>
                                    <span
                                        className={hideTaskSourceVisually
                                            ? "home-masthead__task-source sr-only"
                                            : "home-masthead__task-source"}
                                    >
                                        {task.noteTitle}
                                    </span>
                                </span>
                            </li>
                        );
                    })}
                </ul>
            )}
            {onQuickAddTask && targetTodoNote && (
                <div className="home-masthead__quick-todo">
                    <Plus
                        size="1em"
                        className="icon-sm home-masthead__quick-todo-icon"
                        aria-hidden="true"
                    />
                    <input
                        type="text"
                        className="home-masthead__quick-todo-input"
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
                </div>
            )}
            {quickTodoError && (
                <div className="home-masthead__quick-todo-error" role="alert">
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
                            打开笔记
                        </Button>
                    )}
                </div>
            )}
        </section>
    );

    const notesSection = notes.length > 0 && (
        <section
            className="home-masthead__section"
            aria-label="固定笔记"
            {...focusContainer}
        >
            <div className="home-masthead__section-head">
                <span className="home-masthead__section-title">固定笔记</span>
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
                        className="home-masthead__entries"
                        aria-label="固定笔记"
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
                                onCopyCode={handleCopyCode}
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
    const summaryContent = summary.kind === "code" && summary.text.length > 0
        ? <code>{summary.text}</code>
        : summary.kind === "tasks-only"
        ? summary.text
        : summary.kind === "text" && summary.segments.length > 0
        ? summary.segments.map((segment, i) =>
            segment.code ? <code key={i}>{segment.text}</code> : segment.text
        )
        : null;

    const entryMenu = (
        <DropdownMenu>
            <DropdownMenuTrigger
                className="home-masthead__entry-menu-btn"
                data-masthead-action="menu"
                aria-label="更多操作"
            >
                <MoreHorizontal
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
                    <ExternalLink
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
                <DropdownMenuSeparator />
                <DropdownMenuItem
                    variant="destructive"
                    data-masthead-action="trash"
                    onClick={(e) => {
                        e?.stopPropagation();
                        onDelete();
                    }}
                >
                    <Trash2 size="1em" className="icon-sm" aria-hidden="true" />
                    <span>移至回收站</span>
                </DropdownMenuItem>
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
                className="home-masthead__entry"
                data-note-id={note.id}
                data-kind={summary.kind}
                data-untitled={isUntitled ? "true" : undefined}
                aria-label={note.displayTitle}
                onClick={handleClick}
                onKeyDown={handleKeyDown}
                onKeyUp={handleKeyUp}
            >
                <span className="home-masthead__entry-no" aria-hidden="true">
                    {orderNumber}
                </span>
                <div className="home-masthead__entry-body">
                    <div className="home-masthead__entry-head">
                        <h4 className="home-masthead__entry-title">
                            {note.displayTitle}
                        </h4>
                        <div
                            className="home-masthead__entry-actions"
                            onPointerDown={(e) => e.stopPropagation()}
                        >
                            {entryMenu}
                        </div>
                    </div>

                    {summaryContent && (
                        <p className="home-masthead__entry-summary">
                            {summaryContent}
                        </p>
                    )}

                    <div className="home-masthead__entry-meta">
                        {relativeTime && (
                            <time
                                className="home-masthead__entry-time"
                                dateTime={new Date(note.updatedAt)
                                    .toISOString()}
                            >
                                {relativeTime}
                            </time>
                        )}
                        {summary.kind === "code" && (
                            <Button
                                type="button"
                                variant="link"
                                className="home-masthead__copy-btn touch-target"
                                onPointerDown={(e) => e.stopPropagation()}
                                onClick={(e) => {
                                    e.stopPropagation();
                                    void onCopyCode(summary.code);
                                }}
                            >
                                <Copy
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>复制</span>
                            </Button>
                        )}
                    </div>
                </div>
            </article>
        </li>
    );
}
