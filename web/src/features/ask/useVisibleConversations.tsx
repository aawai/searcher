import { type KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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

export function useConversationKeys(selector: string, expand?: () => void, loading = false) {
    const pending = useRef<{ container: HTMLElement; from: HTMLElement } | null>(null);
    useLayoutEffect(() => {
        if (loading || !pending.current) return;
        const request = pending.current;
        pending.current = null;
        if (request.from.ownerDocument.activeElement !== request.from) return;
        const buttons = request.container.querySelectorAll<HTMLElement>(selector);
        const index = Array.prototype.indexOf.call(buttons, request.from);
        if (index >= 0) buttons[index + 1]?.focus();
    });
    return (event: KeyboardEvent<HTMLElement>) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
        const from = event.target as HTMLElement;
        if (!from.matches(selector)) return;
        const container = event.currentTarget;
        if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
        const buttons = container.querySelectorAll<HTMLElement>(selector);
        const index = Array.prototype.indexOf.call(buttons, from);
        if (index < 0) return;
        // Nested rows participate in the whole sidebar's keyboard order except
        // when the next space conversation has not been mounted yet.
        const advance = event.key === "ArrowDown" && index === buttons.length - 1 && expand;
        if (!advance && container.parentElement?.closest(".ask-sidebar__list")) return;
        event.preventDefault();
        event.stopPropagation();
        if (advance) {
            pending.current = { from, container };
            advance();
        } else if (event.key === "Home") buttons[0].focus();
        else if (event.key === "End") buttons[buttons.length - 1].focus();
        else buttons[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
    };
}
