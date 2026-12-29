import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
import {
    resolveBlockHandleHorizontalBounds,
    resolveBlockMenuPosition,
    resolveClippedBlockHandleTop,
} from "./editor-overlay-position.ts";

const HANDLE_HEIGHT = 24;
const DEFAULT_MENU_HEIGHT = 208;
const MENU_WIDTH = 164;

export const BLOCK_DRAG_MIME = "application/x-searcher-block-index";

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

function measureHorizontalLayout(
    view: EditorView,
    hostLeft: number | null,
) {
    const pmRect = view.dom.getBoundingClientRect();
    const inPageMode = Boolean(
        view.dom.closest?.('.pagination-viewport[data-mode="page"]'),
    );
    if (!inPageMode) {
        return {
            pmRect,
            ...resolveBlockHandleHorizontalBounds({
                pmRect,
                hostLeft,
                inPageMode: false,
            }),
        };
    }
    const win = view.dom.ownerDocument.defaultView;
    const style = win?.getComputedStyle(view.dom);
    return {
        pmRect,
        ...resolveBlockHandleHorizontalBounds({
            pmRect,
            hostLeft,
            inPageMode: true,
            cssWidth: Number.parseFloat(style?.width ?? "0") || 0,
            cssPaddingLeft: Number.parseFloat(style?.paddingLeft ?? "0") || 0,
            cssPaddingRight: Number.parseFloat(style?.paddingRight ?? "0") || 0,
        }),
    };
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
    const [menuHeight, setMenuHeight] = useState(DEFAULT_MENU_HEIGHT);
    const draggingIndexRef = useRef<number | null>(null);
    const cleanupDragRef = useRef<(() => void) | null>(null);
    const handleRef = useRef<HTMLButtonElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!enabled) {
            cleanupDragRef.current?.();
        }
    }, [enabled]);

    useEffect(() => () => {
        cleanupDragRef.current?.();
    }, []);

    useLayoutEffect(() => {
        if (!menuOpen) {
            if (menuHeight !== DEFAULT_MENU_HEIGHT) {
                setMenuHeight(DEFAULT_MENU_HEIGHT);
            }
            return;
        }
        if (!menuRef.current) return;
        const measured = Math.max(
            menuRef.current.scrollHeight,
            menuRef.current.offsetHeight,
        );
        if (measured > 0 && Math.abs(measured - menuHeight) > 1) {
            setMenuHeight(measured);
        }
    }, [menuOpen, menuHeight]);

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
        const editorContainer =
            root.closest<HTMLElement>(".document-editor-container") ?? root;
        const scrollParent = root.closest(".document-editor-scroll-area");

        const handleMouseMove = (event: MouseEvent) => {
            if (menuOpen || draggingIndexRef.current !== null) return;
            const targetNode = event.target;
            if (!(targetNode instanceof Node)) {
                setHovered(null);
                return;
            }
            if (handleRef.current?.contains(targetNode)) return;
            if (
                !editorContainer.contains(targetNode) ||
                (scrollParent && !scrollParent.contains(targetNode))
            ) {
                setHovered(null);
                return;
            }
            const clipRect = scrollParent?.getBoundingClientRect();
            if (
                clipRect &&
                (event.clientY < clipRect.top ||
                    event.clientY > clipRect.bottom)
            ) {
                setHovered(null);
                return;
            }
            const view = getView();
            if (!view || view.isDestroyed) return;
            const hostRect = portalContainer?.getBoundingClientRect();
            const layout = measureHorizontalLayout(
                view,
                hostRect ? hostRect.left : null,
            );
            const { pmRect } = layout;
            if (
                pmRect.width === 0 ||
                pmRect.height === 0 ||
                event.clientX < layout.hoverMinX ||
                event.clientX > layout.hoverMaxX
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
                const visTop = clipRect
                    ? Math.max(rect.top, clipRect.top)
                    : rect.top;
                const visBottom = clipRect
                    ? Math.min(rect.bottom, clipRect.bottom)
                    : rect.bottom;
                if (visBottom <= visTop) continue;
                if (
                    event.clientY >= visTop - 4 &&
                    event.clientY <= visBottom + 4
                ) {
                    const viewportTop = clipRect
                        ? resolveClippedBlockHandleTop(
                            rect,
                            clipRect,
                            HANDLE_HEIGHT,
                            2,
                        )
                        : rect.top + 2;
                    if (viewportTop === null) {
                        setHovered(null);
                        return;
                    }
                    const left = layout.handleLeft;
                    const top = hostRect
                        ? viewportTop - hostRect.top
                        : viewportTop;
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
        const view = getView();
        if (!hovered || !view || view.isDestroyed) return;
        cleanupDragRef.current?.();
        draggingIndexRef.current = hovered.index;
        setMenuOpen(false);
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(BLOCK_DRAG_MIME, String(hovered.index));

        let lastChosenTarget: number | null = null;

        const onDragOver = (dragEvent: DragEvent) => {
            if (draggingIndexRef.current === null) return;
            dragEvent.preventDefault();
            dragEvent.stopPropagation();
            if (dragEvent.dataTransfer) {
                dragEvent.dataTransfer.dropEffect = "move";
            }
            const blocks = listTopLevelBlocks(view.state.doc);
            const hostRect = portalContainer?.getBoundingClientRect();
            const clipRect = editorRootRef.current
                ?.closest(".document-editor-scroll-area")
                ?.getBoundingClientRect();
            const offsetTop = hostRect?.top ?? 0;
            const offsetLeft = hostRect?.left ?? 0;
            const layout = measureHorizontalLayout(
                view,
                hostRect ? hostRect.left : null,
            );
            const indicatorLeft = layout.contentLeft - offsetLeft;
            const indicatorWidth = Math.max(
                0,
                layout.contentRight - layout.contentLeft,
            );
            let chosen: DropIndicator | null = null;
            for (const block of blocks) {
                const dom = resolveTopLevelBlockDom(view, block.index);
                if (!dom) continue;
                const rect = dom.getBoundingClientRect();
                if (
                    clipRect &&
                    (rect.bottom <= clipRect.top ||
                        rect.top >= clipRect.bottom)
                ) {
                    continue;
                }
                const mid = rect.top + rect.height / 2;
                if (dragEvent.clientY < mid) {
                    chosen = {
                        targetIndex: block.index,
                        top: rect.top - offsetTop - 1,
                        left: indicatorLeft,
                        width: indicatorWidth,
                    };
                    break;
                }
                chosen = {
                    targetIndex: block.index + 1,
                    top: rect.bottom - offsetTop + 1,
                    left: indicatorLeft,
                    width: indicatorWidth,
                };
            }
            if (chosen && clipRect) {
                const minIndicatorTop = clipRect.top - offsetTop;
                const maxIndicatorTop = clipRect.bottom - offsetTop - 2;
                if (maxIndicatorTop < minIndicatorTop) {
                    chosen = null;
                } else {
                    chosen = {
                        ...chosen,
                        top: Math.max(
                            minIndicatorTop,
                            Math.min(maxIndicatorTop, chosen.top),
                        ),
                    };
                }
            }
            lastChosenTarget = chosen ? chosen.targetIndex : null;
            setDropIndicator(chosen);
        };

        const cleanup = () => {
            document.removeEventListener("dragover", onDragOver, true);
            document.removeEventListener("drop", onDrop, true);
            document.removeEventListener("dragend", cleanup, true);
            cleanupDragRef.current = null;
            draggingIndexRef.current = null;
            lastChosenTarget = null;
            setDropIndicator(null);
            setHovered(null);
        };

        const onDrop = (dropEvent: DragEvent) => {
            const fromIndex = draggingIndexRef.current;
            if (fromIndex === null) return;
            dropEvent.preventDefault();
            dropEvent.stopPropagation();
            let rawTarget: number;
            if (lastChosenTarget !== null) {
                rawTarget = lastChosenTarget;
            } else {
                const blocks = listTopLevelBlocks(view.state.doc);
                const clipRect = editorRootRef.current
                    ?.closest(".document-editor-scroll-area")
                    ?.getBoundingClientRect();
                rawTarget = blocks.length;
                for (const block of blocks) {
                    const dom = resolveTopLevelBlockDom(view, block.index);
                    if (!dom) continue;
                    const rect = dom.getBoundingClientRect();
                    if (
                        clipRect &&
                        (rect.bottom <= clipRect.top ||
                            rect.top >= clipRect.bottom)
                    ) {
                        continue;
                    }
                    if (dropEvent.clientY < rect.top + rect.height / 2) {
                        rawTarget = block.index;
                        break;
                    }
                }
            }
            const adjustedTarget = rawTarget > fromIndex
                ? rawTarget - 1
                : rawTarget;
            if (adjustedTarget !== fromIndex) {
                moveTopLevelBlock(view, fromIndex, adjustedTarget);
                view.focus();
            }
            cleanup();
        };

        cleanupDragRef.current = cleanup;
        document.addEventListener("dragover", onDragOver, true);
        document.addEventListener("drop", onDrop, true);
        document.addEventListener("dragend", cleanup, true);
    };

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!enabled || !target) return null;

    const runAction = (fn: (view: EditorView, index: number) => void) => {
        const view = getView();
        if (!view || !hovered) return;
        fn(view, hovered.index);
        view.focus();
        setMenuOpen(false);
        setHovered(null);
    };

    const menuPosition = (() => {
        if (!hovered || !menuOpen) return null;
        const hostRect = portalContainer?.getBoundingClientRect();
        const hostWidth = hostRect?.width || (globalThis.innerWidth || 1200);
        const hostHeight = hostRect?.height || (globalThis.innerHeight || 800);
        const scrollRect = editorRootRef.current
            ?.closest(".document-editor-scroll-area")
            ?.getBoundingClientRect();
        const bottomLimit = scrollRect
            ? (hostRect ? scrollRect.bottom - hostRect.top : scrollRect.bottom) -
                8
            : hostHeight - 8;
        return resolveBlockMenuPosition({
            anchorTop: hovered.top,
            anchorLeft: hovered.left,
            menuWidth: MENU_WIDTH,
            menuHeight,
            hostWidth,
            hostHeight,
            bottomLimit,
            handleHeight: HANDLE_HEIGHT,
            gap: 4,
            padding: 8,
        });
    })();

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
            {hovered && menuOpen && menuPosition && (
                <div
                    ref={menuRef}
                    className="editor-block-menu flex max-h-[calc(100%-16px)] min-w-[156px] flex-col gap-[2px] overflow-y-auto rounded bg-[var(--surface-l3)] p-1"
                    role="menu"
                    aria-label="块操作菜单"
                    style={{
                        top: `${menuPosition.top}px`,
                        left: `${menuPosition.left}px`,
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
