import { assertEquals } from "@std/assert";
import type {
    DocumentNotebookDto,
    DocumentSummaryDto,
} from "@shared/documents.ts";
import { documentNotebookTree } from "./document-notebooks.ts";
import {
    buildTreeEntries,
    createTargetTitle,
    indexNoteNotebooks,
    type NodePage,
    resolveCreateTarget,
    resolveNewNotebookParent,
    ROOT_KEY,
    type SidebarSelection,
} from "./notes-tree-model.ts";

const notebook = (
    id: string,
    name: string,
    sortOrder: number,
    parentId: string | null = null,
): DocumentNotebookDto => ({
    id,
    name,
    sortOrder,
    parentId,
    createdAt: 0,
    updatedAt: 0,
});
const note = (
    id: string,
    notebookId: string | null,
    kind: DocumentSummaryDto["kind"] = "doc",
): DocumentSummaryDto => ({
    id,
    title: id,
    displayTitle: id,
    snippet: "",
    kind,
    openTaskCount: 0,
    totalTaskCount: 0,
    primaryCommand: null,
    primaryCommandLang: null,
    notebookId,
    isFavorite: false,
    isHomeFixed: false,
    homeSortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
});
const page = (
    items: DocumentSummaryDto[],
    extra: Partial<NodePage> = {},
): NodePage => ({
    items,
    nextCursor: null,
    status: "loaded",
    error: null,
    loadingMore: false,
    loadMoreError: null,
    ...extra,
});

const notebooks = [
    notebook("w", "工作", 1),
    notebook("w1", "周报", 1, "w"),
    notebook("r", "读书", 2),
];
const known = new Map<string, string | null>([["n-w", "w"], ["n-none", null]]);
const create = (selection: SidebarSelection, treeMode = true) =>
    resolveCreateTarget({
        selection,
        treeMode,
        notebooks,
        noteNotebookId: (id) => known.get(id),
    });

Deno.test("create target: selected notebook, selected note's notebook, otherwise root", () => {
    assertEquals(create({ kind: "notebook", id: "r" }), {
        notebookId: "r",
        isHomeFixed: false,
        notebookName: "读书",
    });
    const cases: ReadonlyArray<
        [SidebarSelection, string | null, string | null]
    > = [
        [{ kind: "notebook", id: "w1" }, "w1", "周报"],
        [{ kind: "note", id: "n-w" }, "w", "工作"],
        [{ kind: "note", id: "n-none" }, null, null],
        [{ kind: "note", id: "unknown" }, null, null],
        [null, null, null],
        [{ kind: "notebook", id: "deleted" }, null, null],
    ];
    for (const [sel, nbId, nbName] of cases) {
        const target = create(sel);
        assertEquals(target.notebookId, nbId);
        assertEquals(target.notebookName, nbName);
    }
});

Deno.test("create target: list mode ignores the selection and never pins to home", () => {
    assertEquals(create({ kind: "notebook", id: "w" }, false), {
        notebookId: null,
        isHomeFixed: false,
        notebookName: null,
    });
    assertEquals(
        createTargetTitle(create({ kind: "notebook", id: "w" })),
        "在“工作”中新建文档",
    );
    assertEquals(createTargetTitle(create(null)), "新建文档");
});

Deno.test("new notebook parent: only a selected root notebook, never a third level", () => {
    const cases: ReadonlyArray<[SidebarSelection, string | null]> = [
        [{ kind: "notebook", id: "w" }, "w"],
        [{ kind: "notebook", id: "w1" }, null],
        [{ kind: "note", id: "n-w" }, null],
        [null, null],
        [{ kind: "notebook", id: "gone" }, null],
    ];
    for (const [sel, expected] of cases) {
        assertEquals(resolveNewNotebookParent(sel, notebooks), expected);
    }
});

Deno.test("tree entries: root notebooks precede root notes and share positions", () => {
    const entries = buildTreeEntries(
        documentNotebookTree(notebooks),
        new Set(),
        new Map([[
            ROOT_KEY,
            page([note("u", null), note("v", null)], { nextCursor: "c" }),
        ]]),
    );
    assertEquals(
        entries.map((e) => [e.id, e.level, e.parentId, e.posInSet, e.setSize]),
        [
            ["nb:w", 1, null, 1, 5],
            ["nb:r", 1, null, 2, 5],
            ["note:u", 1, null, 3, 5],
            ["note:v", 1, null, 4, 5],
            ["more:root", 1, null, 5, 5],
        ],
    );
    assertEquals(
        entries.slice(0, 2).every((e) => e.expandable && !e.expanded),
        true,
    );
});

Deno.test("tree entries: expanded root shows sub-notebooks, then notes, then load-more", () => {
    const pages = new Map([
        ["nb:w", page([note("a", "w")], { nextCursor: "c" })],
        ["nb:w1", page([note("b", "w1")])],
        [ROOT_KEY, page([])],
    ]);
    const entries = buildTreeEntries(
        documentNotebookTree(notebooks),
        new Set(["nb:w", "nb:w1"]),
        pages,
    );
    assertEquals(entries.map((e) => `${e.level}:${e.id}`), [
        "1:nb:w",
        "2:nb:w1",
        "3:note:b",
        "2:note:a",
        "2:more:nb:w",
        "1:nb:r",
    ]);
    assertEquals(entries.find((e) => e.id === "note:b")?.parentId, "nb:w1");
});

Deno.test("tree entries: loading, error, empty and load-more failures are rows", () => {
    const tree = documentNotebookTree(notebooks);
    const rows = (pages: Map<string, NodePage>) =>
        buildTreeEntries(tree, new Set(["nb:r"]), pages).filter(
            (e) => e.parentId === "nb:r",
        );
    assertEquals(
        rows(new Map()).map((e) => e.kind === "status" && e.text),
        ["加载中…"],
    );
    const failed = rows(
        new Map([["nb:r", page([], { status: "error", error: "网络错误" })]]),
    )[0];
    assertEquals(failed.kind === "status" && failed.retry, true);
    assertEquals(
        rows(new Map([["nb:r", page([])]]))[0].kind === "status" && "没有笔记",
        "没有笔记",
    );
    const more = rows(
        new Map([["nb:r", page([note("x", "r")], { loadMoreError: "失败" })]]),
    );
    assertEquals(more.map((e) => e.kind), ["note", "more"]);
});

Deno.test("root page status and load-more rows appear at root level", () => {
    const tree = documentNotebookTree(notebooks);
    const rows = (pages: Map<string, NodePage>) =>
        buildTreeEntries(tree, new Set(), pages).filter(
            (e) => e.parentId === null,
        );
    const loading = rows(new Map());
    assertEquals(
        loading.map((e) => [e.id, e.level, e.posInSet, e.setSize]),
        [["nb:w", 1, 1, 3], ["nb:r", 1, 2, 3], ["status:root", 1, 3, 3]],
    );
    assertEquals(loading[2].kind === "status" && loading[2].text, "加载中…");
    const failed = rows(
        new Map([[ROOT_KEY, page([], { status: "error", error: "网络错误" })]]),
    )[2];
    assertEquals(
        failed.kind === "status" && [failed.nodeKey, failed.retry, failed.text],
        [ROOT_KEY, true, "网络错误，重试"],
    );
    assertEquals(
        rows(new Map([[ROOT_KEY, page([])]])).map((e) => e.id),
        ["nb:w", "nb:r"],
    );
    const empty = buildTreeEntries(
        documentNotebookTree([]),
        new Set(),
        new Map([[ROOT_KEY, page([])]]),
    );
    assertEquals(
        empty.map((e) =>
            e.kind === "status" && [e.text, e.level, e.posInSet, e.setSize]
        ),
        [["暂无文档", 1, 1, 1]],
    );
    const more = rows(
        new Map([[
            ROOT_KEY,
            page([note("u", null)], { loadMoreError: "失败" }),
        ]]),
    )[3];
    assertEquals(
        more.kind === "more" &&
            [more.nodeKey, more.error, more.level, more.posInSet, more.setSize],
        [ROOT_KEY, "失败", 1, 4, 4],
    );
});

Deno.test("note index maps loaded notes to their notebook or root", () => {
    const index = indexNoteNotebooks(
        new Map([
            ["nb:w", page([note("a", "w")])],
            [ROOT_KEY, page([note("u", null)])],
        ]),
    );
    assertEquals(index.get("a"), "w");
    assertEquals(index.get("u"), null);
    assertEquals(index.has("zzz"), false);
});

Deno.test("tree entries: inbox documents are filtered out of regular tree rows", () => {
    const withInbox = buildTreeEntries(
        documentNotebookTree([]),
        new Set(),
        new Map([[
            ROOT_KEY,
            page([note("inbox-1", null, "inbox"), note("doc-1", null)]),
        ]]),
    );
    assertEquals(withInbox.map((e) => e.id), ["note:doc-1"]);

    const inboxOnly = buildTreeEntries(
        documentNotebookTree([]),
        new Set(),
        new Map([[ROOT_KEY, page([note("inbox-1", null, "inbox")])]]),
    );
    assertEquals(
        inboxOnly.map((e) => e.kind === "status" && e.text),
        ["暂无文档"],
    );
});
