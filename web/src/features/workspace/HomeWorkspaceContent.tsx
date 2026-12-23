import { type ComponentProps, lazy, Suspense } from "react";
import type { LibraryAppsView as LibraryAppsViewComponent } from "../library/LibraryAppsView.tsx";
import { LoadingState } from "../../components/searcher/semantic.tsx";
import type { DocumentsWorkspace as DocumentsWorkspaceComponent } from "./DocumentsWorkspace.tsx";
import { WorkspaceActivity } from "./WorkspaceActivity.ts";

const LibraryAppsView = lazy(async () => ({
    default: (await import("../library/LibraryAppsView.tsx")).LibraryAppsView,
}));

const DocumentsWorkspace = lazy(async () => ({
    default: (await import("./DocumentsWorkspace.tsx")).DocumentsWorkspace,
}));

/** Content is independent of the URL and of the window that presents it.
 * The owner supplies the existing library state and document subscriptions;
 * `active` is true only while the window has focus, and gates Escape layers.
 */
export type HomeWorkspaceContentProps =
    | {
        view: "apps";
        active: boolean;
        apps: ComponentProps<typeof LibraryAppsViewComponent>;
    }
    | {
        view: "notes";
        active: boolean;
        notes: ComponentProps<typeof DocumentsWorkspaceComponent>;
    };

export function HomeWorkspaceContent(props: HomeWorkspaceContentProps) {
    if (props.view === "apps") {
        return (
            <div
                className="library-pane library-pane--apps"
                data-active={props.active ? "true" : undefined}
            >
                <WorkspaceActivity value={props.active}>
                    <Suspense
                        fallback={
                            <LoadingState density="compact">
                                加载中…
                            </LoadingState>
                        }
                    >
                        <LibraryAppsView {...props.apps} />
                    </Suspense>
                </WorkspaceActivity>
            </div>
        );
    }
    return (
        <div
            data-library-view="notes"
            className="library-pane library-pane--notes library-notes"
            data-active={props.active ? "true" : undefined}
        >
            <WorkspaceActivity value={props.active}>
                <Suspense
                    fallback={
                        <LoadingState density="compact">
                            加载中…
                        </LoadingState>
                    }
                >
                    <DocumentsWorkspace
                        key={props.notes.userId}
                        {...props.notes}
                    />
                </Suspense>
            </WorkspaceActivity>
        </div>
    );
}
