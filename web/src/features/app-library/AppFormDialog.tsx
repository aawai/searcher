import { lazy, type RefObject, Suspense } from "react";
import type { AppSessionNavigation } from "../../components/searcher/AppSessionProvider.tsx";
import type { AppSessionOptions } from "../../components/searcher/useAppSession.ts";
import { LoadingState } from "../../components/searcher/semantic.tsx";
import {
    Dialog,
    DialogBackdrop,
    DialogPopup,
    DialogPortal,
    DialogTitle,
} from "../../components/ui/dialog.tsx";

const LazyAppFormModalBody = lazy(() =>
    import("./AppFormModalBody.tsx").then((m) => ({
        default: m.AppFormModalBody,
    }))
);

/** What the home add/edit dialog is showing; null while it is closed. */
export type AppFormTarget =
    | { mode: "create"; groupId?: string }
    | { mode: "edit"; id: string; expandIcon?: boolean };

/**
 * Hosts the app form on the home page. The heavy app session hooks are lazily
 * loaded inside `AppFormModalBody` only while `target` is open; closing
 * (Escape, backdrop, cancel) routes through `onRequestClose`.
 */
export function AppFormDialog({
    target,
    onRequestClose,
    sessionOptions,
    navigationRef,
    onStateChange,
}: {
    target: AppFormTarget | null;
    onRequestClose: () => void;
    sessionOptions: AppSessionOptions;
    navigationRef: RefObject<AppSessionNavigation | null>;
    onStateChange: () => void;
}) {
    if (!target) return null;
    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) onRequestClose();
            }}
        >
            <DialogPortal>
                <DialogBackdrop />
                <DialogPopup
                    className="app-form-dialog"
                    surface="grouped"
                    size="lg"
                    placement="top"
                    scrollable
                >
                    <DialogTitle className="app-form-dialog-title flex-none pt-[var(--space-4)] px-[var(--space-5)] pb-[var(--space-2)]">
                        {target.mode === "create" ? "添加应用" : "编辑应用"}
                    </DialogTitle>
                    <Suspense
                        fallback={<LoadingState>加载中…</LoadingState>}
                    >
                        <LazyAppFormModalBody
                            sessionOptions={sessionOptions}
                            navigationRef={navigationRef}
                            onStateChange={onStateChange}
                        />
                    </Suspense>
                </DialogPopup>
            </DialogPortal>
        </Dialog>
    );
}
