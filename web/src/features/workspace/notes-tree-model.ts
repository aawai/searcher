import type {
    DocumentNotebookDto,
    DocumentSummaryDto,
} from "@shared/documents.ts";
import type {
    DocumentNotebookNode,
    DocumentNotebookTree,
} from "./document-notebooks.ts";
import type { TreeKeyItem } from "./tree-keyboard.ts";

/** The selected notebook or open note, if any. */
export type SidebarSelection =
    | { kind: "notebook"; id: string }
    | { kind: "note"; id: string }
    | null;

export interface CreateTarget {
    notebookId: string | null;
    /** Notes are never pinned to home on creation. */
    isHomeFixed: false;
    notebookName: string | null;
}

const ROOT_CREATE_TARGET: CreateTarget = {
    notebookId: null,
    isHomeFixed: false,
    notebookName: null,
};

/** Where 「新建文档」 lands: the selected folder, the selected document's folder, else the root. */
export function resolveCreateTarget(input: {
    selection: SidebarSelection;
    /** False in list mode (最近 / 收藏 / search). */
    treeMode: boolean;
    notebooks: readonly DocumentNotebookDto[];
    /** Notebook of a known note; undefined when the note is not known. */
    noteNotebookId: (noteId: string) => string | null | undefined;
}): CreateTarget {
    const { selection } = input;
    if (!input.treeMode || !selection) return ROOT_CREATE_TARGET;
    const notebookId = selection.kind === "notebook"
        ? selection.id
        : input.noteNotebookId(selection.id) ?? null;
    const notebook = notebookId === null
        ? undefined
        : input.notebooks.find((item) => item.id === notebookId);
    return notebook
        ? {
            notebookId: notebook.id,
            isHomeFixed: false,
            notebookName: notebook.name,
        }
        : ROOT_CREATE_TARGET;
}

export function createTargetTitle(target: CreateTarget): string {
    return target.notebookName === null
        ? "新建文档"
        : `在“${target.notebookName}”中新建文档`;
}

/** 「新建文件夹」: a child of the selected root folder, otherwise a root; never a third level. */
export function resolveNewNotebookParent(
    selection: SidebarSelection,
    notebooks: readonly DocumentNotebookDto[],
): string | null {
    if (selection?.kind !== "notebook") return null;
    const notebook = notebooks.find((item) => item.id === selection.id);
    return notebook?.parentId === null ? notebook.id : null;
}

export const ROOT_KEY = "root";
export const notebookKey = (id: string) => `nb:${id}`;
export const noteItemId = (id: string) => `note:${id}`;

/** Loaded state of the notes directly inside one notebook or the root. */
export interface NodePage {
    items: DocumentSummaryDto[];
    nextCursor: string | null;
    status: "loading" | "loaded" | "error";
    error: string | null;
    loadingMore: boolean;
    loadMoreError: string | null;
}

type TreeEntryPayload =
    | { kind: "notebook"; nodeKey: string; node: DocumentNotebookNode }
    | { kind: "note"; note: DocumentSummaryDto }
    | { kind: "more"; nodeKey: string; loading: boolean; error: string | null }
    | { kind: "status"; nodeKey: string; text: string; retry: boolean };

type Draft = TreeKeyItem & { level: number } & TreeEntryPayload;

export type TreeEntry =
    & Draft
    & { setSize: number; posInSet: number };

/** Flattens visible notebooks and their contents, followed by root notes. */
export function buildTreeEntries(
    tree: DocumentNotebookTree,
    expanded: ReadonlySet<string>,
    pages: ReadonlyMap<string, NodePage>,
): TreeEntry[] {
    const drafts: Draft[] = [];
    const pushLeaf = (
        id: string,
        parentId: string | null,
        level: number,
        payload: TreeEntryPayload,
    ) => {
        drafts.push({
            id,
            parentId,
            expandable: false,
            expanded: false,
            level,
            ...payload,
        });
    };

    const contents = (
        nodeKey: string,
        parentId: string | null,
        level: number,
        hasChildNotebooks: boolean,
    ) => {
        const page = pages.get(nodeKey);
        if (!page || (page.status === "loading" && page.items.length === 0)) {
            pushLeaf(`status:${nodeKey}`, parentId, level, {
                kind: "status",
                nodeKey,
                text: "加载中…",
                retry: false,
            });
            return;
        }
        if (page.status === "error" && page.items.length === 0) {
            pushLeaf(`status:${nodeKey}`, parentId, level, {
                kind: "status",
                nodeKey,
                text: `${page.error ?? "加载失败"}，重试`,
                retry: true,
            });
            return;
        }
        const visibleItems = page.items.filter((note) => note.kind !== "inbox");
        if (visibleItems.length === 0 && !hasChildNotebooks) {
            pushLeaf(`status:${nodeKey}`, parentId, level, {
                kind: "status",
                nodeKey,
                text: "暂无文档",
                retry: false,
            });
            return;
        }
        for (const note of visibleItems) {
            pushLeaf(noteItemId(note.id), parentId, level, {
                kind: "note",
                note,
            });
        }
        if (page.nextCursor !== null || page.loadMoreError !== null) {
            pushLeaf(`more:${nodeKey}`, parentId, level, {
                kind: "more",
                nodeKey,
                loading: page.loadingMore,
                error: page.loadMoreError,
            });
        }
    };

    const notebook = (
        node: DocumentNotebookNode,
        level: number,
        parentId: string | null,
    ) => {
        const nodeKey = notebookKey(node.notebook.id);
        const isOpen = expanded.has(nodeKey);
        drafts.push({
            id: nodeKey,
            parentId,
            expandable: true,
            expanded: isOpen,
            level,
            kind: "notebook",
            nodeKey,
            node,
        });
        if (!isOpen) return;
        const kids = node.depth === 0
            ? tree.nodes.filter((child) =>
                child.notebook.parentId === node.notebook.id
            )
            : [];
        for (const child of kids) notebook(child, level + 1, nodeKey);
        contents(nodeKey, nodeKey, level + 1, kids.length > 0);
    };

    const roots = tree.nodes.filter((node) => node.depth === 0);
    for (const root of roots) notebook(root, 1, null);
    contents(ROOT_KEY, null, 1, roots.length > 0);

    const sizes = new Map<string | null, number>();
    for (const draft of drafts) {
        sizes.set(draft.parentId, (sizes.get(draft.parentId) ?? 0) + 1);
    }
    const positions = new Map<string | null, number>();
    return drafts.map((draft) => {
        const posInSet = (positions.get(draft.parentId) ?? 0) + 1;
        positions.set(draft.parentId, posInSet);
        return {
            ...draft,
            setSize: sizes.get(draft.parentId) ?? 1,
            posInSet,
        };
    });
}

/** Notebook of every loaded note, for selection and create-target lookups. */
export function indexNoteNotebooks(
    pages: ReadonlyMap<string, NodePage>,
): Map<string, string | null> {
    const index = new Map<string, string | null>();
    for (const [nodeKey, page] of pages) {
        const notebookId = nodeKey === ROOT_KEY
            ? null
            : nodeKey.slice("nb:".length);
        for (const note of page.items) index.set(note.id, notebookId);
    }
    return index;
}
