import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
    ArrowDown,
    ArrowUp,
    Copy,
    GripVertical,
    Plus,
    Trash2,
} from "lucide-react";
import type { EditorView } from "@milkdown/prose/view";

import {
    deleteTopLevelBlock,
    duplicateTopLevelBlock,
    insertParagraphNearBlock,
    listTopLevelBlocks,
    moveTopLevelBlock,
} from "../markdown-editor/block-ops.ts";

export interface EditorBlockHandleProps {
    enabled: boolean;
    editorRootRef: React.RefObject<HTMLDivElement | null>;
    portalContainer?: HTMLElement | null;
    getView: () => EditorView | null;
}

interface HoveredBlock {
    index: number;
    top: number;
    left: number;
    blockCount: number;
}

interface DropIndicator {
    targetIndex: number;
    top: number;
    left: number;
    width: number;
}

function resolveTopLevelBlockDom(
    view: EditorView,
    index: number,
): HTMLElement | null {
    const blocks = listTopLevelBlocks(view.state.doc);
    const info = blocks[index];
    if (!info) return null;
    const dom = view.nodeDOM(info.pos);
    return dom instanceof HTMLElement ? dom : null;
}

/**
 * Desktop fine-pointer block handle (`⋮⋮`) aligned to the left gutter of hovered top-level blocks.
 * Supports drag-to-reorder and a compact click menu for keyboard/pointer block actions.
 */
export function EditorBlockHandle({
    enabled,
    editorRootRef,
    portalContainer,
    getView,
}: EditorBlockHandleProps) {
    const [hovered, setHovered] = useState<HoveredBlock | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    const [dropIndicator, setDropIndicator] = useState<DropIndicator | null>(
        null,
    );
    const draggingIndexRef = useRef<number | null>(null);
    const handleRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!enabled) {
            setHovered(null);
            setMenuOpen(false);
            setDropIndicator(null);
            return;
        }
        const isFinePointer = typeof globalThis.matchMedia === "function" &&
            globalThis.matchMedia("(hover: hover) and (pointer: fine)").matches;
        if (!isFinePointer) return;

        const root = editorRootRef.current;
        if (!root) return;
        const editorContainer = root.closest(".document-editor-container") ??
            root;

        const handleMouseMove = (event: MouseEvent) => {
            if (menuOpen || draggingIndexRef.current !== null) return;
            const targetNode = event.target;
            if (
                !(targetNode instanceof Node) ||
                !editorContainer.contains(targetNode)
            ) {
                setHovered(null);
                return;
            }
            const view = getView();
            if (!view || view.isDestroyed) return;
            const pmRect = view.dom.getBoundingClientRect();
            if (
                pmRect.width === 0 ||
                pmRect.height === 0 ||
                event.clientY < pmRect.top - 8 ||
                event.clientY > pmRect.bottom + 8 ||
                event.clientX < pmRect.left - 44 ||
                event.clientX > pmRect.right + 16
            ) {
                setHovered(null);
                return;
            }

            const blocks = listTopLevelBlocks(view.state.doc);
            if (blocks.length === 0) return;

            for (const block of blocks) {
                const dom = view.nodeDOM(block.pos);
                if (!(dom instanceof HTMLElement)) continue;
                const rect = dom.getBoundingClientRect();
                if (
                    event.clientY >= rect.top - 6 &&
                    event.clientY <= rect.bottom + 6
                ) {
                    const hostRect = portalContainer?.getBoundingClientRect();
                    const left = hostRect
                        ? Math.max(4, pmRect.left - hostRect.left - 28)
                        : Math.max(8, pmRect.left - 28);
                    const top = hostRect
                        ? rect.top - hostRect.top + 2
                        : rect.top + 2;
                    setHovered((prev) =>
                        prev &&
                            prev.index === block.index &&
                            Math.abs(prev.top - top) < 2 &&
                            Math.abs(prev.left - left) < 2 &&
                            prev.blockCount === blocks.length
                            ? prev
                            : {
                                index: block.index,
                                top,
                                left,
                                blockCount: blocks.length,
                            }
                    );
                    return;
                }
            }
            setHovered(null);
        };

        const handleMouseLeave = () => {
            if (!menuOpen && draggingIndexRef.current === null) {
                setHovered(null);
            }
        };

        const handleScroll = () => {
            if (draggingIndexRef.current === null) {
                setHovered(null);
                setMenuOpen(false);
            }
        };

        const scrollParent = root.closest(".document-editor-scroll-area");
        editorContainer.addEventListener("mousemove", handleMouseMove);
        editorContainer.addEventListener("mouseleave", handleMouseLeave);
        scrollParent?.addEventListener("scroll", handleScroll, {
            passive: true,
        });
        return () => {
            editorContainer.removeEventListener("mousemove", handleMouseMove);
            editorContainer.removeEventListener("mouseleave", handleMouseLeave);
            scrollParent?.removeEventListener("scroll", handleScroll);
        };
    }, [enabled, editorRootRef, portalContainer, getView, menuOpen]);

    useEffect(() => {
        if (!menuOpen) return;
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            if (
                target instanceof Node &&
                (menuRef.current?.contains(target) ||
                    handleRef.current?.contains(target))
            ) {
                return;
            }
            setMenuOpen(false);
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                setMenuOpen(false);
                getView()?.focus();
            }
        };
        document.addEventListener("pointerdown", onPointerDown);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [menuOpen, getView]);

    const handleDragStart = (event: React.DragEvent<HTMLButtonElement>) => {
        if (!hovered) return;
        draggingIndexRef.current = hovered.index;
        setMenuOpen(false);
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(hovered.index));

        const view = getView();
        if (!view || view.isDestroyed) return;

        const onDragOver = (dragEvent: DragEvent) => {
            if (draggingIndexRef.current === null) return;
            dragEvent.preventDefault();
            const blocks = listTopLevelBlocks(view.state.doc);
            const pmRect = view.dom.getBoundingClientRect();
            const hostRect = portalContainer?.getBoundingClientRect();
            const offsetTop = hostRect?.top ?? 0;
            const offsetLeft = hostRect?.left ?? 0;
            let chosen: DropIndicator | null = null;
            for (const block of blocks) {
                const dom = resolveTopLevelBlockDom(view, block.index);
                if (!dom) continue;
                const rect = dom.getBoundingClientRect();
                const mid = rect.top + rect.height / 2;
                if (dragEvent.clientY < mid) {
                    chosen = {
                        targetIndex: block.index,
                        top: rect.top - offsetTop - 1,
                        left: pmRect.left - offsetLeft,
                        width: pmRect.width,
                    };
                    break;
                }
                chosen = {
                    targetIndex: block.index + 1,
                    top: rect.bottom - offsetTop + 1,
                    left: pmRect.left - offsetLeft,
                    width: pmRect.width,
                };
            }
            setDropIndicator(chosen);
        };

        const cleanup = () => {
            document.removeEventListener("dragover", onDragOver);
            document.removeEventListener("drop", onDrop);
            document.removeEventListener("dragend", cleanup);
            draggingIndexRef.current = null;
            setDropIndicator(null);
        };

        const onDrop = (dropEvent: DragEvent) => {
            dropEvent.preventDefault();
            const fromIndex = draggingIndexRef.current;
            if (fromIndex === null) {
                cleanup();
                return;
            }
            const blocks = listTopLevelBlocks(view.state.doc);
            let rawTarget = blocks.length;
            for (const block of blocks) {
                const dom = resolveTopLevelBlockDom(view, block.index);
                if (!dom) continue;
                const rect = dom.getBoundingClientRect();
                if (dropEvent.clientY < rect.top + rect.height / 2) {
                    rawTarget = block.index;
                    break;
                }
            }
            const adjustedTarget = rawTarget > fromIndex
                ? rawTarget - 1
                : rawTarget;
            if (adjustedTarget !== fromIndex) {
                moveTopLevelBlock(view, fromIndex, adjustedTarget);
            }
            cleanup();
        };

        document.addEventListener("dragover", onDragOver);
        document.addEventListener("drop", onDrop);
        document.addEventListener("dragend", cleanup);
    };

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!enabled || !target) return null;

    const runAction = (fn: (view: EditorView, index: number) => void) => {
        const view = getView();
        if (!view || !hovered) return;
        fn(view, hovered.index);
        setMenuOpen(false);
        setHovered(null);
    };

    return createPortal(
        <>
            {hovered && (
                <button
                    ref={handleRef}
                    type="button"
                    draggable
                    className="editor-block-handle inline-flex h-[24px] w-[22px] cursor-grab items-center justify-center rounded-[var(--radius-inline-code)] border-0 bg-transparent p-0 text-[var(--muted)]"
                    style={{
                        top: `${hovered.top}px`,
                        left: `${hovered.left}px`,
                    }}
                    aria-label="块操作与拖拽排序"
                    aria-expanded={menuOpen}
                    title="拖拽排序，或点击打开块菜单"
                    onDragStart={handleDragStart}
                    onClick={() => setMenuOpen((v) => !v)}
                >
                    <GripVertical
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                </button>
            )}
            {hovered && menuOpen && (
                <div
                    ref={menuRef}
                    className="editor-block-menu flex min-w-[156px] flex-col gap-[2px] rounded bg-[var(--surface-l3)] p-1"
                    role="menu"
                    aria-label="块操作菜单"
                    style={{
                        top: `${hovered.top + 28}px`,
                        left: `${Math.max(12, hovered.left)}px`,
                    }}
                    onPointerDown={(e) => e.preventDefault()}
                >
                    <button
                        type="button"
                        role="menuitem"
                        className="editor-block-menu__item flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-inline-code)] border-0 bg-transparent px-2 py-[6px] text-left text-[length:var(--font-metadata-size)] text-[var(--foreground)]"
                        onClick={() =>
                            runAction((v, i) =>
                                insertParagraphNearBlock(v, i, "before")
                            )}
                    >
                        <Plus
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>上方插入段落</span>
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        className="editor-block-menu__item flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-inline-code)] border-0 bg-transparent px-2 py-[6px] text-left text-[length:var(--font-metadata-size)] text-[var(--foreground)]"
                        onClick={() =>
                            runAction((v, i) =>
                                insertParagraphNearBlock(v, i, "after")
                            )}
                    >
                        <Plus
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>下方插入段落</span>
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        className="editor-block-menu__item flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-inline-code)] border-0 bg-transparent px-2 py-[6px] text-left text-[length:var(--font-metadata-size)] text-[var(--foreground)]"
                        disabled={hovered.index <= 0}
                        onClick={() =>
                            runAction((v, i) =>
                                moveTopLevelBlock(v, i, i - 1)
                            )}
                    >
                        <ArrowUp
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>向上移动</span>
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        className="editor-block-menu__item flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-inline-code)] border-0 bg-transparent px-2 py-[6px] text-left text-[length:var(--font-metadata-size)] text-[var(--foreground)]"
                        disabled={hovered.index >= hovered.blockCount - 1}
                        onClick={() =>
                            runAction((v, i) =>
                                moveTopLevelBlock(v, i, i + 1)
                            )}
                    >
                        <ArrowDown
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>向下移动</span>
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        className="editor-block-menu__item flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-inline-code)] border-0 bg-transparent px-2 py-[6px] text-left text-[length:var(--font-metadata-size)] text-[var(--foreground)]"
                        onClick={() =>
                            runAction((v, i) => duplicateTopLevelBlock(v, i))}
                    >
                        <Copy
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>复制块</span>
                    </button>
                    <div
                        className="mx-1 my-[3px] h-px bg-[var(--border-subtle)]"
                        role="separator"
                    />
                    <button
                        type="button"
                        role="menuitem"
                        className="editor-block-menu__item flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-inline-code)] border-0 bg-transparent px-2 py-[6px] text-left text-[length:var(--font-metadata-size)] text-[var(--danger)]"
                        onClick={() =>
                            runAction((v, i) => deleteTopLevelBlock(v, i))}
                    >
                        <Trash2
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>删除块</span>
                    </button>
                </div>
            )}
            {dropIndicator && (
                <div
                    className="editor-block-drop-indicator pointer-events-none h-[2px] rounded-full bg-[var(--accent)]"
                    aria-hidden="true"
                    style={{
                        top: `${dropIndicator.top}px`,
                        left: `${dropIndicator.left}px`,
                        width: `${dropIndicator.width}px`,
                    }}
                />
            )}
        </>,
        target,
    );
}
