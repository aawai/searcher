import { type RefObject, useEffect } from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";

/**
 * Activates a visible background window on pointerdown inside its DOM subtree.
 * Uses a native capture listener because library windows (`apps`, `notes`)
 * portal their content and toolbar from `DesktopHost`, so React's
 * `onPointerDownCapture` on the frame never receives those presses.
 */
export function useWindowPointerActivation(
    frame: RefObject<HTMLElement | null>,
    enabled: boolean,
    onActivate: () => void,
) {
    const enabledRef = useCommittedRef(enabled);
    const onActivateRef = useCommittedRef(onActivate);

    useEffect(() => {
        const node = frame.current;
        if (!node) return;
        const onPointerDown = (event: globalThis.PointerEvent) => {
            if (!enabledRef.current) return;
            const target = event.target instanceof Element
                ? event.target
                : event.target instanceof Node
                ? event.target.parentElement
                : null;
            // Closing or minimizing a background window must not
            // activate it, change history, or steal the current focus.
            if (target?.closest("[data-window-dismiss]")) {
                event.preventDefault();
                return;
            }
            onActivateRef.current();
        };
        node.addEventListener("pointerdown", onPointerDown, true);
        return () =>
            node.removeEventListener("pointerdown", onPointerDown, true);
    }, [frame, enabledRef, onActivateRef]);
}
