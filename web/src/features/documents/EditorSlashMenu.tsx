import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
    type LucideIcon,
    Minus,
    Paperclip,
    Pilcrow,
    Quote,
    SeparatorHorizontal,
    Table,
} from "lucide-react";

import {
    SLASH_MENU_GROUP_LABELS,
    type SlashMenuGroup,
    type SlashMenuItem,
} from "./slash-menu.ts";
import {
    resolveSlashMenuPosition,
    toLocalAnchorBox,
} from "./editor-overlay-position.ts";

export const SLASH_MENU_ITEM_ICONS: Record<string, LucideIcon> = {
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
    attachment: Paperclip,
    horizontalRule: Minus,
    pagebreak: SeparatorHorizontal,
};

const MENU_WIDTH = 232;
const MAX_MENU_HEIGHT = 368;
const ESTIMATED_ROW_HEIGHT = 32;
const ESTIMATED_GROUP_HEIGHT = 24;
const ESTIMATED_EMPTY_HEIGHT = 48;

interface SlashMenuSection {
    group: SlashMenuGroup;
    items: Array<{ item: SlashMenuItem; flatIndex: number }>;
}

function groupSlashItems(items: readonly SlashMenuItem[]): SlashMenuSection[] {
    const sections: SlashMenuSection[] = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const last = sections[sections.length - 1];
        if (last && last.group === item.group) {
            last.items.push({ item, flatIndex: i });
        } else {
            sections.push({
                group: item.group,
                items: [{ item, flatIndex: i }],
            });
        }
    }
    return sections;
}

export interface EditorSlashMenuProps {
    items: readonly SlashMenuItem[];
    activeIndex: number;
    position: { top: number; bottom?: number; left: number };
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
    const [measured, setMeasured] = useState<
        { key: string; height: number } | null
    >(null);
    const itemsKey = items.map((item) => item.id).join(",");

    useLayoutEffect(() => {
        const el = listRef.current;
        if (!el) return;
        const height = Math.min(
            MAX_MENU_HEIGHT,
            Math.max(el.scrollHeight, el.offsetHeight),
        );
        if (height <= 0) return;
        setMeasured((prev) =>
            prev && prev.key === itemsKey && Math.abs(prev.height - height) <= 1
                ? prev
                : { key: itemsKey, height }
        );
    }, [itemsKey]);

    useEffect(() => {
        const activeEl = listRef.current?.querySelector<HTMLElement>(
            `[data-slash-index="${activeIndex}"]`,
        );
        activeEl?.scrollIntoView({ block: "nearest" });
    }, [activeIndex]);

    const target = portalContainer ??
        (typeof document !== "undefined" ? document.body : null);
    if (!target) return null;

    const sections = groupSlashItems(items);
    const estimatedHeight = items.length === 0
        ? ESTIMATED_EMPTY_HEIGHT
        : Math.min(
            MAX_MENU_HEIGHT,
            items.length * ESTIMATED_ROW_HEIGHT +
                sections.length * ESTIMATED_GROUP_HEIGHT +
                Math.max(0, sections.length - 1) * 9 +
                12,
        );
    const effectiveHeight = measured?.key === itemsKey
        ? measured.height
        : estimatedHeight;

    const local = toLocalAnchorBox(portalContainer, {
        top: position.bottom !== undefined ? position.top : position.top - 26,
        bottom: position.bottom !== undefined ? position.bottom : position.top,
        left: position.left,
        right: position.left,
    });
    const menuPos = resolveSlashMenuPosition({
        anchorTop: local.top,
        anchorBottom: local.bottom,
        anchorLeft: local.left,
        menuWidth: MENU_WIDTH,
        menuHeight: effectiveHeight,
        maxMenuHeight: MAX_MENU_HEIGHT,
        hostWidth: local.hostWidth,
        hostHeight: local.hostHeight,
        gap: 6,
        padding: 8,
    });

    return createPortal(
        <div
            ref={listRef}
            className="editor-slash-menu flex w-[232px] flex-col overflow-y-auto p-[5px]"
            role="listbox"
            aria-label="插入块命令"
            style={{
                top: `${menuPos.top}px`,
                left: `${menuPos.left}px`,
                maxHeight: `${menuPos.maxHeight}px`,
            }}
            onPointerDown={(e) => e.preventDefault()}
        >
            {items.length === 0
                ? (
                    <div className="px-2 py-3 text-center text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                        没有匹配的命令
                    </div>
                )
                : (
                    sections.map((section, sectionIdx) => (
                        <div
                            key={`${section.group}-${sectionIdx}`}
                            className="flex flex-col gap-[1px]"
                            role="group"
                            aria-label={SLASH_MENU_GROUP_LABELS[section.group]}
                        >
                            {sectionIdx > 0 && (
                                <div
                                    className="editor-slash-menu__separator"
                                    role="presentation"
                                />
                            )}
                            <div
                                className="editor-slash-menu__group-label"
                                aria-hidden="true"
                            >
                                {SLASH_MENU_GROUP_LABELS[section.group]}
                            </div>
                            {section.items.map(({ item, flatIndex }) => {
                                const Icon = SLASH_MENU_ITEM_ICONS[item.id] ??
                                    Pilcrow;
                                const active = flatIndex === activeIndex;
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        role="option"
                                        aria-selected={active}
                                        data-slash-index={flatIndex}
                                        data-slash-id={item.id}
                                        className={`editor-slash-menu__item flex w-full cursor-pointer items-center gap-2 rounded-[calc(var(--radius)-5px)] border-0 bg-transparent px-2 py-[5px] text-left text-[var(--foreground)]${
                                            active ? " is-active" : ""
                                        }`}
                                        onMouseEnter={() =>
                                            onHoverIndex(flatIndex)}
                                        onClick={() => onSelect(item)}
                                    >
                                        <span
                                            className="editor-slash-menu__icon inline-flex h-[18px] w-[18px] flex-none items-center justify-center text-[var(--muted)]"
                                            aria-hidden="true"
                                        >
                                            <Icon
                                                size="1em"
                                                className="icon-md"
                                            />
                                        </span>
                                        <span className="min-w-0 flex-1 truncate text-[length:var(--font-body-size)] leading-[1.35]">
                                            {item.label}
                                        </span>
                                        {item.shortcut && (
                                            <span
                                                className="editor-slash-menu__hint flex-none font-[family-name:var(--font-mono)] text-[11px] leading-none text-[var(--muted)]"
                                                aria-hidden="true"
                                            >
                                                {item.shortcut}
                                            </span>
                                        )}
                                    </button>
                                );
                            })}
                        </div>
                    ))
                )}
        </div>,
        target,
    );
}
