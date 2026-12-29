import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type {
    DocumentNotebookDto,
    DocumentSummaryDto,
} from "@shared/documents.ts";
import { documentNotebookTree } from "./document-notebooks.ts";
import { resolveTreeDrop, type TreeDropZone } from "./notes-tree-drop.ts";
import type { TreeEntry } from "./notes-tree-model.ts";

const notebook = (
    id: string,
    parentId: string | null = null,
): DocumentNotebookDto => ({
    hierarchyRevision: 1,
    id,
    parentId,
    name: id,
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
});
const note = (id: string, notebookId: string | null): DocumentSummaryDto => ({
    positionRevision: 1,
    id,
    notebookId,
    title: id,
    displayTitle: id,
    snippet: "",
    kind: "doc",
    openTaskCount: 0,
    totalTaskCount: 0,
    primaryCommand: null,
    primaryCommandLang: null,
    isFavorite: false,
    isHomeFixed: false,
    homeSortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
});
const notebooks = [
    notebook("root"),
    notebook("child", "root"),
    notebook("other"),
    notebook("other-child", "other"),
    notebook("empty"),
];
const tree = documentNotebookTree(notebooks);
const common = {
    expandable: false,
    expanded: false,
    level: 1,
    setSize: 1,
    posInSet: 1,
};
const notebookRow = (id: string): TreeEntry => {
    const node = tree.nodes.find((item) => item.notebook.id === id)!;
    return {
        ...common,
        id: `nb:${id}`,
        parentId: node.notebook.parentId,
        kind: "notebook",
        nodeKey: `nb:${id}`,
        node,
    };
};
const noteRow = (id: string, notebookId: string | null): TreeEntry => ({
    ...common,
    id: `note:${id}`,
    parentId: notebookId,
    kind: "note",
    note: note(id, notebookId),
});

const [root, child, other, otherChild, empty] = [
    "root",
    "child",
    "other",
    "other-child",
    "empty",
].map(notebookRow);
const rootNote = noteRow("root-note", null);
const rootNote2 = noteRow("root-note-2", null);
const childNote = noteRow("child-note", "child");
const status: TreeEntry = {
    ...common,
    id: "status:root",
    parentId: "nb:root",
    kind: "status",
    nodeKey: "nb:root",
    text: "empty",
    retry: false,
};
const more: TreeEntry = {
    ...common,
    id: "more:root",
    parentId: "nb:root",
    kind: "more",
    nodeKey: "nb:root",
    loading: false,
    error: null,
};
const entries = [
    root,
    child,
    childNote,
    other,
    otherChild,
    empty,
    rootNote,
    rootNote2,
    more,
    status,
];
const drop = (active: TreeEntry, over: TreeEntry | null, zone: TreeDropZone) =>
    resolveTreeDrop({ active, over, zone, entries, notebooks });

const validNote = (
    id: string,
    notebookId: string | null,
    anchor?: { beforeId?: string; afterId?: string },
) => ({
    valid: true as const,
    kind: "note" as const,
    id,
    notebookId,
    ...anchor,
});

const validNb = (
    id: string,
    parentId: string | null,
    anchor?: { beforeId?: string; afterId?: string },
) => ({
    valid: true as const,
    kind: "notebook" as const,
    id,
    parentId,
    ...anchor,
});

test("note drops follow the target note's scope and position", () => {
    const validCases: ReadonlyArray<
        [TreeEntry, TreeEntry, TreeDropZone, unknown]
    > = [
        [
            childNote,
            rootNote,
            "before",
            validNote("child-note", null, { beforeId: "root-note" }),
        ],
        [
            rootNote,
            childNote,
            "after",
            validNote("root-note", "child", { afterId: "child-note" }),
        ],
        [
            rootNote2,
            rootNote,
            "after",
            validNote("root-note-2", null, { afterId: "root-note" }),
        ],
        [rootNote, root, "inside", validNote("root-note", "root")],
        [rootNote, child, "inside", validNote("root-note", "child")],
    ];
    for (const [active, over, zone, expected] of validCases) {
        assertEquals(drop(active, over, zone), expected);
    }
    for (
        const [target, zone] of [
            [root, "before"],
            [child, "after"],
            [childNote, "inside"],
            [status, "inside"],
            [more, "before"],
        ] as const
    ) {
        assertEquals(drop(rootNote, target, zone).valid, false);
    }
});

test("notebook edge drops preserve the target parent and sibling anchor", () => {
    const validCases: ReadonlyArray<
        [TreeEntry, TreeEntry, TreeDropZone, unknown]
    > = [
        [root, other, "before", validNb("root", null, { beforeId: "other" })],
        [child, other, "after", validNb("child", null, { afterId: "other" })],
        [
            empty,
            child,
            "before",
            validNb("empty", "root", { beforeId: "child" }),
        ],
        [
            child,
            otherChild,
            "after",
            validNb("child", "other", { afterId: "other-child" }),
        ],
    ];
    for (const [active, over, zone, expected] of validCases) {
        assertEquals(drop(active, over, zone), expected);
    }
    assertEquals(drop(root, otherChild, "before"), {
        valid: false,
        reason: "包含子文件夹时只能放在顶层",
    });
    assertEquals(drop(root, otherChild, "after").valid, false);
    assertEquals(drop(root, child, "before").valid, false);
});

test("only childless notebooks can enter a root, at the end", () => {
    assertEquals(drop(empty, root, "inside"), validNb("empty", "root"));
    assertEquals(drop(child, other, "inside"), validNb("child", "other"));
    assertEquals(drop(root, other, "inside"), {
        valid: false,
        reason: "包含子文件夹时只能放在顶层",
    });
    assertEquals(drop(empty, child, "inside"), {
        valid: false,
        reason: "文件夹最多两层",
    });
    assertEquals(drop(root, child, "inside").valid, false);
});

test("only the upper edge of the first root note appends a root notebook", () => {
    assertEquals(drop(child, rootNote, "before"), validNb("child", null));
    assertEquals(drop(root, rootNote, "before"), validNb("root", null));
    for (
        const [target, zone] of [
            [rootNote, "inside"],
            [rootNote, "after"],
            [rootNote2, "before"],
            [childNote, "before"],
            [status, "before"],
            [more, "before"],
        ] as const
    ) {
        assertEquals(drop(empty, target, zone).valid, false);
    }
});

test("missing, self and non-draggable rows are rejected with a reason", () => {
    for (
        const result of [
            drop(root, null, "before"),
            drop(root, root, "inside"),
            drop(rootNote, rootNote, "before"),
            drop(status, root, "inside"),
            drop(more, root, "inside"),
        ]
    ) {
        assertEquals(result.valid, false);
        if (!result.valid) assertEquals(result.reason.length > 0, true);
    }
});
