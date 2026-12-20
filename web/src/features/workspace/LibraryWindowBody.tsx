import type { ReactNode } from "react";
import "./workspace.css";

/** View controls are rendered into the window title bar. */
export function LibraryWindowToolbar({ actions }: { actions?: ReactNode }) {
    return actions
        ? (
            <div className="workspace-toolbar-actions ms-auto flex shrink-0 items-center gap-[var(--space-control-gap)]">
                {actions}
            </div>
        )
        : null;
}

/** Body of the apps and notes windows; the window frame supplies the chrome. */
export function LibraryWindowBody(
    { fullScreen = false, editor = false, children }: {
        fullScreen?: boolean;
        editor?: boolean;
        children: ReactNode;
    },
) {
    return (
        <div
            className="library-window flex h-full min-h-0 flex-1 flex-col text-[var(--foreground)]"
            data-window-fullscreen={fullScreen || undefined}
        >
            <div
                className="workspace-body min-h-0 flex-1 overflow-auto overscroll-contain p-[var(--space-4)]"
                data-layout={editor ? "editor" : undefined}
            >
                {children}
            </div>
        </div>
    );
}
