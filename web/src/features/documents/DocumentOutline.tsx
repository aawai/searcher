import { useEffect, useRef } from "react";
import { ChevronDown, ChevronRight, X } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import type { DocumentOutlineItem } from "./editor-content.ts";

export interface DocumentOutlineProps {
    outline: DocumentOutlineItem[];
    active: number;
    collapsed: ReadonlySet<number>;
    onToggle?: (index: number) => void;
    onSelectHeading: (index: number) => void;
    onClose?: () => void;
}

export function DocumentOutline({
    outline,
    active,
    collapsed,
    onToggle,
    onSelectHeading,
    onClose,
}: DocumentOutlineProps) {
    const current = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const button = current.current;
        const panel = button?.closest("aside");
        if (!button || !panel || panel.contains(document.activeElement)) return;
        const item = button.getBoundingClientRect();
        const bounds = panel.getBoundingClientRect();
        if (item.top < bounds.top || item.bottom > bounds.bottom) {
            panel.scrollTop += item.top - bounds.top - bounds.height / 2;
        }
    }, [active]);
    const counts = new Map<string, number>();
    for (const item of outline)
        counts.set(item.text, (counts.get(item.text) ?? 0) + 1);
    let hiddenBelow = 7;
    return (
        <aside
            className="document-outline-sidebar box-border flex h-full flex-none flex-col gap-[var(--space-control-gap)] overflow-y-auto bg-[var(--surface-l3)] p-[var(--space-3)]"
            aria-label="文档大纲"
        >
            <div className="flex min-h-[var(--control-height)] items-center justify-between gap-2">
                <h3 className="m-0 text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold tracking-[var(--tracking-heading)] text-[var(--foreground)]">
                    大纲
                </h3>
                {onClose && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="收起大纲"
                        onClick={onClose}
                    >
                        <X size="1em" className="icon-sm" />
                    </Button>
                )}
            </div>
            {outline.length === 0 ? (
                <p className="m-0 py-[var(--space-4)] text-center text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] text-[var(--muted)]">
                    暂无标题
                </p>
            ) : (
                <ul className="m-0 flex list-none flex-col gap-1 p-0">
                    {outline.map((item) => {
                        if (item.level > hiddenBelow) return null;
                        const folded = collapsed.has(item.index);
                        hiddenBelow = folded ? item.level : 7;
                        const isActive = item.index === active;
                        const label =
                            (counts.get(item.text) ?? 0) > 1
                                ? `${item.text}（第 ${item.index + 1} 节）`
                                : item.text;
                        const Arrow = folded ? ChevronRight : ChevronDown;
                        return (
                            <li
                                className="flex min-w-0 items-center"
                                key={`${item.index}-${item.level}`}
                                style={{
                                    paddingInlineStart: `calc(var(--space-2) * ${item.level - 1})`,
                                }}
                            >
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    aria-expanded={!folded}
                                    aria-label={`${folded ? "展开" : "折叠"}${label}`}
                                    disabled={!onToggle}
                                    onClick={() => onToggle?.(item.index)}
                                >
                                    <Arrow className="icon-sm" />
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    className="document-outline-item-btn h-auto min-w-0 flex-1 justify-start"
                                    data-level={item.level}
                                    ref={isActive ? current : undefined}
                                    aria-current={
                                        isActive ? "location" : undefined
                                    }
                                    title={label}
                                    onClick={() => onSelectHeading(item.index)}
                                >
                                    <span className="truncate">{label}</span>
                                </Button>
                            </li>
                        );
                    })}
                </ul>
            )}
        </aside>
    );
}
