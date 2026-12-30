import {
    createContext,
    type CSSProperties,
    type FocusEvent,
    type KeyboardEvent as ReactKeyboardEvent,
    type MouseEvent as ReactMouseEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
    type TouchEvent as ReactTouchEvent,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
} from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    DndContext,
    type DragMoveEvent,
    DragOverlay,
    type DragStartEvent,
    PointerSensor,
    pointerWithin,
    TouchSensor,
    useDraggable,
    useDroppable,
    useSensor,
    useSensors,
} from "@dnd-kit/core";
import { FileText, Folder, MoreHorizontal } from "lucide-react";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import type { TreeDropResult, TreeDropZone } from "./notes-tree-drop.ts";
import { Button } from "../../components/ui/button.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuTrigger,
} from "../../components/ui/context-menu.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { focusContainer } from "../../components/ui/focus-recovery.ts";
import type { TreeEntry } from "./notes-tree-model.ts";
import { treeKeyAction } from "./tree-keyboard.ts";

/** Mouse and pen drag after a short move; touch is left to the delayed TouchSensor. */
class MousePenSensor extends PointerSensor {
    static override activators: typeof PointerSensor.activators = [{
        eventName: "onPointerDown",
        handler: (event, options) =>
            event.nativeEvent.pointerType !== "touch" &&
            PointerSensor.activators[0].handler(event, options),
    }];
}

interface TreeContextValue {
    activeId: string | null;
    currentId: string | null;
    activate: (entry: TreeEntry) => void;
    setActive: (id: string) => void;
    dragId: string | null;
    drop: { id: string; zone: TreeDropZone; valid: boolean } | null;
    disabled: boolean;
}
const TreeContext = createContext<TreeContextValue | null>(null);

/** A flat WAI-ARIA tree: `aria-level` carries depth, one tab stop roves between items. */
export function NotesTree({
    label,
    entries,
    activeId,
    currentId,
    onActiveChange,
    onToggle,
    onActivate,
    resolveDrop,
    onDrop,
    onDragHoverExpand,
    disabled = false,
    children,
}: {
    label: string;
    entries: readonly TreeEntry[];
    activeId: string | null;
    currentId: string | null;
    onActiveChange: (id: string) => void;
    onToggle: (id: string, expand: boolean) => void;
    onActivate: (entry: TreeEntry) => void;
    resolveDrop: (
        source: TreeEntry,
        target: TreeEntry,
        zone: TreeDropZone,
    ) => TreeDropResult;
    onDrop: (source: TreeEntry, target: TreeEntry, zone: TreeDropZone) => void;
    onDragHoverExpand: (entry: TreeEntry) => void;
    disabled?: boolean;
    children: (entry: TreeEntry) => ReactNode;
}) {
    const container = useRef<HTMLDivElement>(null);
    const sensors = useSensors(
        useSensor(MousePenSensor, { activationConstraint: { distance: 6 } }),
        useSensor(TouchSensor, {
            activationConstraint: { delay: 500, tolerance: 5 },
        }),
    );
    const [dragId, setDragId] = useState<string | null>(null);
    const [drop, setDrop] = useState<
        | { id: string; zone: TreeDropZone; valid: boolean; reason?: string }
        | null
    >(null);
    const dropRef = useRef<typeof drop>(null);
    // A background refresh must not substitute a newer source revision mid-drag.
    const dragOrigin = useRef<{
        entry: TreeEntry;
        commit: typeof onDrop;
    } | null>(null);
    const hovered = useRef<TreeEntry | null>(null);
    const originY = useRef(0);
    const source = entries.find((entry) => entry.id === dragId);
    const target = entries.find((entry) => entry.id === drop?.id);
    const hoverExpand = useCommittedRef({ target, onDragHoverExpand });
    const sourceName = source?.kind === "notebook"
        ? source.node.notebook.name
        : source?.kind === "note"
        ? source.note.displayTitle
        : "";

    useEscapeLayer(dragId !== null, undefined, "window-overlay");

    const hoverId = target?.kind === "notebook" && !target.expanded && target.id !== dragId
        ? target.id : undefined;
    useEffect(() => {
        if (!hoverId) return;
        const timer = globalThis.setTimeout(() => {
            const current = hoverExpand.current;
            if (current.target?.id === hoverId && !current.target.expanded) {
                current.onDragHoverExpand(current.target);
            }
        }, 600);
        return () => globalThis.clearTimeout(timer);
    }, [hoverId, dragId, hoverExpand]);

    const computeDrop = (
        event: Pick<DragMoveEvent, "active" | "over" | "delta">,
    ) => {
        const active = entries.find((entry) => entry.id === event.active.id);
        const over = entries.find((entry) => entry.id === event.over?.id);
        if (!active || !over || !event.over) return null;
        const rect = event.over.rect;
        const fraction = (originY.current + event.delta.y - rect.top) /
            rect.height;
        const zone: TreeDropZone = over.kind === "notebook"
            ? fraction < 0.25 ? "before" : fraction > 0.75 ? "after" : "inside"
            : fraction < 0.5
            ? "before"
            : "after";
        const result = resolveDrop(active, over, zone);
        return {
            id: over.id,
            zone,
            valid: result.valid,
            ...(!result.valid ? { reason: result.reason } : {}),
        };
    };
    const updateDrop = (event: DragMoveEvent) => {
        const next = computeDrop(event);
        if (hovered.current?.id !== next?.id) {
            hovered.current =
                entries.find((entry) => entry.id === next?.id) ?? null;
        }
        if (!next) {
            dropRef.current = null;
            setDrop(null);
            return;
        }
        dropRef.current = next;
        setDrop((previous) =>
            previous?.id === next.id && previous.zone === next.zone &&
                previous.valid === next.valid && previous.reason === next.reason
                ? previous
                : next
        );
    };
    const startDrag = (event: DragStartEvent) => {
        originY.current = "touches" in event.activatorEvent
            ? (event.activatorEvent as TouchEvent).touches[0].clientY
            : (event.activatorEvent as PointerEvent).clientY;
        const entry = entries.find((row) => row.id === event.active.id);
        dragOrigin.current = entry ? { entry, commit: onDrop } : null;
        setDragId(String(event.active.id));
    };
    const resetDrag = () => {
        hovered.current = null;
        dragOrigin.current = null;
        dropRef.current = null;
        setDrop(null);
        setDragId(null);
    };
    const sourceIndex = source?.kind === "notebook"
        ? entries.findIndex((entry) => entry.id === source.id)
        : -1;
    let subtreeEnd = sourceIndex + 1;
    if (source && sourceIndex >= 0) {
        while (
            subtreeEnd < entries.length &&
            entries[subtreeEnd].level > source.level
        ) subtreeEnd++;
    }
    const visibleEntries = sourceIndex < 0
        ? entries
        : entries.filter((_, index) =>
            index <= sourceIndex || index >= subtreeEnd
        );
    const focusItem = (id: string) => {
        onActiveChange(id);
        container.current
            ?.querySelector<HTMLElement>(`[data-tree-id="${CSS.escape(id)}"]`)
            ?.focus();
    };
    const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        // Keys from a row's own controls, menus and portalled dialogs are theirs.
        const row = (event.target as HTMLElement).closest("[data-tree-id]");
        if (!row || row !== event.target) return;
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const action = treeKeyAction(
            entries,
            row.getAttribute("data-tree-id"),
            event.key,
        );
        if (!action) return;
        event.preventDefault();
        if (action.type === "focus") focusItem(action.id);
        else if (action.type === "expand") onToggle(action.id, true);
        else if (action.type === "collapse") onToggle(action.id, false);
        else {
            const entry = entries.find((item) => item.id === action.id);
            if (entry) onActivate(entry);
        }
    };
    return (
        <DndContext
            sensors={sensors}
            collisionDetection={pointerWithin}
            autoScroll
            accessibility={{
                screenReaderInstructions: {
                    draggable:
                        "拖动以移动或排序，按 Esc 取消，也可以通过操作菜单移动。",
                },
                announcements: {
                    onDragStart: () => "开始拖动。",
                    onDragOver: () => "",
                    onDragEnd: () => "拖动结束。",
                    onDragCancel: () => "已取消拖动。",
                },
            }}
            onDragStart={startDrag}
            onDragMove={updateDrop}
            onDragOver={updateDrop}
            onDragCancel={resetDrag}
            onDragEnd={(event) => {
                const fallback = dropRef.current;
                const current = event.over && fallback?.id === event.over.id
                    ? computeDrop(event)
                    : fallback;
                const origin = dragOrigin.current;
                const destination = hovered.current;
                if (
                    origin &&
                    destination &&
                    current?.valid &&
                    destination.id === current.id
                ) {
                    origin.commit(origin.entry, destination, current.zone);
                }
                resetDrag();
            }}
        >
            <TreeContext.Provider
                value={{
                    activeId,
                    currentId,
                    activate: onActivate,
                    setActive: onActiveChange,
                    dragId,
                    drop,
                    disabled,
                }}
            >
                <div
                    ref={container}
                    role="tree"
                    data-notes-tree=""
                    aria-label={label}
                    {...focusContainer}
                    className="documents-tree flex min-w-0 flex-col gap-0"
                    onKeyDown={onKeyDown}
                >
                    {visibleEntries.map((entry) => children(entry))}
                </div>
            </TreeContext.Provider>
            <div className="sr-only" role="status" aria-live="polite">
                {dragId && (drop
                    ? drop.valid
                        ? `可放置在${
                            drop.zone === "inside"
                                ? "目标内"
                                : drop.zone === "before"
                                ? "目标之前"
                                : "目标之后"
                        }`
                        : drop.reason
                    : "请选择放置位置")}
            </div>
            {
                /* The tree reorders optimistically, so the overlay vanishes on drop
                instead of animating over (and swallowing presses on) a moved row. */
            }
            <DragOverlay dropAnimation={null}>
                {source && (
                    <div
                        className="documents-tree-row documents-tree-drag-overlay relative flex min-w-0 cursor-pointer items-center gap-1 rounded-[var(--control-radius)] px-2 select-none"
                        data-drop-invalid={drop && !drop.valid ? "" : undefined}
                    >
                        {source.kind === "notebook"
                            ? (
                                <ChromeIcon
                                    name="folder"
                                    fallback={Folder}
                                    className="icon-md flex-none text-[var(--muted)]"
                                />
                            )
                            : (
                                <ChromeIcon
                                    name="file-text"
                                    fallback={FileText}
                                    className="icon-md flex-none text-[var(--muted)]"
                                />
                            )}
                        <span className="min-w-0 flex-1 truncate text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)]">
                            {sourceName}
                        </span>
                    </div>
                )}
            </DragOverlay>
        </DndContext>
    );
}

/** One treeitem; with `menu` it is also the context-menu trigger and carries the hover/focus ⋯. */
export function NotesTreeRow({
    entry,
    label,
    children,
    menu,
    extraActions,
    actionLabel,
    after,
    disableDrag = false,
    onRenameShortcut,
}: {
    entry: TreeEntry;
    /** The treeitem's accessible name; its hover/focus ⋯ keeps its own label. */
    label: string;
    children: ReactNode;
    /** Items of the shared node menu; omitted for rows without actions. */
    menu?: (kind: "context" | "dropdown") => ReactNode;
    /** Optional quick action controls rendered next to the ⋯ trigger (e.g. folder add note). */
    extraActions?: ReactNode;
    actionLabel?: string;
    /** Rendered after the row, e.g. dialogs owned by the node. */
    after?: ReactNode;
    /** Disables drag sensors while editing inline. */
    disableDrag?: boolean;
    /** Invoked on F2 when this treeitem is focused. */
    onRenameShortcut?: () => void;
}) {
    const tree = useContext(TreeContext)!;
    const draggable = !tree.disabled && !disableDrag &&
        (entry.kind === "note" || entry.kind === "notebook");
    const { setNodeRef: setDragRef, listeners } = useDraggable({
        id: entry.id,
        disabled: !draggable,
    });
    const { setNodeRef: setDropRef } = useDroppable({
        id: entry.id,
        disabled: !draggable,
    });
    const setRowRef = useCallback((node: HTMLElement | null) => {
        setDragRef(node);
        setDropRef(node);
    }, [setDragRef, setDropRef]);
    const [contextMenuOpen, setContextMenuOpen] = useState(false);
    const [dropdownMenuOpen, setDropdownMenuOpen] = useState(false);
    const touch = useRef<
        { x: number; y: number; time: number; moved: boolean } | null
    >(null);
    const menuOpen = contextMenuOpen || dropdownMenuOpen;
    const isCurrent = entry.kind === "note" && tree.currentId === entry.id;
    const isActive = tree.activeId === entry.id;
    const rowProps = {
        ref: setRowRef,
        onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
            if ((event.target as HTMLElement).closest("[data-tree-action]")) {
                return;
            }
            if (menu && event.pointerType === "touch") {
                touch.current = {
                    x: event.clientX,
                    y: event.clientY,
                    time: Date.now(),
                    moved: false,
                };
            }
            listeners?.onPointerDown?.(event);
        },
        onTouchStart: (event: ReactTouchEvent<HTMLElement>) => {
            if (!(event.target as HTMLElement).closest("[data-tree-action]")) {
                listeners?.onTouchStart?.(event);
            }
        },
        onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
            const start = touch.current;
            if (
                start &&
                Math.hypot(event.clientX - start.x, event.clientY - start.y) >=
                    6
            ) start.moved = true;
        },
        onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
            const start = touch.current;
            touch.current = null;
            if (start && !start.moved && Date.now() - start.time >= 500) {
                event.preventDefault();
                event.currentTarget.dispatchEvent(
                    new MouseEvent("contextmenu", {
                        bubbles: true,
                        cancelable: true,
                        view: window,
                        button: 2,
                        clientX: start.x,
                        clientY: start.y,
                    }),
                );
            }
        },
        onPointerCancel: () => {
            touch.current = null;
        },
        role: "treeitem",
        "aria-label": label,
        className:
            "documents-tree-row relative flex min-w-0 cursor-pointer items-center gap-[var(--space-1-5)] select-none",
        "data-tree-id": entry.id,
        "data-kind": entry.kind,
        "data-current": isCurrent ? "" : undefined,
        "data-menu-open": menuOpen ? "true" : undefined,
        "data-dragging": tree.dragId === entry.id ? "" : undefined,
        "data-drop-zone": tree.drop?.id === entry.id && tree.drop.valid
            ? tree.drop.zone
            : undefined,
        "data-drop-invalid": tree.drop?.id === entry.id && !tree.drop.valid
            ? ""
            : undefined,
        style: { "--tree-level": entry.level } as CSSProperties,
        "aria-level": entry.level,
        "aria-setsize": entry.setSize,
        "aria-posinset": entry.posInSet,
        "aria-expanded": entry.expandable ? entry.expanded : undefined,
        "aria-current": isCurrent ? ("page" as const) : undefined,
        "aria-selected": isCurrent,
        tabIndex: tree.activeId === entry.id ? 0 : -1,
        onFocus: (event: FocusEvent<HTMLElement>) => {
            if (event.target === event.currentTarget) tree.setActive(entry.id);
        },
        onClick: (event: ReactMouseEvent<HTMLElement>) => {
            if (
                (event.target as HTMLElement).closest(
                    "[data-tree-action], .inline-rename",
                )
            ) {
                return;
            }
            tree.setActive(entry.id);
            tree.activate(entry);
        },
        onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
            if (
                event.key === "F2" &&
                onRenameShortcut &&
                !(event.target as HTMLElement).closest("input, textarea")
            ) {
                event.preventDefault();
                event.stopPropagation();
                onRenameShortcut();
            }
        },
    };
    const action = menu && (
        <div
            className="documents-tree-actions flex flex-none items-center gap-0.5"
            data-has-extra={extraActions ? "true" : undefined}
        >
            {extraActions}
            <DropdownMenu
                open={dropdownMenuOpen}
                onOpenChange={(open) => {
                    setDropdownMenuOpen(open);
                    if (open) setContextMenuOpen(false);
                }}
            >
                <DropdownMenuTrigger
                    render={
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="documents-row-action documents-tree-action"
                            data-tree-action=""
                            tabIndex={isActive ? 0 : -1}
                            aria-label={actionLabel}
                            onClick={(event) => event.stopPropagation()}
                            onContextMenu={(event) => event.stopPropagation()}
                        />
                    }
                >
                    <ChromeIcon
                        name="more-horizontal"
                        fallback={MoreHorizontal}
                        className="icon-md"
                    />
                </DropdownMenuTrigger>
                <DropdownMenuContent aria-label={actionLabel}>
                    {menu("dropdown")}
                </DropdownMenuContent>
            </DropdownMenu>
        </div>
    );
    if (!menu) {
        return (
            <>
                <div {...rowProps}>{children}</div>
                {after}
            </>
        );
    }
    return (
        <>
            <ContextMenu
                open={contextMenuOpen}
                onOpenChange={(open) => {
                    if (!open || !touch.current) {
                        setContextMenuOpen(open);
                        if (open) setDropdownMenuOpen(false);
                    }
                }}
            >
                <ContextMenuTrigger {...rowProps}>
                    {children}
                    {action}
                </ContextMenuTrigger>
                <ContextMenuContent aria-label={actionLabel}>
                    {menu("context")}
                </ContextMenuContent>
            </ContextMenu>
            {after}
        </>
    );
}
