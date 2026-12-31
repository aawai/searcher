import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/button.tsx";

const batch = 40;

function ConversationBoundary({ expand }: { expand: () => void }) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (typeof IntersectionObserver === "undefined") return;
        const observer = new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) expand();
        });
        observer.observe(ref.current!);
        return () => observer.disconnect();
    }, [expand]);
    return typeof IntersectionObserver === "undefined" ? (
        <Button variant="ghost" onClick={expand}>显示更多对话</Button>
    ) : (
        <div ref={ref} aria-hidden="true" className="h-px shrink-0" />
    );
}

export function useVisibleConversations<T extends { id: string }>(
    rows: T[] | undefined,
    scope: string | null,
    activeId?: string | null,
) {
    const activeIndex = useMemo(
        () => activeId && rows ? rows.findIndex((item) => item.id === activeId) : -1,
        [rows, activeId],
    );
    const [window, setWindow] = useState({ scope, limit: batch });
    const limit = Math.max(window.scope === scope ? window.limit : batch, activeIndex + 10);
    if (window.scope !== scope || window.limit !== limit) setWindow({ scope, limit });
    const items = useMemo(() => rows && rows.length > limit ? rows.slice(0, limit) : rows, [rows, limit]);
    const expand = useCallback(() => {
        setWindow((current) => current.scope === scope && current.limit === limit
            ? { scope, limit: limit + batch } : current);
    }, [scope, limit]);
    const hasMore = !!rows && rows.length > limit;
    const boundary = useMemo(() => hasMore ? (
        <ConversationBoundary expand={expand} />
    ) : null, [hasMore, expand]);
    return { items, boundary, activeIndex, expand: hasMore ? expand : undefined };
}
