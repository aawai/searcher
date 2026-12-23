import { type RefObject, useEffect } from "react";

/** Tracks whether a scroll container has content scrolled past its top or bottom edge. */
export function useScrollEdges(
    ref: RefObject<HTMLElement | null>,
    deps: readonly unknown[] = [],
): void {
    useEffect(() => {
        const el = ref.current;
        if (!el) return;
        const update = () => {
            const top = el.scrollTop > 1;
            const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
            if (top) el.setAttribute("data-scrolled-top", "true");
            else el.removeAttribute("data-scrolled-top");
            if (bottom) el.setAttribute("data-scrolled-bottom", "true");
            else el.removeAttribute("data-scrolled-bottom");
        };
        update();
        el.addEventListener("scroll", update, { passive: true });
        const observer = typeof ResizeObserver === "function"
            ? new ResizeObserver(update)
            : null;
        observer?.observe(el);
        const content = el.firstElementChild;
        if (content) observer?.observe(content);
        return () => {
            el.removeEventListener("scroll", update);
            observer?.disconnect();
        };
    }, [ref, ...deps]);
}
