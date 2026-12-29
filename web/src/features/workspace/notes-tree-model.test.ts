import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type {
    DocumentNotebookDto,
    DocumentSummaryDto,
} from "@shared/documents.ts";
import { documentNotebookTree } from "./document-notebooks.ts";
import {
    buildTreeEntries,
    commitTreePage,
    createTargetTitle,
    indexNoteNotebooks,
    type NodePage,
    resolveCreateTarget,
    ROOT_KEY,
} from "./notes-tree-model.ts";

const notebook = (
    id: string,
    name: string,
    sortOrder: number,
    parentId: string | null = null,
): DocumentNotebookDto => ({
    hierarchyRevision: 1,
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
    positionRevision: 1,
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
    loadedCount: items.length,
    items,
    nextCursor: null,
    status: "loaded",
    error: null,
    loadingMore: false,
    loadMoreError: null,
    ...extra,
});

test("moving notes merges independent folder responses by revision, not arrival order", () => {
    const old = page([note("a", "s"), note("b", "s"), note("c", "s")], {
        nextCursor: "more",
    });
    const moved = page(
        ["a", "c"].map((id) => ({ ...note(id, null), positionRevision: 2 })),
    );
    const original = new Map([["nb:s", old]]);
    const updated = commitTreePage(original, ROOT_KEY, moved);
    const expected = page([note("b", "s")], { loadedCount: 3, nextCursor: "more" });
    assertEquals(updated.get("nb:s"), expected);
    assertEquals(updated.get(ROOT_KEY), moved);
    const late = commitTreePage(updated, "nb:s", old);
    assertEquals(late.get("nb:s"), expected);
    assertEquals(late.get(ROOT_KEY), moved);
    assertEquals(indexNoteNotebooks(late).get("a"), null);
});

test("cursor overlap retains the highest position at its own index in a single folder", () => {
    const old = note("a", null);
    const moved = { ...old, positionRevision: 2 };
    const middle = Array.from({ length: 100 }, (_, i) => note(String(i), null));
    for (const [first, last] of [[old, moved], [moved, old]]) {
        const rows = page([first, ...middle, last]);
        const result = commitTreePage(new Map(), ROOT_KEY, rows);
        assertEquals(result.get(ROOT_KEY)?.items, first === moved ? [moved, ...middle] : [...middle, moved]);
    }
});

test("an invalidated placement stays out of late pages without shrinking the refresh window", () => {
    const rows = Array.from({ length: 40 }, (_, i) => note(String(i), null));
    const other = page([note("x", "s")], { loadingMore: true, nextCursor: "more" });
    const floors = new Map([["1", 2]]);
    const result = commitTreePage(new Map([["nb:s", other]]), ROOT_KEY, page(rows), floors);
    assertEquals(result.get(ROOT_KEY)?.items, rows.filter((row) => row.id !== "1"));
    assertEquals(result.get(ROOT_KEY)?.loadedCount, 40);
    assertEquals(result.get("nb:s"), other);
    const fresh = [{ ...rows[1], positionRevision: 2 }, rows[0], ...rows.slice(2)];
    assertEquals(commitTreePage(result, ROOT_KEY, page(fresh), floors).get(ROOT_KEY)?.items, fresh);
});

const notebooks = [
    notebook("w", "工作", 1),
    notebook("w1", "周报", 1, "w"),
    notebook("r", "读书", 2),
];
const known = new Map<string, string | null>([["n-w", "w"], ["n-none", null]]);
const create = (activeNoteId: string | null, treeMode = true) =>
    resolveCreateTarget({
        activeNoteId,
        treeMode,
        notebooks,
        noteNotebookId: (id) => known.get(id),
    });

test("create target: open note's notebook in tree mode, otherwise root", () => {
    const cases: ReadonlyArray<
        [string | null, string | null, string | null]
    > = [
        ["n-w", "w", "工作"],
        ["n-none", null, null],
        ["unknown", null, null],
        [null, null, null],
    ];
    for (const [noteId, nbId, nbName] of cases) {
        const target = create(noteId);
        assertEquals(target.notebookId, nbId);
        assertEquals(target.notebookName, nbName);
        assertEquals(target.isHomeFixed, false);
    }
});

test("create target: list mode ignores open note and never pins to home", () => {
    assertEquals(create("n-w", false), {
        notebookId: null,
        isHomeFixed: false,
        notebookName: null,
    });
    assertEquals(
        createTargetTitle(create("n-w")),
        "在“工作”中新建文档",
    );
    assertEquals(createTargetTitle(create(null)), "新建文档");
});

test("tree entries: root notebooks precede root notes and share positions", () => {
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

test("tree entries: expanded root shows sub-notebooks, then notes, then load-more", () => {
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

test("tree entries: loading, error, empty and load-more failures are rows", () => {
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

test("root page status and load-more rows appear at root level", () => {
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

test("note index maps loaded notes to their notebook or root", () => {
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

test("tree entries: inbox documents are filtered out of regular tree rows", () => {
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
