export type DocumentsRoute =
    | { view: "documents/root" }
    | {
        view: "documents/new";
        target: {
            notebookId: string | null;
            isHomeFixed: boolean;
            kind?: "doc" | "snippet";
        };
    }
    | { view: "documents/edit"; id: string };

/** What the documents sidebar/workspace shows: the tree, an overview pane, or a flat list. */
export type DocumentsScope =
    | { type: "tree" }
    | { type: "tasks" }
    | { type: "snippets" }
    | { type: "recent" }
    | { type: "favorite" }
    | { type: "tag"; tag: string };

export type WorkspaceRoute = DocumentsRoute;

export interface DomainWorkspaceState<
    Route extends WorkspaceRoute = WorkspaceRoute,
> {
    route: Route;
    query: string;
}

export interface DocumentsWorkspaceState
    extends DomainWorkspaceState<DocumentsRoute> {
    scope: DocumentsScope;
}

export const initialDocumentsWorkspaceState: DocumentsWorkspaceState = {
    route: { view: "documents/root" },
    query: "",
    scope: { type: "tree" },
};

export type DomainWorkspaceAction<Route = WorkspaceRoute> =
    | { type: "navigate"; route: Route }
    | { type: "created"; id: string }
    | { type: "query"; value: string }
    | { type: "reset" };

export function areWorkspaceRoutesEqual(
    a: WorkspaceRoute,
    b: WorkspaceRoute,
): boolean {
    if (a.view !== b.view) return false;
    if (a.view === "documents/edit" && b.view === "documents/edit") {
        return a.id === b.id;
    }
    if (a.view === "documents/new" && b.view === "documents/new") {
        return a.target.notebookId === b.target.notebookId &&
            a.target.isHomeFixed === b.target.isHomeFixed &&
            (a.target.kind ?? "doc") === (b.target.kind ?? "doc");
    }
    return true;
}


export function domainWorkspaceReducer(
    state: DomainWorkspaceState,
    action: DomainWorkspaceAction,
): DomainWorkspaceState {
    switch (action.type) {
        case "reset":
            return initialDocumentsWorkspaceState;
        case "query":
            return {
                ...state,
                query: action.value,
            };
        case "created":
            return state.route.view === "documents/new"
                ? { ...state, route: { view: "documents/edit", id: action.id } }
                : state;
        case "navigate": {
            const nextRoute = action.route;
            if (areWorkspaceRoutesEqual(state.route, nextRoute)) {
                return state;
            }
            return { ...state, route: nextRoute };
        }
    }
}
