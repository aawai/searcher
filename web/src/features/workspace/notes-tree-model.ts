import type {
    DocumentNotebookDto,
    DocumentSummaryDto,
} from "@shared/documents.ts";
import type {
    DocumentNotebookNode,
    DocumentNotebookTree,
} from "./document-notebooks.ts";
import type { TreeKeyItem } from "./tree-keyboard.ts";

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

/** Where 「新建文档」 lands: the currently open note's folder in tree mode, else the root. */
export function resolveCreateTarget(input: {
    activeNoteId: string | null;
    /** False in list mode (最近 / 收藏 / search). */
    treeMode: boolean;
    notebooks: readonly DocumentNotebookDto[];
    /** Notebook of a known note; undefined when the note is not known. */
    noteNotebookId: (noteId: string) => string | null | undefined;
}): CreateTarget {
    if (!input.treeMode || input.activeNoteId === null) {
        return ROOT_CREATE_TARGET;
    }
    const notebookId = input.noteNotebookId(input.activeNoteId) ?? null;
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

export const ROOT_KEY = "root";
export const notebookKey = (id: string) => `nb:${id}`;
export const noteItemId = (id: string) => `note:${id}`;

/** Loaded state of the notes directly inside one notebook or the root. */
export interface NodePage {
    /** Number fetched before filtering stale positions or duplicate rows. */
    loadedCount: number;
    items: DocumentSummaryDto[];
    nextCursor: string | null;
    status: "loading" | "loaded" | "error";
    error: string | null;
    loadingMore: boolean;
    loadMoreError: string | null;
}

/** Folder requests finish independently. Publish each page together with any
 * removals from other folders, even collapsed ones. A late pre-move response
 * cannot reclaim a note from a more recent position. */
export function commitTreePage(
    pages: ReadonlyMap<string, NodePage>,
    key: string,
    page: NodePage | null,
    positions?: ReadonlyMap<string, number>,
): Map<string, NodePage> {
    const next = new Map(pages);
    if (!page) {
        next.delete(key);
        return next;
    }
    next.set(key, page);
    if (
        !page.items.length ||
        pages.get(key)?.items === page.items
    )
        return next;

    // A move across a cursor can put the same ID in both batches. Keep the
    // winning row's actual index, not the first insertion order of its ID.
    const incoming = new Map<string, number>();
    page.items.forEach((note, index) => {
        if ((positions?.get(note.id) ?? 0) > note.positionRevision) return;
        const previous = incoming.get(note.id);
        if (previous === undefined || page.items[previous].positionRevision < note.positionRevision) {
            incoming.set(note.id, index);
        }
    });
    for (const [otherKey, other] of pages) {
        if (otherKey === key) continue;
        const stale = (note: DocumentSummaryDto) => {
            const index = incoming.get(note.id);
            if (index === undefined) return false;
            if (page.items[index].positionRevision > note.positionRevision) return true;
            incoming.delete(note.id);
            return false;
        };
        const first = other.items.findIndex(stale);
        if (first < 0) continue;
        const items = other.items.slice(0, first);
        for (let i = first + 1; i < other.items.length; i++) {
            if (!stale(other.items[i])) items.push(other.items[i]);
        }
        next.set(otherKey, { ...other, items });
    }
    if (incoming.size !== page.items.length) {
        next.set(key, {
            ...page,
            items: page.items.filter((note, index) => incoming.get(note.id) === index),
        });
    }
    return next;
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
