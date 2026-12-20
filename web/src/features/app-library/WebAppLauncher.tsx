import { type ReactNode, useState } from "react";
import { createPortal } from "react-dom";
import { Plus } from "lucide-react";
import {
    closestCenter,
    type CollisionDetection,
    DndContext,
    type DragEndEvent,
    DragOverlay,
    KeyboardSensor,
    PointerSensor,
    pointerWithin,
    useSensor,
    useSensors,
} from "@dnd-kit/core";
import {
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type {
    LauncherApp,
    LauncherGroup,
    LauncherTile,
} from "../../components/searcher/launcherTiles.ts";
import { WebAppIcon } from "../../components/searcher/WebAppIcon.tsx";
import { keyboardDragAccessibility } from "../../components/searcher/drag-accessibility.ts";
import {
    getDndDropAnimation,
    getSortableTransition,
} from "../../components/searcher/drag-motion.ts";
import {
    ActionCell,
    AppTile,
    FolderTile,
    type LibraryTileActions,
} from "./LibraryTiles.tsx";

const LAUNCHER_COLLISION_DETECTION: CollisionDetection = (args) => {
    const targets = pointerWithin(args);
    return targets.length ? targets : closestCenter(args);
};

function SortableTile({
    tile,
    groups,
    managing,
    actions,
    activeDragId,
    onMoveByKey,
    index,
    count,
}: {
    tile: LauncherTile;
    groups: LauncherGroup[];
    managing: boolean;
    actions: LibraryTileActions;
    activeDragId: string | null;
    index: number;
    count: number;
    onMoveByKey?: (id: string, direction: -1 | 1) => void;
}) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
        isOver,
    } = useSortable({
        id: tile.id,
        disabled: !managing,
        transition: getSortableTransition(),
    });
    const isFolderDropTarget = Boolean(
        tile.type === "folder" && isOver && activeDragId &&
            !activeDragId.startsWith("folder:"),
    );
    const dragListeners = managing
        ? {
            ...listeners,
            onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) => {
                const step = ARROW_STEPS[event.key];
                if (!isDragging && step) {
                    event.preventDefault();
                    onMoveByKey?.(tile.id, step);
                    return;
                }
                listeners?.onKeyDown?.(event);
            },
        }
        : undefined;
    const className = `launcher-tile relative min-w-0 min-h-0 size-full${managing ? " is-managing" : ""}${
        isDragging ? " is-dragging" : ""
    }${isOver ? " is-over" : ""}${
        isFolderDropTarget ? " is-folder-drop-target" : ""
    }`;
    const motionStyle = {
        transform: isDragging ? undefined : CSS.Transform.toString(transform),
        transition: isDragging ? undefined : transition,
    };
    const tileRender = (
        <div ref={setNodeRef} data-tile-id={tile.id} style={motionStyle} />
    );
    return tile.type === "app"
        ? (
            <AppTile
                app={tile.app}
                groups={groups}
                managing={managing}
                actions={actions}
                reorder={onMoveByKey
                    ? {
                        canMoveUp: index > 0,
                        canMoveDown: index < count - 1,
                        move: (direction) => onMoveByKey(tile.id, direction),
                    }
                    : undefined}
                dragAttributes={managing ? attributes : undefined}
                dragListeners={dragListeners}
                isDragging={isDragging}
                tileRender={tileRender}
                tileClassName={className}
            />
        )
        : (
            <FolderTile
                tile={tile}
                managing={managing}
                actions={actions}
                dragAttributes={managing ? attributes : undefined}
                dragListeners={dragListeners}
                isFolderDropTarget={isFolderDropTarget}
                tileRender={tileRender}
                tileClassName={className}
            />
        );
}

const ARROW_STEPS: Record<string, -1 | 1> = {
    ArrowLeft: -1,
    ArrowUp: -1,
    ArrowRight: 1,
    ArrowDown: 1,
};

/** Arrow keys walk the primary targets in DOM order, which is visual order. */
function focusAdjacent(event: React.KeyboardEvent<HTMLElement>) {
    const step = ARROW_STEPS[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    const targets = [
        ...event.currentTarget.querySelectorAll<HTMLElement>(
            ".webapp-icon, .launcher-folder-background",
        ),
    ];
    const index = targets.indexOf(event.target as HTMLElement);
    const next = index >= 0 ? targets[index + step] : undefined;
    if (!next) return;
    event.preventDefault();
    next.focus();
}

/** A drop in the gaps reorders; only a tile dropped onto the target's centre folds. */
function droppedOnCenter(
    event: DragEndEvent,
    target: { left: number; top: number; right: number; bottom: number },
): boolean {
    const translated = event.active.rect.current.translated;
    if (!translated) return false;
    const x = translated.left + translated.width / 2;
    const y = translated.top + translated.height / 2;
    return x >= target.left && x <= target.right &&
        y >= target.top && y <= target.bottom;
}

function LauncherDndShell({
    tiles,
    managing,
    actions,
    overlayVariant,
    onReorder,
    onDropOnFolder,
    onDropOnApp,
    children,
}: {
    tiles: LauncherTile[];
    managing: boolean;
    actions: LibraryTileActions;
    overlayVariant: "home" | "popup";
    onReorder?: (activeId: string, overId: string) => void;
    onDropOnFolder?: (app: LauncherApp, folderId: string) => void;
    onDropOnApp?: (app: LauncherApp, target: LauncherApp) => void;
    children: (activeId: string | null) => ReactNode;
}) {
    const [activeId, setActiveId] = useState<string | null>(null);
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        }),
    );
    const active = tiles.find((tile) => tile.id === activeId);

    function handleDragEnd(event: DragEndEvent) {
        setActiveId(null);
        const { active: from, over } = event;
        if (!over || from.id === over.id) return;
        const fromTile = tiles.find((tile) => tile.id === from.id);
        const overTile = tiles.find((tile) => tile.id === over.id);
        if (
            fromTile?.type === "app" && overTile?.type === "folder" &&
            onDropOnFolder
        ) {
            onDropOnFolder(fromTile.app, overTile.group.id);
            return;
        }
        if (
            fromTile?.type === "app" && overTile?.type === "app" &&
            onDropOnApp && droppedOnCenter(event, over.rect)
        ) {
            onDropOnApp(fromTile.app, overTile.app);
            return;
        }
        onReorder?.(String(from.id), String(over.id));
    }

    return (
        <DndContext
            accessibility={keyboardDragAccessibility}
            sensors={sensors}
            collisionDetection={LAUNCHER_COLLISION_DETECTION}
            onDragStart={(event) => setActiveId(String(event.active.id))}
            onDragCancel={() => setActiveId(null)}
            onDragEnd={handleDragEnd}
        >
            <SortableContext
                items={tiles.map((tile) => tile.id)}
                strategy={() => null}
            >
                {children(activeId)}
            </SortableContext>
            {createPortal(
                <DragOverlay
                    dropAnimation={getDndDropAnimation()}
                    className={`launcher-drag-overlay launcher-drag-overlay--${overlayVariant} ${
                        overlayVariant === "popup"
                            ? "z-[var(--elevation-popover)]"
                            : "z-[var(--elevation-drag)]"
                    }`}
                >
                    {active && managing
                        ? (
                            <div
                                className={`launcher-overlay launcher-overlay--${overlayVariant}${
                                    active.type === "folder" &&
                                        active.group.folderSize === "large"
                                        ? " launcher-overlay--large"
                                        : ""
                                }`}
                                data-labels={actions.showAppLabels
                                    ? undefined
                                    : "hidden"}
                            >
                                {active.type === "app"
                                    ? (
                                        <WebAppIcon
                                            app={active.app}
                                            onOpen={actions.onOpen}
                                            showLabel={actions.showAppLabels}
                                        />
                                    )
                                    : (
                                        <FolderTile
                                            tile={active}
                                            managing={false}
                                            actions={actions}
                                        />
                                    )}
                            </div>
                        )
                        : null}
                </DragOverlay>,
                document.body,
            )}
        </DndContext>
    );
}

export interface LibraryLauncherGridProps {
    tiles: LauncherTile[];
    groups: LauncherGroup[];
    managing: boolean;
    actions: LibraryTileActions;
    pointerActive: boolean;
    onAdd?: () => void;
    onReorder?: (activeId: string, overId: string) => void;
    onDropOnFolder?: (app: LauncherApp, folderId: string) => void;
    onMoveByKey?: (id: string, direction: -1 | 1) => void;
}

export function LibraryLauncherGrid({
    tiles,
    groups,
    managing,
    actions,
    pointerActive,
    onAdd,
    onReorder,
    onDropOnFolder,
    onMoveByKey,
}: LibraryLauncherGridProps) {
    return (
        <LauncherDndShell
            tiles={tiles}
            managing={managing}
            actions={actions}
            overlayVariant="popup"
            onReorder={onReorder}
            onDropOnFolder={onDropOnFolder}
        >
            {(activeId) => (
                <div
                    className="launcher-grid launcher-grid--library grid w-full auto-cols-[var(--launcher-col-w)] auto-rows-[var(--launcher-row-h)] gap-x-[var(--space-launcher-gap-x)] gap-y-[var(--space-launcher-gap-y)] justify-center isolate"
                    data-library-apps-grid
                    data-pointer-active={pointerActive || undefined}
                    data-labels={actions.showAppLabels ? undefined : "hidden"}
                    onKeyDown={managing ? undefined : focusAdjacent}
                >
                    {tiles.map((tile, index) => (
                        <SortableTile
                            key={tile.id}
                            tile={tile}
                            groups={groups}
                            managing={managing}
                            actions={actions}
                            activeDragId={activeId}
                            index={index}
                            count={tiles.length}
                            onMoveByKey={onMoveByKey}
                        />
                    ))}
                    {onAdd && (
                        <ActionCell
                            cellId="add"
                            icon={<Plus size="1em" className="icon-lg" />}
                            label="添加"
                            showLabel={actions.showAppLabels}
                            onClick={onAdd}
                        />
                    )}
                </div>
            )}
        </LauncherDndShell>
    );
}
