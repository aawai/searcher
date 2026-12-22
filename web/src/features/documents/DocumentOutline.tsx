import { X } from "lucide-react";
import { Button } from "../../components/ui/button.tsx";
import type { DocumentOutlineItem } from "./editor-content.ts";

const LEVEL_PADDING_CLASS: Record<number, string> = {
    1: "pl-[var(--space-2)]",
    2: "pl-[var(--space-4)]",
    3: "pl-[var(--space-6)]",
    4: "pl-[calc(var(--space-6)+var(--space-2))]",
    5: "pl-[calc(var(--space-6)+var(--space-4))]",
    6: "pl-[calc(var(--space-6)+var(--space-6))]",
};

export interface DocumentOutlineProps {
    outline: DocumentOutlineItem[];
    onSelectHeading: (index: number) => void;
    onClose?: () => void;
}

export function DocumentOutline({
    outline,
    onSelectHeading,
    onClose,
}: DocumentOutlineProps) {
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

            {outline.length === 0
                ? (
                    <p className="m-0 py-[var(--space-4)] text-center text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] text-[var(--muted)]">
                        暂无标题
                    </p>
                )
                : (
                    <ul className="m-0 flex list-none flex-col gap-1 p-0">
                        {outline.map((item) => {
                            return (
                                <li key={`${item.index}-${item.level}`}>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        className={`document-outline-item-btn h-auto w-full justify-start truncate ${LEVEL_PADDING_CLASS[item.level] ?? ""}`}
                                        data-level={item.level}
                                        title={item.text}
                                        onClick={() =>
                                            onSelectHeading(item.index)}
                                    >
                                        {item.text}
                                    </Button>
                                </li>
                            );
                        })}
                    </ul>
                )}
        </aside>
    );
}
