import { type RefObject, useLayoutEffect } from "react";

interface Anchor {
    target: Node;
    character?: number;
    offset: number;
}

// A live Range resets to offset 0 when React updates nodeValue. Store the
// character index instead and measure that same line after each streamed append.
function lineRect(range: Range, target: Node, character: number) {
    range.setStart(target, character);
    range.collapse(true);
    return range.getBoundingClientRect();
}

function capture(root: HTMLElement, range: Range): Anchor | undefined {
    const rect = root.getBoundingClientRect();
    const x = rect.left + rect.width * 0.38;
    const y = rect.top + Math.min(32, rect.height / 2);
    const hit = document.elementFromPoint(x, y);
    const row = hit?.closest("[data-message-id]");
    if (!row || !root.contains(row)) return;
    const caret = document.caretPositionFromPoint?.(x, y);
    if (caret && caret.offsetNode.nodeType === Node.TEXT_NODE && row.contains(caret.offsetNode)) {
        const line = lineRect(range, caret.offsetNode, caret.offset);
        if (line.height) return { target: caret.offsetNode, character: caret.offset, offset: line.top - rect.top };
    }
    const target = hit?.closest("p, li, pre, tr, blockquote") ?? row;
    return { target, offset: target.getBoundingClientRect().top - rect.top };
}

export function useReadingAnchor(
    viewport: RefObject<HTMLDivElement | null>,
    content: RefObject<HTMLDivElement | null>,
    conversationId: string | null,
    empty: boolean,
) {
    useLayoutEffect(() => {
        const root = viewport.current;
        const body = content.current;
        if (empty || !root || !body || typeof ResizeObserver === "undefined") return;
        const range = root.ownerDocument.createRange();
        let frame = 0;
        let anchor: Anchor | undefined;
        let following = false;
        function remember() {
            frame = 0;
            if (!root?.clientHeight) return;
            following = root.scrollHeight - root.clientHeight - root.scrollTop <= 3;
            anchor = following ? undefined : capture(root, range);
        }
        function scrolled() {
            if (!frame) frame = requestAnimationFrame(remember);
        }
        const observer = new ResizeObserver(() => {
            // Explicit scroll, locate and branch navigation win over a resize.
            if (frame || !root.clientHeight) return;
            if (following) root.scrollTop = root.scrollHeight;
            else if (anchor && body.contains(anchor.target)) {
                const { target, character, offset } = anchor;
                const rect = target instanceof Element ? target.getBoundingClientRect()
                    : character !== undefined && character <= (target.nodeValue?.length ?? 0)
                        ? lineRect(range, target, character) : undefined;
                if (rect?.height) {
                    const delta = rect.top - root.getBoundingClientRect().top - offset;
                    if (Math.abs(delta) > 1) root.scrollTop += delta;
                }
            }
            remember();
        });
        observer.observe(root);
        observer.observe(body);
        root.addEventListener("scroll", scrolled, { passive: true });
        return () => {
            cancelAnimationFrame(frame);
            observer.disconnect();
            root.removeEventListener("scroll", scrolled);
        };
    }, [viewport, content, conversationId, empty]);
}
