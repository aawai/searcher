import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import {
    CodeXml,
    Heading1,
    Heading2,
    Heading3,
    Image,
    List,
    ListChecks,
    ListOrdered,
    Minus,
    Pilcrow,
    Quote,
    SeparatorHorizontal,
    Table,
    type LucideIcon,
} from "lucide-react";

import type { SlashMenuItem } from "./slash-menu.ts";
import { toLocalAnchorBox } from "./editor-overlay-position.ts";

const ITEM_ICONS: Record<string, LucideIcon> = {
    paragraph: Pilcrow,
    heading1: Heading1,
    heading2: Heading2,
    heading3: Heading3,
    bulletList: List,
    orderedList: ListOrdered,
    taskList: ListChecks,
    blockquote: Quote,
    codeBlock: CodeXml,
    table: Table,
    image: Image,
    horizontalRule: Minus,
    pagebreak: SeparatorHorizontal,
};

export interface EditorSlashMenuProps {
    items: readonly SlashMenuItem[];
    activeIndex: number;
    position: { top: number; left: number };
    portalContainer?: HTMLElement | null;
    onHoverIndex: (index: number) => void;
    onSelect: (item: SlashMenuItem) => void;
}

export function EditorSlashMenu({
    items,
    activeIndex,
    position,
    portalContainer,
    onHoverIndex,
    onSelect,
}: EditorSlashMenuProps) {
    const listRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const activeEl = listRef.current?.querySelector<HTMLElement>(
            `[data-slash-index="${activeIndex}"]`,
        );
        activeEl?.scrollIntoView({ block: "nearest" });
    }, [activeIndex]);

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!target) return null;

    const menuHeight = 320;
    const local = toLocalAnchorBox(portalContainer, {
        top: position.top - 24,
        bottom: position.top,
        left: position.left,
        right: position.left,
    });
    const flipAbove = local.bottom + menuHeight > local.hostHeight - 12 &&
        local.top > menuHeight + 16;
    const top = flipAbove
        ? Math.max(8, local.top - menuHeight - 6)
        : Math.max(8, Math.min(Math.max(8, local.hostHeight - 80), local.bottom));
    const left = Math.max(
        8,
        Math.min(Math.max(8, local.hostWidth - 256), local.left),
    );

    return createPortal(
        <div
            ref={listRef}
            className="editor-slash-menu flex max-h-[320px] w-[248px] flex-col gap-[2px] overflow-y-auto rounded bg-[var(--surface-l3)] p-1"
            role="listbox"
            aria-label="插入块命令"
            style={{ top: `${top}px`, left: `${left}px` }}
            onPointerDown={(e) => e.preventDefault()}
        >
            {items.length === 0
                ? (
                    <div className="p-[var(--space-3)] text-center text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                        没有匹配的命令
                    </div>
                )
                : (
                    items.map((item, idx) => {
                        const Icon = ITEM_ICONS[item.id] ?? Pilcrow;
                        const active = idx === activeIndex;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                role="option"
                                aria-selected={active}
                                data-slash-index={idx}
                                className={`editor-slash-menu__item flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-inline-code)] border-0 bg-transparent px-2 py-[6px] text-left text-[var(--foreground)]${
                                    active ? " is-active" : ""
                                }`}
                                onMouseEnter={() => onHoverIndex(idx)}
                                onClick={() => onSelect(item)}
                            >
                                <span
                                    className="inline-flex h-[26px] w-[26px] flex-none items-center justify-center rounded-[var(--radius-inline-code)] border border-[var(--border-subtle)] bg-[var(--surface-code-well)] text-[var(--foreground)]"
                                    aria-hidden="true"
                                >
                                    <Icon size="1em" className="icon-md" />
                                </span>
                                <span className="flex min-w-0 flex-col">
                                    <span className="text-[length:var(--font-body-size)] leading-[1.3] font-medium">
                                        {item.label}
                                    </span>
                                    <span className="truncate text-[length:var(--font-metadata-size)] leading-[1.25] text-[var(--muted)]">
                                        {item.description}
                                    </span>
                                </span>
                            </button>
                        );
                    })
                )}
        </div>,
        target,
    );
}
