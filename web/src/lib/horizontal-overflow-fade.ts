/** Computes left/right horizontal overflow flags with a 2px rounding tolerance. */
export function computeHorizontalOverflow(
    scrollLeft: number,
    clientWidth: number,
    scrollWidth: number,
): { left: boolean; right: boolean } {
    if (scrollWidth <= clientWidth + 2) {
        return { left: false, right: false };
    }
    return {
        left: scrollLeft > 2,
        right: scrollLeft + clientWidth < scrollWidth - 2,
    };
}

/**
 * Syncs `data-overflow-left` / `data-overflow-right` on `wrap` as `scroller`
 * scrolls or its viewport or content resizes. Returns a cleanup that detaches
 * listeners and clears the attributes.
 */
export function bindHorizontalOverflowFade(
    wrap: HTMLElement,
    scroller: HTMLElement,
): () => void {
    const sync = () => {
        const { left, right } = computeHorizontalOverflow(
            scroller.scrollLeft,
            scroller.clientWidth,
            scroller.scrollWidth,
        );
        if (left !== (wrap.dataset.overflowLeft === "true")) {
            if (left) wrap.dataset.overflowLeft = "true";
            else delete wrap.dataset.overflowLeft;
        }
        if (right !== (wrap.dataset.overflowRight === "true")) {
            if (right) wrap.dataset.overflowRight = "true";
            else delete wrap.dataset.overflowRight;
        }
    };
    sync();
    scroller.addEventListener("scroll", sync, { passive: true });
    const observer = typeof ResizeObserver === "function"
        ? new ResizeObserver(sync)
        : null;
    observer?.observe(scroller);
    // The table or intrinsic-width code element can grow while its viewport stays fixed.
    if (scroller.firstElementChild) observer?.observe(scroller.firstElementChild);
    return () => {
        scroller.removeEventListener("scroll", sync);
        observer?.disconnect();
        delete wrap.dataset.overflowLeft;
        delete wrap.dataset.overflowRight;
    };
}
