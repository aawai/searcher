import { useMemo, useState } from "react";
import { Button } from "../../components/ui/button.tsx";

// Keep rich menu triggers out of the DOM until their page is opened. Search
// still runs against the whole authorized history, not the mounted page.
const pageSize = 32;
interface Page {
    index: number;
    last: number;
    change: (to: number) => void;
}
export function useConversationPage<T extends { id: string }>(
    rows: T[] | undefined,
    scope: string | null,
    active?: string | null,
) {
    const [choice, choose] = useState<{
        scope: typeof scope;
        active: typeof active;
        index: number;
    }>();
    const last = Math.max(0, Math.ceil((rows?.length ?? 0) / pageSize) - 1);
    const index = useMemo(() => {
        if (choice && choice.scope === scope && choice.active === active)
            return Math.min(choice.index, last);
        if (!active || !rows || !last) return 0;
        return Math.max(
            0,
            Math.floor(rows.findIndex((row) => row.id === active) / pageSize),
        );
    }, [active, choice, last, rows, scope]);
    const items = useMemo(
        () =>
            last ? rows?.slice(index * pageSize, (index + 1) * pageSize) : rows,
        [rows, index, last],
    );
    return {
        items,
        index,
        last,
        change: (to: number) => choose({ scope, active, index: to }),
    };
}

export function ConversationPager({ index, last, change }: Page) {
    if (!last) return null;
    return (
        <div className="flex items-center justify-between gap-1 shrink-0">
            <Button
                variant="ghost"
                data-ask-action="history-prev"
                disabled={index === 0}
                onClick={() => change(index - 1)}
            >
                上一页
            </Button>
            <small role="status">
                {index + 1} / {last + 1}
            </small>
            <Button
                variant="ghost"
                data-ask-action="history-next"
                disabled={index === last}
                onClick={() => change(index + 1)}
            >
                下一页
            </Button>
        </div>
    );
}
