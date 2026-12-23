import type { ButtonHTMLAttributes, ComponentType, ReactNode } from "react";
import {
    closestCenter,
    DndContext,
    type DragEndEvent,
    KeyboardSensor,
    MouseSensor,
    TouchSensor,
    useSensor,
    useSensors,
} from "@dnd-kit/core";
import {
    horizontalListSortingStrategy,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { DockEdge, DockSystemId } from "@shared/dock.ts";
import { keyboardDragAccessibility } from "../../components/searcher/drag-accessibility.ts";
import { getSortableTransition } from "../../components/searcher/drag-motion.ts";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";

export interface DockDragEndDetail {
    activeId: string;
    overId: string | null;
    delta: { x: number; y: number };
    activatorEventType: string;
    activatorEventTarget: EventTarget | null;
}

export type DockItemButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
    "data-dock-id"?: DockSystemId;
    "data-dock-app-id"?: string;
    "data-active"?: string;
    "data-window-status"?: "visible" | "minimized";
    "data-capture-pulse"?: "a" | "b";
};

export interface DockDndWrapperProps {
    touchHoldMs: number;
    touchTolerance: number;
    onDragStart: () => void;
    onDragMove: (delta: { x: number; y: number }) => void;
    onDragCancel: () => void;
    onDragEnd: (detail: DockDragEndDetail) => void;
    children: ReactNode;
}

export interface DockSortableGroupProps {
    items: string[];
    vertical: boolean;
    children: ReactNode;
}

export interface DockSortableItemProps {
    sortableId: string;
    className: string;
    tooltipText: string;
    tooltipSide: DockEdge;
    buttonProps: DockItemButtonProps;
    children: ReactNode;
}

export interface WorkspaceDockDndPrimitives {
    DndWrapper: ComponentType<DockDndWrapperProps>;
    SortableGroup: ComponentType<DockSortableGroupProps>;
    SortableItem: ComponentType<DockSortableItemProps>;
}

export function DockDndWrapper({
    touchHoldMs,
    touchTolerance,
    onDragStart,
    onDragMove,
    onDragCancel,
    onDragEnd,
    children,
}: DockDndWrapperProps): ReactNode {
    const sensors = useSensors(
        useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
        useSensor(TouchSensor, {
            activationConstraint: {
                delay: touchHoldMs,
                tolerance: touchTolerance,
            },
        }),
        useSensor(KeyboardSensor, {
            // Enter stays a click so keyboard users can activate entries.
            keyboardCodes: {
                start: ["Space"],
                cancel: ["Escape"],
                end: ["Space"],
            },
            coordinateGetter: sortableKeyboardCoordinates,
        }),
    );

    return (
        <DndContext
            accessibility={keyboardDragAccessibility}
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={onDragStart}
            onDragMove={(event) => onDragMove(event.delta)}
            onDragCancel={onDragCancel}
            onDragEnd={(event: DragEndEvent) => {
                onDragEnd({
                    activeId: String(event.active.id),
                    overId: event.over ? String(event.over.id) : null,
                    delta: event.delta,
                    activatorEventType: event.activatorEvent.type,
                    activatorEventTarget: event.activatorEvent.target,
                });
            }}
        >
            {children}
        </DndContext>
    );
}

export function DockSortableGroup({
    items,
    vertical,
    children,
}: DockSortableGroupProps): ReactNode {
    return (
        <SortableContext
            items={items}
            strategy={vertical
                ? verticalListSortingStrategy
                : horizontalListSortingStrategy}
        >
            {children}
        </SortableContext>
    );
}

export function DockSortableItem({
    sortableId,
    className,
    tooltipText,
    tooltipSide,
    buttonProps,
    children,
}: DockSortableItemProps): ReactNode {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id: sortableId, transition: getSortableTransition() });

    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <button
                        ref={setNodeRef}
                        style={{
                            transform: CSS.Transform.toString(transform),
                            transition,
                        }}
                        {...attributes}
                        {...listeners}
                        type="button"
                        className={`${className}${
                            isDragging ? " is-dragging" : ""
                        }`}
                        {...buttonProps}
                    >
                        {children}
                    </button>
                }
            />
            <TooltipContent side={tooltipSide} sideOffset={10}>
                {tooltipText}
            </TooltipContent>
        </Tooltip>
    );
}

export const dockDndPrimitives: WorkspaceDockDndPrimitives = {
    DndWrapper: DockDndWrapper,
    SortableGroup: DockSortableGroup,
    SortableItem: DockSortableItem,
};
