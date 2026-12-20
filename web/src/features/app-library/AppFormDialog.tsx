import { lazy, Suspense } from "react";
import { LoadingState } from "../../components/searcher/semantic.tsx";
import {
    Dialog,
    DialogBackdrop,
    DialogPopup,
    DialogPortal,
    DialogTitle,
} from "../../components/ui/dialog.tsx";

const LazyAppForm = lazy(() =>
    import("../../components/searcher/AppForm.tsx").then((m) => ({
        default: m.AppForm,
    }))
);

/** What the home add/edit dialog is showing; null while it is closed. */
export type AppFormTarget =
    | { mode: "create"; groupId?: string }
    | { mode: "edit"; id: string; expandIcon?: boolean };

/**
 * Hosts the app form on the home page. The form state lives in the surrounding
 * app session; closing (Escape, backdrop, cancel) is routed through
 * `onRequestClose` so unsaved changes can be confirmed first.
 */
export function AppFormDialog({ target, onRequestClose }: {
    target: AppFormTarget | null;
    onRequestClose: () => void;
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
                        <LazyAppForm />
                    </Suspense>
                </DialogPopup>
            </DialogPortal>
        </Dialog>
    );
}
