import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { AiModelDto } from "../ask/types.ts";
import {
    isEditableShortcutTarget,
    matchesShortcut,
    SHORTCUTS,
} from "../shortcuts/shortcut-catalog.ts";

const LazyCommandPalette = lazy(() => import("./CommandPalette.tsx"));

function isImeComposing(
    event: Pick<KeyboardEvent, "isComposing" | "keyCode">,
): boolean {
    return Boolean(event.isComposing || event.keyCode === 229);
}

export interface CommandPaletteHostProps {
    aiModels: readonly AiModelDto[];
}

export function CommandPaletteHost({ aiModels }: CommandPaletteHostProps) {
    const [mounted, setMounted] = useState(false);
    const [open, setOpen] = useState(false);
    const [restoreFocusOnClose, setRestoreFocusOnClose] = useState(true);
    const previousFocusRef = useRef<HTMLElement | null>(null);

    const handleOpenChange = useCallback(
        (nextOpen: boolean, restoreFocus = true) => {
            setRestoreFocusOnClose(restoreFocus);
            setOpen(nextOpen);
        },
        [],
    );

    // Global Mod+K listener on document.body (bubbles after React tree listeners
    // like DocumentEditor, before document listeners like SearcherSearchInput).
    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (isImeComposing(event)) return;
            if (!matchesShortcut(event, SHORTCUTS.commandPalette.binding)) {
                return;
            }
            if (open) {
                event.preventDefault();
                handleOpenChange(false, true);
                return;
            }
            if (isEditableShortcutTarget(event.target)) return;
            event.preventDefault();
            previousFocusRef.current =
                document.activeElement instanceof HTMLElement
                    ? document.activeElement
                    : null;
            setRestoreFocusOnClose(true);
            setMounted(true);
            setOpen(true);
        };
        document.body.addEventListener("keydown", handleKeyDown);
        return () => {
            document.body.removeEventListener("keydown", handleKeyDown);
        };
    }, [open, handleOpenChange]);

    if (!mounted) return null;
    return (
        <Suspense fallback={null}>
            <LazyCommandPalette
                aiModels={aiModels}
                open={open}
                restoreFocusOnClose={restoreFocusOnClose}
                onOpenChange={handleOpenChange}
                previousFocusRef={previousFocusRef}
            />
        </Suspense>
    );
}
