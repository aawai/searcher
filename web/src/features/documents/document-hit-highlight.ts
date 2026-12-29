import type { EditorView } from "@milkdown/prose/view";
import type { DocumentHit, FindRange } from "./document-find.ts";

// A mirror preserves the user's textarea selection (including its direction)
// and respects wrapping, proportional fallback fonts, tabs and horizontal scroll.
function sourceRange(input: HTMLTextAreaElement, hit: FindRange) {
    const mirror = document.createElement("div");
    mirror.setAttribute("aria-hidden", "true");
    const css = getComputedStyle(input);
    Object.assign(mirror.style, {
        position: "absolute",
        pointerEvents: "none",
        overflow: "hidden",
        top: `${input.offsetTop + input.clientTop}px`,
        left: `${input.offsetLeft + input.clientLeft}px`,
        width: `${input.clientWidth}px`,
        height: `${input.clientHeight}px`,
        boxSizing: "border-box",
        font: css.font,
        lineHeight: css.lineHeight,
        letterSpacing: css.letterSpacing,
        tabSize: css.tabSize,
        padding: css.padding,
        whiteSpace: css.whiteSpace,
        overflowWrap: css.overflowWrap,
        wordBreak: css.wordBreak,
        color: "transparent",
        userSelect: "none",
    });
    const mark = document.createElement("span");
    mark.className = "document-source-hit";
    mark.textContent = input.value.slice(hit.from, hit.to);
    mirror.append(
        input.value.slice(0, hit.from),
        mark,
        input.value.slice(hit.to),
    );
    input.after(mirror);
    const sync = () => {
        mirror.scrollTop = input.scrollTop;
        mirror.scrollLeft = input.scrollLeft;
    };
    input.scrollTop = mark.offsetTop - input.clientHeight / 2;
    input.scrollLeft = mark.offsetLeft - input.clientWidth / 2;
    sync();
    input.addEventListener("scroll", sync);
    return {
        rect: () => mark.getBoundingClientRect(),
        cleanup() {
            input.removeEventListener("scroll", sync);
            mirror.remove();
        },
    };
}

export function scrollSourceHeading(
    input: HTMLTextAreaElement,
    position: number,
) {
    sourceRange(input, { from: position, to: position + 1 }).cleanup();
}

function richRange(view: EditorView, hit: DocumentHit) {
    const range = document.createRange();
    const node = hit.label && view.nodeDOM(hit.from);
    const text =
        node instanceof Element &&
        node.querySelector(
            ".document-attachment-card__name, .document-image-caption",
        )?.firstChild;
    if (hit.label && text instanceof Text && hit.label.to <= text.length) {
        range.setStart(text, hit.label.from);
        range.setEnd(text, hit.label.to);
    } else {
        const start = view.domAtPos(hit.from, 1);
        const end = view.domAtPos(hit.to, -1);
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
    }
    if (globalThis.CSS?.highlights) {
        const active = CSS.highlights.get("document-hit") ?? new Highlight();
        active.add(range);
        CSS.highlights.set("document-hit", active);
        return {
            rect: () => range.getBoundingClientRect(),
            cleanup() {
                active.delete(range);
                if (!active.size) CSS.highlights.delete("document-hit");
            },
        };
    }
    // Older webviews lack custom highlights. Do not wrap editor-owned DOM.
    const rect = range.getBoundingClientRect();
    const box = document.createElement("div");
    box.className = "document-source-hit";
    const parent = view.dom.offsetParent ?? view.dom;
    const bounds = parent.getBoundingClientRect();
    Object.assign(box.style, {
        position: "absolute",
        pointerEvents: "none",
        top: `${rect.top - bounds.top}px`,
        left: `${rect.left - bounds.left}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
    });
    parent.append(box);
    return {
        rect: () => range.getBoundingClientRect(),
        cleanup: () => box.remove(),
    };
}

export function highlightDocumentHit(
    target: EditorView | HTMLTextAreaElement,
    area: HTMLElement,
    hit: DocumentHit,
) {
    let active: { rect(): DOMRect; cleanup(): void } | undefined;
    let frame = 0;
    function position() {
        active?.cleanup();
        active = undefined;
        if (
            !(target instanceof HTMLTextAreaElement) &&
            (target.isDestroyed || target.state.doc.content.size < hit.to)
        )
            return;
        active =
            target instanceof HTMLTextAreaElement
                ? sourceRange(target, hit)
                : richRange(target, hit);
        const rect = active.rect();
        const viewport = area.getBoundingClientRect();
        if (rect.top < viewport.top || rect.bottom > viewport.bottom) {
            area.scrollTop +=
                rect.top - viewport.top - (viewport.height - rect.height) / 2;
        }
        if (rect.left < viewport.left || rect.right > viewport.right) {
            area.scrollLeft +=
                rect.left - viewport.left - (viewport.width - rect.width) / 2;
        }
    }
    const observer = new ResizeObserver(() => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(position);
    });
    observer.observe(
        target instanceof HTMLTextAreaElement ? target : target.dom,
    );
    observer.observe(area);
    return () => {
        observer.disconnect();
        cancelAnimationFrame(frame);
        active?.cleanup();
    };
}
